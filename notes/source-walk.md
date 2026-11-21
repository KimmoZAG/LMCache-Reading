# 顺着一次缓存命中读源码

链接固定在实验使用的 LMCache `v0.5.7.post1`。先跑[前缀实验](../labs/prefix_cache.py)，再沿着第二次请求走这条路线。

1. **调度侧查找前缀。** `LMCacheMPConnector.get_num_new_matched_tokens` 在 vLLM 调度阶段发起查询或取得查询结果。关注它如何区分引擎已有的 KV 和需要从外部加载的 KV。[vLLM connector](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1286)
2. **服务端把输入变成块键。** 从 `LookupModule.lookup` 追踪请求怎样通过 session 和 `TokenHasher` 构造查找键。阅读 `compute_chunk_hashes` 时，找出前一个块的哈希在哪一步参与计算，以及不足整块的尾部何时被截掉。[LookupModule](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/lookup.py#L192) · [TokenHasher](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/token_hasher.py#L279)
3. **存储侧匹配可读的连续块。** 从 `StorageManager.submit_prefetch_task` 看怎样查找 L1，并在配置了 L2 时发起预取。实验里的 L1 在 CPU 内存，关心的是最先缺失的块将可复用前缀截在了哪里。[StorageManager](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/storage_manager.py#L535)
4. **worker 回填并写回 KV。** 从 connector 的 `start_load_kv` 跳到 `AsyncEngineDrivenTransferContext`，看 worker 如何搬运 KV 并发给服务端。再找服务端的 `prepare_store` 和 `commit_store`，区分预留空间和完成写入这两步。[worker 入口](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L933) · [worker 传输](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/transfer_context/async_engine_driven.py#L38) · [服务端写入](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/engine_driven_transfer.py#L534)

读完后可以用同一套输入验证进程边界。保持 LMCache 运行，用同一 seed 再跑一次 `labs/probe.py --lmcache`，会在新的 Python 进程中重建 vLLM。如果第一条请求的加载块数变为正数，就观察到了跨进程重启的 KV 复用。探针会因冷启动检查退出，可直接查看表格里的加载块数。
