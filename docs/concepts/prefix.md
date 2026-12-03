# 前缀、分块与链式哈希

请求 A 和 B 都从同一份《青禾图书馆自习室预约手册》开始。把完整输入分词，从开头数到第一处 token ID 差异，再按 chunk 大小取整，就能预测可以加载多少块。

## 从原文到 token ID

两条输入都从「请阅读下面」开头。Qwen3-0.6B 把它切成「请」「阅读」「下面」三个 token。**token ID 是这个片段在分词器词表里的整数编号**，依次为 `14880`、`101113`、`100431`。比如「请」在本次输入的位置是 0，送给模型的编号是 14880。

| 请求 | 共用的前 1024 个 token | 追加的问题 | 问题的第一个 token |
| --- | --- | --- | --- |
| A | 手册与提问提示 | 怎样取消明天的自习室预约？ | 「怎样」 · `102066` |
| B | 手册与提问提示 | 超过十五分钟未签到怎么办？ | 「超过」 · `100381` |

示例直接对完整文本分词，参数为 `add_special_tokens=False`。两条输入的第一个不同编号在位置 1024，后面的两个问题各有 8 个 token。[固定版本分词器](https://huggingface.co/Qwen/Qwen3-0.6B/blob/c1899de289a04d12100db370d81485cdf75e47ca/tokenizer.json)

### 比较两份 token 序列 { #token-pair }

<div class="lm-exercise" data-lm-module="token-pair" role="region" aria-labelledby="token-pair">
<noscript><p>启用 JavaScript 后可在这里运行练习。</p></noscript>
</div>

服务会先渲染聊天模板，再进行分词。BOS、角色标记、换行、工具定义、系统消息和截断策略都会改变输入。文本拼接处也可能重新分词。调试命中时，记录模板和 tokenizer revision，比较引擎实际收到的整条 token ID 序列。[vLLM 前缀缓存的输入条件](https://docs.vllm.ai/en/stable/design/prefix_caching/)

## LMCache 按完整 chunk 查缓存

LMCache 把连续 256 个输入位置分为一块。A 和 B 共享的 1024 个位置正好分成 `K0` 到 `K3` 四个完整块，每条请求的 8 个问题 token 留在尾部。每个完整块的编号序列参与计算块哈希，LMCache 把这个哈希用作对象键的一部分。

### 跟着「请」走到一次缓存命中 { #chunk-align }

**LOOKUP** 检查缓存里有没有已经算好的 KV，也就是对应输入位置的 K、V 向量。A 查空后，GPU 先计算，**STORE** 再把完整块的 KV 存进 LMCache。B 命中这些块后，由 **RETRIEVE** 把 KV 读回 GPU。

<div class="lm-exercise" data-lm-module="chunk-align" role="region" aria-labelledby="chunk-align">
<noscript><p>「请」的编号 14880 用 <code>00 00 3A 20</code> 四个字节表示。它和 K0 其余 255 个编号一起打包，接在起始哈希后送入 BLAKE3，得到以 <code>b833017e10c0</code> 开头的块哈希。启用 JavaScript 后可以用它演示 A 查空、写入和 B 命中的过程。</p></noscript>
</div>

演示中的块哈希用固定版本的 BLAKE3 实现预先计算。展开 GPU 页和 KV 张量后，可以继续查看第几个位置落在哪一页，以及 STORE 写入的 K/V 在对象里的字节范围。[编号打包](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/token_codec.py#L29) · [块哈希](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/token_hasher.py#L242) · [张量布局](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/engine_driven_transfer.py#L383)

## 一个 LMCache chunk 对应多少 vLLM block

vLLM 的一个 GPU block 容纳 16 个位置的 KV。同一段 256 个位置，在 LMCache 里是一个完整 chunk，在 vLLM 里占 `256 ÷ 16 = 16` 个 GPU block。展开图里的 K0，可以依次看到页 0 的位置 0–15、页 1 的位置 16–31，直到页 15 的位置 240–255。[分块配置](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/docs/source/mp/configuration.rst)

全注意力、vLLM 的 APC 关闭时，最多能从 LMCache 复用 `floor(共同前缀长度 / chunk 大小)` 个完整 chunk。实际加载还取决于块是否可读、对齐和末位计算约束。[Connector 调度实现](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1446)

| 共同前缀 token | 完整 chunk | 可复用 token 上限 | 共享但落在半块内的 token |
| ---: | ---: | ---: | ---: |
| 255 | 0 | 0 | 255 |
| 256 | 1 | 256 | 0 |
| 257 | 1 | 256 | 1 |
| 1000 | 3 | 768 | 232 |
| 1024 | 4 | 1024 | 0 |
| 2048 | 8 | 2048 | 0 |

对 1000+8 的输入，实验预期读回 768 token，仍要为剩余 240 个输入位置做 prefill，含共同的 232 个 token 与新尾巴的 8 个 token。[边界实验](../labs/benchmark.md#boundary)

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
