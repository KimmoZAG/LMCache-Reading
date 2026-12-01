# 一次请求穿过 LMCache MP

vLLM 管理模型、调度器和 GPU KV blocks。LMCache MP 作为独立进程管理存储和缓存访问。二者通过 `LMCacheMPConnector` 约定 token 范围和搬运方式。本文跟踪 A 写入、B 复用以及下一次进程重启。[固定版本架构入口](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/docs/source/mp/index.rst)

## 系统里有哪些角色

| 角色 | 持有的状态 | 负责的决定 |
| --- | --- | --- |
| vLLM scheduler | 请求队列、已计算 token、block 分配元数据 | 是否等外部 KV，哪些 GPU slots 用于回填，哪些位置仍需计算 |
| vLLM worker | 模型和 GPU 上的 KV 张量 | 获取或发布 KV，执行剩余 prefill 与 decode |
| LMCache MP | 请求会话、块键、存储控制器 | 决定哪段前缀可读，编排写入、预取和释放 |
| L1 | 热 KV 对象和在途缓冲，实验中是 CPU DRAM | 为活跃读写提供暂存和驻留容量 |
| 可选 L2 | 由 adapter 管理的文件、块或远端对象 | 延长缓存驻留范围，按后端能力支持跨服务重启读回 |

APC 开启时，同一引擎已保有的 GPU 前缀可以先由 vLLM 计入。随后 connector 根据已有位置与分块对齐决定还需查询、加载的范围。实验关闭 APC，让采集到的 LMCache 读回计数对应这一条外部路径。[Connector 入口](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1286)

## A 先计算并写回

```mermaid
sequenceDiagram
    participant S as vLLM scheduler
    participant W as vLLM worker
    participant M as LMCache MP
    participant L as CPU L1
    S->>M: LOOKUP A 的可复用前缀
    M-->>S: 前缀可用长度为 0
    S->>W: 安排 A 的 prefill
    W->>W: 计算 A 全部输入的 KV
    W->>M: 准备并提交 4 个完整 chunk
    M->>L: 写入并完成发布
    Note over M,L: 等待 L1 写计数增加 4 后提交 B
```

A 是 1032-token 冷请求。前 1024 个 token 形成 4 个完整 chunk，剩余 8 个仍参与 prefill。在 `engine_driven` 路径，worker 从 GPU blocks 收集数据再把 CPU 数据交给服务端写入。探针先等写完成计数，再发下一条，消除异步提交和第二条 lookup 之间的竞争。[传输实现](../internals/transfer.md) · [L1 写入事件](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/mp_observability/subscribers/metrics/l1.py#L64)

## B 查询、预取、回填

```mermaid
sequenceDiagram
    participant S as vLLM scheduler
    participant M as LMCache MP
    participant L as L1 + 可选 L2
    participant W as vLLM worker
    S->>M: LOOKUP B 的前缀
    M->>L: 匹配连续 chunk 必要时预取
    S->>M: 查询预取状态
    M-->>S: 可读前缀 1024 token
    S->>S: 分配待回填的 GPU block
    S->>W: 交付加载范围与 block 元数据
    W->>M: 读取 4 个 chunk
    M-->>W: 返回或搬运 KV
    W->>W: GPU 回填完成后计算新尾巴
```

1. 调度侧的 `get_num_new_matched_tokens` 提交或轮询查询。若 L2 需要加载，状态可能先是等待。
2. 服务端从 token 生成对象键，对 L1 中已有块做读预留，并按需从 L2 预取进 L1。
3. vLLM 为该范围分配 GPU blocks，在 connector metadata 里向 worker 提供相应的目标槽位。
4. worker 走所选传输路径，完成回填再使用这部分 KV。尾巴的 8 个位置仍要算，随后可以采样首个 token。

查到键、数据已在 L1、GPU 加载已完成分别发生在不同阶段。实验以对应的计数或日志定位进度。[服务端查询](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/lookup.py#L192) · [Worker 入口](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L933) · [证据对照](measurement.md)

### 推进 A、B、C 的请求时序 { #mp-trace }

<div class="lm-exercise" data-lm-module="mp-trace" role="region" aria-labelledby="mp-trace">
<noscript><p>启用 JavaScript 后可在这里运行练习。</p></noscript>
</div>

## 谁重启，哪些数据跟着走

结束 A 的 vLLM 进程后，它的 GPU blocks 会释放。独立 LMCache 服务继续运行时，前四块可经同一缓存身份被新的 vLLM 进程读到。继续停止该 LMCache 服务时，实验的 CPU L1 随服务退出。下次访问冷启动的服务，应重新写入四块。若另有 L2，则要单独核对写入是否成功、数据与索引能否恢复以及重启后的查询结果。[GPU 重启实验](../labs/vllm-mp.md#restart) · [存储生命周期](../internals/storage.md)

继续读 [Connector 调度与 worker](../internals/connector.md)，把图里的每个箭头对应到函数。
