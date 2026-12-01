# LMCache-Reading

用两个可运行的实验学习 LMCache 的 KV 前缀复用。从纯 Python 分块预测开始，再用 vLLM 的写入和加载指标验证跨进程读回。

[在线文档](https://kimmozag.github.io/LMCache-Reading/) · [工作原理](docs/concepts/prefix.md) · [纯 Python 实验](docs/labs/prefix-cache.md) · [vLLM 实验](docs/labs/vllm-mp.md)

## 仓库结构

| 路径 | 内容 |
| --- | --- |
| [docs/](docs/) | Zensical 站点源文件，包含 13 个学习要点和两份实验手册 |
| [labs/](labs/) | 可运行的实验脚本 |
| [zensical.toml](zensical.toml) | 页面导航和主题配置 |
| [文档工作流](.github/workflows/docs.yml) | 校验 Markdown 链接并部署到 GitHub Pages |

## 本地预览

在 Python 3.11 或更新版本的虚拟环境中，从仓库根目录运行。

```bash
python -m pip install -r requirements-docs.txt
zensical serve
```

用 `zensical build --clean --strict` 构建和检查站点，生成文件在 `site/`。Pull request 会运行相同的检查，推送到 `main` 后自动发布。
