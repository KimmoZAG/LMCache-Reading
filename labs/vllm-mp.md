# 实验 2 · vLLM 与 LMCache MP

实验使用单卡、单 worker 和 CPU 内存缓存。运行环境为 Linux x86-64 或 WSL2，使用支持 CUDA 13.0 的 NVIDIA 驱动和 Python 3.12。在 WSL2 中可以先用 `nvidia-smi` 检查显卡是否可见。vLLM 会读取 Qwen3-0.6B 的模型配置和 tokenizer，使用随机权重省去权重下载。实验关注 KV 的加载和 TTFT。[安装与兼容性文档](https://docs.lmcache.ai/getting_started/compatibility.html)

## 1. 准备环境

在 Bash 中打开仓库目录。这里固定 LMCache 和 vLLM 版本，使两包共用 PyTorch 2.14.0，并满足它们的 OpenTelemetry 依赖。[LMCache 0.5.7.post1 发布说明](https://blog.lmcache.ai/en/2026/11/18/lmcache-v0-5-7-post1-release/) · [vLLM 0.33.0](https://pypi.org/project/vllm/0.33.0/)

```bash
uv venv --python 3.12
source .venv/bin/activate
uv pip install 'lmcache==0.5.7.post1' 'vllm==0.33.0'
```

## 2. 运行基线

在终端 A 保存一组通用参数。两次服务都关闭 vLLM 自带的前缀缓存，这样加载 KV 的变化可以归因于 LMCache。

```bash
model_args=(
  Qwen/Qwen3-0.6B --host 127.0.0.1 --port 8000
  --no-enable-prefix-caching --enforce-eager --dtype float16
  --load-format dummy
  --max-model-len 4096 --max-num-seqs 1 --block-size 16
  --gpu-memory-utilization 0.60
)
vllm serve "${model_args[@]}"
```

等终端 A 显示服务就绪。在终端 B 从仓库根目录运行探针，记录三种请求的 TTFT。

```bash
python3 labs/probe.py --seed 42
```

## 3. 接入 LMCache

按 Ctrl+C 停止终端 A 的基线进程。在终端 C 启动 LMCache，给 CPU 缓存分配 0.5 GB。请求端口 5555 用于 connector，HTTP 端口 8080 用于健康检查和指标。

```bash
source .venv/bin/activate
lmcache server --host 127.0.0.1 --port 5555 --http-host 127.0.0.1 --http-port 8080 \
  --chunk-size 256 --l1-size-gb 0.5 --no-l1-use-lazy --eviction-policy LRU
```

在终端 A 用同一组参数启动 vLLM。这次配置 LMCache 自带的 MP connector。

```bash
vllm serve "${model_args[@]}" --kv-transfer-config '{
  "kv_connector": "LMCacheMPConnector",
  "kv_connector_module_path": "lmcache.integration.vllm.lmcache_mp_connector",
  "kv_role": "kv_both",
  "kv_connector_extra_config": {"lmcache.mp.host": "127.0.0.1", "lmcache.mp.port": 5555}
}'
```

等 vLLM 就绪，在终端 B 重跑相同输入，并读取 LMCache 的 Prometheus 计数。每组开始前的预热请求使用另一组 token ID。

```bash
python3 labs/probe.py --seed 42 --metrics-url http://127.0.0.1:8080/metrics
```

## 4. 看结果

| 探针请求 | 输入 | 预期加载块数 |
| --- | --- | ---: |
| `cold` | 1024 个前缀 token + 8 个尾部 token | 0 |
| `shared prefix` | 前缀相同，换掉末尾 8 个 token | 4 |
| `changed first token` | 在上一条基础上换掉第一个 token | 0 |

探针用每次请求前后的 `lmcache_mp_num_chunks_loaded_total` 差值检查是否有块实际加载。LMCache 终端的存储和加载日志提供另一处证据。TTFT 从发送 HTTP 请求计到首个包含生成 token ID 的流式事件，包含调度、查询和传输。判断机制以加载块数为准，小模型的单次 TTFT 容易受噪声和传输开销影响。[LMCache 指标说明](https://docs.lmcache.ai/mp/observability/metrics.html)

- 同一 LMCache 进程中重跑时，换一个 `--seed` 以获得冷前缀。要对照两种服务，给这轮基线和 LMCache 使用同一 seed。
- 如果共享前缀未命中，先检查终端 C 的写入日志。若写入完成较慢，可换 seed 并增加 `--settle-seconds`。
- 将 `--prefix-tokens` 分别设为 256、1024、2048，记录加载块数和 TTFT。每种长度都对比两种服务，重复几轮再看中位数。
