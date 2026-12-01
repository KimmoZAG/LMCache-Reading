# 指标、性能与延伸阅读

对照实验输出，先估算 KV 大小，再根据写入和加载计数解释命中，最后看请求耗时。[实验步骤和数据](../labs/vllm-mp.md)

## 10. 按 KV 形状估算每次传输的数据量 { #kv-size }

对于本实验的全注意力模型，单 token 的 KV 约为 `2 × 层数 × KV 头数 × head_dim × 每元素字节数`。Qwen3-0.6B 使用 FP16 时得到 `2 × 28 × 8 × 128 × 2 = 114688` 字节，即 112 KiB。一个 256-token chunk 约 28 MiB，B 命中的四块约 112 MiB。512 MiB 按原始张量大小粗算能放 18 个整块，实际可用量还受分配和淘汰策略影响。[Qwen3-0.6B 配置](https://huggingface.co/Qwen/Qwen3-0.6B/blob/c1899de289a04d12100db370d81485cdf75e47ca/config.json)

## 11. 用完成事件判断一次读写

生成返回后，异步写回仍可能在途中。先观察 `lmcache_mp_l1_write_chunks_total` 增加，再发下一条请求。Lookup 的命中表示前缀查询结果，`lmcache_mp_num_chunks_loaded_total` 则来自 worker 加载完成事件。探针在每次请求前后取差值，等到预期计数再继续。这样可以复现「A 写 4、B 读 4」的时序。[L1 写入指标](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/mp_observability/subscribers/metrics/l1.py#L64) · [加载完成指标](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/mp_observability/subscribers/metrics/engine.py#L52)

## 12. 命中节省计算，也会消耗传输时间

在线服务的 TTFT 从发出请求计到首个生成 token。这里记录离线 `generate` 产生一个 token 的耗时，同时观察实际加载块数。已有的 WSL2 单轮对照中，B 加载了 112 MiB 左右的 KV，消息传输路径的请求耗时约 1.40 秒，纯 vLLM 对同一输入约 65 毫秒。换共同前缀长度，保持输入、模型参数和预热一致，再看多轮中位数，就能观察计算与传输的关系。[对照数据与测量方法](../labs/vllm-mp.md#timings) · [LMCache Benchmarking](https://docs.lmcache.ai/getting_started/benchmarking.html)

## 13. P/D 分离和 CacheBlend 复用不同的工作

P/D 分离让 prefill 节点把算出的 KV 交给 decode 节点继续生成。CacheBlend 面向多个可重复的文本片段，尝试复用片段的 KV，并选择一部分 token 重新计算以处理上下文变化。理解前缀键和 KV 传输后，可以沿这两条路径读项目的后续设计。[P/D 分离](https://docs.lmcache.ai/mp/disaggregated_prefill.html) · [CacheBlend](https://docs.lmcache.ai/kv_cache_optimizations/cacheblend.html) · [LMCache 论文](https://arxiv.org/abs/2510.09665)
