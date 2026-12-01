# P/D 分离与跨引擎 KV 交接

一个长 prompt 执行 prefill 时会占用大量 GPU 计算。同一块 GPU 也在服务别的请求的逐步 decode。设想把这两个阶段安排给独立实例，可以分别调度和扩缩两个池。代价是当前请求的 KV 必须从 prefill 一端交给 decode 一端，而且接收方要有正确的 slots。[vLLM Disaggregated Prefill](https://docs.vllm.ai/en/stable/features/disagg_prefill/)

## 同一个部署里有两种数据移动

```mermaid
flowchart LR
    C["客户端请求"] --> R["P/D 路由器"]
    R --> P["Prefill vLLM"]
    P -->|"交接当前请求的 GPU KV"| D["Decode vLLM"]
    D -->|"输出 tokens"| C
    P <-->|"跨请求存取"| LP["Prefill 侧 LMCache"]
    D <-->|"跨请求存取"| LD["Decode 侧 LMCache"]
```

| 路径 | 服务的是谁 | 失败或缺失时需要考虑什么 |
| --- | --- | --- |
| Prefill → Decode | 当前这条请求 | consumer 在需要时能否取得同一请求的所有必要 KV，超时如何处理 |
| vLLM ↔ LMCache | 后续请求可复用的前缀 | 命中来源、未命中重算、缓存容量、写回与实际成本 |

固定 tag 的 P/D 示例组合使用 vLLM `MultiConnector`。`NixlConnector` 负责 producer 与 consumer 之间的交接，`LMCacheMPConnector` 让各自的 vLLM 实例做跨请求复用。示例各实例搭配独立 MP server。运行前核对该方案的 vLLM 修复版本、NIXL 环境与调度组件。[固定版本 P/D 指南](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/docs/source/mp/disaggregated_prefill.rst)

## 用 A 和 B 想一遍

第一次 A 到 prefill 实例，无已有前缀时它计算 1032 个输入 token 的 KV。decode 实例接到当前请求所需的 KV 后继续生成。稍后 B 到 prefill 流程中，可先尝试复用 A 的 1024-token 前缀。B 仍需完成自己的尾段计算，当前请求完整所需的数据仍要完成 P/D 交接。于是 C 的不同首 token 仍可完成一次正常 P/D，但它的跨请求前缀复用不同。

### 调节 P/D 时间线 { #pd-scheduler }

<div class="lm-exercise" data-lm-module="pd-scheduler" role="region" aria-labelledby="pd-scheduler">
<noscript><p>启用 JavaScript 后可在这里运行练习。</p></noscript>
</div>

## 决定是否实验

对照同机混部、P/D 与 P/D + 跨请求缓存三组。先用同等 GPU 预算、相同输出长度与输入到达率跑可比流量。用下面三类数据来核对每个阶段的成本。

- 两个池各自的排队与 GPU 饱和度，TTFT 与 ITL 随请求长度如何变化。
- 交接张量的字节数、可用带宽、失败或超时比例以及备用路径。
- 从 GPU、LMCache L1 和其他可用层复用的 token，明确这部分是否与 P/D 移动重叠。

首轮可以画一张请求 trace 表，把 prefill 完成、交接完成、首 token、最后 token 逐行记录。当前仓库的单卡实验覆盖 [MP 读回](../labs/vllm-mp.md)，真正的 P/D 路径按上游拓扑和应用负载验证。下一课沿着跨请求复用这条路径，观察文档顺序变化后的候选片段。[CacheBlend](cacheblend.md)
