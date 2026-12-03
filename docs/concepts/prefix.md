# 前缀、分块与链式哈希

请求 A 和 B 都从同一份《青禾图书馆自习室预约手册》开始。把完整输入分词，从开头数到第一处 token ID 差异，再按 chunk 大小取整，就能预测可以加载多少块。

## 从字符串到可比较的序列

服务会先渲染聊天模板，再进行 token 化。BOS、角色标记、换行、工具定义、系统消息和截断策略都会改变输入。文本拼接处也可能重新分词。调试命中时，记录模板和 tokenizer revision，比较引擎实际收到的整条 token 序列。用原始 token ID 运行实验，可以固定差异恰好出现在第一个或最后几个位置。[vLLM 前缀缓存的输入条件](https://docs.vllm.ai/en/stable/design/prefix_caching/)

| 请求 | 共用的前 1024 个 token | 追加的问题 | 问题的第一个 token |
| --- | --- | --- | --- |
| A | 手册与提问提示 | 怎样取消明天的自习室预约？ | 「怎样」 · `102066` |
| B | 手册与提问提示 | 超过十五分钟未签到怎么办？ | 「超过」 · `100381` |

示例直接对完整文本分词，参数为 `add_special_tokens=False`。两条输入开头的「请阅读下面」依次对应 ID `14880`、`101113`、`100431`。第一处差异在从 0 开始数的 1024 号位置。两个问题各有 8 个 token，完整输入各有 1032 个 token。[固定版本分词器](https://huggingface.co/Qwen/Qwen3-0.6B/blob/c1899de289a04d12100db370d81485cdf75e47ca/tokenizer.json)

### 比较两份 token 序列 { #token-pair }

<div class="lm-exercise" data-lm-module="token-pair" role="region" aria-labelledby="token-pair">
<noscript><p>启用 JavaScript 后可在这里运行练习。</p></noscript>
</div>

## 一个 LMCache chunk 对应多少 vLLM block

vLLM 将 GPU KV 空间分页，实验的引擎 block 是 16 token。LMCache 搬运和存储用 256-token chunk，一个 chunk 覆盖 16 个引擎 block。账面上最多复用 `floor(共同前缀长度 / chunk 大小)` 个完整 chunk。公式适用于本实验的全注意力、APC 关闭、每个需要的前缀块都已存在的场景。实际加载还取决于块可读、对齐和末位计算约束。[分块配置](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/docs/source/mp/configuration.rst) · [Connector 调度实现](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1446)

| 共同前缀 token | 完整 chunk | 可复用 token 上限 | 共享但落在半块内的 token |
| ---: | ---: | ---: | ---: |
| 255 | 0 | 0 | 255 |
| 256 | 1 | 256 | 0 |
| 257 | 1 | 256 | 1 |
| 1000 | 3 | 768 | 232 |
| 1024 | 4 | 1024 | 0 |
| 2048 | 8 | 2048 | 0 |

对 1000+8 的输入，实验预期读回 768 token，仍要为剩余 240 个输入位置做 prefill，含共同的 232 个 token 与新尾巴的 8 个 token。[边界实验](../labs/benchmark.md#boundary)

### 点开 chunk 看 token 和 KV 存在哪里 { #chunk-align }

依次点一个 chunk、一个 GPU 逻辑页，再点一个 token。两行绿色块使用同一组对象键。换到 B 的尾部，可以看到「超过」占用的输入位置。GPU 页号是请求内的逻辑序号，实际 block ID 由 vLLM 分配。

<div class="lm-exercise" data-lm-module="chunk-align" role="region" aria-labelledby="chunk-align">
<noscript><p>启用 JavaScript 后可逐级展开 chunk、GPU 页和 token。</p></noscript>
</div>

一个完整 chunk 对应 256 个 token ID，协议把这些 ID 打包为 1024 字节。STORE 为同一段位置保存的载荷是形状为 `[2, 28, 256, 1024]` 的 FP16 KV 张量，占 28 MiB。图中的字节位置按这个单卡全注意力布局计算。对象键中的 chunk hash 由 LMCache 固定版本的 BLAKE3 实现生成。[ID 打包](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/token_codec.py#L29) · [张量布局](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/engine_driven_transfer.py#L383) · [块哈希](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/token_hasher.py#L242)

## 为什么块键要记住前一块

令 `h0` 是初始值，`hi = H(h(i-1), chunk_i)`。完整块的序列相同且它前面的哈希链也相同，才会查到同一个键。第一块被替换后，原请求与新请求从第一块起产生两条哈希链。前缀缓存用这一身份对应因果注意力的输入上下文。[TokenHasher](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/token_hasher.py#L242)

```text
A:    [ 1 2 3 4 ] → [ 5 6 7 8 ]  → [ 9 10 ]
       h1=H(h0,A1)   h2=H(h1,A2)      尾块
C:    [99 2 3 4 ] → [ 5 6 7 8 ]  → [ 9 10 ]
       h1'=H(h0,C1)  h2'=H(h1',A2)    尾块
```

为了便于阅读，CPU 练习使用 SHA-256。上游固定版本的 MP `TokenHasher` 默认用 BLAKE3，真实对象键还包含模型名、rank、对象组与 salt。[哈希默认值](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/token_hasher.py#L77) · [缓存身份](cache-identity.md)

### 看看改一个 token 怎样影响后续块键 { #hash-chain }

<div class="lm-exercise" data-lm-module="hash-chain" role="region" aria-labelledby="hash-chain">
<noscript><p>启用 JavaScript 后可在这里运行练习。</p></noscript>
</div>

## 哈希对上了，缓存为什么还可能读不到

例如有四个块键，L1 里只剩第 2、3、4 块。APC 关闭且无 L2 副本时，第 1 块缺失使连续可用前缀长度为零。如果 L2 恰好能把第 1 块预取到 L1，余下三块又已驻留，就能恢复 1024-token 的连续范围。这里先记下连续范围的规则。下一课补上模型、rank 与 salt，才能确定该查的是哪一份 KV。[缓存键与模型身份](cache-identity.md)
