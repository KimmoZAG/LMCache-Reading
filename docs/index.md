---
title: 首页
---

# LMCache 学习手册

理解共享前缀何时能命中 KV 缓存，命中的块如何回到 GPU，以及传输时间如何影响一次请求。先用纯 Python 预测块数，再用 vLLM 与 LMCache 验证。

[开始前缀实验](labs/prefix-cache.md){ .md-button .md-button--primary }
[查看跨进程实测](labs/vllm-mp.md#restart){ .md-button }

## 学习路线

<div class="grid cards" markdown>

-   **[前缀、分块与缓存键](concepts/prefix.md)**

    看 token ID、分块和链式哈希如何决定复用范围。

-   **[请求与缓存层](concepts/mp.md)**

    沿着一次请求定位调度、查询、预取和 GPU 回填。

-   **[指标、性能与延伸阅读](concepts/measurement.md)**

    用写入、加载和耗时判断复用效果，接着读 P/D 分离与 CacheBlend。

</div>

## 实验里的一个结果

保持 LMCache 运行，在新的 vLLM 进程中请求同一个 1024-token 前缀。实测从 CPU 缓存读回 **4 块**，新写入 **0 块**。实验还记录了冷请求与共享前缀请求的耗时。[复现步骤](labs/vllm-mp.md)
