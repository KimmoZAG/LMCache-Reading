# 按请求阶段排查

先把问题归到某个可观测的阶段。探针报 `expected 0 writes and 4 loads, observed 0 and 0` 时，按从输入、查询、读回到指标的顺序逐层核实。单机的 [实验计数表](../labs/vllm-mp.md#expected-counters) 是这里的对照。

## 选择下一步排查 { #diagnosis }

<div class="lm-exercise" data-lm-module="diagnosis" role="region" aria-labelledby="diagnosis">
<noscript><p>启用 JavaScript 后可在这里运行练习。</p></noscript>
</div>

## 1. 环境是否就绪

```bash
python -c 'from importlib.metadata import version; print(*(f"{p}={version(p)}" for p in ("vllm", "lmcache", "torch")))'
python -c 'import torch; print(torch.cuda.is_available())'
curl --fail --silent --show-error --max-time 3 http://127.0.0.1:8080/healthcheck
ss -ltn '( sport = :5555 or sport = :8080 )'
```

第一行的版本要对应 [固定环境](../start/versions.md)。CUDA 为 `False` 时先看 WSL2 或 Linux 驱动与 wheel。模型构造阶段报显存不足时，用 `nvidia-smi` 查当前空闲量，选可用 GPU 或等待其他任务完成，再跑纯 vLLM 基线。模型配置找不到时核对当前目录与 `--model-dir`，确认目录包含有效 JSON。

健康接口正常后还要核实 LMCache 日志收到了 worker register，连接地址匹配 5555，server 与 worker 选择相同的传输模式。一台机器上若恰有另一服务占用 8080，先核实本终端启动的实验 server 与采集目标。[传输方式](../internals/transfer.md)

## 2. A 是否在 B 之前成功发布

在只供当前探针使用的实例上，核对 A 的 L1 写 counter 增量及服务端写入日志。写回可能晚于一次 `generate` 返回。日志里能看到写入完成但指标滞后时，可增加 `--wait-timeout` 给轮询留出时间。

| 观察 | 优先验证 |
| --- | --- |
| `cold` 的写入少于预期，读回出现正数 | seed 是否已在这份缓存中运行过 |
| 写入少于预期且无读取 | 首次使用的 seed、实际输入长度、注册与提交状态、L1 空间 |
| 写入计数超过预期 | 是否同时有别的 worker 发请求，是否采到同一专用实例 |
| 计数在请求途中回落 | 服务是否重启，监控端点是否切到了另一个实例 |

## 3. B 的前缀在哪里断开

1. 实验默认 A 与 B 使用相同 seed。对真实聊天请求，比较最终 token IDs，定位第一处差异。记录该点在第几个 256-token chunk。
2. 检查模型目录、权重版本、并行布局、cache salt 和 chunk 大小。服务器查得到的数据必须对应当前模型与分片。
3. 如果有 L1 容量压力，查是否先淘汰了 A 的首块。配置 L2 时同时核对该对象的 L2 写入是否成功，预取是否能获取足够的 L1 空间。
4. 如果有 GPU APC，本地块已经覆盖的范围会减少外部加载需求。按来源分开看 GPU 和外部命中。[缓存身份](../concepts/cache-identity.md) · [存储生命周期](../internals/storage.md)

## 4. Lookup 有命中，加载计数还是零

从 scheduler 传给 worker 的范围追到 `start_load_kv`。查目标 block 是否已分配、读取是否完成、是否走了失败回退。也可用请求 ID 串起服务端 lookup、retrieve 与引擎日志。限定一个 worker 后核对同一时间窗口的 counter，避免把某个请求的查询和另一个请求的加载配对。[源码阅读地图](../internals/source-map.md)

如果新进程首条 `resident prefix` 读不到，先确认 MP server 一直运行。用相同的绝对模型目录、seed 和输入长度，从新的一次 A 写完整块开始重现。实验中的负对照正是让 L1-only server 重启后再跑 A。[跨进程步骤](../labs/vllm-mp.md#restart)

## 5. 读回正确，服务仍然变慢

记录一组 `caller latency`、lookup 时间、服务端 retrieve 阶段与加载块数，计算有效搬运速率。在低负载下先确定单条请求成本，再逐级提高并发看 p95/p99。对比不同传输路径时，先保证输入长度、缓存命中和模型一致。命中更高但尾延迟更差时，可把请求按前缀长度和命中来源分桶检查。[延迟成本](../concepts/measurement.md) · [选型](decision.md)
