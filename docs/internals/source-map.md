# LMCache 源码阅读地图

沿一条 B 请求做代码笔记，每一步写下输入、输出和一个能验证它的现象。下列点位固定在 `v0.5.7.post1`，可网页直达，也可在本地 checkout 后按符号跳转。

```bash
git clone --branch v0.5.7.post1 --depth 1 https://github.com/LMCache/LMCache.git
cd LMCache
git rev-parse HEAD
rg -n 'def (get_num_new_matched_tokens|start_load_kv|commit_retrieve|submit_prefetch_task)' lmcache
```

预期提交为 `1181bea5c65a6f477e3680acd14ffac988b13dc3`。读代码从前六个点开始即可，不需要先构建整个 LMCache。[版本说明](../start/versions.md)

## 第一遍跟请求与对象键

| 点位 | 读代码时记什么 | 用什么验证 |
| --- | --- | --- |
| 1. [`LMCacheMPConnector.register_kv_caches`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L896) | 谁提供张量布局，什么时候 worker 可接收加载 | startup 注册日志 |
| 2. [`get_num_new_matched_tokens`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1286) | `None`、0、正数与 async 标志的含义 | 画出轮询与继续调度的两个分支 |
| 3. [`IPCCacheServerKey`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/custom_types.py#L33) | client 传了哪些 token 字节和范围，request ID 的作用 | A/B 是两个会话，token 前缀可相同 |
| 4. [`TokenHasher.compute_packed_chunk_hashes`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/token_hasher.py#L242) | 前块 hash 如何进入后一块，起点以后的键如何保留前缀依赖 | 改 A 的首 token 后各块 key 的变动 |
| 5. [`ObjectKeyIdentity`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/api.py#L159) | 记录哪五个字段参与对象身份 | 相同前缀换模型或 salt，预期对象集合变化 |
| 6. [`LookupModule.lookup`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/lookup.py#L192) | 什么时候生成预取 job，如何用请求 ID 关联 | A 冷查询和 B 热查询使用相同流程 |

## 第二遍跟存储与回填

| 点位 | 读代码时记什么 | 用什么验证 |
| --- | --- | --- |
| 7. [`StorageManager.submit_prefetch_task`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/storage_manager.py#L535) | prefetch handle 里存哪些字段，何时只查 L1 | 在图里增加有 L2 与 L1-only 两条支路 |
| 8. [`query_prefetch_status`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/lookup.py#L389) | 什么时候结果就绪并被消费，等待时向 client 报什么 | 单独检查 prefetch 等待日志 |
| 9. [`update_state_after_alloc`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1507) | 外部命中范围怎样关联到新分配 blocks | 对 B 推导出 64 个 16-token block |
| 10. [`build_connector_meta`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1601) | scheduler 发给 worker 的范围和目标 | 把逻辑 chunk 序号与物理 block ID 分列 |
| 11. [`start_load_kv`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L933) | 元数据怎样进入 worker adapter | B 的实际加载计数与预期一致 |
| 12. [`prepare_retrieve` / `commit_retrieve`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/engine_driven_transfer.py#L651) | 哪些数据被交给 worker、何时结束读取 | 对照 server 的 `Retrieved 1024 tokens` |

## 第三遍找写入、淘汰与回收

| 点位 | 读代码时记什么 | 用什么验证 |
| --- | --- | --- |
| 13. [`prepare_store` / `commit_store`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/engine_driven_transfer.py#L534) | 从 prepare 到提交期间谁持有数据 | A 计算结束后观察 L1 写 counter |
| 14. [`StoreController._process_new_keys`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/storage_controllers/store_controller.py#L573) | L1 完成后何时提交 L2 写 | 画出 L1 已写、L2 写仍在途的时窗 |
| 15. [`LRUEvictionPolicy.on_keys_touched`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/eviction_policy/lru.py#L94) | 触达次序和不可淘汰候选如何处理 | 解释首块缺失时后续块为何可留在 L1 |
| 16. [`free_lookup_locks`](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/lookup.py#L449) | 哪一段锁由谁预留与释放 | 追取消请求后遗留的预取和锁 |
| 17. [L1 指标](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/mp_observability/subscribers/metrics/l1.py#L47) 与 [engine 指标](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/mp_observability/subscribers/metrics/engine.py#L47) | 写入和读取分别来自什么事件 | 把 counter 增量和 B 的请求日志对应 |

## 怎么判断跟对了

拿 `C` 的首 token 改动回到第 4 步。后续 chunk 字节可能相同，哈希链变了。再到第 6 步与第 8 步，预期没有连续可读前缀。第 11 步无须搬入该前缀，随后第 13 步能写入新键。把这条链和 [实验 3 的指标表](../labs/vllm-mp.md#expected-counters) 对照。
