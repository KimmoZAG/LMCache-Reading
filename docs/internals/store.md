# STORE · 从 GPU 写入 L1

A 的取消预约请求查空后，vLLM 计算手册和问题的 1032 个位置。接下来，手册前缀的四个完整 chunk 从 GPU paged KV 进入 LMCache。STORE 的交付点是**对象已经成功写完并可被后续 LOOKUP 使用**。本章沿实验的 `engine_driven` inline 路径。

## 1. 从 GPU block 收集完整 chunk

scheduler 为 A 分配 GPU blocks。Connector 用 STORE 元数据传递 token 区间和页的位置。worker 在 forward 之后提交保存操作，用这些 block ID 把对应张量 gather 成连续 chunk。本实验的 16-token GPU block 给出 `256 / 16 = 16` 页每 chunk，前 64 页组成 `K0 K1 K2 K3`。末尾 8 个 token 参与 A 的计算，尚未组成一个可写的完整 chunk。[STORE 提交入口](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1020) · [Worker 异步准备和 gather](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/transfer_context/async_engine_driven.py#L252)

```text
vLLM GPU 上的分页 KV
  → 依 block ID gather 到 worker 的 CPU staging
  → 将四个完整 chunk 编成 inline 张量消息
  → LMCache 按对象键预留 L1、复制并完成写入
  → K0、K1、K2、K3 可用于下一次 LOOKUP
```

## 2. 看清 prepare 和 commit 各做什么

| 时点 | Inline 路径发生的事 |
| --- | --- |
| `prepare_store` | 获取本次操作的传输上下文，inline 返回空的共享 slots 信息 |
| worker gather | 从已计算的 GPU 页收集 KV 到适合传输的 CPU 缓冲 |
| `commit_store` | 把张量载荷与键发给服务端，由服务端验证载荷、按键预留空间并复制 |
| storage `finish_write` | 成功写入的对象结束写预留，进入可供后续查找的状态 |

同一个 STORE 发送的张量来自 A 的 64 个 engine block，最终的缓存身份则由 chunk 哈希、模型、rank、对象组和 salt 决定。服务端有已存在的键时可跳过新的预留。某些键写入失败时，结合提交结果、服务端日志和随后读回来确定哪些对象真正可用。[Inline 准备与写入](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/server_transfer.py#L216) · [Commit 入口](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/engine_driven_transfer.py#L600) · [StorageManager 完成写入](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/storage_manager.py#L347)

## 3. 确认 B 什么时候可以查 { #store-ready }

A 返回首个生成 token 时，保存链路可能还在异步提交中。在课程的专用实例上，A 使用全新前缀，探针等待 `lmcache_mp_l1_write_chunks_total` 增加 4 再发 B，并核对 B 实际能读回四块。计数随 L1 结束写入事件更新。通用部署还需关联请求日志、确认哪些对象写成，以及写入后是否被淘汰。[L1 写入指标订阅](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/mp_observability/subscribers/metrics/l1.py#L47) · [实验中的计数](../labs/vllm-mp.md#expected-counters)

L1 写完成之后，可配置的 L2 写回沿另一条异步路径进行。要测跨 LMCache 服务恢复，另外核对后端提交与恢复情况。课程主实验采用 RAM L1，B 在同一 MP 进程仍持有四块时查询。[StoreController](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/storage_controllers/store_controller.py#L573)

### 推进写入计数与读取时序 { #counter-trace }

<div class="lm-exercise" data-lm-module="counter-trace" role="region" aria-labelledby="counter-trace">
<noscript><p>启用 JavaScript 后可在这里运行练习。</p></noscript>
</div>

A 的四块一旦可读，B 用 LOOKUP 准备这段前缀，再由 [RETRIEVE 回填 GPU](retrieve.md)。
