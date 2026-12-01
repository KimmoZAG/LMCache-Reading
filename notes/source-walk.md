# LMCache 源码导读

从 A 的冷查询一直跟到 B 的 GPU 回填。17 个点位按请求实际执行顺序固定在上游版本。[打开源码阅读地图](https://kimmozag.github.io/LMCache-Reading/internals/source-map/)

1. A、B 都先用 [LOOKUP](https://kimmozag.github.io/LMCache-Reading/internals/lookup/) 得到可读前缀端点。
2. A 计算后通过 [STORE](https://kimmozag.github.io/LMCache-Reading/internals/store/) 发布四个块。
3. B 的查询有了结果，再通过 [RETRIEVE](https://kimmozag.github.io/LMCache-Reading/internals/retrieve/) 把它们放回 GPU。
