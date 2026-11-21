# 顺着一次缓存命中读源码

链接固定在实验使用的 LMCache `v0.5.7.post1`。先跑[前缀实验](../labs/prefix_cache.py)，再沿着第二次请求走这条路线。

1. **调度侧查找前缀。** `LMCacheMPConnector.get_num_new_matched_tokens` 在 vLLM 调度阶段发起查询或取得查询结果。关注它如何区分引擎已有的 KV 和需要从外部加载的 KV。[vLLM connector](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1286)
2. **服务端把输入变成块键。** 从 `LookupModule.lookup` 追踪请求怎样通过 session 和 `TokenHasher` 构造查找键。阅读 `compute_chunk_hashes` 时，找出前一个块的哈希在哪一步参与计算，以及不足整块的尾部何时被截掉。[LookupModule](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/lookup.py#L192) · [TokenHasher](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/token_hasher.py#L279)
3. **存储侧匹配可读的连续块。** 从 `StorageManager.submit_prefetch_task` 看怎样查找 L1，并在配置了 L2 时发起预取。实验里的 L1 在 CPU 内存，关心的是最先缺失的块将可复用前缀截在了哪里。[StorageManager](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/storage_manager.py#L535)
4. **worker 回填并写回 KV。** 看 connector 如何生成加载元数据，再读 `start_load_kv`、服务端的 `retrieve` 和 `store`。把这里的加载和写入对应到实验日志。[worker 入口](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L933) · [MP 数据传输](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/lmcache_driven_transfer.py)

读完后可以用同一套输入验证进程边界。保持 LMCache 运行，只重启 vLLM，再用同一 seed 重跑 `labs/probe.py`。看第一条请求的加载块数是否由零变为正数。此时探针会报告第一条请求已不是冷请求，符合实验预期。
