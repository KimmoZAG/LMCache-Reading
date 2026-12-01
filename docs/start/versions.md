# 版本与适用范围

手册用一套固定版本说明现象和调用链。跑实验时可复用这套环境。比较其他版本时，先确认 connector、协议和指标是否发生变化，再套用书中的判断。

| 组件 | 手册使用的版本或配置 | 入口 |
| --- | --- | --- |
| LMCache | `0.5.7.post1`，源码 tag `v0.5.7.post1`，提交 `1181bea5c65a6f477e3680acd14ffac988b13dc3` | [发布页](https://github.com/LMCache/LMCache/releases/tag/v0.5.7.post1) |
| 推理引擎 | vLLM `0.33.0`，V1 路径，`LMCacheMPConnector` | [vLLM 发布页](https://github.com/vllm-project/vllm/releases/tag/v0.33.0) · [MP Connector](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/integration/vllm/lmcache_mp_connector.py#L556) |
| Python / PyTorch | GPU 实验用 Python 3.12 和 PyTorch `2.14.0`。CPU 实验用 Python 3.9+ 和标准库 | [兼容性说明](https://docs.lmcache.ai/getting_started/compatibility.html) |
| 模型 | Qwen3-0.6B 的固定配置，`load_format="dummy"`，FP16 KV，TP=1 | [模型配置](https://huggingface.co/Qwen/Qwen3-0.6B/blob/c1899de289a04d12100db370d81485cdf75e47ca/config.json) |
| 路径 | vLLM 自带 APC 关闭，独立 LMCache MP，`engine_driven` + ZMQ inline，CPU L1 0.5 GiB，chunk 256 token | [实验配置](../labs/vllm-mp.md) · [固定版本配置参考](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/docs/source/mp/configuration.rst) |
| 机器 | Windows 上的 WSL2 Ubuntu 22.04，GeForce RTX 4060 8 GiB | [实测记录](../evaluation/results.md) |

实验使用真实模型结构、随机初始化权重和人为构造的 token ID，观测真实 KV 张量的读写与耗时。生成文本质量、RAG 准确率、在线并发吞吐和跨机尾延迟需要在相应实验里测量。[性能实验](../labs/benchmark.md) · [综合项目](../advanced/capstone.md)

## 看到不同的启动命令时

| 入口 | 缓存逻辑在哪里 | 阅读时先确认 |
| --- | --- | --- |
| vLLM APC | vLLM 引擎管理自己的 GPU KV blocks | 复用发生在哪个引擎实例，是否有本地 APC 命中 |
| LMCache MP | 独立 `lmcache server` 管理存储，engine 通过 connector 协作 | server 是否独立存活，传输模式、chunk、协议和版本是否对齐 |
| LMCache in-process | LMCache 被集成到引擎进程，使用对应的 connector 与存储实现 | 命令和配置是否来自 legacy 章节，持久化由选定后端决定 |

学习同一条链路用 MP 文档。从旧博客迁移部署参数时，先对照适用版本和启动模式，尤其留意 MP 的 `--l1-size-gb`、`--supported-transfer-mode` 与旧版 YAML 配置项各自的入口。[MP 固定版本入口](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/docs/source/mp/index.rst) · [Legacy 文档](https://docs.lmcache.ai/legacy/index.html)

## 读上游的入口

- 了解动机和系统设计，读技术报告的系统图、数据移动和评估章节。实现细节以 tag 对应的文件为准。[LMCache 技术报告](https://arxiv.org/abs/2510.09665v2)
- 跟代码请求路径，使用带版本的行号链接。手册的源码地图附了可以在 checkout 里检索的符号。[源码阅读地图](../internals/source-map.md)
- 找其他引擎、设备或更新的存储适配器，使用官方当前文档，按该页面给出的兼容性重新验证。[LMCache 官方文档](https://docs.lmcache.ai/)
