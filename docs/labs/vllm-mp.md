# 实验 3 · 用真实 vLLM 验证跨进程命中

**目标**是用相同的分块参数验证 A 的 STORE、B 的 LOOKUP 与实际 RETRIEVE。探针用 seed 构造与自习室问答案例等长的 token ID，使用真实 CUDA 推理与随机权重。常规 B 请求有 1024 个共享前缀 token 和 8 个问题位置。三项通过后，用首 token 变化和两个重启对照定位命中的前提。[课程案例](../concepts/prefix.md#chunk-align) · [探针源码](https://github.com/KimmoZAG/LMCache-Reading/blob/main/labs/probe.py)

## 1. 准备运行环境

使用 Linux x86-64 或 WSL2 Bash、Python 3.12、可运行 CUDA 13.0 的 NVIDIA 驱动和 `uv`。仓库实测卡为 RTX 4060 8 GiB。安装依赖可能下载数 GB，运行前预留相应磁盘空间及 GPU 显存。没有 GPU 时可以先完成 [实验 1](prefix-cache.md) 和 [实验 2](cache-lifecycle.md)。[版本表](../start/versions.md) · [uv 安装](https://docs.astral.sh/uv/getting-started/installation/)

```bash
nvidia-smi
uv venv --python 3.12
source .venv/bin/activate
uv pip install 'lmcache==0.5.7.post1' 'vllm==0.33.0'

mkdir -p .cache/qwen3-0.6b
curl --fail --location --retry 2 \
  https://huggingface.co/Qwen/Qwen3-0.6B/resolve/c1899de289a04d12100db370d81485cdf75e47ca/config.json \
  --output .cache/qwen3-0.6b/config.json
python -m json.tool .cache/qwen3-0.6b/config.json
python -c 'import torch; print(torch.__version__, torch.cuda.is_available())'
```

若 WSL 里 `nvidia-smi` 命令没加入 PATH，可运行 `/usr/lib/wsl/lib/nvidia-smi`。CUDA 检查应输出 `True`。模型只需固定版本的 `config.json`，探针用 dummy 权重与已构造的 token，实际张量大小由模型结构和 FP16 决定。[模型配置](https://huggingface.co/Qwen/Qwen3-0.6B/blob/c1899de289a04d12100db370d81485cdf75e47ca/config.json)

## 2. 建立纯 vLLM 基线

在vLLM 终端 的仓库根目录、已激活的环境中执行。该组会运行 warmup、cold、shared prefix、changed first token。两组的 APC 都关闭，GPU KV cache 均固定 512 MiB。每条测量请求只生成一个 token。

```bash
python labs/probe.py --seed 42
```

结果的 `L1 writes` 与 `worker loads` 列在基线中用 `-` 表示，延迟单位为毫秒。启动时可能出现 `Chat template warmup failed`。探针会直接用原始 token ID 完成自己的预热，以退出码和最后的三行表格判断是否运行完成。

## 3. 启动独立 LMCache

在LMCache 终端 同一目录启动实验专用的 LMCache 服务，保持前台运行以查看日志。配置使用 CPU L1，容量 0.5 GiB，256-token chunk，LRU，以及 `engine_driven` 的 inline 路径。

```bash
source .venv/bin/activate
LMCACHE_TRACK_USAGE=false lmcache server \
  --host 127.0.0.1 --port 5555 --http-host 127.0.0.1 --http-port 8080 \
  --chunk-size 256 --l1-size-gb 0.5 --no-l1-use-lazy --eviction-policy LRU \
  --supported-transfer-mode engine_driven
```

5555 是探针连接的 ZMQ 端口，8080 提供健康状态和 Prometheus 指标。两个地址都绑定回环。探针固定这些端口和 chunk 大小，运行时用这组配置。回到vLLM 终端，确认就绪再执行接入组。

```bash
curl --fail --silent --show-error http://127.0.0.1:8080/healthcheck
python labs/probe.py --seed 42 --lmcache --wait-timeout 60
```

### 把 A、B、C 的输出对应到查写读 { #expected-counters }

| 探针行 | 按主流程核对 | 新增 L1 写入 | 新增加载 |
| --- | --- | ---: | ---: |
| A · `cold` | LOOKUP 空，prefill 后 STORE 发布四个完整块 | 4 | 0 |
| B · `shared prefix` | LOOKUP 找到 A 的 1024-token 前缀，RETRIEVE 回填四块，再处理 8 个尾部位置 | 0 | 4 |
| C · `changed first token` | 首 token 改变，LOOKUP 空，重新计算并写入新的四块 | 4 | 0 |

在新启动的实验实例上按 A、B、C 顺序读表。探针在 A 的写计数增加 4 后才发送 B。B 的读计数增加 4 且生成成功时，将 vLLM 终端的 `shared prefix` 与 LMCache 终端的 `Retrieved 1024 tokens` 对齐。由此依次验证 STORE 生效、同键范围可读和 RETRIEVE 完成。[指标判读示例](../concepts/measurement.md#evidence-timeline)

```bash
curl --fail --silent --show-error http://127.0.0.1:8080/metrics \
  | grep -E '^lmcache_mp_(l1_write_chunks|num_chunks_loaded)_total'
```

## 4. 分别验证两种重启 { #restart }

**D · 只更换 vLLM 进程。** 等步骤 3 的 Python 退出，LMCache 终端 的 LMCache 继续运行。保持模型路径、seed、前缀长度与 chunk 配置一致，在vLLM 终端 执行下方命令。

```bash
python labs/probe.py --seed 42 --lmcache --expect-resident --wait-timeout 60
```

这个模式启动新的 vLLM 进程，只发一条新的尾部请求，预期 `resident prefix` 为 **写 0 / 读 4**。LMCache 日志可见对应的 `Retrieved 1024 tokens`。当前引擎没有 warmup A，初始 GPU 缓存里没有这段前缀，读回来自仍在运行的 CPU L1。

**E · 再重启实验专用的 LMCache。** 等vLLM 终端 的探针退出，在LMCache 终端 按 Ctrl+C 停止自己的实验进程，重新执行步骤 3 的 server 命令。确认健康后在vLLM 终端 执行下方命令。

```bash
curl --fail --silent --show-error http://127.0.0.1:8080/healthcheck
python labs/probe.py --seed 42 --lmcache --wait-timeout 60
```

这次 `cold` 应重新 **写 4 / 读 0**，紧接着的 `shared prefix` 应恢复 **写 0 / 读 4**。两次重启合起来确认 L1 数据由独立 LMCache 进程持有。[实测输出与证据](../evaluation/results.md)

### 预测重启后的读回 { #restart-quiz }

<div class="lm-exercise" data-lm-module="restart-quiz" role="region" aria-labelledby="restart-quiz">
<noscript><p>启用 JavaScript 后可在这里运行练习。</p></noscript>
</div>

## 5. 读时间，用负对照检查实验 { #timings }

从 `generate` 调用到首个 token 返回的耗时涵盖单次请求的调度、查找、读回与计算。counter 轮询发生在计时结束以后。即使 B 读回四块，也要用纯 vLLM 的同一输入作基线。在仓库实测的 inline 路径，读回 112 MiB 使 B 比纯 vLLM 的重新 prefill 慢。[实测延迟](../evaluation/results.md#timings) · [字节计算](../concepts/capacity.md#kv-size)

| 探针输出 | 先检查 |
| --- | --- |
| 期望写 4，观察到写 0 | 是否刚用同一 seed 写过，是否接到了运行中的旧 server |
| 期望读 4，观察到读 0 | A 是否完成写入，是否改变模型目录、seed、chunk 或进程范围 |
| 计数比预期大 | 8080 是否连到专用实例，是否另有请求写入 |
| 延迟高但读写正确 | 看 `Retrieved` 日志与客户端计时，定位搬运开销 |

下一步 [做分块边界与三轮对照](benchmark.md)。连接、显存和计数排查见 [故障定位](../evaluation/troubleshooting.md)。
