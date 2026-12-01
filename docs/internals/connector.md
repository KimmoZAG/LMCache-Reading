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

## 把范围、实际新增 token 和目标页分开记 { #range-to-blocks }

B 的 LOOKUP 最终返回位置 1024。对于课程实测，APC 关闭，所以回填目标覆盖 `[0,1024)`，对应 64 个引擎 block。假设 scheduler 给逻辑上相连的前三页分配 ID `41, 12, 77`，worker 依请求顺序把第 0 至 15、16 至 31、32 至 47 个位置落到这三页。换一个请求或进程时，页号会变，块的内容身份仍由模型和前缀决定。[分配到 tracker](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1507) · [生成加载元数据与跳过范围](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_metadata.py#L448)

打开 APC 后，用下表判断同一段前缀的**新增**回填量。假设本地页仍有效、外部候选从查询起点到 1024 都可读。

| 本地已计算 | 对齐后的查询起点 | 服务器报告的前缀端点 | 新增外部 token |
| ---: | ---: | ---: | ---: |
| 0 | 0 | 1024 | 1024 |
| 512 | 512 | 1024 | 512 |
| 528 | 512 | 1024 | 496 |

最后一行展示两种粒度。GPU 用 16-token 页，外部用 256-token chunk，查询从 512 对齐开始。读取从 512 起的两个 chunk 后，回填元数据用 `skip_first_n_tokens` 跳过已在 GPU 的 16 个位置，新增覆盖 `[528,1024)`。调度按仍需加载的 token 推进，传输按 chunk 划分。互动采用整块对齐输入，便于先观察前两行。[LOOKUP 起点与 APC 对齐](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1355) · [新增量计算](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1446) · [回填跳过已计算位置](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/transfer_context/worker_transfer.py#L1220)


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
