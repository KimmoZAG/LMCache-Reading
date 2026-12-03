# RETRIEVE · 把已准备的 KV 回填 GPU

A 为取消预约请求写下的手册前缀已在 CPU L1。B 查询签到超时时，LOOKUP 给出 1024 个可用输入位置。接下来要把这段 KV 放入 B 在 GPU 上新分配的位置，worker 才能利用它计算自己的 8 个问题 token。RETRIEVE 交付的是**目标 GPU block 内可用的 K/V**。

## 1. 从逻辑范围变成 GPU 目标

在 `update_state_after_alloc` 中，connector 记录 vLLM 分配的 block ID。`build_connector_meta` 把逻辑 token 范围和目标 block 传给 worker。前四个 chunk 按请求顺序对应 64 个 16-token block。GPU 物理页号可不连续，B 的页号也可以与 A 完全不同。[分配后的状态](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1507) · [生成元数据](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1601)

## 2. Prepare、scatter 与 commit

```text
LMCache CPU L1 的 K0、K1、K2、K3
  → PREPARE_RETRIEVE 取出已预取的对象
  → inline 回复携带约 112 MiB 原始 KV 载荷对应的张量
  → worker decode 张量消息并 scatter 到 B 的 64 个 GPU block
  → 完成信号交给 connector，B 继续处理尾部
```

| 阶段 | 固定版本的 inline 路径 |
| --- | --- |
| Prepare | 服务端用本次请求的预取结果解析可读对象，复制张量到独立 CPU 缓冲并编码响应 |
| Scatter | `start_load_kv` 交给 worker adapter。worker 解码每个 chunk，按 block ID 目标回填 GPU |
| Commit | worker 完成传输步骤后提交，服务端结束该次读取的观测。connector 再按转移结果推进计算 |

读预留的长度随路径变化。inline 在 prepare 中取得独立 CPU 副本后就可以释放 L1 的读预留。SHM prepare 返回共享 slot 的描述符，worker 仍直接使用共享缓冲，因而服务端在对应的 commit 阶段释放。取消或范围调整时，lookup 侧有清理剩余读锁的路径。[Inline 读取与释放](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/server_transfer.py#L378) · [SHM 提交释放](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/server_transfer.py#L676) · [Worker scatter](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/transfer_context/worker_transfer.py#L1183) · [未消费锁的清理](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/lookup.py#L454)

## 3. 用三个观测点确认完成

1. LOOKUP 的结果表明可以给 B 安排多少外部 KV。
2. 服务端 `MP_RETRIEVE_END` 事件让 `lmcache_mp_num_chunks_loaded_total` 按此次读取的块数增加。
3. worker 报告加载结果，探针拿到成功生成的 token。结合前两项可核对本次是否走完读回流程。遇到加载异常时，检查 worker 的失败块或转移结果，再确认引擎是否进入重算路径。[Worker 完成检查](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1083) · [加载失败处理](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1320) · [读取指标](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/mp_observability/subscribers/metrics/engine.py#L52)

把案例到这里合起来。A 的 STORE 让四个对象变得可查，B 的 LOOKUP 确定连续范围，B 的 RETRIEVE 将对应张量交回 GPU。后续章节用同一范围读 connector 的元数据和具体搬运方式。
