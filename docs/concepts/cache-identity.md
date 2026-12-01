# 缓存键与模型身份

同样是 1024 个 token，换一个请求 ID 通常还能命中，换模型权重却必须当成另一份 KV。要解释这种差异，先识别协议对象，再识别存储对象。

## 协议键怎样变成存储键

`IPCCacheServerKey` 随 MP 请求传输，携带打包的 token 字节、token 范围、模型名、worker 等信息。服务端按 chunk 计算链式哈希，并根据 rank 和对象组拆成可存储的 `ObjectKey`。下表的身份字段来自 `ObjectKeyIdentity`。[MP 协议键](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/custom_types.py#L33) · [对象身份](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/api.py#L159)

| 字段 | 它标记什么 | 变化时怎么判断 |
| --- | --- | --- |
| `chunk_hash` | 该 chunk 与前面完整 chunk 的 token 内容 | 第一块变化会影响后续哈希链 |
| `model_name` | engine 提供的模型标识 | 模型名变化后进入另一组存储键 |
| `kv_rank` | 对应的 KV worker 分片身份 | 读取要对应正确分片 |
| `object_group_id` | 这份对象属于哪个 KV 组 | 混合模型可用不同对象组描述不同的 KV 类型 |
| `cache_salt` | 缓存共享域 | 内容相同、salt 不同得到不同的存储键 |
| `request_id` | 一次请求的会话和日志关联 | 新 ID 可继续查询旧请求留下的对象 |

`request_id` 位于协议键，`ObjectKeyIdentity` 的相等性取前五个字段。存储层另可携带 L2 adapter 使用的请求元数据。沿 `ipc_key_to_object_keys` 跟一次转换，区分“这是谁的一次查询”和“这是哪份数据”。[键转换实现](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/api.py)

## 比较三对请求

| 改动 | 预测 | 原因 |
| --- | --- | --- |
| A 的 token、模型和 salt 都相同，只换请求 ID | 在对象可用时命中 | 两次请求关联到同一个存储身份 |
| A 的末尾 8 个 token 改变 | 前四块仍可命中 | 最末尾的差异位于四个已存 chunk 之后 |
| 只改 salt 或模型名 | 相同内容哈希也指向不同的对象键 | 存储身份的其他字段参与比较 |

生产部署里，还要把 checkpoint revision、LoRA 适配器、KV dtype、分组、并行布局一起考虑。这个版本的键包含的是引擎报告的模型名等字段。滚动更换同名模型权重时，用可区分模型版本的标识或隔离缓存域来约束数据复用。多租户场景由可信请求入口分配缓存域，并结合服务认证与访问控制。[vLLM 缓存键与隔离](https://docs.vllm.ai/en/stable/design/prefix_caching/#cache-isolation-for-security) · [LMCache HTTP API](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/docs/source/mp/http_api.rst)

### 变更对象键字段 { #key-identity }

<div class="lm-exercise" data-lm-module="key-identity" role="region" aria-labelledby="key-identity">
<noscript><p>启用 JavaScript 后可在这里运行练习。</p></noscript>
</div>

## 命中前的检查顺序

1. 确认走同一套 token 化路径，比较完整前缀的 token ID。
2. 比对模型和 KV 布局，记录 chunk 大小、cache salt、并行 rank 与版本。
3. 选择一个请求 ID 关联日志，核对从 lookup 到回填完成的时间点。
4. 保持 token 与模型相同，换进程或换 salt 单独做一次对照。

在 [CPU 生命周期实验](../labs/cache-lifecycle.md) 里，模型或 salt 变化会使读回变为零。真实 MP 的完整路径见 [调度与 worker](../internals/connector.md)。
