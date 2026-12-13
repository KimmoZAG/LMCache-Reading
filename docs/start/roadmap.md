# 从重复阅读到复用计算

把 A 的取消预约问题交给模型。模型处理了整份手册，再生成取消步骤。过了一会儿，B 带着同一份手册来问签到超时怎么办。

| B 到达时 | 模型接下来做什么 |
| --- | --- |
| 上次计算的结果已经释放 | 重新处理手册，再处理签到问题 |
| LMCache 留下了可用的结果 | 取回手册的计算结果，接着处理签到问题 |

两次请求的开头相同，回答却不一样。能省下的工作是**重新处理手册**。取回数据也要花时间，最后我们会看到一次成功复用却变慢的实测。

## 课程顺序 { #course-order }

这一页是第 1 阶段。顺着页脚的「下一页」继续，每个阶段沿用同一个例子。主数据流的每一页都可以独立重做。

### 02 · 模型读到什么

1. [从文字到 KV Cache](../concepts/kv-cache.md)

### 03 · 找出共同部分

1. [前缀、分块与链式哈希](../concepts/prefix.md)

### 04 · LMCache 主数据流

1. [总览 · 同一份手册读两次](../concepts/mp.md)
2. [A 首次查询 · LOOKUP](../internals/lookup.md)
3. [A 计算输入 · Prefill](../internals/prefill.md)
4. [A 保存四块 · STORE](../internals/store.md)
5. [写完前后 · 两次对照](../internals/publish.md)
6. [B 确认连续前缀 · LOOKUP](../internals/lookup-hit.md)
7. [给 B 分配 GPU 页](../internals/allocate.md)
8. [B 读回并续算 · RETRIEVE](../internals/retrieve.md)

### 05 · 原理与源码

1. [缓存键与模型身份](../concepts/cache-identity.md)
2. [计算 KV 大小与缓存容量](../concepts/capacity.md)
3. [从调度器跟到 worker](../internals/connector.md)
4. [KV 传输路径](../internals/transfer.md)
5. [L1、L2 与缓存生命周期](../internals/storage.md)
6. [源码阅读地图](../internals/source-map.md)

### 06 · 实验与应用

1. [实验 1 · 预测前缀命中](../labs/prefix-cache.md)
2. [实验 2 · LRU、缓存域和重启](../labs/cache-lifecycle.md)
3. [指标与延迟成本](../concepts/measurement.md)
4. [实验 3 · vLLM 跨进程命中](../labs/vllm-mp.md)
5. [实验 4 · 边界和性能](../labs/benchmark.md)
6. [实测记录](../evaluation/results.md)
7. [按请求阶段排查](../evaluation/troubleshooting.md)
8. [什么时候值得用 LMCache](../evaluation/decision.md)
9. [P/D 分离与跨引擎 KV 交接](../advanced/disaggregation.md)
10. [CacheBlend 与非前缀片段](../advanced/cacheblend.md)
11. [综合项目 · 评估文档问答缓存](../advanced/capstone.md)

## 练习与实验

24 个浏览器练习分布在正文里。进度保存在当前浏览器中。实验 1、2 使用 Python 在 CPU 上运行。后续 GPU 实验会标出所需环境，没有显卡也可以读实测记录。

[下一页，从「请」这个字开始](../concepts/kv-cache.md)
