# LMCache 的 13 个要点与源码路线

以两条请求为例。A 和 B 共享开头的 1024 个 token，末尾各有 8 个不同的 token。源码链接固定到 LMCache `v0.5.7.post1`，实验使用 vLLM `0.33.0`。可以一边读，一边用脚本验证前缀边界和实际读写。[前缀实验](../README.md#实验-1--预测前缀命中) · [MP 实验](../labs/vllm-mp.md)

## 1. Prefill 生成 KV，decode 继续使用它

模型处理 A 的输入时，为各层注意力算出每个位置的 K 和 V。生成下一个 token 时，新位置的 query 仍要观测之前位置的 K 和 V。B 复用旧 KV，节省的是共同前缀的重复 prefill。新位置的计算和后续 decode 仍会执行。[vLLM Prefix Caching](https://docs.vllm.ai/en/stable/design/prefix_caching/)

## 2. 复用从 token ID 的共同前缀开始

聊天模板、特殊 token 和 tokenizer 都决定最终输入。检查复用时，先比较送入引擎的 token ID。因果注意力使某个位置的表示依赖它左侧的内容，所以改变开头的 token 会改变后面 KV 所对应的上下文。实验直接传入 token ID，精确控制 A 和 B 的不同位置。[vLLM 的块键设计](https://docs.vllm.ai/en/stable/design/prefix_caching/#automatic-prefix-caching)

## 3. 引擎页和 LMCache chunk 有各自的粒度

本实验中 vLLM 的 block 是 16 个 token，LMCache 的 chunk 是 256 个 token。一个 LMCache chunk 覆盖 16 个 vLLM block。用默认整块模式，A 与 B 的共同前缀覆盖四个 chunk，尾部的 8 个 token 留给 B 计算。试把共同前缀改成 1000 个 token，预测加载数会变为三块。[LMCache 分块与 connector 配置](https://docs.lmcache.ai/mp/configuration.html)

## 4. 链式哈希把之前的块纳入当前块的身份

`TokenHasher` 将前一个块的哈希与本块的 token 合起来生成块键。首块的输入改变后，即使后续某块的 token 序列相同，新的哈希链也会为它生成不同的键。纯 Python 实验用 SHA-256 演示这个递推，上游此版本的默认算法为 BLAKE3。[TokenHasher](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/token_hasher.py#L242)

## 5. 存储键把模型、分片和隔离域纳入匹配

`ObjectKeyIdentity` 包含块哈希、模型名、KV rank、对象组 ID 和 `cache_salt`。同样的 token 在不同模型或不同 salt 下会落到不同的键。`request_id` 用于跟踪本次会话。跨进程复用需要让模型标识、实际权重与 KV 布局对应到同一份数据。[存储键](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/api.py#L159) · [请求协议键](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/custom_types.py#L33)

## 6. GPU 前缀缓存和 MP 服务有各自的生命周期

vLLM 的自动前缀缓存（APC）在引擎的 GPU 缓存中复用 block。独立运行的 LMCache 服务可在 vLLM 停止后继续保留 CPU 内存中的块。实验关闭 APC，以便根据读取计数确认数据来自 LMCache。重启 vLLM 后，用同一 seed 重发共同前缀，这一次的首条请求也可以命中。[MP 架构](https://docs.lmcache.ai/mp/architecture.html) · [调度侧扣除本地命中的位置](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1355)

## 7. Lookup 寻找连续可读的前缀

`get_num_new_matched_tokens` 发起查询，随后获取已有前缀的可加载范围。服务端通过 `LookupModule.lookup` 生成存储键，交给 `StorageManager.submit_prefetch_task` 查 L1，必要时从 L2 预取。关闭 APC 时，如果可用的存储层都找不到首块，连续前缀的命中数就归零。纯 Python 实验的最后一行演示了这个边界。[调度入口](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1286) · [服务端查询](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/lookup.py#L192) · [存储预取](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/storage_manager.py#L535)

## 8. Worker 负责把命中的 KV 回填到 GPU

调度器确定可加载的范围后，worker 通过 `start_load_kv` 开始加载。在实验的 `engine_driven` 模式下，worker 通过本机 ZMQ 交换内联的 KV 数据。读代码时先看 `prepare_retrieve` 和 `commit_retrieve`，再顺着 `prepare_store` 与 `commit_store` 找到新数据写回的时点。部署也可选用由 LMCache 侧管理传输的模式。[worker 入口](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L933) · [服务端传输](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/engine_driven_transfer.py#L534) · [传输配置](https://docs.lmcache.ai/mp/configuration.html)

## 9. L1 保存热块，L2 延伸可用容量

实验使用 512 MiB 的 CPU L1 和 LRU 淘汰。命中和请求顺序会影响哪些块留在 L1。配置 L2 适配器后，落在本地文件或远端存储的块可先被预取回 L1，再通过 connector 交给 worker。LMCache 服务本身重启后，实验这份只存于 RAM 的数据会丢失。[存储层级](https://docs.lmcache.ai/mp/architecture.html) · [LRU 淘汰](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/eviction_policy/lru.py#L20)

## 10. 按 KV 形状估算每次传输的数据量

对于本实验的全注意力模型，单 token 的 KV 约为 `2 × 层数 × KV 头数 × head_dim × 每元素字节数`。Qwen3-0.6B 使用 FP16 时得到 `2 × 28 × 8 × 128 × 2 = 114688` 字节，即 112 KiB。一个 256-token chunk 约 28 MiB，B 命中的四块约 112 MiB。512 MiB 按原始张量大小粗算能放 18 个整块，实际可用量还受分配和淘汰策略影响。[Qwen3-0.6B 配置](https://huggingface.co/Qwen/Qwen3-0.6B/blob/c1899de289a04d12100db370d81485cdf75e47ca/config.json)

## 11. 用完成事件判断一次读写

生成返回后，异步写回仍可能在途中。先观察 `lmcache_mp_l1_write_chunks_total` 增加，再发下一条请求。Lookup 的命中表示前缀查询结果，`lmcache_mp_num_chunks_loaded_total` 则来自 worker 加载完成事件。探针在每次请求前后取差值，等到预期计数再继续。这样可以复现「A 写 4、B 读 4」的时序。[L1 写入指标](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/mp_observability/subscribers/metrics/l1.py#L64) · [加载完成指标](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/mp_observability/subscribers/metrics/engine.py#L52)

## 12. 命中节省计算，也会消耗传输时间

在线服务的 TTFT 从发出请求计到首个生成 token。这里记录离线 `generate` 产生一个 token 的耗时，同时观察实际加载块数。已有的 WSL2 单轮对照中，B 加载了 112 MiB 左右的 KV，消息传输路径的请求耗时约 1.40 秒，纯 vLLM 对同一输入约 65 毫秒。换共同前缀长度，保持输入、模型参数和预热一致，再看多轮中位数，就能观察计算与传输的关系。[对照数据与测量方法](../labs/vllm-mp.md#一轮延迟对照) · [LMCache Benchmarking](https://docs.lmcache.ai/getting_started/benchmarking.html)

## 13. P/D 分离和 CacheBlend 复用不同的工作

P/D 分离让 prefill 节点把算出的 KV 交给 decode 节点继续生成。CacheBlend 面向多个可重复的文本片段，尝试复用片段的 KV，并选择一部分 token 重新计算以处理上下文变化。理解前缀键和 KV 传输后，可以沿这两条路径读项目的后续设计。[P/D 分离](https://docs.lmcache.ai/mp/disaggregated_prefill.html) · [CacheBlend](https://docs.lmcache.ai/kv_cache_optimizations/cacheblend.html) · [LMCache 论文](https://arxiv.org/abs/2510.09665)
