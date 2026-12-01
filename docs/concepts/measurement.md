# 指标与延迟成本

一份结果回答三件事。匹配到多少 token？真正回填了多少 chunk？这次读取是否比重新计算便宜？对 A/B 实验分别收集三类证据，避免仅凭某一个数字判断。

## 从事件看一次请求走到了哪里

| 观测点 | 可以确认 | 下一个需要确认的环节 |
| --- | --- | --- |
| Lookup 返回可用前缀 | 服务端有这段可读范围或已为它准备好读任务 | worker 是否拿到对应 GPU slots 并完成加载 |
| L1 写入完成 | 对象已经写进 L1，适合发依赖这份数据的下一条请求 | 需要跨 LMCache 重启时，还要查 L2 写入与恢复 |
| 外部读回结束事件 | MP server 为 worker 报告的读取块数 | 结合请求成功、worker 状态与块大小核对实际复用 |
| 请求计时结束 | 当前计时定义覆盖的延迟 | 拆分排队、传输和剩余 prefill，定位差值来源 |

固定版本的实验探针采集 `lmcache_mp_l1_write_chunks_total` 与 `lmcache_mp_num_chunks_loaded_total` 的请求前后差值。前者订阅 L1 写完成事件，后者由服务端的 `MP_RETRIEVE_END` 统计交给 worker 的块数。把这两个计数与同一条请求的成功生成一起检查，能确认实验观测到的传输行为。多个请求共用实例时，用时间窗、标签或请求日志归因。[L1 counter](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/mp_observability/subscribers/metrics/l1.py#L64) · [Engine counter](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/mp_observability/subscribers/metrics/engine.py#L52)

### 推进写入计数与读取时序 { #counter-trace }

<div class="lm-exercise" data-lm-module="counter-trace" role="region" aria-labelledby="counter-trace">
<noscript><p>启用 JavaScript 后可在这里运行练习。</p></noscript>
</div>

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

## 下一步读什么

看 [P/D 分离](../advanced/disaggregation.md)，比较设备间交接与跨请求复用的耗时边界。看 [CacheBlend](../advanced/cacheblend.md)，理解切换文档顺序后如何评估复用和生成质量。
