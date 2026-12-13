# 给 B 的前缀分配 GPU 页

LOOKUP 已经报告前 1024 个位置可用。引擎接下来要给读回来的 KV 找地方。A 用过的页可能早就给了别的请求，B 有自己的页号。

## 先看位置 0–15

A 处理「请阅读下面……」时，这些位置的 KV 在示例页号 3。B 这次拿到的是页号 41。输入的位置不变，存放它们的地方可以变。

### 选出 B 的前缀需要的页数 { #allocate-pages }

<div class="lm-exercise" data-lm-module="allocate-pages" role="region" aria-labelledby="allocate-pages">
<noscript><p>1024 个位置除以每页 16 个位置，共需 64 页。分配后页里还没有手册的 KV。</p></noscript>
</div>

## 分配完成后

调度器把「第几段输入对应哪些目标页」交给负责搬运数据的进程。练习只统计共享前缀占用的空间，B 的问题和后续生成还需要另外的空间。

看一眼 B 的 GPU，四块都标成了**待填**。[下一步把向量填进去](retrieve.md)。
