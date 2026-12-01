---
title: 首页
---

# LMCache 学习手册

沿着一次 KV 缓存复用，学会从 vLLM 的输入 token 跟到 LMCache 的查找、写入和读回。课程以两个共享前缀的请求为例，最后用实验核对实际加载的块数和耗时。

[开始学习](start/roadmap.md){ .md-button .md-button--primary }

## 贯穿课程的两个请求

A 和 B 的开头 1024 个 token 相同，末尾各有 8 个不同的 token。A 首次查询时缓存为空，vLLM 计算输入，再把四个完整 chunk 写入 LMCache。B 查询同一前缀，取得可读取的范围，把四个 chunk 回填到 GPU，再计算自己的尾部。

```text
A   LOOKUP 未命中 → GPU 计算 → STORE 写入四块
B   LOOKUP 命中四块 → RETRIEVE 回填 GPU → GPU 计算新尾部
```

每个阶段都沿用这组输入。先算出预期块数，再查源码、操作互动练习，最后用真实 vLLM 对照验证。
