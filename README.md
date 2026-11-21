# LMCache-Reading

用两个实验理解 LMCache。先预测哪些 token 的 KV 能复用，再用 vLLM 和 LMCache 的实际指标验证。

## LMCache 在解决什么问题

LLM 在 **prefill** 阶段读取 prompt，为每一层的注意力计算 K 和 V。进入 **decode** 后，每生成一个 token 都要使用此前的 K 和 V，所以推理引擎把它们保存在 KV cache 中。如果下一次请求的开头有完全相同的 token 序列，推理引擎可以重用这段前缀的 KV，减少重复 prefill。

LMCache 为推理引擎管理这些中间状态。在本项目研究的 **MP 模式**下，vLLM 通过 connector 把 KV 写入独立的 LMCache 进程。第二次请求到来时，connector 查找匹配的块，把命中的 KV 加载回 vLLM。实验使用 CPU 内存做存储，后续可以沿同一条路径研究磁盘和远端存储。[LMCache 架构文档](https://docs.lmcache.ai/mp/architecture.html)

以 RAG 为例，两次请求可以共用同一份长文档，再在末尾问不同的问题。能复用多少取决于共同的 token 前缀和块边界。**TTFT**（time to first token）是从发出请求到收到首个生成 token 的时间。节省的 prefill 计算、缓存查询和传输的开销都会影响 TTFT。[LMCache 与 vLLM 的集成](https://docs.lmcache.ai/developer_guide/integration.html)

## 实验 1 · 预测前缀命中

在仓库根目录运行，Python 3.9+ 即可。

```sh
python labs/prefix_cache.py
```

脚本用整数表示 token ID，用集合记录已存块的键。每个块的键同时依赖前一个块的键和本块的 token。默认每块 4 个 token，写入的请求有 10 个 token。

| 请求 | 与首个请求共有的开头 | 可复用 token |
| --- | ---: | ---: |
| 冷请求 | 0 | 0 |
| 原样重发 | 10 | 8 |
| 只改末尾两个 token | 8 | 8 |
| 改第七个 token | 6 | 4 |
| 改第一个 token | 0 | 0 |

试试 `python labs/prefix_cache.py --chunk-size 3`。先算出「改第七个 token」会命中几个 token，再对照输出。脚本演示的是分块和前缀哈希，实际 LMCache 还要管理 KV 张量、缓存隔离和数据传输。

## 实验 2 · 验证真实的 KV 加载

在 Linux 或有 CUDA 支持的 WSL2 中，用 Qwen3-0.6B 依次跑纯 vLLM 和 vLLM + LMCache。探针发送等长的冷请求、共享前缀请求和首 token 不同的请求，记录单 token 生成耗时和 LMCache 的加载块数。[运行步骤](labs/vllm-mp.md)

## 源码阅读

沿着第二个请求读源码，依次定位调度器的查询、服务端的逐块匹配、worker 的 KV 回填。完成一轮后，再看 vLLM 重启时独立缓存进程能否继续提供已有的 KV。[源码路线](notes/source-walk.md)
