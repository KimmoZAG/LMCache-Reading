# 前缀、分块与链式哈希

同一篇文档出现在两个请求里，能省多少 prefill？比较最终的 token ID，从开头数到第一处差异，再按缓存的 chunk 大小取整。A 和 B 的尾巴各有 8 个不同 token，前面共享 1024 个 token。

## 从字符串到可比较的序列

服务会先渲染聊天模板，再进行 token 化。BOS、角色标记、换行、工具定义、系统消息和截断策略都会改变输入。文本拼接处也可能重新分词。调试命中时，记录模板和 tokenizer revision，比较引擎实际收到的整条 token 序列。用原始 token ID 运行实验，可以固定差异恰好出现在第一个或最后几个位置。[vLLM 前缀缓存的输入条件](https://docs.vllm.ai/en/stable/design/prefix_caching/)

```text
A: [t0, ..., t1023] [80, 80, 80, 80, 80, 80, 80, 80]
B: [t0, ..., t1023] [81, 81, 81, 81, 81, 81, 81, 81]
C: [u0, ..., t1023] [81, 81, 81, 81, 81, 81, 81, 81]
```

两份输入的前缀长度是从索引 0 开始连续相等的位置数。A 与 B 的共同前缀为 1024，B 与 C 为 0。[无需 GPU 的核对方法](../labs/prefix-cache.md)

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

### 试算 chunk 边界 { #chunk-align }

<div class="lm-exercise" data-lm-module="chunk-align" role="region" aria-labelledby="chunk-align">
<noscript><p>启用 JavaScript 后可在这里运行练习。</p></noscript>
</div>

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

例如有四个块键，L1 里只剩第 2、3、4 块。APC 关闭且无 L2 副本时，第 1 块缺失使连续可用前缀长度为零。如果 L2 恰好能把第 1 块预取到 L1，余下三块又已驻留，就能恢复 1024-token 的连续范围。带着这两个预测读 [L1/L2 存储](../internals/storage.md)，然后运行 [首块淘汰实验](../labs/cache-lifecycle.md)。
