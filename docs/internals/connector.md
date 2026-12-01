# 从调度器跟到 worker

以 B 的 1032 个输入 token 为例，从调度侧“有多少外部 KV”一路跟到 worker 拿到 GPU slots。记录输入 token 范围、逻辑 chunk 命中范围和物理 GPU block ID，就能看出每一阶段在交换什么。[MP Connector 源码](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L556)

## 先注册布局

`register_kv_caches` 让 worker adapter 获取引擎的 KV tensors。之后的搬运依赖注册的模型/并行信息、block 大小、tensor 几何与传输上下文。服务端按 worker 的 instance ID 获取已注册上下文。打开进程时检查注册日志和传输模式，就能把“connector 启动了”和“数据路径已就绪”对应起来。[注册入口](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L896) · [服务端注册](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/engine_driven_transfer.py#L332)

## 调度分三步

| 函数 | 跟踪的输入 | 针对 B 应看见什么 |
| --- | --- | --- |
| [`get_num_new_matched_tokens`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1286) | packed tokens、已有本地 token 数、请求 ID | 查询一段外部前缀。等待时可返回 `None`，有结果后报告待加载范围 |
| [`update_state_after_alloc`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1507) | 已分配 blocks、外部 token 数 | 记录 GPU 目标 blocks。异步加载可能由多次 scheduler step 完成 |
| [`build_connector_meta`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1601) | 本轮分配与请求 tracker | 把待 retrieve / store 的范围与 block 元数据交给 worker |

APC 开启时，调度代码可把查询起点推进到本地已覆盖、满足对齐的边界。以一段 1024-token 前缀已有 512 token 在 GPU 上为例，开启 APC 后仍可能需要外部补齐剩余 512 token，具体按可用块与对齐取范围。实验用 APC 关闭，将 `num_computed_tokens` 的起始影响降至最小。[APC 覆盖与查询起点](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1355)

### 分配本地命中与外部回填 { #apc-coverage }

<div class="lm-exercise" data-lm-module="apc-coverage" role="region" aria-labelledby="apc-coverage">
<noscript><p>启用 JavaScript 后可在这里运行练习。</p></noscript>
</div>

## Worker 搬运并回报

`start_load_kv` 将加载请求提交给 worker adapter。对 B 来说，逻辑四个 chunk 要映射到前缀的 64 个引擎 block。每个 block 的实际 ID 来自本次分配，GPU 上可以是非连续位置。传输策略根据 ID 落入正确 slots。新产生的可缓存 KV 从保存路径交给后端，完成情况由 worker 汇报引擎侧，以便回收或继续使用对应数据。[加载入口](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L933) · [写回入口](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1020) · [完成轮询](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1083)

## 断点从结果往前追

| 观察 | 先定位 |
| --- | --- |
| scheduler 一直等结果 | 是否发过 lookup，服务端的 prefetch job 是否结束 |
| 查到 1024，但分配后的可加载数更小 | APC 已覆盖范围、对齐和 prompt 尾部的计算要求 |
| 取得目标 slots 后传输失败 | worker 注册、传输模式、服务端读锁和返回状态 |
| 提前取消请求后容量迟迟没释放 | lookup 锁的清理、在途请求和 worker 生命周期 |

服务端的 `query_prefetch_status` 在结果就绪时消费该 job 的查询结果。会话清理需要处理取消、已经准备好但未使用的范围、读锁释放。tag 中还可找到异步加载失败后，将这次请求回退到 vLLM 本地计算的分支。分析某个部署是否会回退时，一并检查引擎版本和失败策略。[Prefetch 状态与释放](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/lookup.py#L389) · [加载失败处理](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1320)

下一步跟 [实际搬运的三条路径](transfer.md)，标出每条路径上哪部分发消息、哪部分搬张量。
