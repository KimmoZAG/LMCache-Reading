# vLLM 与 LMCache MP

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

等新启动的 LMCache 就绪，回到原来的终端重跑同一组输入。`--lmcache` 加载 MP connector 并读取 Prometheus 计数。基线与接入组都先用独立前缀预热。

```bash
python labs/probe.py --seed 42 --lmcache
```

## 4. 从新的 vLLM 进程读回 { #restart }

等上一条 Python 命令成功退出，保持 LMCache 服务运行。用相同的模型目录、seed 和共同前缀长度开启新的 Python 进程。

```bash
python labs/probe.py --seed 42 --lmcache --expect-resident
```

这个模式发出一条有共同前缀、末尾再次变化的请求。第一条请求就应有 `L1 writes = 0`、`worker loads = 4`。在 WSL2 和 RTX 4060 上，两个独立的 Python 进程验证了这个结果，服务端也为后一个进程记录了 `Retrieved 1024 tokens`。

## 5. 读懂指标

| 探针请求 | 输入与状态 | 预期 L1 写入 | 预期 worker 加载 |
| --- | --- | ---: | ---: |
| `cold` | 1024 个前缀 token + 8 个尾部 token | 4 | 0 |
| `shared prefix` | 前缀相同，换掉末尾 8 个 token | 0 | 4 |
| `changed first token` | 在上一条基础上换掉第一个 token | 4 | 0 |
| `resident prefix` | 新的 vLLM 进程读取相同前缀 | 0 | 4 |

在实验专用实例上运行探针，使指标差值对应当前请求。探针在每次调用前读出 `lmcache_mp_l1_write_chunks_total` 和 `lmcache_mp_num_chunks_loaded_total`，生成返回后轮询，直到读写差值符合预期才发下一条请求。L1 写入指标在写完后增加。worker 加载指标在读回完成后增加。冷请求写完和第二条开始查询之间有了可观察的先后关系。[LMCache 指标说明](https://docs.lmcache.ai/mp/observability/metrics.html)

### 一轮延迟对照 { #timings }

在 WSL2 和 RTX 4060 上以 `--seed 42` 运行。耗时从 Python 调用 `generate` 到单个生成 token 返回，包含调度、查询、传输和计算。指标轮询发生在计时之后。共享前缀请求加载了四块，约 112 MiB。服务端的整段读取阶段耗时约 1.21 秒。[KV 大小的估算](../concepts/measurement.md#kv-size)

| 请求 | 纯 vLLM 耗时（ms） | vLLM + LMCache 耗时（ms） | 实际加载块数 |
| --- | ---: | ---: | ---: |
| 冷请求 | 68.0 | 99.3 | 0 |
| 共享前缀 | 65.3 | 1398.3 | 4 |
| 改首个 token | 58.3 | 66.0 | 0 |

### 继续实验

- 对照纯 vLLM 和 LMCache 时，两次用同一 seed。保留同一个 LMCache 服务再做一轮冷请求实验时，换个 seed 或采用脚本随机生成并打印的 seed。
- 如果探针报告未等到足够的读写，先检查 LMCache 日志中的提交和加载。写入较慢时，可以增加 `--wait-timeout`。重跑冷请求时用新的 seed，避免把前一次写入的块当成新的写入。
- 将 `--prefix-tokens` 设为 1000、1024、2048。预期共享前缀加载 3、4、8 块。先核对加载数，再用多轮的单 token 请求耗时比较不同长度。
