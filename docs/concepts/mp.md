# 请求与缓存层

沿着第二条请求看 LMCache 的进程边界、查询、传输和淘汰。图中展示的是实验使用的 CPU L1 路径。

```mermaid
flowchart LR
    P["请求的 token ID"] --> S["vLLM 调度器"]
    S -->|"查询连续的前缀块"| M["LMCache MP 服务"]
    M <-->|"保存与预取"| L["L1 CPU 内存"]
    M -->|"取回已命中的 KV"| W["vLLM worker 的 GPU KV"]
    W -->|"提交新算出的 KV 块"| M
```

## 6. GPU 前缀缓存和 MP 服务有各自的生命周期

vLLM 的自动前缀缓存（APC）在引擎的 GPU 缓存中复用 block。独立运行的 LMCache 服务可在 vLLM 停止后继续保留 CPU 内存中的块。实验关闭 APC，以便根据读取计数确认数据来自 LMCache。重启 vLLM 后，用同一 seed 重发共同前缀，这一次的首条请求也可以命中。[MP 架构](https://docs.lmcache.ai/mp/architecture.html) · [调度侧扣除本地命中的位置](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1355)

## 7. Lookup 寻找连续可读的前缀

`get_num_new_matched_tokens` 发起查询，随后获取已有前缀的可加载范围。服务端通过 `LookupModule.lookup` 生成存储键，交给 `StorageManager.submit_prefetch_task` 查 L1，必要时从 L2 预取。关闭 APC 时，如果可用的存储层都找不到首块，连续前缀的命中数就归零。纯 Python 实验的最后一行演示了这个边界。[调度入口](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1286) · [服务端查询](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/lookup.py#L192) · [存储预取](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/storage_manager.py#L535)

## 8. Worker 负责把命中的 KV 回填到 GPU

调度器确定可加载的范围后，worker 通过 `start_load_kv` 开始加载。在实验的 `engine_driven` 模式下，worker 通过本机 ZMQ 交换内联的 KV 数据。读代码时先看 `prepare_retrieve` 和 `commit_retrieve`，再顺着 `prepare_store` 与 `commit_store` 找到新数据写回的时点。部署也可选用由 LMCache 侧管理传输的模式。[worker 入口](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L933) · [服务端传输](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/engine_driven_transfer.py#L534) · [传输配置](https://docs.lmcache.ai/mp/configuration.html)

## 9. L1 保存热块，L2 延伸可用容量

实验使用 512 MiB 的 CPU L1 和 LRU 淘汰。命中和请求顺序会影响哪些块留在 L1。配置 L2 适配器后，落在本地文件或远端存储的块可先被预取回 L1，再通过 connector 交给 worker。LMCache 服务本身重启后，实验这份只存于 RAM 的数据会丢失。[存储层级](https://docs.lmcache.ai/mp/architecture.html) · [LRU 淘汰](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/eviction_policy/lru.py#L20)
