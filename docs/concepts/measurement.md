# 指标与延迟成本

沿 A 和 B 的主线记录三件事。A 的 STORE 在何时发布，B 的 LOOKUP 可用到哪里，B 的 RETRIEVE 完成了几块。核对路径以后再解释延迟。

## 用同一个时间窗读 STORE、LOOKUP 和 RETRIEVE { #evidence-timeline }

在实验的独立实例上，记录请求前后 `lmcache_mp_l1_write_chunks_total` 与 `lmcache_mp_num_chunks_loaded_total`。下表的总计用于演算，表示已有少量预热流量后的一个合法顺序。

| 时点 | 查写读证据 | 写入总计 | 加载总计 |
| --- | --- | ---: | ---: |
| 发 A 前 | 取两项 counter 的基线 | 100 | 12 |
| A 的 STORE 完成 | A 新发布四块，才开始 B | 104 | 12 |
| B 的 LOOKUP 有结果 | 可读端点 1024 token，等待后续分配和回填 | 104 | 12 |
| B 的 RETRIEVE 结束且生成成功 | 服务端报告四块读回，worker 的回填供生成使用 | 104 | 16 |

由此得到 A 的增量为 **写 4 / 读 0**，B 为 **写 0 / 读 4**。LOOKUP 刚完成时，写入和加载总计可以保持不变。探针测每次调用的前后差值，再用成功生成结果和日志核对是否走完整条链路。[A 与 B 的实测](../evaluation/results.md)

写入计数来自 L1 写完成事件，读取计数来自 `MP_RETRIEVE_END`。Prefetch 完成后也有自己的事件，包含可用端点与层级归因。启用 APC 时，外部命中、已有本地前缀和最终新增回填分别按自己的范围计量。[L1 指标](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/mp_observability/subscribers/metrics/l1.py#L47) · [预取结果事件](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/lookup.py#L727) · [加载指标](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/mp_observability/subscribers/metrics/engine.py#L52)

聚合指标要按实例、请求日志或标签归因。若过程中更换 LMCache 进程，从新实例采集基线再算增量。实验探针发现计数回落时停止比较，避免把两次服务的总计当成一次请求的数据。[探针计数判断](https://github.com/KimmoZAG/LMCache-Reading/blob/main/labs/probe.py)

### 推进写入计数与读取时序 { #counter-trace }

回看两次 B 的查询结果，区分写入完成、查到可读范围与读回完成。[练习 · 写入计数与读取时序](../internals/publish.md#counter-trace)

## 用同一套定义读分母

- **请求命中率**可定义为至少加载一个外部 chunk 的请求数 / 全部请求数。它把加载一块与加载八块都记为一次。
- **外部复用 token 占比**可定义为外部有效回填 token / 输入 token。单 worker 情况可用已加载的完整块近似。多 rank、多 KV 组的对象数与逻辑 token 数要分别取分母。
- **GPU APC 与 LMCache 复用**分别记来源。APC 已覆盖的 token 不需要再从外部读回，此时较低的外部读数可能意味着本地层更有效。

例子里 B 有 `1024 / 1032 ≈ 99.2%` 的输入 token 来自外部前缀。若四条请求分别加载 0、4、0、4 块，请求命中率是 50%。计算指标时要明确是否把重启样本也计入这四条。

## 先估算要搬多少数据 { #kv-size }

实验模型每个 token 对应约 112 KiB 的 KV 张量。把加载 token 数乘以单 token 字节数，四个 256-token chunk 是 112 MiB。用同一单位换算设备、主机和存储路径的有效速率。[完整计算过程](capacity.md#kv-size)

## 用关键路径估算何时值得读回

```text
T_重算 ≈ T_排队 + T_完整_prefill + T_首_token输出
T_复用 ≈ T_排队 + T_lookup + T_有效读回 + T_剩余_prefill + T_首_token输出
```

在同等排队和输出条件下，`节省的 prefill 时间 > lookup + 有效读回` 才会降低首 token 延迟。有效读回包括发生在关键路径上的存储等待、传输、格式转换和同步。当部分搬运或写回和计算重叠时，应按时间线量关键路径。并发下还要计入缓存带宽竞争、L1 分配与尾延迟。[LMCache 技术报告的数据移动与流水线](https://arxiv.org/abs/2510.09665v2)

若有效读取速度为 4 GiB/s，112 MiB 的载荷搬运估算约 27 ms。再加 5 ms 固定开销就是约 32 ms。一次能省 20 ms prefill 的命中仍可能变慢，能省 150 ms 的请求则有更多收益余量。用同一套估算对照自己的实测数据。[性能实验](../labs/benchmark.md)

## 区分在线与离线测量

在线流式请求的 **TTFT** 从客户端发起请求计到首个生成 token，通常会覆盖网络、队列和引擎阶段。**ITL** 记录相邻输出 token 的间隔，常用 **TPOT** 汇总单 token 生成耗时。**端到端延迟**覆盖整个请求。看吞吐时要同时关注请求/s、token/s 和满足延迟目标的有效吞吐。[vLLM Serving Benchmark 参数与指标](https://docs.vllm.ai/en/stable/cli/bench/serve/)

本仓库探针在同一进程中计 `LLM.generate()` 的一次单 token 调用。它能做受控的路径对照。线上 TTFT 需要从真实客户端的流式请求单独采集。查看 [实测记录](../evaluation/results.md) 的调用计时与 [故障定位](../evaluation/troubleshooting.md)。

## 带着计数去跑真实实验

先写下 A 和 B 的两列增量，再检查实际生成是否成功。下一课依次用纯 vLLM、接入 MP 和两个重启对照验证这些结果。[实验 3](../labs/vllm-mp.md)
