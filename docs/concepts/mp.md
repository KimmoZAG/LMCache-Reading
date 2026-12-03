# A 写入与 B 读回总览

A 问「怎样取消明天的自习室预约？」B 问「超过十五分钟未签到怎么办？」两条请求都把同一份预约手册放在开头。手册与提问提示占 1024 个 token，分别加上 8 个问题 token。沿课程的单卡 vLLM + LMCache MP 配置，关闭 vLLM 的 APC，由独立 MP 服务的 CPU L1 持有共享前缀的四个块 `K0 K1 K2 K3`。[点开四个块看实际 token](prefix.md#chunk-align) · [实验配置](../labs/vllm-mp.md)

## 一条请求时间线 { #request-sequence }

```mermaid
sequenceDiagram
    participant S as vLLM scheduler
    participant W as vLLM worker GPU
    participant M as LMCache MP 的 CPU L1
    S->>M: A LOOKUP
    M-->>S: 可读前缀 0
    S->>W: 计算 A 的全部输入
    W->>M: A STORE 四个完整 chunk
    Note over M: K0 至 K3 写完成并可查询
    S->>M: B LOOKUP
    M-->>S: 连续可读范围 1024 token
    S->>W: 分配目标 GPU blocks
    W->>M: B RETRIEVE 四块
    M-->>W: KV 张量回填 GPU
    W->>W: 计算 B 的八个尾部位置并采样
```

A 的取消预约请求先查询，得到空范围。vLLM worker 计算 1032 个输入位置，前 1024 个位置形成四个完整块。STORE 把这些块写到 CPU L1。实验探针等 A 的 L1 写入计数增加四块再提交 B，因此 B 的 LOOKUP 查询的是已发布的数据。

B 的签到超时请求到达时，服务端准备四块连续可读的前缀，scheduler 据此分配 GPU block。worker 通过 RETRIEVE 把四个 chunk 的约 112 MiB KV 搬进目标位置。回填完成后，模型处理从「超过」开始的 8 个问题 token。[容量计算](capacity.md#kv-size)

## 三个操作分别交付什么 { #operation-contracts }

| 操作 | 发起侧 | 数据方向 | 交付给下一阶段 |
| --- | --- | --- | --- |
| **[LOOKUP](../internals/lookup.md)** | scheduler | 向 MP 发送 token、模型身份和查询范围 | 可用前缀的端点，必要时预取到 L1 并保留读取权 |
| **[STORE](../internals/store.md)** | worker | KV 从 GPU 经传输路径写入 LMCache | L1 完成写入的对象可供后续请求查询 |
| **[RETRIEVE](../internals/retrieve.md)** | worker | 已准备的 KV 经传输路径回填 GPU | 指定 GPU block 可用于后续计算 |

这里的 STORE 和 RETRIEVE 是数据方向。实验的 `engine_driven` inline 接口分别通过 prepare 和 commit 两阶段协调。scheduler 处理逻辑 token 范围，worker 读写实际张量，独立 MP 服务管理键、存储和传输状态。[Scheduler 入口](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1286) · [传输接口](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/engine_driven_transfer.py#L534)

### 沿着 A 写完再推进 B { #mp-trace }

<div class="lm-exercise" data-lm-module="mp-trace" role="region" aria-labelledby="mp-trace">
<noscript><p>启用 JavaScript 后可在这里运行练习。</p></noscript>
</div>

## 谁重启，哪些数据跟着走

A 的 vLLM 退出后，那个引擎的 GPU blocks 释放。独立 LMCache 继续运行时，新的 vLLM 可以按同一身份读取 CPU L1 的四个块。L1-only 服务也重启后，A 的对象随进程退出，下一次查询从冷缓存开始。[两种重启的实测](../labs/vllm-mp.md#restart)
