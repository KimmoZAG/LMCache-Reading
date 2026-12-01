# 实验 4 · 测量边界和性能

先验证“读到多少”，再比较“值不值得读”。本实验复用 [实验 3 的环境](vllm-mp.md)，保持 vLLM 和 LMCache 的配置固定。每个新场景换一个 seed，基线和对应实验组共用该 seed。

## 1. 跨过 chunk 边界 { #boundary }

预测不同前缀长度时 B 的读取。探针接受 `256..2048`，此处选择 1000、1024、2048 三个值。chunk 保持 256 token。

| 共同前缀长度 | B 预期加载 | 约多少字节 | 这个用例检验什么 |
| ---: | ---: | ---: | --- |
| 1000 | 3 | 84 MiB | 232 个共享 token 位于未对齐的尾块 |
| 1024 | 4 | 112 MiB | 正好到第 4 块末尾 |
| 2048 | 8 | 224 MiB | 长前缀的搬运量和 L1 占用增大 |

```bash
python labs/probe.py --seed 41000 --prefix-tokens 1000 --lmcache --wait-timeout 60
python labs/probe.py --seed 41024 --prefix-tokens 1024 --lmcache --wait-timeout 60
```

记录每个场景的 `L1 writes` 和 `worker loads`。以 1000 为例，prompt 共 1008 token，A 写 3 个完整块，B 读 3 块。

测试 2048 时，从新的实验专用 LMCache 开始，将 server 命令的 `--l1-size-gb` 设为 `1.0`，给 warmup、A 和 C 的不同前缀留出空间。三组各占 224 MiB，合计裸载荷约 672 MiB。跑完边界对照后，可以再用 0.5 GiB 的实例重复一次，观察容量压力如何影响计数。[实验服务命令](vllm-mp.md) · [容量计算](../concepts/capacity.md)

```bash
python labs/probe.py --seed 42048 --prefix-tokens 2048 --lmcache --wait-timeout 60
```

## 2. 同一输入跑三轮基线

准备一个按实验 3 配置刚启动的 0.5 GiB LMCache，用不同种子生成新前缀。同一轮对照使用同一 seed，交替运行基线与 MP 的先后，减小系统状态随时间单向变化带来的偏差。探针完成每次 warmup 后开始计时。在 Bash 的仓库根目录执行。[实验服务命令](vllm-mp.md)

```bash
mkdir -p .cache/timings
set -o pipefail
for seed in 42 43 44; do
  if (( seed % 2 == 0 )); then
    modes=(baseline mp)
  else
    modes=(mp baseline)
  fi
  for mode in "${modes[@]}"; do
    extra=()
    if [[ "$mode" == mp ]]; then
      extra+=(--lmcache)
    fi
    python labs/probe.py --seed "$seed" --wait-timeout 60 "${extra[@]}" 2>&1 \
      | tee ".cache/timings/$mode-$seed.log" || break 2
  done
done
```

取六份日志各自的 `shared prefix` 行。基线计数用 `-` 表示，MP 每轮应为写 0 / 加载 4。三轮小样本报告原始值、范围与中位数。评估 p95/p99 时需要更大的样本与负载控制。[实测对照](../evaluation/results.md#timings)

```bash
python - <<'PY'
from pathlib import Path
from statistics import median

for mode in ("baseline", "mp"):
    timings = []
    for seed in (42, 43, 44):
        log = Path(f".cache/timings/{mode}-{seed}.log")
        rows = [line.split() for line in log.read_text(encoding="utf-8").splitlines()
                if line.startswith("shared prefix")]
        if len(rows) != 1:
            raise ValueError(f"Expected one shared prefix result in {log}")
        _, _, elapsed, written, loaded = rows[0]
        if mode == "mp" and (written, loaded) != ("0", "4"):
            raise ValueError(f"Unexpected chunk counts in {log}")
        timings.append(float(elapsed))
    print(f"{mode}: samples={timings}, median={median(timings):.1f} ms")
PY
```

## 3. 算一遍差值

对每个 seed 计算 `T_MP(B) - T_baseline(B)`，正值表示这一路径的 B 请求花了更多时间。同时比较 A 冷请求，估计接入 LMCache 后的查询与提交流程成本。对照服务端的 `Retrieved 1024 tokens in ... seconds`，判断读回阶段能解释多少差值。若需要压缩、共享内存或不同 storage backend 的结论，修改一个变量并做等量的复测。[成本模型](../concepts/measurement.md)

## 4. 扩展到真实服务

用真实权重、实际 tokenizer 与 OpenAI 兼容的流式服务。以相同前缀搭配不同问题来构造一组，再用首段不同、总长度相近的请求构造第二组，并保留一组混合的真实流量。保留相同负载下的 vLLM APC 基线，再比较 APC + LMCache。按相同请求率和并发逐级施压，记录每组输入和输出长度、TTFT、ITL、请求完成率、有效吞吐、L1/L2 命中来源和设备资源。

每一次测试注明冷/热状态、机器配置、版本和持续时间。对线上使用的 p95/p99，在同一服务目标和相同样本量下比较。把日志聚合结果按命中来源或前缀长度分桶，可以看见长前缀收益是否被短前缀的序列化与排队拖累。[vLLM Benchmark 指南](https://docs.vllm.ai/en/stable/cli/bench/serve/) · [综合项目模板](../advanced/capstone.md)
