# 学习路线

这套手册以一个双请求推理实验为主线。A 和 B 有相同的 1024 个前缀 token，各自追加 8 个不同的 token。A 的 KV 写入 LMCache，B 读回可复用的部分。后面的章节逐步引入首 token 变化、分块边界、淘汰和进程重启，观察哪些结果会改变。

## 起点

会运行 Python 脚本、能看懂列表和字典，就可以从基础与 CPU 实验开始。阅读源码时，先跟一个请求穿过几个函数，再展开辅助类。需要跑真实推理时，按版本页准备 Linux 或 WSL2 与 CUDA 环境。[版本与适用范围](versions.md)

也可以先在浏览器里改一组 token、推进一次请求或操作 LRU，再带着结果回看原理。每个练习都嵌在对应章节。[互动练习总览](../interactive.md)

| 我想解决的问题 | 阅读顺序 | 学完留下什么 |
| --- | --- | --- |
| 为什么重复前缀能省 GPU 计算？ | [KV 张量](../concepts/kv-cache.md) → [前缀和分块](../concepts/prefix.md) → [实验 1](../labs/prefix-cache.md) | 一张共享 token 数与实际命中块数的预测表 |
| 为什么重启后还能命中，有时又丢了？ | [MP 请求旅程](../concepts/mp.md) → [L1/L2 与淘汰](../internals/storage.md) → [实验 2](../labs/cache-lifecycle.md) | 进程重启、淘汰、L2 读回的对照记录 |
| 我想打开代码跟到 GPU 回填 | [缓存键](../concepts/cache-identity.md) → [Connector](../internals/connector.md) → [传输路径](../internals/transfer.md) → [源码阅读地图](../internals/source-map.md) | 从 token ID 到 GPU block 的调用链 |
| 命中到底有没有加速我的服务？ | [容量计算](../concepts/capacity.md) → [实验 3](../labs/vllm-mp.md) → [实验 4](../labs/benchmark.md) → [实测记录](../evaluation/results.md) | 一组有基线、计数和延迟分布的结果 |
| 哪种缓存方案适合我的 workload？ | [选型](../evaluation/decision.md) → [P/D 分离](../advanced/disaggregation.md) 或 [CacheBlend](../advanced/cacheblend.md) → [综合项目](../advanced/capstone.md) | 一页部署决策及其证据 |

## 贯穿全站的请求

| 请求 | 相对 A 的变化 | 实验要回答的问题 |
| --- | --- | --- |
| A | 新前缀，写入缓存 | 新增 4 个整块后，通过哪个指标确认数据已可查？ |
| B | 只换 8-token 尾巴 | 为什么前 1024 个 token 回填 GPU，尾巴要重新算？ |
| C | 相对 B 改第一个 token | 后面的 token 全相同，为什么这次仍然加载 0 块？ |
| D | 用新的 vLLM 进程发 B 类请求 | 哪个进程持有数据，哪些状态需要重新建？ |
| E | 待 L1-only LMCache 也换成新进程 | 首次加载和新写入分别应出现多少？ |

先写出每行的预期读写块数，再打开 [实验 3 的判定表](../labs/vllm-mp.md#expected-counters) 核对。用 CPU 模拟也能跑完整的命中与生命周期推理。[实验 2](../labs/cache-lifecycle.md)

## 学会的判据

1. 拿到两份 token ID 列表，能预测共同前缀、完整 chunk 和剩余 prefill。
2. 能在源码中分别指出查找、预取完成、GPU 回填与 L1 写回的位置。
3. 能用一次正对照和一次负对照证明跨 vLLM 进程读回。
4. 看到负收益时，能指出下一项要测的是排队、查找、存储读取还是 GPU 搬运。

先从 [一次推理里的 KV Cache](../concepts/kv-cache.md) 开始，或者直接 [运行 CPU 前缀实验](../labs/prefix-cache.md)。
