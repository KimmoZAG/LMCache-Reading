# 按请求阶段排查

遇到 `expected 0 writes and 4 loads, observed 0 and 0`，沿着 **A 的 STORE → B 的 LOOKUP → B 的 RETRIEVE** 查第一处异常。每次只修一个阶段，用相同条件确认它通过后再前进。课程实验的写入和加载预期以判定表为准。[A、B、C 的判定表](../labs/vllm-mp.md#expected-counters)

## 1. 确认环境与数据通道就绪

```bash
python -c 'from importlib.metadata import version; print(*(f"{p}={version(p)}" for p in ("vllm", "lmcache", "torch")))'
python -c 'import torch; print(torch.cuda.is_available())'
curl --fail --silent --show-error --max-time 3 http://127.0.0.1:8080/healthcheck
ss -ltn '( sport = :5555 or sport = :8080 )'
```

按固定版本检查 CUDA 和模型配置。显存不足时先确认可用 GPU 与本机并发，纯 vLLM 基线能运行后再为它接入 LMCache。HTTP 就绪后，结合 LMCache 的 worker 注册日志确认 5555 的连接与传输模式。8080 应采集同一个实验实例。[固定版本](../start/versions.md) · [传输方式](../internals/transfer.md)

## 2. A 的 STORE 是否发布了四块

- **写入是 0 且已有读取。** 先排查 seed 被同一实例用过。换新前缀或启动新的实验专用实例，重做冷对照。
- **新前缀写入少于 4。** 检查完整 chunk 数、L1 空间、worker 提交与服务端错误。日志显示最终写成而计数出现较晚时，再增加 `--wait-timeout`。
- **总计回落或超过预期。** 核对服务进程和端点，隔离其他调用方。服务重启后，重新采集计数基线。

确认 A 的新写入为 4 后，记录时间点和模型目录。接着检查同一份数据为何能或不能被 B 读到。[STORE 完成点](../internals/store.md#store-ready)

## 3. B 的 LOOKUP 是否完成且有 1024-token 前缀

1. 先区分在等待结果与已经返回零。等待时跟踪同一请求的预取状态。查询完成为零时继续核对输入和存储。
2. 对 A、B 比较实际 token ID、模型标识、rank 或组、salt 和 chunk 大小。模板改动用渲染后的 token 来定位第一处差异。
3. 查完身份再查存储。首块是否仍驻留，若在 L2 是否成功补回 L1，分别决定连续前缀能到哪里。若 GPU APC 开启，同时核对本地覆盖与外部新增范围。

LOOKUP 有可用范围时，把端点和请求 ID 交给下一步。若只命中两块，用首个缺口解释 512-token 的边界。[LOOKUP 状态](../internals/lookup.md) · [按块检查缓存身份](../concepts/cache-identity.md)

## 4. B 的 RETRIEVE 是否填入 GPU

同一个请求的调度结果、目标 block、worker 完成结果和服务端读取结束事件应在一条时间线上。端点为 1024、APC 关闭而加载增量仍为 0 时，沿 `update_state_after_alloc → start_load_kv → prepare_retrieve → scatter → get_finished` 查。检查有没有分配目标、读取是否返回成功、失败的设备写入如何上报或回退。[RETRIEVE 的完成检查](../internals/retrieve.md) · [固定版本源码地图](../internals/source-map.md)

只换引擎后的 `resident prefix` 仍应使用原模型目录与 seed，且 LMCache 一直运行。先证明同一个服务中 A 写 4、B 读 4，再重复该进程边界对照。[重启步骤](../labs/vllm-mp.md#restart)

## 5. 读回正确后再量延迟

B 的读计数是 4、也顺利生成时，才进入成本对照。用同输入的纯 vLLM 重算耗时作基线，把一条 112 MiB inline 读回的阶段测量对到整次请求的计时。高并发结果再按前缀长度和命中来源比较 p95/p99。[延迟成本](../concepts/measurement.md) · [判断是否值得接入](decision.md)

### 选择下一步排查 { #diagnosis }

<div class="lm-exercise" data-lm-module="diagnosis" role="region" aria-labelledby="diagnosis">
<noscript><p>启用 JavaScript 后可在这里运行练习。</p></noscript>
</div>
