# 前缀、分块与链式哈希

图书馆收到两条请求。A 和 B 都先附上同一份预约手册，再各自提问。假设 A 已把手册的 KV 写入缓存，B 读这份手册时可以省下多少计算？

## 把原文切成 token

两条输入都以「请阅读下面」开头。Qwen3-0.6B 的分词器把这几个字切成三个片段，每个片段叫一个 **token**。分词器的词表给每个 token 分配了一个整数编号，叫 **token ID**。

| 输入位置（从 0 开始） | 0 | 1 | 2 |
| --- | ---: | ---: | ---: |
| 原文片段 | 请 | 阅读 | 下面 |
| 词表编号 | 14880 | 101113 | 100431 |

位置 0 说明「请」排在最前面，编号 14880 说明分词器在词表里找到了哪一项。同一个 token 在别处出现时，位置会变，词表编号仍然相同。

### 找到两条请求的第一个差异 { #token-pair }

从位置 0 开始，逐个比较 A 和 B 的编号。一直到第一次出现不同编号为止，前面连续相同的那一段叫**共同前缀**。

<div class="lm-exercise" data-lm-module="token-pair" role="region" aria-labelledby="token-pair">
<noscript><p>A 接着问「怎样取消明天的自习室预约？」，B 问「超过十五分钟未签到怎么办？」。两条请求的位置 0–1023 相同，位置 1024 分别是「怎样」和「超过」。</p></noscript>
</div>

## 把共同前缀分成四块

这次实验把连续 **256 个位置**分成一个 chunk。把手册和提问提示的 1024 个位置从左往右切，就有了下面四块。后面源码课用 **K0 表示第 1 块，K1 表示第 2 块**。这两个名称只标记块的顺序。

| 块序号 | 输入位置 | 块开头的原文 | 编号数量 |
| --- | --- | --- | ---: |
| 第 1 块（K0） | 0–255 | 请阅读下面… | 256 |
| 第 2 块（K1） | 256–511 | 并提交预约… | 256 |
| 第 3 块（K2） | 512–767 | 使用带盖容器… | 256 |
| 第 4 块（K3） | 768–1023 | 室申请，并… | 256 |
| 问题尾部 | 1024–1031 | A「怎样…」或 B「超过…」 | 8 |

第 1 块在「空位」结束，第 2 块从「并提交预约」开始。这里按 token 数切块，句子可以跨过边界。两个问题各占 8 个位置，都凑不满下一块。

## 用一整块的编号计算哈希

LMCache 需要判断两次请求在某一块结束时，读过的内容是否相同。它用 BLAKE3 算法把到这里为止的输入概括成一个固定长度的值，叫**块哈希**（chunk hash）。这里按整块计算，**256 个 token ID 一起参与一次哈希计算，输出一个块哈希**。

第 1 块用固定的起始值和位置 0–255 的全部编号计算。轮到第 2 块时，LMCache 把第 1 块的哈希带过来，再加上位置 256–511 的全部编号。这样，读到第 2 块末尾时，结果就取决于前 512 个位置的全部编号。这种把上一块的结果交给下一块的做法叫**链式哈希**。

### 沿着前两块，看哈希怎样传下去 { #chunk-align }

跟着图中的两次计算，看第 1 块的输出出现在第 2 块的输入里。接着用同一份手册演示查缓存（LOOKUP）、写入 KV（STORE）和读回 KV（RETRIEVE）。

<div class="lm-exercise" data-lm-module="chunk-align" role="region" aria-labelledby="chunk-align">
<noscript><p>第 1 块的哈希以 b833017e10c0 开头。把它的完整值和第 2 块的 256 个编号送入 BLAKE3，得到以 0d7fcda78489 开头的第 2 块哈希。A 写完后，B 可以用相同的键查到这四块。</p></noscript>
</div>

## 为什么后面的块也会受影响

模型处理后面的文字时，会用到前面读过的内容。假如 B 手册里的取消时限从「二十分钟」改为「三十分钟」，第 2 块虽然仍从「并提交预约」开始，它所接续的上下文已经变了。沿用 A 的后续 KV 就可能让模型读到旧的规定。

### 改一个编号，观察四个块哈希 { #hash-chain }

假设 A 的四块都在缓存里，两次请求使用相同的模型和缓存配置。先试改第 1 块，再把改动移到第 2 块。对照每行的**本块编号**和**块哈希**，看两者从哪一块开始变化。

<div class="lm-exercise" data-lm-module="hash-chain" role="region" aria-labelledby="hash-chain">
<noscript><p>改动第 1 块时，四个块哈希都变。只改第 2 块时，第 1 块仍可复用，后面三块的哈希都变。只更换最后 8 个问题 token 时，四个块哈希都相同。</p></noscript>
</div>

## 回到自习室问答

原来的 A 和 B 从位置 1024 才分开。A 已写完、四块都可读时，B 能复用 **4 × 256 = 1024 个位置的 KV**，GPU 接着计算自己的 8 个问题 token。

如果共同前缀只有 1000 个位置，前 3 块覆盖 768 个位置。剩下的 232 个共同位置凑不满一块，加上 8 个问题 token，GPU 还要计算 240 个位置。这个例子采用全注意力，关闭了 vLLM 自身的前缀缓存（APC）。[边界实验](../labs/benchmark.md#boundary)

哈希相同还要有对应的 KV 可读。比如第 1 块已被淘汰，其他存储层也无法补回它，连续可用的前缀就从开头断了。下一课继续看 LMCache 怎样把块哈希和模型信息组合成缓存键。[缓存键与模型身份](cache-identity.md)

<details>
<summary>核对分词、哈希算法与 GPU 分页</summary>
<p>本章用固定版本的 Qwen3-0.6B 对两条完整文本分词，参数为 <code>add_special_tokens=False</code>。实际服务里的聊天模板、角色标记、换行和截断都可能改变编号序列。核对命中时要比较引擎实际收到的编号。<a href="https://huggingface.co/Qwen/Qwen3-0.6B/blob/c1899de289a04d12100db370d81485cdf75e47ca/tokenizer.json">分词器</a> · <a href="https://docs.vllm.ai/en/stable/design/prefix_caching/">vLLM 前缀缓存</a></p>
<p>图中预先算好的块哈希使用 LMCache v0.5.7.post1 多进程模式的 BLAKE3 算法。它依次读取 32 字节的前序哈希和本块按顺序打包的 1024 字节，输出 32 字节。第 1 块使用实现提供的固定起始值。<a href="https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/token_codec.py#L29">编号打包</a> · <a href="https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/token_hasher.py#L242">哈希计算</a></p>
<p>本例中，vLLM 的一个 GPU block 容纳 16 个位置的 KV，一个完整 chunk 对应 <code>256 ÷ 16 = 16</code> 个 GPU block。第 1 块的逻辑页 0 覆盖位置 0–15，页 15 覆盖位置 240–255。互动图的字节范围按单卡 FP16 布局计算。<a href="https://github.com/LMCache/LMCache/blob/v0.5.7.post1/docs/source/mp/configuration.rst">分块配置</a> · <a href="https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/engine_driven_transfer.py#L383">张量布局</a></p>
</details>
