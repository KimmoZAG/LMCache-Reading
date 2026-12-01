# CacheBlend 与重复的非前缀片段

RAG 请求常把多个检索结果拼进 prompt。相同文档可能在不同请求里出现，排序和前置上下文会变化。CacheBlend 解决的是怎样用这些重复片段已有的 KV，同时重算一部分受上下文变化影响的位置。[CacheBlend 论文](https://arxiv.org/abs/2405.16444)

## 构造一个普通前缀缓存难命中的案例

```text
请求 A = 系统前缀 S + 文档 D1 + 文档 D2 + 问题 Q1
请求 B = 系统前缀 S + 文档 D2 + 文档 D1 + 问题 Q2
```

两条请求里 D1、D2 都出现。对普通前缀缓存，从 S 结束后比较，首个不同 token 会结束共享前缀。把 D1 原有 KV 直接放到新位置，则要考虑位置编码和左侧文本带来的跨片段注意力。序列相同可以成为片段候选，合成后的 KV 还要处理上下文变化。[前缀键](../concepts/prefix.md) · [论文的跨片段注意力问题](https://arxiv.org/abs/2405.16444v3)

## 拆开要验证的两项工作

1. **定位复用片段。** 从重复文本或预计算片段找到候选 KV，记录在新 prompt 中的位置。片段本身的 token 稳定性、模型身份和位置映射仍需要核对。
2. **修正上下文差异。** 依实现对位置相关状态做处理，并选择部分 token 重算，让片段能融合新左侧上下文。复用量、额外重算与结果质量一起决定效果。论文的评估把全量 prefill 和简单片段复用都纳入比较。[论文](https://arxiv.org/abs/2405.16444v3) · [固定版本 CacheBlend 指南](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/docs/source/kv_cache_optimizations/cacheblend.rst)

上游 MP 的实现可从 blend 模块读匹配、取回、重排与位置处理。读版本配置时核对 `--engine-type blend`、设备、connector 和传输模式要求。[BlendModule](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/blend/module.py) · [位置处理代码](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/blend/rope.py)

### 重新排列检索文档 { #rag-reorder }

<div class="lm-exercise" data-lm-module="rag-reorder" role="region" aria-labelledby="rag-reorder">
<noscript><p>启用 JavaScript 后可在这里运行练习。</p></noscript>
</div>

## 设计一组有说服力的测试

| 分组 | 文档与顺序 | 观测重点 |
| --- | --- | --- |
| 原顺序 | 复用相同文档且排列相同 | 普通 APC / LMCache 前缀复用的可达范围 |
| 重排序 | 文档集合相同、顺序变化 | Blend 增加了多少可用 KV，哪些 token 被重算 |
| 随机片段 | 文档集合不同 | 匹配成本、命中为零时的额外延迟 |
| 高精度基线 | 同一组真实请求，完整 prefill | 任务准确率、引用质量和不同长度下的 TTFT |

用真实权重和有答案的评估集。问题里安排需要同时读 D1 和 D2 的交叉证据，并加入不能只凭一篇文档回答的测试。报告答对率、引用匹配、复用 token、重算 token、首 token 延迟和预处理成本。工作负载样本数和版本一同记录。[综合项目](capstone.md)
