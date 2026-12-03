# LOOKUP · 定位连续可读前缀

A 的取消预约请求查空后计算输入。B 问签到超时，LOOKUP 可找到 A 留下的四个手册前缀块。LOOKUP 的交付物是**前缀可用到哪个位置**，以及供后续读取使用的预取结果和读预留。GPU 目标 block 由 scheduler 拿到结果后分配。

## 1. 调度器提交查询

`get_num_new_matched_tokens` 调用 adapter，把 token 字节、模型与布局身份、`cache_salt`、`request_id` 和对齐范围交给 LMCache。`request_id` 用来把提交、轮询和清理关联起来。服务端用完整的前缀依赖生成 chunk 哈希，再组合为存储层对象键。实验关闭 APC，A、B 的查询范围都从 0 开始，覆盖前 1024 个输入位置。[Connector 调用](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1286) · [Adapter 对齐和提交](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/vllm_multi_process_adapter.py#L884) · [存储键](../concepts/cache-identity.md)

## 2. 预取并保留连续块

`LookupModule.lookup` 建立预取任务。存储侧先检查 L1，必要时让 L2 准备缺失的块，再把可读结果交给请求会话。对这个全注意力、APC 关闭的例子，从 `K0` 开始数到第一个缺口，得到连续前缀长度。请求尚在读取的对象有对应的读预留，供后面的 RETRIEVE 使用。[LOOKUP handler](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/lookup.py#L192) · [预取提交](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/distributed/storage_manager.py#L535)

| 查询时已可读的对象 | 连续块 | 调度结果 |
| --- | ---: | --- |
| A 首次查询，四块均缺失 | 0 | A 计算全部 1032 个位置 |
| B 查询，`K0 K1 K2 K3` 已发布 | 4 | 可为 1024 个位置安排回填 |
| B 查询，只有 `K0 K1 K3` | 2 | `K2` 是首个缺口，保留前 512 个位置 |
| B 查询，L1 只有 `K1 K2 K3`，L2 已成功补回 `K0` | 4 | 预取后的四块连续，恢复完整前缀 |

## 3. 区分提交确认与查询完成

服务端接收 LOOKUP 后登记工作。客户端用同一请求 ID 取得 `QUERY_PREFETCH_STATUS`。返回结果时，服务端把命中范围和读预留信息移交给会话，供读取或取消清理。固定版本的轮询行为如下。[状态处理](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/lookup.py#L389) · [结果移交](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/lookup.py#L683)

| 观测 | scheduler 如何使用 |
| --- | --- |
| 返回 `None` | 这次查询尚未取得完成结果，后续继续检查 |
| 完成并报告 0 块（APC 关闭） | 当前没有可供加载的外部前缀，安排计算 |
| 完成并报告 4 块（APC 关闭） | 匹配范围到 1024 token，分配 GPU 目标和加载任务 |

APC 开启时，当前 tag 会跳过对齐后的本地覆盖区，服务端状态的端点按整段前缀计。adapter 将 chunk 端点换算为 token，connector 再扣引擎已经计算的部分。看到 0 时还要结合状态判断，adapter 在无任务或服务不健康时也会按零外部命中返回。[Adapter 轮询](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/vllm_multi_process_adapter.py#L968) · [调度端减去已计算 token](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L1446)

## 检验理解

保持 B 的前缀不变，把提交时点移到 A 的四块发布之前。此时可用前缀仍为零。A 算完的张量何时进入可读范围，取决于 [STORE 的写入完成点](store.md#store-ready)。
