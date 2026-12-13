# LMCache Reading

沿两个共享前缀的请求理解 LMCache。A 查空后计算并 STORE，B 用 LOOKUP 找到连续前缀，再用 RETRIEVE 把 KV 回填到 GPU。课程依次带你算块数、读源码、核对真实 vLLM 的写入与读回计数。

**[开始线性学习](https://kimmozag.github.io/LMCache-Reading/start/roadmap/)**

站点侧栏和页脚按同一条课程顺序推进，24 项互动放在对应章节。主数据流的八个场景可以逐步查询、收集与回填，也可以移除一块，对比前缀中断后的计算量。GPU 实验固定 LMCache `0.5.7.post1` 与 vLLM `0.33.0`。版本、环境和命令随实验步骤给出。

## 本地预览

[docs/](docs/) 保存课程，[labs/](labs/) 保存实验脚本，[zensical.toml](zensical.toml) 声明同一套导航。在 Python 3.11+ 环境的仓库根目录执行。

```bash
python -m pip install -r requirements-docs.txt
zensical serve
```

`zensical build --clean --strict` 校验文档并生成 `site/`。Pull request 会执行构建检查，推送到 `main` 后由 GitHub Actions 发布。[发布工作流](.github/workflows/docs.yml)
