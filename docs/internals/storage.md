# L1、L2 与缓存生命周期

A 写入四个 chunk，B 紧跟着读回。把 B 挪到一百条不同请求之后，结果取决于原块是否还在某一层。分析时分别问对象是否存在、当前能否读、数据会存活到哪个进程退出。

## 层级怎样协作

| 层 | 保存位置 | 读取特点 | 生命周期 |
| --- | --- | --- | --- |
| vLLM GPU blocks | 推理引擎的 GPU 内存 | 供注意力计算直接使用，APC 可复用相同前缀 | 随 engine/worker 生命周期 |
| LMCache L1 | 本实验中是主机 DRAM | 存放热对象并给读取准备缓冲 | 独立服务存活且对象未淘汰时可用 |
| LMCache L2 | 可选 adapter 连接的后端 | 缺失块可按策略预取到 L1 | 由数据、索引、写入完成与恢复能力共同决定 |

MP 也有其他 L1 介质配置。这里说的 CPU L1 是仓库实测的配置。L2 要具体看 adapter 和版本，能在设备上保留字节与能在重启后查回对象是两个验证步骤。[L2 存储文档](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/docs/source/mp/l2_storage/index.rst)

## 写入可以分为三个时刻

1. worker 提交待写对象，存储层预留容量并保护写入中的数据。
2. 写入完成并发布，L1 读请求可以查到该对象，L1 counter 相应增加。
3. 若配置了 L2，StoreController 按策略异步提交写入。L2 写成功后，该副本才可用于后续恢复对照。[L1 预留与提交](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/storage_manager.py#L287) · [StoreController](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/storage_controllers/store_controller.py#L573)

## 同一个 K0 在 L1 里经过的状态 { #l1-object-state }

把 `K0` 当成单个对象来跟踪。STORE 要取得可写空间，LOOKUP 为后续读取保留它，RETRIEVE 按传输路径释放读预留。淘汰控制器再按策略处理具备释放条件的对象。

| 状态 | 这一刻由谁推进 | 对紧随其后的 B 有什么影响 |
| --- | --- | --- |
| 写预留 | STORE 选取位置、保留缓冲 | 等待写成后再作为可读对象使用 |
| 写完成 | 存储管理器完成写入 | B 的 LOOKUP 可以命中 K0 |
| 读预留 | LOOKUP / 预取取得可读取对象 | 后续 RETRIEVE 有对应的对象和持有者 |
| 释放 | Inline 拿到独立副本后释放，SHM 按 commit 释放 | 根据策略成为可淘汰候选，仍在驻留时可被下一条请求命中 |
| 淘汰后 | L1 释放空间 | 需要能访问的 L2 副本补回 K0，连续前缀才能恢复 |

成功的 L2 预取也会占用 L1。有的路径在写入预取数据后直接保留给读者，避免写完成到开始读之间的竞争。L2 后端是否保存可恢复索引、预取数据读完后是否留驻，取决于各自的适配器和策略。[写预留](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/l1_manager/base.py#L474) · [写完成并转给读者](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/l1_manager/base.py#L665) · [L2 预取策略](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/docs/source/mp/l2_storage/index.rst)

## 缺一块时会发生什么

假设 A 的四块为 `K0 K1 K2 K3`。下一条请求 lookup 时，L1 里还有 `K1 K2 K3`。

| L2 中的状态 | 可用前缀 | 解释 |
| --- | ---: | --- |
| 未配置 L2 | 0 token | 从第 0 块起的可用范围为空 |
| 可加载 `K0` | 1024 token | 成功预取并锁住 `K0` 后，四块连续 |
| 能找到 `K0`，但加载失败或等待超出预算 | 由实际准备好的范围决定，本例可能为 0 | 排队、空间和传输完成都影响可读取范围 |
| `K0` 可用而 `K1` 在所有层都缺失 | 256 token | 第一个缺口之后的块仍可能存在，前缀在缺口处结束 |

PrefetchController 管理预取任务和 L2 查询，按需要写回 L1 并对可读取对象加读锁。消费者完成或取消后释放引用。带读锁或写锁的对象需要等到合适时机才成为可淘汰候选。[预取控制器](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/storage_controllers/prefetch_controller.py#L632) · [L1 读预留](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/l1_manager/base.py#L296)

## 从容量推到淘汰行为

LRU 记录触达顺序。容量达到配置的水位线会触发淘汰，控制器挑可释放的旧对象。先读过的完整前缀会被触达，后续许多冷前缀仍可能把它挤出。块级淘汰后出现“尾块还在、首块已缺”的状态，token 命中随最长连续范围变化。真实服务的淘汰还受水位、锁和策略影响。[LRU 筛选与淘汰](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/eviction_policy/lru.py#L94) · [配置参考](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/docs/source/mp/configuration.rst#L638)

L2 预取会暂用 L1 空间。可按策略在读完成后释放预取对象或让它继续驻留。对于在短时间内多次使用的热点，请把“每次都触发 L2 读”与“第一次读 L2，随后读 L1”分开计量。[Store / prefetch 策略](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/docs/source/mp/l2_storage/index.rst)

## 重启实验怎么下结论

保持独立 MP 进程运行，重启 vLLM，再发同一前缀，验证缓存跨引擎进程。自有实例的 L1-only MP 也重启后再跑，验证缓存随 LMCache 服务退出。若做 L2 恢复实验，单独确认 adapter、写入完成与读回来源。先用 [CPU 模拟](../labs/cache-lifecycle.md) 预测每种状态，再核对 [GPU 实测](../labs/vllm-mp.md#restart)。
