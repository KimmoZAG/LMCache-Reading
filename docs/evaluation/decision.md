# 什么时候值得用 LMCache

先从数据分布与服务目标出发。假设业务在多个 vLLM 实例上处理长系统提示词和文档，GPU 无法留住所有热门前缀。CPU L1 或 L2 可能扩大复用范围，是否能降低延迟仍由读回与重算的成本决定。

## 从现有问题选实验

| 观测到的问题 | 先对照的方案 | 应看到的证据 |
| --- | --- | --- |
| 前缀反复出现，始终进同一个引擎，GPU 仍有空间 | vLLM APC 与关闭 APC 的基线 | GPU 命中增加、首 token 延迟降低 |
| GPU 淘汰频繁或同一 prefix 流向多个进程 | APC 基线与 APC + LMCache CPU L1 | 外部加载覆盖了原本重算的前缀，尾延迟达标 |
| 热点总量超过 DRAM，跨时间窗会回访 | L1-only 与 L1 + 对应 L2 backend | L2 读回来源、读成本、淘汰和重启恢复证据 |
| 长 prefill 干扰短请求的 decode | 混部基线与 [P/D 分离](../advanced/disaggregation.md) | 同等吞吐下的 TTFT 与 ITL 分布、交接失败率 |
| 文档重复但排序变化导致前缀很短 | 固定文档顺序、普通 prefix、[CacheBlend](../advanced/cacheblend.md) | 回填与重算 token、回答质量、预处理及搬运开销 |

长上下文、低 GPU 可留驻量与高重复性会扩大候选收益。随机短 prompt、KV 大但 prefill 很快、远端排队严重时，外部读回的固定开销会占较大比例。读部署报告中的量级时，对照模型、传输设备、输入分布和基线定义。[LMCache 技术报告](https://arxiv.org/abs/2510.09665v2)

## 估算命中率的盈亏点

在一个简化工作负载里，设 `p` 是能够利用外部缓存的请求占比，命中省 120 ms prefill、读回成本 35 ms，所有请求有 5 ms lookup 代价，miss 上还带来 10 ms 关键路径写入成本。

```text
平均节省 = p × (120 - 35) - 5 - (1 - p) × 10
         = 95p - 15 ms
盈亏平衡 p = 15 / 95 ≈ 15.8%
```

当 `p=0.6`，这个假设下平均节省 42 ms。上线时按前缀长度和负载分别估计，读回成本与 p99 会随队列和带宽变化。写回若能被完全重叠，其关键路径成本可以按观测调整。用实际样本验证 [延迟模型](../concepts/measurement.md)。

### 寻找值得复用的命中率 { #break-even }

<div class="lm-exercise" data-lm-module="break-even" role="region" aria-labelledby="break-even">
<noscript><p>启用 JavaScript 后可在这里运行练习。</p></noscript>
</div>

## 把方案变成可撤回的小试点

1. 从一天的真实流量提取分布，保留 token 长度、共享前缀长度、到达间隔与输出长度。以业务许可的方式准备脱敏回放样本。
2. 固定模型、GPU 预算和服务目标。记录 vLLM APC 的命中、TTFT、ITL 与有效吞吐。
3. 对单个实例或同机 pool 接入 LMCache CPU L1。标记命中来源，测冷启动与高并发。针对同一条件比较两组。
4. 若确实容量不足且回访间隔足够，选一个 L2 适配器，分别测写入完成、L2 读回延迟与恢复。监控 buffer 压力和淘汰事件。
5. 滚动更新时记录 checkpoint 与缓存域，让模型版本和可共享的数据范围对应。用命中下降、尾延迟超标或回退错误作为停止试验的信号。

最后用一段话说明适用长度范围、并发条件和存储路径。这样后续换机器或模型时，可以重放同一套验收条件。[综合项目](../advanced/capstone.md)
