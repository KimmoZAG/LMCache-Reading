# 从「请」到模型能复用的 KV

读者 A 的问题前面有一行「请阅读下面……」。模型要先把它变成自己能处理的输入。

## 先把文字变成编号

**分词器**把这几个字切成「请」「阅读」「下面」。每个片段叫一个 **token**，在这套词表中有自己的编号，叫 **token ID**。本例用的 Qwen3-0.6B 分词器把「请」映射为 14880。这个数字告诉模型到词表的哪一项去取对应的表示。

## 再把读过的内容留下来

读到问题中的「取消」时，模型需要参考前面的预约规定。模型在每层为前面各个位置算出两组向量，分别叫 Key 和 Value，合起来简称 **KV**。可以把 Key 理解为判断相关性时用的信息，把 Value 理解为按相关程度取回的信息。

把这些向量保留下来就是 **KV Cache**。模型继续写回答时，可以直接使用前面的 KV。另一位读者 B 如果从同样的开头读起，也有机会复用它们。B 仍然要单独处理签到问题。

### 比较 B 两次要新算多少 { #kv-timeline }

先走完「没有可复用的 KV」，再选「手册的 KV 已在 GPU 上」。看处理输入这一步，哪些位置还需要新算。图中的 1024 个位置包含手册与提问提示。

<div class="lm-exercise" data-lm-module="kv-timeline" role="region" aria-labelledby="kv-timeline">
<noscript><p>没有复用时计算 1032 个输入位置。有了手册的 KV 后，只需计算 8 个问题位置。随后都要继续生成回答。</p></noscript>
</div>

<details>
<summary>进阶 · 注意力怎样使用 K 和 V</summary>
<p>每层把当前位置的表示投影为 query、key 和 value。因果注意力将当前 query 与当前位置及之前的 keys 比较，经过缩放、掩码和归一化，按所得权重聚合 values。深层表示受前文影响，因此相同的后半句话接在不同的开头后，KV 也可能不同。</p>
<p><a href="https://docs.vllm.ai/en/stable/design/prefix_caching/">vLLM 前缀缓存设计</a> · <a href="https://arxiv.org/abs/2405.16444">CacheBlend 论文</a></p>
</details>

在这个例子里，词表编号告诉我们读到了什么，KV 记录模型在特定上下文中算出的结果。接下来[把两条输入从头对齐，找出共同前缀](prefix.md)。
