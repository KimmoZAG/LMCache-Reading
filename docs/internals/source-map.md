# LMCache 源码阅读地图

按 A 查询、A 写入、B 查询、B 回填的顺序读代码。每到一个站点记下当前输入、返回结果以及能核对它的计数或日志。点位固定在 `v0.5.7.post1`，可以通过网页链接打开，也可在本地按符号检索。

```bash
git clone --branch v0.5.7.post1 --depth 1 https://github.com/LMCache/LMCache.git
cd LMCache
git rev-parse HEAD
rg -n 'def (lookup|commit_store|query_prefetch_status|prepare_retrieve|start_load_kv)' lmcache
```

预期提交为 `1181bea5c65a6f477e3680acd14ffac988b13dc3`。沿着下表记同一组 1032-token 请求，chunk 为 256，APC 关闭。[版本与环境](../start/versions.md)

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

读完把 A 的 STORE 完成和 B 的 LOOKUP 之间画一条时间界线。把读回完成和新尾部 prefill 之间再画一条。下一课通过首块淘汰和 L2 补回验证对象在这些边界上如何变得可用。[实验 2](../labs/cache-lifecycle.md)
