# 前缀命中与首块淘汰

给定两个 token 序列，先算出从第一个 token 开始相同的长度，再判断其中有多少完整的 KV 块可以加载。

## 运行

在仓库根目录用 Python 3.9 或更新版本运行。[查看实验脚本](https://github.com/KimmoZAG/LMCache-Reading/blob/main/labs/prefix_cache.py)

```bash
python labs/prefix_cache.py
```

脚本用整数表示 token ID，用集合记录已存块的键。默认每块 4 个 token，写入的请求有 10 个 token。每个块的键依赖前一个块的键和本块的 token。

## 预测输出

| 请求 | 与首个请求共有的开头 | 可复用 token |
| --- | ---: | ---: |
| 冷请求 | 0 | 0 |
| 原样重发 | 10 | 8 |
| 只改末尾两个 token | 8 | 8 |
| 改第七个 token | 6 | 4 |
| 改第一个 token | 0 | 0 |
| 原样重发，首块已淘汰 | 10 | 0 |

换成每块 3 个 token 时，预测改第七个 token 的请求能复用多少，再与输出对照。

```bash
python labs/prefix_cache.py --chunk-size 3
```

首块淘汰后，后面的块仍在集合里。从开头查找可复用的连续前缀时，首块缺失就会结束查询。[了解块键](../concepts/prefix.md) · [验证 vLLM 的实际加载数](vllm-mp.md)
