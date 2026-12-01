# 一次推理里的 KV Cache

想象一个问答服务。A 和 B 都带着同一份长文档，最后各问一句。引擎先处理 A，已经为文档的每个位置生成了注意力所需的 K 和 V。轮到 B 时，可以把同一段前缀对应的 K、V 放回引擎的 KV slots，继续处理新问题。LMCache 的工作就在这段数据的保存、查找和搬运上。

## 一层注意力发生了什么

令 `h_i` 是某层接收的第 `i` 个位置的表示。该层对它分别做投影得到 `q_i`、`k_i`、`v_i`。在因果注意力中，位置 `i` 只能用到 `0..i` 的 K 和 V。可以把计算读成下面三步。

1. 用当前位置的 query 和历史 keys 计算注意力分数。
2. 对分数做缩放、掩码和归一化。
3. 用得到的权重聚合历史 values，产生当前位置的输出。

生成下一个位置时会有新的 query，之前位置的 K/V 可以直接使用。各层的输入表示来自此前各层的计算，所以更深层中某位置的 KV 会带有左侧上下文信息。出现相同的后半句、换了前半句时，把整段旧 KV 拼接过去通常会对应错误的上下文。[vLLM 前缀缓存设计](https://docs.vllm.ai/en/stable/design/prefix_caching/) · [CacheBlend 论文](https://arxiv.org/abs/2405.16444)

| 对象 | 多少份 | 在推理中的作用 |
| --- | --- | --- |
| 模型权重 | 每个模型副本或分片一份 | 定义投影与其他模型计算 |
| token IDs | 每个请求一条序列 | 确定输入内容、位置与可比较的前缀 |
| KV 张量 | 按层、KV 头、位置和分片保存 | 为后续上下文处理和生成提供注意力的历史数据 |
| 生成的 token | 按请求持续追加 | 由当前 logits 和采样规则决定，可以继续进入下一步 decode |

## Prefill 与 decode 的分工

```mermaid
flowchart LR
    T["输入 tokens"] --> P["Prefill 处理输入位置"]
    P --> K["GPU KV blocks"]
    P --> G["采样首个输出 token"]
    G --> D["Decode 计算新位置"]
    K --> D
    D -->|"追加新位置的 K/V"| K
    D --> O["生成后续 token"]
```

**Prefill** 处理输入序列，填好 KV，并为首个生成 token 提供 logits。**Decode** 逐步处理新位置，复用 GPU 上已有 K/V，同时追加新位置。上下文很长时，decode 依旧需要访问历史 KV。

把 A/B 的长度设成 1032、共同前缀设成 1024。B 若读回完整前缀，仍需 prefill 末尾 8 个位置并产生首个输出。后续 decode 会依照各步输出继续计算。如果整段 prompt 都有可用 KV，调度器仍会安排产生首个 token 所需的计算，实际可加载范围以引擎和 connector 为准。[MP 调度器代码](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1446)

### 逐步推进 prefill 与 decode { #kv-timeline }

<div class="lm-exercise" data-lm-module="kv-timeline" role="region" aria-labelledby="kv-timeline">
<noscript><p>启用 JavaScript 后可在这里运行练习。</p></noscript>
</div>

## 三次复用的范围

| 场景 | 触发时机 | 数据从哪里来 |
| --- | --- | --- |
| 一条请求继续 decode | 新 token 到来 | 该请求已经占用的 GPU KV slots |
| 同一引擎里的其他请求 | vLLM APC 匹配已缓存完整 blocks | 该引擎的 GPU 缓存 |
| 另一个进程的请求 | connector 查到对应的外部 KV 并完成回填 | LMCache 管理的存储，实验中为独立服务的 CPU L1 |

换一份采样温度通常仍可复用此前算过的相同输入前缀。换系统模板使第一个 token 变化时，前缀命中会变化。换权重或适配器时，要把缓存域和实际模型身份一起考虑。[缓存身份](cache-identity.md)

## 自测

同一段 1024-token 文档分别出现在两条 prompt 的开头和中间，普通前缀缓存能复用哪一条？从最终送到模型的 token 序列第一个位置开始比对。如果中间那一份文档之前已经出现不同的 token，那么共享范围最多到第一处差异的前面。继续看 [前缀、分块与哈希](prefix.md)。
