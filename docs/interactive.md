# 互动练习索引

按课程顺序汇总 24 项互动。练习位于相应章节里，读完正文后可直接操作。也可在这里定位同一课的练习。[查看课程顺序](start/roadmap.md#course-order)

<div class="lm-progress" data-lm-progress hidden></div>

完成记录保存在当前浏览器。「继续」会打开列表中最前一项尚未完成的练习。

## 从文字到块哈希

- [比较两次处理输入的计算量](concepts/kv-cache.md#kv-timeline){ data-lm-link="kv-timeline" }。看复用手册之后还有哪些位置需要计算。
- [找到两条请求的第一个差异](concepts/prefix.md#token-pair){ data-lm-link="token-pair" }。比较指定位置的片段和词表编号。
- [把前一块的哈希传给下一块](concepts/prefix.md#chunk-align){ data-lm-link="chunk-align" }。核对两个块的输入与输出。
- [改一个编号，观察四个块哈希](concepts/prefix.md#hash-chain){ data-lm-link="hash-chain" }。改变手册里的时限，比较各块的编号和哈希。

## LMCache 主数据流

- [回放 A 和 B 的八个时刻](concepts/mp.md#mp-trace){ data-lm-link="mp-trace" }。总览 · 同一份手册读两次。
- [用 A 查询空缓存](internals/lookup.md#lookup-cold){ data-lm-link="lookup-cold" }。A 首次查询 · LOOKUP。
- [让 A 读一遍手册和问题](internals/prefill.md#prefill-kv){ data-lm-link="prefill-kv" }。A 计算输入 · Prefill。
- [把 A 的 64 页收集成四块](internals/store.md#store-chunks){ data-lm-link="store-chunks" }。A 保存四块 · STORE。
- [改变 B 到达的时机](internals/publish.md#counter-trace){ data-lm-link="counter-trace" }。写完前后 · 两次对照。
- [移除一块，预测查询停在哪里](internals/lookup-hit.md#lookup-prefix){ data-lm-link="lookup-prefix" }。B 确认连续前缀 · LOOKUP。
- [选出 B 的前缀需要的页数](internals/allocate.md#allocate-pages){ data-lm-link="allocate-pages" }。给 B 分配 GPU 页。
- [把 KV 放进 B 的 GPU 页](internals/retrieve.md#retrieve-chunks){ data-lm-link="retrieve-chunks" }。B 读回并续算 · RETRIEVE。

## 原理与源码

- [变更对象键字段](concepts/cache-identity.md#key-identity){ data-lm-link="key-identity" }。切换模型、rank、组、salt 和请求 ID。
- [计算 KV 和 L1 容量](concepts/capacity.md#kv-budget){ data-lm-link="kv-budget" }。用模型形状、KV 精度和块大小换算字节数。
- [分配本地命中与外部回填](internals/connector.md#apc-coverage){ data-lm-link="apc-coverage" }。改变 GPU 已有与外部可读的范围。
- [切换 inline、SHM 和 CUDA IPC](internals/transfer.md#transfer-path){ data-lm-link="transfer-path" }。逐段查看载荷走向和搬运方。

## 实验、测量与诊断

- [操作 LRU 和两层缓存](labs/cache-lifecycle.md#lru-playground){ data-lm-link="lru-playground" }。写入、挤占、读取，看看哪一块先被驱逐。
- [预测重启后的读回](labs/vllm-mp.md#restart-quiz){ data-lm-link="restart-quiz" }。判断更换引擎、服务重启与 L2 恢复时会命中几块。
- [回放三轮实测](evaluation/results.md#benchmark-replay){ data-lm-link="benchmark-replay" }。按请求类型和 seed 比较基线与 MP。
- [选择下一步排查](evaluation/troubleshooting.md#diagnosis){ data-lm-link="diagnosis" }。看症状，先判断要核对 token、指标还是时间线。
- [寻找值得复用的命中率](evaluation/decision.md#break-even){ data-lm-link="break-even" }。拖动命中率并调整读写成本，观察收益转折。

## 进阶与项目

- [调节 P/D 时间线](advanced/disaggregation.md#pd-scheduler){ data-lm-link="pd-scheduler" }。改变到达间隔、计算与交接耗时，比较积压。
- [重新排列检索文档](advanced/cacheblend.md#rag-reorder){ data-lm-link="rag-reorder" }。观察相同片段顺序改变后，普通前缀与候选片段各占多少。
- [生成自己的缓存试点卡](advanced/capstone.md#trial-plan){ data-lm-link="trial-plan" }。选工作负载、延迟目标和样本数，生成可复制的实验对照。
