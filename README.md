# LMCache-Reading

沿着一条共享前缀请求学习 LMCache。从预测能复用几个块开始，再验证哪个进程写入、哪个进程读回，以及读回花了多少时间。

## LMCache 在解决什么问题

假设两个 RAG 请求把同一份长文档放在开头，在末尾各问一个问题。第一个请求在 **prefill** 时计算文档所对应的各层注意力 K/V。第二个请求可以加载共同前缀的 KV，继续计算新问题对应的 token。LMCache 在 **MP 模式**下用独立进程管理这些块，让有相同缓存键的请求可以跨 vLLM 进程复用它们。[LMCache 架构文档](https://docs.lmcache.ai/mp/architecture.html)

```mermaid
flowchart LR
    P["请求的 token ID"] --> S["vLLM 调度器"]
    S -->|"查询连续的前缀块"| M["LMCache MP 服务"]
    M <-->|"保存与预取"| L["L1 CPU 内存"]
    M -->|"取回已命中的 KV"| W["vLLM worker 的 GPU KV"]
    W -->|"提交新算出的 KV 块"| M
```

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
| 原样重发，首块已淘汰 | 10 | 0 |

试试 `python labs/prefix_cache.py --chunk-size 3`。先算出「改第七个 token」会命中几个 token。再想想最后一行，为什么后面的块还在缓存，首块淘汰后可复用的前缀仍为零。

## 实验 2 · 验证真实的 KV 加载

在 Linux 或有 CUDA 支持的 WSL2 中，用 Qwen3-0.6B 跑纯 vLLM 基线，再接入 LMCache。探针分别报告每次请求的 L1 写入、worker 加载和单 token 生成耗时。同一个 LMCache 服务保持运行时，还可以启动新的 vLLM 进程验证读回。[运行步骤与实测](labs/vllm-mp.md)

## 源码阅读

13 个要点覆盖 KV 的来源、块键、GPU 与 CPU 缓存、查询与回填、淘汰、计数器和性能。代码链接固定到本项目使用的 LMCache `v0.5.7.post1`。[13 个要点与源码路线](notes/source-walk.md)
