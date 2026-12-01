# LMCache Reading

一套中文 LMCache 研读与实验手册，从一对只在尾部不同的请求开始，跟踪 KV 缓存怎样形成、命中、跨进程回填，也用真实对照解释 **命中为什么有时更慢**。

**[在线学习手册](https://kimmozag.github.io/LMCache-Reading/)** · [18 个互动练习](https://kimmozag.github.io/LMCache-Reading/interactive/) · [学习路线](docs/start/roadmap.md) · [实测记录](docs/evaluation/results.md)

| 路径 | 读完能做什么 |
| --- | --- |
| [基础原理](docs/concepts/kv-cache.md) | 识别可复用前缀，预测 chunk 命中数量和 KV 字节量 |
| [MP 请求与源码](docs/concepts/mp.md) | 从 vLLM 调度跟到查询、L2 预取、GPU 回填和写入 |
| [动手实验](docs/labs/prefix-cache.md) | 用纯 Python 验证分块与淘汰，再用 vLLM 验证跨进程读回 |
| [性能与排查](docs/evaluation/troubleshooting.md) | 将读写 counter、服务端耗时和请求延迟连成证据 |
| [综合项目](docs/advanced/capstone.md) | 针对长文档问答设计上线前缓存对照 |

## 从 CPU 实验开始

在仓库根目录用 Python 3.9+ 运行。第二个实验在两种存储配置下演示重启和首块缺失。

```bash
python labs/prefix_cache.py --chunk-size 3
python labs/cache_lifecycle.py
python labs/cache_lifecycle.py --l2
```

GPU 实验固定 LMCache `0.5.7.post1` 与 vLLM `0.33.0`。按 [运行手册](docs/labs/vllm-mp.md) 配置环境、运行基线与 MP，再用 [性能实验](docs/labs/benchmark.md) 做多轮对照。

## 仓库结构与文档预览

[docs/](docs/) 保存课程和实测报告，[labs/](labs/) 保存实验脚本，[zensical.toml](zensical.toml) 声明站点导航。用 Python 3.11+ 创建文档环境，在仓库根目录执行下方命令。

```bash
python -m pip install -r requirements-docs.txt
zensical serve
```

`zensical build --clean --strict` 检查链接并生成 `site/`。Pull request 会执行同样的检查，`main` 更新后由 GitHub Actions 发布。[发布工作流](.github/workflows/docs.yml)
