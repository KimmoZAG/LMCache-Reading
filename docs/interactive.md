# LMCache 互动练习

通过 18 个小实验跟着请求走。先写下预测，再编辑 token、推进请求或切换缓存层。随时可以回到对应章节查看原理和实测。

<div class="lm-progress" data-lm-progress hidden></div>

每个模块可以重复练习。完成时记录本浏览器的进度，回到这里可以继续下一项。

## 从 token 到块

- [逐步推进 prefill 与 decode](concepts/kv-cache.md#kv-timeline){ data-lm-link="kv-timeline" }。比较冷请求和前缀已缓存时，哪些位置建立 KV。
- [比较两份 token 序列](concepts/prefix.md#token-pair){ data-lm-link="token-pair" }。编辑请求，找出前缀从哪里断开。
- [试算 chunk 边界](concepts/prefix.md#chunk-align){ data-lm-link="chunk-align" }。切换 255、256、257、1000 和 1024 tokens。
- [看看改一个 token 怎样影响后续块键](concepts/prefix.md#hash-chain){ data-lm-link="hash-chain" }。替换某个位置，追踪键的变化。
- [变更对象键字段](concepts/cache-identity.md#key-identity){ data-lm-link="key-identity" }。切换模型、rank、组、salt 和请求 ID。
- [计算 KV 和 L1 容量](concepts/capacity.md#kv-budget){ data-lm-link="kv-budget" }。用模型形状、KV 精度和块大小换算字节数。

## 跟踪查询和读写

- [推进 A、B、C 的请求时序](concepts/mp.md#mp-trace){ data-lm-link="mp-trace" }。逐步观察 lookup、分配、移入 GPU 和写回。
- [分配本地命中与外部回填](internals/connector.md#apc-coverage){ data-lm-link="apc-coverage" }。改变 GPU 已有与外部可读的范围。
- [切换 inline、SHM 和 CUDA IPC](internals/transfer.md#transfer-path){ data-lm-link="transfer-path" }。逐段查看载荷走向和搬运方。
- [操作 LRU 和两层缓存](labs/cache-lifecycle.md#lru-playground){ data-lm-link="lru-playground" }。写入、挤占、读取，看看哪一块先被驱逐。
- [预测重启后的读回](labs/vllm-mp.md#restart-quiz){ data-lm-link="restart-quiz" }。判断更换引擎、服务重启与 L2 恢复时会命中几块。
- [推进写入计数与读取时序](concepts/measurement.md#counter-trace){ data-lm-link="counter-trace" }。切换 B 的提交时机，验证 A 写完前后的区别。

## 性能与故障诊断

- [回放三轮实测](evaluation/results.md#benchmark-replay){ data-lm-link="benchmark-replay" }。按请求类型和 seed 比较基线与 MP。
- [寻找值得复用的命中率](evaluation/decision.md#break-even){ data-lm-link="break-even" }。拖动命中率并调整读写成本，观察收益转折。
- [选择下一步排查](evaluation/troubleshooting.md#diagnosis){ data-lm-link="diagnosis" }。看症状，先判断要核对 token、指标还是时间线。

## 进阶设计

- [调节 P/D 时间线](advanced/disaggregation.md#pd-scheduler){ data-lm-link="pd-scheduler" }。改变到达间隔、计算与交接耗时，比较积压。
- [重新排列检索文档](advanced/cacheblend.md#rag-reorder){ data-lm-link="rag-reorder" }。观察相同片段顺序改变后，普通前缀与候选片段各占多少。
- [生成自己的缓存试点卡](advanced/capstone.md#trial-plan){ data-lm-link="trial-plan" }。选工作负载、延迟目标和样本数，生成可复制的实验对照。
