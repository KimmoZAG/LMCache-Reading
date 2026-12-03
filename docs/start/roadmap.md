# 学习路线

先处理读者 A 的取消预约问题，再处理读者 B 的超时签到问题，跟着同一份《青禾图书馆自习室预约手册》走完一次写入和读回。每章读完用页脚的「下一页」继续。侧栏按同一顺序排列。

A 和 B 都有 1032 个输入 token，前 1024 个相同。每块 256 个 token，因此 A 写入四块后，B 最多读回四块。前缀一课可以点开这些 chunk 看 token ID、GPU 页和存入 L1 的 KV。后面的 CPU 和 GPU 实验核对块数与读写时序。

## 课程顺序 { #course-order }

1. **从输入算出缓存块。** [一次推理里的 KV Cache](../concepts/kv-cache.md) → [前缀与链式哈希](../concepts/prefix.md) → [缓存键与模型身份](../concepts/cache-identity.md) → [容量计算](../concepts/capacity.md) → [实验 1 · 预测前缀命中](../labs/prefix-cache.md)
2. **跟完一轮 LMCache 数据流。** [A 写入与 B 读回总览](../concepts/mp.md) → [LOOKUP](../internals/lookup.md) → [STORE](../internals/store.md) → [RETRIEVE](../internals/retrieve.md) → [调度与回填位置](../internals/connector.md) → [传输路径](../internals/transfer.md) → [L1、L2 与缓存生命周期](../internals/storage.md) → [固定版本源码地图](../internals/source-map.md)
3. **用实验和指标验证。** [实验 2 · LRU 与两层缓存](../labs/cache-lifecycle.md) → [指标与延迟成本](../concepts/measurement.md) → [实验 3 · vLLM 跨进程命中](../labs/vllm-mp.md) → [实验 4 · 边界和性能](../labs/benchmark.md) → [实测记录](../evaluation/results.md) → [按请求阶段排查](../evaluation/troubleshooting.md) → [决定何时接入](../evaluation/decision.md)
4. **迁移到其他工作负载。** [P/D 分离](../advanced/disaggregation.md) → [CacheBlend](../advanced/cacheblend.md) → [文档问答综合项目](../advanced/capstone.md)

## 每阶段留一个结果

- 第一阶段写下共同 token、完整 chunk、需要补算的位置。
- 第二阶段在同一张图上标出 LOOKUP、STORE、RETRIEVE 的输入、输出和完成时点。
- 第三阶段记录 A、B 的写入和读回增量，再换首 token 或进程验证缓存边界。
- 第四阶段用真实负载选一组对照，说明在哪种情况下读回比重算划算。

浏览器互动嵌在对应章节。第一阶段的脚本只用 Python 标准库，真实 vLLM 实验会在进入第三阶段时说明 CUDA 和版本要求。

[阅读第一课 · 一次推理里的 KV Cache](../concepts/kv-cache.md){ .md-button .md-button--primary }
