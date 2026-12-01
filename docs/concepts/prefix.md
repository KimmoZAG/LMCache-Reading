# 前缀、分块与缓存键

设 A 和 B 共享开头的 1024 个 token，末尾各有 8 个不同的 token。用这个输入理解 prefill、共同前缀和缓存键，再用脚本检查边界。源码链接固定到实验使用的 LMCache `v0.5.7.post1`。[前缀实验](../labs/prefix-cache.md)

## 1. Prefill 生成 KV，decode 继续使用它

模型处理 A 的输入时，为各层注意力算出每个位置的 K 和 V。生成下一个 token 时，新位置的 query 仍要观测之前位置的 K 和 V。B 复用旧 KV，节省的是共同前缀的重复 prefill。新位置的计算和后续 decode 仍会执行。[vLLM Prefix Caching](https://docs.vllm.ai/en/stable/design/prefix_caching/)

## 2. 复用从 token ID 的共同前缀开始

聊天模板、特殊 token 和 tokenizer 都决定最终输入。检查复用时，先比较送入引擎的 token ID。因果注意力使某个位置的表示依赖它左侧的内容，所以改变开头的 token 会改变后面 KV 所对应的上下文。实验直接传入 token ID，精确控制 A 和 B 的不同位置。[vLLM 的块键设计](https://docs.vllm.ai/en/stable/design/prefix_caching/#automatic-prefix-caching)

## 3. 引擎页和 LMCache chunk 有各自的粒度

本实验中 vLLM 的 block 是 16 个 token，LMCache 的 chunk 是 256 个 token。一个 LMCache chunk 覆盖 16 个 vLLM block。用默认整块模式，A 与 B 的共同前缀覆盖四个 chunk，尾部的 8 个 token 留给 B 计算。试把共同前缀改成 1000 个 token，预测加载数会变为三块。[LMCache 分块与 connector 配置](https://docs.lmcache.ai/mp/configuration.html)

## 4. 链式哈希把之前的块纳入当前块的身份

`TokenHasher` 将前一个块的哈希与本块的 token 合起来生成块键。首块的输入改变后，即使后续某块的 token 序列相同，新的哈希链也会为它生成不同的键。纯 Python 实验用 SHA-256 演示这个递推，上游此版本的默认算法为 BLAKE3。[TokenHasher](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/token_hasher.py#L242)

## 5. 存储键把模型、分片和隔离域纳入匹配

`ObjectKeyIdentity` 包含块哈希、模型名、KV rank、对象组 ID 和 `cache_salt`。同样的 token 在不同模型或不同 salt 下会落到不同的键。`request_id` 用于跟踪本次会话。跨进程复用需要让模型标识、实际权重与 KV 布局对应到同一份数据。[存储键](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/api.py#L159) · [请求协议键](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/custom_types.py#L33)
