# 实测记录

**观察到的行为**是 A 写入 4 块，B 命中并加载 4 块，改首 token 后加载 0 块。只换 vLLM 进程时，新进程的第一条请求仍从 LMCache 读回 4 块。确认复用之后，要单独问这条路径的延迟是否比重算更短。

## 测量条件

| 项目 | 设置 |
| --- | --- |
| 日期与机器 | 2026-12-01，WSL2 Ubuntu 22.04，NVIDIA GeForce RTX 4060 8 GiB，驱动 617.14 |
| 依赖 | Python 3.12，LMCache 0.5.7.post1，vLLM 0.33.0，PyTorch 2.14.0 |
| 模型 | Qwen3-0.6B 固定配置，dummy 权重，FP16，TP=1，APC 关闭 |
| 路径 | CPU L1 512 MiB，256-token chunk，ZMQ `engine_driven` inline，独立 LMCache |
| 过程 | 每次先用独立前缀预热，依次发冷请求、共享前缀、改首 token |
| 计时 | `LLM.generate()` 到 1 个生成 token 返回，单位 ms，计时结束后轮询指标 |

输入通过随机种子重现，探针固定 token ID、尾巴长度和 sampling 参数。用同一 seed 配对基线与 MP。读取完成计数和 L1 写计数取各请求前后差值。已跑过的 MP 样本都由探针核对具体增量。[实验配置与命令](../labs/vllm-mp.md) · [成对测量](../labs/benchmark.md)

## 命中与进程边界

| 观测 | 共有前缀 token | L1 写 | 加载 | 解释 |
| --- | ---: | ---: | ---: | --- |
| A，第一次用 seed 42 | 0 | 4 | 0 | 新的四块写到独立 server |
| B，只改尾巴 | 1024 | 0 | 4 | 留驻的完整前缀读回 GPU |
| C，改第一个 token | 0 | 4 | 0 | 前缀键都改变 |
| 新 vLLM 进程的首条请求，MP 保持运行 | 1024 | 0 | 4 | 新进程用原模型路径和 token 读回 |
| L1-only LMCache 也重启，重新发 A | 1024 与原 A 相同 | 4 | 0 | 输入相同但缓存为空，重新写入 |

只换 vLLM 时，复用进程报告 `resident prefix 1780.1 0 4`。服务端为新 worker 记录独立注册事件，随后报告 `Retrieved 1024 tokens in 1.317 seconds`。换成新 LMCache 进程后，同 seed 的 A 报告 `cold 88.4 4 0`，随后 B 报告 `shared prefix 1574.1 0 4`。两组证据表明 CPU L1 是跨引擎进程的复用来源，它的存活期取决于独立 LMCache 服务。[复现重启步骤](../labs/vllm-mp.md#restart)

## 未对齐前缀的实测 { #boundary }

把 seed 改为 45，把共同前缀缩到 1000 token，尾巴仍为 8 token。A 和 C 各写入 3 块，B 只加载 **3 块 / 768 token**，服务端报告 `Retrieved 768 tokens in 1.188 seconds`。

| 请求 | 输入 token | 复用 token | 剩余输入位置 | L1 写 / 加载 | 耗时（ms） |
| --- | ---: | ---: | ---: | ---: | ---: |
| A · 冷 | 1008 | 0 | 1008 | 3 / 0 | 71.8 |
| B · 共享前缀 | 1008 | 768 | 240 | 0 / 3 | 1305.6 |
| C · 改首 token | 1008 | 0 | 1008 | 3 / 0 | 66.6 |

B 的 240 个待处理位置里有 232 个仍在共同前缀内，另 8 个属于尾巴。这个对照把“相同了多少 token”和“实际回填了多少 token”分开观察。[实验 4 的分块对照](../labs/benchmark.md#boundary)

## 基线与 MP 延迟 { #timings }

下表均为 1024-token 前缀、1032-token 输入，记录两组同一 input 的请求耗时，数值单位 ms。

| Seed | 基线 A | 基线 B | 基线 C | MP A | MP B | MP C | MP B 写 / 读 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 42 | 57.5 | 57.4 | 50.1 | 79.4 | 1633.5 | 64.5 | 0 / 4 |
| 43 | 55.3 | 55.4 | 57.6 | 67.0 | 1377.6 | 66.3 | 0 / 4 |
| 44 | 54.2 | 59.9 | 52.7 | 62.3 | 1698.7 | 61.8 | 0 / 4 |

B 的中位数为 **57.4 ms**（纯 vLLM）和 **1633.5 ms**（LMCache inline）。三轮的 B 都加载了四块，说明这里的延迟差发生在复用成功的条件下。采样只覆盖单机、串行请求和一套传输模式。

旧版实验同一输入的单轮记录为基线 A/B/C **68.0 / 65.3 / 58.3 ms**，MP A/B/C **99.3 / 1398.3 / 66.0 ms**。两次实验都观察到 B 加载四块，具体耗时随运行变化。[旧版原始记录](https://github.com/KimmoZAG/LMCache-Reading/blob/56c462030c2c3a68a4e49aea90756315f83e9cc3/docs/labs/vllm-mp.md#timings)

### 回放三轮实测 { #benchmark-replay }

<div class="lm-exercise" data-lm-module="benchmark-replay" role="region" aria-labelledby="benchmark-replay">
<noscript><p>启用 JavaScript 后可在这里运行练习。</p></noscript>
</div>

## 从数字得到判断

B 加载约 112 MiB。seed 42 的 B 调用耗时 1633.5 ms，服务端记录的 retrieve 时段为 1473 ms。用裸载荷除以这个时段，折算约 **76 MiB/s**。该计时从服务端 prepare 之后开始，到 `commit_retrieve` 时结束，可与完整请求计时对照。定位单次拷贝带宽时要给拷贝单独计时。[KV 字节推导](../concepts/capacity.md#kv-size) · [Retrieve 计时点](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/engine_driven_transfer.py#L691)

本实验的优势是输入、计数与进程时序可重现。线上评估应换成真实模型权重与流式并发请求，设置有代表性的共享前缀长度，比较 APC 基线、不同传输模式和缓存层级。L2 的行为在 [CPU 教学模型](../labs/cache-lifecycle.md) 里有演示，真实介质与跨服务恢复要按适配器验证。[性能实验](../labs/benchmark.md) · [综合项目](../advanced/capstone.md)
