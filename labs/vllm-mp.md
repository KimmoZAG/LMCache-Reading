# 实验 2 · vLLM 与 LMCache MP

实验使用单卡、单 worker 和 CPU 内存缓存。运行环境为 Linux x86-64 或 WSL2，使用支持 CUDA 13.0 的 NVIDIA 驱动和 Python 3.12。在 WSL2 中可以先用 `nvidia-smi` 检查显卡是否可见。探针在 Python 进程内调用 vLLM 的 `LLM.generate`，直接传入 token ID。vLLM 从 Qwen3-0.6B 的配置初始化随机权重，省去权重和 tokenizer 下载。[LMCache 安装与兼容性文档](https://docs.lmcache.ai/getting_started/compatibility.html) · [vLLM 离线推理](https://docs.vllm.ai/en/latest/serving/offline_inference/)

## 1. 准备环境

在 Bash 中打开仓库目录。首次安装会下载数 GB 的 CUDA 依赖。这里固定 LMCache 和 vLLM 版本，使两包共用 PyTorch 2.14.0，并满足它们的 OpenTelemetry 依赖。[LMCache 0.5.7.post1 发布说明](https://blog.lmcache.ai/en/2026/11/18/lmcache-v0-5-7-post1-release/) · [vLLM 0.33.0](https://pypi.org/project/vllm/0.33.0/)

```bash
uv venv --python 3.12
source .venv/bin/activate
uv pip install 'lmcache==0.5.7.post1' 'vllm==0.33.0'

mkdir -p .cache/qwen3-0.6b
curl --fail --location --retry 2 \
  https://modelscope.cn/models/Qwen/Qwen3-0.6B/resolve/master/config.json \
  --output .cache/qwen3-0.6b/config.json
```

## 2. 运行基线

在已激活虚拟环境的终端运行纯 vLLM 基线。探针在两组实验中都关闭 vLLM 自带的前缀缓存，并固定 GPU KV 缓存容量为 512 MiB。

```bash
python labs/probe.py --seed 42
```

vLLM 可能打印 `Chat template warmup failed`。探针用原始 token ID 完成自己的预热，以最后的请求表格和退出状态核对结果。

## 3. 接入 LMCache

基线退出后，打开另一个终端启动 LMCache，给 CPU 缓存分配 512 MiB。实验选用 `engine_driven` 模式，由 vLLM worker 搬运 KV，再通过本机 ZMQ 连接同 LMCache 交换数据。端口 5555 承载这些消息，HTTP 端口 8080 提供健康检查和指标。[LMCache 传输配置](https://docs.lmcache.ai/mp/configuration.html)

```bash
source .venv/bin/activate
LMCACHE_TRACK_USAGE=false lmcache server \
  --host 127.0.0.1 --port 5555 --http-host 127.0.0.1 --http-port 8080 \
  --chunk-size 256 --l1-size-gb 0.5 --no-l1-use-lazy --eviction-policy LRU \
  --supported-transfer-mode engine_driven
```

等 LMCache 就绪，回到原来的终端重跑同一组输入。`--lmcache` 加载 MP connector 并读取 Prometheus 计数。每组开始前的预热请求使用另一组 token ID。

```bash
python labs/probe.py --seed 42 --lmcache
```

## 4. 看结果

| 探针请求 | 输入 | 预期加载块数 |
| --- | --- | ---: |
| `cold` | 1024 个前缀 token + 8 个尾部 token | 0 |
| `shared prefix` | 前缀相同，换掉末尾 8 个 token | 4 |
| `changed first token` | 在上一条基础上换掉第一个 token | 0 |

在实验专用实例上运行探针，使指标差值对应当前请求。探针用每次请求前后的 `lmcache_mp_num_chunks_loaded_total` 差值检查块是否实际加载。LMCache 终端的存储和加载日志提供另一处证据。表中的耗时从 Python 调用 `generate` 到单个生成 token 返回，包含调度、查询、传输和计算。判断机制以加载块数为准，耗时可以用多轮中位数比较。[LMCache 指标说明](https://docs.lmcache.ai/mp/observability/metrics.html)

四个块大约有 112 MiB 的 KV 数据。按 FP16 计算，单 token 的 KV 大小约为 2 份张量 × 28 层 × 8 个 KV 头 × 128 维 × 2 字节，即 112 KiB。可以用这个估算理解 CPU 缓存容量和加载开销。[Qwen3-0.6B 模型配置](https://huggingface.co/Qwen/Qwen3-0.6B/blob/main/config.json)

### 一轮实测

在 WSL2 和 RTX 4060 上以 `--seed 42` 运行。共享前缀请求加载了 4 块，服务端日志也记录了 1024 个 token 的加载。日志中的读取阶段耗时约 1.21 秒，本机消息传输和 KV 回填计入了这次请求耗时。

| 请求 | 纯 vLLM 耗时（ms） | vLLM + LMCache 耗时（ms） | 实际加载块数 |
| --- | ---: | ---: | ---: |
| 冷请求 | 68.0 | 99.3 | 0 |
| 共享前缀 | 65.3 | 1398.3 | 4 |
| 改首个 token | 58.3 | 66.0 | 0 |

### 继续实验

- 同一 LMCache 进程中重跑时，换一个 `--seed` 以获得冷前缀。要对照两种服务，给这轮基线和 LMCache 使用同一 seed。
- 如果共享前缀未命中，先检查终端 C 的写入日志。若写入完成较慢，可换 seed 并增加 `--settle-seconds`。
- 将 `--prefix-tokens` 分别设为 256、1024、2048，记录加载块数和单 token 请求耗时。每种长度都对比两种运行模式。
