# LMCache 源码阅读地图

按 A 查询、A 写入、B 查询、B 回填的顺序读代码。每到一个站点记下当前输入、返回结果以及能核对它的计数或日志。点位固定在 `v0.5.7.post1`，可以通过网页链接打开，也可在本地按符号检索。

```bash
git clone --branch v0.5.7.post1 --depth 1 https://github.com/LMCache/LMCache.git
cd LMCache
git rev-parse HEAD
rg -n 'def (lookup|commit_store|query_prefetch_status|prepare_retrieve|start_load_kv)' lmcache
```

预期提交为 `1181bea5c65a6f477e3680acd14ffac988b13dc3`。沿着下表记同一组 1032-token 请求，chunk 为 256，APC 关闭。[版本与环境](../start/versions.md)

下面的表格按执行顺序列出源码入口。需要逐行对照时，表格之后还有 [LOOKUP 的轮询与预取](#lookup-details)、[STORE 的写入时机](#store-details) 和 [RETRIEVE 的读预留与回填](#retrieve-details)。

## A · LOOKUP 得到空范围

| 点位 | 记录什么 | 本例预期 |
| --- | --- | --- |
| 1. [`register_kv_caches`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L896) | 先让 worker 注册实际张量布局 | engine block 16 token，单卡和单 KV 组 |
| 2. [`get_num_new_matched_tokens`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1286) | scheduler 提交 token 与查询范围 | 新 A 从 0 查到 1024 |
| 3. [协议键](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/custom_types.py#L33) → [链式哈希](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/token_hasher.py#L242) → [对象身份](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/api.py#L159) | token 区间怎样变成对象键 | 四个 key，待检查是否驻留 |
| 4. [`LookupModule.lookup`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/lookup.py#L192) → [`submit_prefetch_task`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/storage_manager.py#L535) | 查询如何进入预取层 | A 的四个对象都缺失 |
| 5. [`query_prefetch_status`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/lookup.py#L389) | 区分等待与完成后的范围 | 最终为 0，A 执行全输入 prefill |

## A · STORE 让四块可读

| 点位 | 记录什么 | 本例预期 |
| --- | --- | --- |
| 6. [`wait_for_save`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1020) | 哪些元数据触发写回 | A 的四个完整 chunk 被提交 |
| 7. [异步 gather](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/transfer_context/async_engine_driven.py#L252) | GPU 页怎样变成 CPU staging | 按 block ID 收集张量 |
| 8. [`prepare_store` / `commit_store`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/engine_driven_transfer.py#L534) | 哪个阶段携带 inline 载荷 | commit 发送 KV |
| 9. [`finish_write`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/storage_manager.py#L347) 与 [L1 写事件](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/mp_observability/subscribers/metrics/l1.py#L47) | 成功写入何时进入可读状态 | 等写计数增加 4，再发 B |

## B · LOOKUP 命中并分配目标

| 点位 | 记录什么 | 本例预期 |
| --- | --- | --- |
| 10. [`check_lookup_result`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/vllm_multi_process_adapter.py#L968) | 同一查找流程现在能找到多长范围 | 4 块，端点 1024 token |
| 11. [`update_state_after_alloc`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1507) | 记录本次请求的实际 GPU 目标 | 64 个引擎 block，ID 由本轮分配 |
| 12. [`build_connector_meta`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1601) | 把范围、请求身份和物理位置交给 worker | 一次针对四块前缀的加载操作 |

## B · RETRIEVE 后继续计算

| 点位 | 记录什么 | 本例预期 |
| --- | --- | --- |
| 13. [`start_load_kv`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L933) | worker 从元数据开始读取 | 按分配位置请求数据 |
| 14. [`prepare_retrieve`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/engine_driven_transfer.py#L651) | 服务端怎样交付已准备的对象 | inline 返回张量消息 |
| 15. [worker scatter](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/transfer_context/worker_transfer.py#L1183) | 张量怎样放进 GPU 页 | 回填四块的 KV |
| 16. [`commit_retrieve`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/engine_driven_transfer.py#L708) 和 [`get_finished`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1083) | 分别定位服务端读取结束和 worker 完成报告 | 服务端记录读回，B 计算最后 8 个位置 |
| 17. [`free_lookup_locks`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/lookup.py#L454) | 取消或改范围时怎样处理尚未消费的预留 | 查看会话记录以及保留的 L1 持有者 |

## LOOKUP · 从提交到拿到范围 { #lookup-details }

### 1. 调度器提交查询

`get_num_new_matched_tokens` 调用 adapter，把 token 字节、模型与布局身份、`cache_salt`、`request_id` 和对齐范围交给 LMCache。`request_id` 用来把提交、轮询和清理关联起来。服务端用完整的前缀依赖生成 chunk 哈希，再组合为存储层对象键。实验关闭 APC，A、B 的查询范围都从 0 开始，覆盖前 1024 个输入位置。[Connector 调用](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1286) · [Adapter 对齐和提交](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/vllm_multi_process_adapter.py#L884) · [存储键](../concepts/cache-identity.md)

### 2. 预取并保留连续块

`LookupModule.lookup` 建立预取任务。存储侧先检查 L1，必要时让 L2 准备缺失的块，再把可读结果交给请求会话。对这个全注意力、APC 关闭的例子，从 第 1 块 开始数到第一个缺口，得到连续前缀长度。请求尚在读取的对象有对应的读预留，供后面的 RETRIEVE 使用。[LOOKUP handler](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/lookup.py#L192) · [预取提交](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/storage_manager.py#L535)

| 查询时已可读的对象 | 连续块 | 调度结果 |
| --- | ---: | --- |
| A 首次查询，四块均缺失 | 0 | A 计算全部 1032 个位置 |
| B 查询，第 1 至 4 块 已发布 | 4 | 可为 1024 个位置安排回填 |
| B 查询，只有 第 1、2、4 块 | 2 | 第 3 块 是首个缺口，保留前 512 个位置 |
| B 查询，L1 只有 第 2 至 4 块，L2 已成功补回 第 1 块 | 4 | 预取后的四块连续，恢复完整前缀 |

### 3. 区分提交确认与查询完成

服务端接收 LOOKUP 后登记工作。客户端用同一请求 ID 取得 `QUERY_PREFETCH_STATUS`。返回结果时，服务端把命中范围和读预留信息移交给会话，供读取或取消清理。固定版本的轮询行为如下。[状态处理](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/lookup.py#L389) · [结果移交](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/lookup.py#L683)

| 观测 | scheduler 如何使用 |
| --- | --- |
| 返回 `None` | 这次查询尚未取得完成结果，后续继续检查 |
| 完成并报告 0 块（APC 关闭） | 当前没有可供加载的外部前缀，安排计算 |
| 完成并报告 4 块（APC 关闭） | 匹配范围到 1024 token，分配 GPU 目标和加载任务 |

APC 开启时，当前 tag 会跳过对齐后的本地覆盖区，服务端状态的端点按整段前缀计。adapter 将 chunk 端点换算为 token，connector 再扣引擎已经计算的部分。看到 0 时还要结合状态判断，adapter 在无任务或服务不健康时也会按零外部命中返回。[Adapter 轮询](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/vllm_multi_process_adapter.py#L968) · [调度端减去已计算 token](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1446)

## STORE · 从收集到写入完成 { #store-details }

### 1. 从 GPU block 收集完整 chunk

scheduler 为 A 分配 GPU blocks。Connector 用 STORE 元数据传递 token 区间和页的位置。worker 在 forward 之后提交保存操作，用这些 block ID 把对应张量 gather 成连续 chunk。本实验的 16-token GPU block 给出 `256 / 16 = 16` 页每 chunk，前 64 页组成 第 1 至 4 块。末尾 8 个 token 参与 A 的计算，尚未组成一个可写的完整 chunk。[STORE 提交入口](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1020) · [Worker 异步准备和 gather](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/transfer_context/async_engine_driven.py#L252)

```text
vLLM GPU 上的分页 KV
  → 依 block ID gather 到 worker 的 CPU staging
  → 将四个完整 chunk 编成 inline 张量消息
  → LMCache 按对象键预留 L1、复制并完成写入
  → 第 1 至 4 块 可用于下一次 LOOKUP
```

### 2. 看清 prepare 和 commit 各做什么

| 时点 | Inline 路径发生的事 |
| --- | --- |
| `prepare_store` | 获取本次操作的传输上下文，inline 返回空的共享 slots 信息 |
| worker gather | 从已计算的 GPU 页收集 KV 到适合传输的 CPU 缓冲 |
| `commit_store` | 把张量载荷与键发给服务端，由服务端验证载荷、按键预留空间并复制 |
| storage `finish_write` | 成功写入的对象结束写预留，进入可供后续查找的状态 |

同一个 STORE 发送的张量来自 A 的 64 个 engine block，最终的缓存身份则由 chunk 哈希、模型、rank、对象组和 salt 决定。服务端有已存在的键时可跳过新的预留。某些键写入失败时，结合提交结果、服务端日志和随后读回来确定哪些对象真正可用。[Inline 准备与写入](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/server_transfer.py#L216) · [Commit 入口](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/engine_driven_transfer.py#L600) · [StorageManager 完成写入](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/storage_manager.py#L347)

### 3. 确认 B 什么时候可以查 { #store-ready }

A 返回首个生成 token 时，保存链路可能还在异步提交中。在课程的专用实例上，A 使用全新前缀，探针等待 `lmcache_mp_l1_write_chunks_total` 增加 4 再发 B，并核对 B 实际能读回四块。计数随 L1 结束写入事件更新。通用部署还需关联请求日志、确认哪些对象写成，以及写入后是否被淘汰。[L1 写入指标订阅](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/mp_observability/subscribers/metrics/l1.py#L47) · [实验中的计数](../labs/vllm-mp.md#expected-counters)

L1 写完成之后，可配置的 L2 写回沿另一条异步路径进行。要测跨 LMCache 服务恢复，另外核对后端提交与恢复情况。课程主实验采用 RAM L1，B 在同一 MP 进程仍持有四块时查询。[StoreController](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/storage_controllers/store_controller.py#L573)

## RETRIEVE · 从目标页到完成信号 { #retrieve-details }

### 1. 从逻辑范围变成 GPU 目标

在 `update_state_after_alloc` 中，connector 记录 vLLM 分配的 block ID。`build_connector_meta` 把逻辑 token 范围和目标 block 传给 worker。前四个 chunk 按请求顺序对应 64 个 16-token block。GPU 物理页号可不连续，B 的页号也可以与 A 完全不同。[分配后的状态](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1507) · [生成元数据](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1601)

### 2. Prepare、scatter 与 commit

```text
LMCache CPU L1 的 第 1 至 4 块
  → PREPARE_RETRIEVE 取出已预取的对象
  → inline 回复携带约 112 MiB 原始 KV 载荷对应的张量
  → worker decode 张量消息并 scatter 到 B 的 64 个 GPU block
  → 完成信号交给 connector，B 继续处理尾部
```

| 阶段 | 固定版本的 inline 路径 |
| --- | --- |
| Prepare | 服务端用本次请求的预取结果解析可读对象，复制张量到独立 CPU 缓冲并编码响应 |
| Scatter | `start_load_kv` 交给 worker adapter。worker 解码每个 chunk，按 block ID 目标回填 GPU |
| Commit | worker 完成传输步骤后提交，服务端结束该次读取的观测。connector 再按转移结果推进计算 |

读预留的长度随路径变化。inline 在 prepare 中取得独立 CPU 副本后就可以释放 L1 的读预留。SHM prepare 返回共享 slot 的描述符，worker 仍直接使用共享缓冲，因而服务端在对应的 commit 阶段释放。取消或范围调整时，lookup 侧有清理剩余读锁的路径。[Inline 读取与释放](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/server_transfer.py#L378) · [SHM 提交释放](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/server_transfer.py#L676) · [Worker scatter](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/transfer_context/worker_transfer.py#L1183) · [未消费锁的清理](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/lookup.py#L454)

### 3. 用三个观测点确认完成

1. LOOKUP 的结果表明可以给 B 安排多少外部 KV。
2. 服务端 `MP_RETRIEVE_END` 事件让 `lmcache_mp_num_chunks_loaded_total` 按此次读取的块数增加。
3. worker 报告加载结果，探针拿到成功生成的 token。结合前两项可核对本次是否走完读回流程。遇到加载异常时，检查 worker 的失败块或转移结果，再确认引擎是否进入重算路径。[Worker 完成检查](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1083) · [加载失败处理](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1320) · [读取指标](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/mp_observability/subscribers/metrics/engine.py#L52)

读完后，标出 A 写完、B 查询完成、B 读回完成三个时刻。接下来把同样的规则缩小到十个输入位置，用 Python [验证整块边界](../labs/prefix-cache.md)。
