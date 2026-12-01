# 实验 2 · 模拟 LRU、缓存域和重启

**目标**是解释同一条 B 为什么在更换引擎后仍命中、加了容量压力后却丢失整个前缀。对照一次 L1-only 和一次带 L2 的运行，只需 Python 3.9+。[查看脚本](https://github.com/KimmoZAG/LMCache-Reading/blob/main/labs/cache_lifecycle.py)

## 模型做了什么

- 每块 4 个 token，L1 有 4 个 chunk slots，用 `OrderedDict` 做精确 LRU。
- A 和 B 共享 8 个 token，所以 B 需要按序查到 A 的两个完整块。键使用 [实验 1](prefix-cache.md) 的哈希链，再加模型名和 salt。
- 把缓存对象交给另一条查询代表更换引擎。重新构造缓存对象代表新启动 LMCache。传入同一份 L2 集合代表能恢复的后端。
- `--l2` 模拟写入立即完成的持久层。命中时收集 L2 块并在读完后保留到 L1。真实 LMCache 的异步写入、读锁、水位淘汰和预取策略见 [存储生命周期](../internals/storage.md)。

### 操作 LRU 和两层缓存 { #lru-playground }

<div class="lm-exercise" data-lm-module="lru-playground" role="region" aria-labelledby="lru-playground">
<noscript><p>启用 JavaScript 后可在这里运行练习。</p></noscript>
</div>

## 两组对照

```bash
python labs/cache_lifecycle.py
python labs/cache_lifecycle.py --l2
```

| B 的查询场景 | L1-only 的读回块数 L1 / L2 | L1+L2 的读回块数 L1 / L2 |
| --- | --- | --- |
| 冷启动 | 0 / 0 | 0 / 0 |
| 写 A 后换引擎，缓存继续持有对象 | 2 / 0 | 2 / 0 |
| 换 salt | 0 / 0 | 0 / 0 |
| 换模型名 | 0 / 0 | 0 / 0 |
| 存入三个无关块后 | 0 / 0 | 1 / 1 |
| 新缓存服务，沿用配置中的 L2 | 0 / 0 | 0 / 2 |

每行的 `tokens` 等于两列读回块数之和乘 4。压力施加后，脚本打印 L1 仍保有 A 的 **1 / 2** 块。L1-only 查询遇首块缺口，停在第一个键。L2 版本先从存储集合找到第一块，再从 L1 找到第二块，总共读回 8 个 token。

## 从模拟找到真实实验的预测

在 `labs/` 内复制脚本来做变体，保持它能导入旁边的 `prefix_cache.py`。把副本的 `L1_CAPACITY` 从 4 改成 5。A 两块加压力三块刚好装满，压力对照变为 L1 读 2 块。再把容量改成 3，压力三块会驱逐 A 的两块，有 L2 的场景需从 L2 读回两块。

思考题是把 L2 的集合替换成一个写入尚在途的适配器时，哪个时刻才适合测试恢复？先在 A 后等待该后端确认写入成功，再重启和验证读回来源。接下来把模拟中的写完成、查询和读回各配上工程指标，用同一套判据观察真实实验。[指标与延迟成本](../concepts/measurement.md)
