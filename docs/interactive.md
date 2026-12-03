# 互动练习索引

按课程顺序汇总 18 项互动。练习位于相应章节里，读完正文后可直接操作。也可在这里定位同一课的练习。[查看课程顺序](start/roadmap.md#course-order)

<div class="lm-progress" data-lm-progress hidden></div>

完成记录保存在当前浏览器。「继续」会打开列表中最前一项尚未完成的练习。

## 从输入到缓存块

- [逐步推进 prefill 与 decode](concepts/kv-cache.md#kv-timeline){ data-lm-link="kv-timeline" }。比较冷请求和前缀已缓存时，哪些位置建立 KV。
- [比较两份 token 序列](concepts/prefix.md#token-pair){ data-lm-link="token-pair" }。编辑从手册末段和问题取得的分词，找到第一个差异。
- [点开 chunk 看 token 和 KV 存在哪里](concepts/prefix.md#chunk-align){ data-lm-link="chunk-align" }。查看 GPU 页内的 token ID 和 L1 张量的字节位置，再试算不同的分块边界。
- [看看改一个 token 怎样影响后续块键](concepts/prefix.md#hash-chain){ data-lm-link="hash-chain" }。替换某个位置，追踪键的变化。
- [变更对象键字段](concepts/cache-identity.md#key-identity){ data-lm-link="key-identity" }。切换模型、rank、组、salt 和请求 ID。
- [计算 KV 和 L1 容量](concepts/capacity.md#kv-budget){ data-lm-link="kv-budget" }。用模型形状、KV 精度和块大小换算字节数。

## LMCache 主数据流

- [沿着 A 写完再推进 B](concepts/mp.md#mp-trace){ data-lm-link="mp-trace" }。依次看到 A 写入、B 查询和 GPU 回填。
- [推进写入计数与读取时序](internals/store.md#counter-trace){ data-lm-link="counter-trace" }。切换 B 的提交时机，验证 A 写完前后的区别。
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
