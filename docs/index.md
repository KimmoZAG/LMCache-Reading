---
title: 首页
---

# LMCache 学习手册

**同一份长文档被问了两次，第二次能省下多少 GPU 计算？** 从这条请求出发，算出前缀命中的块数，跟踪 KV 从 vLLM 到 LMCache 再回到 GPU 的过程，然后用实测判断复用是否划算。

[查看学习路线](start/roadmap.md){ .md-button .md-button--primary }
[运行第一个 CPU 实验](labs/prefix-cache.md){ .md-button }

## 从你关心的问题开始

<div class="grid cards" markdown>

-   **为什么只能复用连续前缀？**

    从 prefill 和 decode 入手，用 token ID、256-token chunk 和链式哈希推导结果。

    [阅读 KV Cache 基础](concepts/kv-cache.md)

-   **命中的 KV 怎样回到 GPU？**

    跟一条请求走过 scheduler、connector、MP server、L1/L2 和 worker，对照 17 个源码位置。

    [跟踪一次请求](concepts/mp.md)

-   **怎样亲手证明跨进程命中？**

    前两个实验只用 Python。再用真实 vLLM 核对读取计数，并分别重启引擎与缓存服务。

    [开始动手实验](labs/cache-lifecycle.md)

-   **命中以后一定更快吗？**

    对比加载、重算、排队与传输的代价。用小型文档问答服务把测试写成一页缓存评估报告。

    [查看性能数据](evaluation/results.md)

</div>

## 一条贯穿全站的请求

A 和 B 有 1024 个共同前缀 token，尾部各有 8 个不同 token。A 写入 **4** 个完整 chunk，B 从 CPU L1 加载 **4** 个。替换首个 token 后加载变为 **0**。即使确认命中，在实测的 inline 路径里，读回约 112 MiB 仍比重新 prefill 慢。跟着 [GPU 实验](labs/vllm-mp.md) 复现，再对照 [延迟成本](concepts/measurement.md)。

源码导读与 GPU 实验以 LMCache `v0.5.7.post1`、vLLM `0.33.0` 为基准。[版本与环境](start/versions.md)
