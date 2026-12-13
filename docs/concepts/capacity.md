# 计算 KV 大小与缓存容量

估算一组命中值多少钱，先把 token 换算成要读回的字节数。下面使用与实验一致的 Qwen3-0.6B、FP16 与单卡布局。

## 单 token 有多少字节 { #kv-size }

全注意力、各层形状一致时，可以把每个位置在所有层的 K/V 一起算。

```text
每 token 的 KV 字节 = 2 × attention 层数 × KV 头数 × head_dim × 每元素字节
```

第一项 2 是 K 和 V。Qwen3-0.6B 的 `num_hidden_layers=28`、`num_attention_heads=16`、`num_key_value_heads=8`、`head_dim=128`。GQA 中查询头和 KV 头的数量可以不同，容量使用 KV 头数。FP16 每元素 2 字节，得到 `2 × 28 × 8 × 128 × 2 = 114688` 字节，即 **112 KiB/token**。[固定模型配置](https://huggingface.co/Qwen/Qwen3-0.6B/blob/c1899de289a04d12100db370d81485cdf75e47ca/config.json) · [官方容量计算器](https://docs.lmcache.ai/getting_started/kv_cache_calculator.html)

| 范围 | token 数 | 纯 KV 载荷 |
| --- | ---: | ---: |
| vLLM block | 16 | 1.75 MiB |
| LMCache chunk | 256 | 28 MiB |
| 第 3 个完整 chunk 结束 | 768 | 84 MiB |
| 实验 B 的读回前缀 | 1024 | 112 MiB |
| 2048-token 的完整前缀 | 2048 | 224 MiB |

## 用字节预算做预测

512 MiB 的 CPU L1 按裸张量可容纳 `floor(512 / 28) = 18` 个整块。四个彼此不同的 1024-token 前缀需要 16 块、448 MiB。第五个前缀使需要保存的块数变成 20，持久保留所有前缀已经超出裸容量。提前淘汰、水位线、分配器和在途读写会进一步缩小可用空间。[L1 与淘汰配置](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/docs/source/mp/configuration.rst#L638)

按整个模型估出的字节适用于这个 TP=1 的全注意力例子。比较 tensor parallel 方案时要看各 rank 保存的实际头数、是否有复制以及每 rank 的传输。混合注意力、滑窗、MLA、低精度 KV 都应按实际存储的张量、有效窗口和元数据分别计算。

### 计算 KV 和 L1 容量 { #kv-budget }

<div class="lm-exercise" data-lm-module="kv-budget" role="region" aria-labelledby="kv-budget">
<noscript><p>启用 JavaScript 后可在这里运行练习。</p></noscript>
</div>

## 粒度变化的代价

把 256 改成 512，1024-token 的前缀仍是 112 MiB，但请求从四块变成两块。1000-token 共同前缀在 256 粒度下保住三个整块即 768 token，512 粒度下保住一个整块即 512 token。小块保留更细的前缀边界，同时引入更多键、请求和管理操作。大块可能更容易摊薄固定传输成本，尾段损失和单次分配压力随之增加。[LMCache 系统设计](https://arxiv.org/abs/2510.09665v2)

## 快算练习

想在 40 ms 内搬完 112 MiB，只按载荷计算，需要至少 `112 / 0.040 = 2800 MiB/s`，约 `2.73 GiB/s` 的有效带宽。真实预算还要留出排队、查找、序列化和 GPU 同步的时间。记下这组字节数供后面的读回对照使用。下一课看调度器怎样确定哪些位置需要搬运。[从调度器跟到 worker](../internals/connector.md)
