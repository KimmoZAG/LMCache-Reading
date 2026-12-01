# KV 怎样从 GPU 搬到存储再搬回来

一次跨进程命中同时有控制信息和数据移动。调度器提交 token 范围并轮询结果。真正的 KV 字节则沿着选定的传输模式移动。决定是否更换模式之前，画出每一段复制和同步发生在哪里。[固定版本传输配置](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/docs/source/mp/configuration.rst#L137)

## 两个维度

| 维度 | 可选项 | 影响 |
| --- | --- | --- |
| 请求传输 | ZMQ 或 gRPC，按版本和环境配置 | lookup、注册、prepare/commit 如何传输。也承载 inline 的张量消息 |
| 谁发起数据搬运 | `engine_driven` 或 `lmcache_driven`，server 可按模式加载模块 | staging、GPU 张量访问、共享内存和完成信号由哪一侧协调 |

`engine_driven` 时，worker 自己管理从 paged GPU KV 收集与回填的数据移动。实验 server 的 `--shm-name` 使用空默认值，走 inline。给它配置共享内存名称且 worker 能访问该区域时，可用 SHM slots 传 CPU 数据。相较 inline，SHM 路径避免把主要 KV 载荷编码进每条消息，仍有 GPU 和 CPU 之间的数据移动。[Inline 上下文](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/transfer_context/inline.py#L25) · [SHM 上下文](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/transfer_context/shm.py#L165)

`lmcache_driven` 时，LMCache server 通过注册的缓冲区和平台 IPC 机制调度数据搬运。在 CUDA 路径里，worker 上的 CUDA KV 注册与事件交接需要两端满足对应 IPC 条件。同一资源的生命周期延伸到传输真正完成。配置参考列出了容器 IPC namespace 隔离时所需的选项与适配条件。[Server-driven 实现](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/lmcache_driven_transfer.py#L462) · [部署参考](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/docs/source/mp/deployment.rst#L335)

## 追踪 STORE 的字节流

```mermaid
flowchart LR
    G["vLLM GPU 分页 KV"] -->|"按 block IDs 聚合"| H["worker CPU staging"]
    H -->|"编码成张量消息"| M["ZMQ inline"]
    M -->|"解码并写入"| L["LMCache CPU L1"]
    L -->|"可选异步写入"| R["L2 adapter"]
```

1. **Prepare store** 确定请求范围和传输上下文。inline 路径返回空 SHM slots。
2. **Gather** 从非连续 GPU blocks 收集每个完整 LMCache chunk，写入 CPU staging。异步实现使用 copy stream 与事件等待。
3. **Commit store** 将消息交到服务端，服务端确定存储对象与可写空间，完成后才有 L1 写入事件。[写入 prepare/commit](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/engine_driven_transfer.py#L534) · [异步 gather](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/transfer_context/async_engine_driven.py#L252)

## 追踪 RETRIEVE 的数据与缓冲区

B 的 LOOKUP 已取得四块准备好的 CPU L1 数据，比较传输方式时保持这个输入和 112 MiB 的裸 KV 载荷固定。下一步是把数据移到 B 分配的 GPU block。

| 同一阶段 | Inline | SHM |
| --- | --- | --- |
| 服务端准备回复 | 复制出独立 CPU 张量，编码进响应 | 返回包含 offset、字节数和形状的共享内存描述 |
| 发送数据或位置 | 消息传输 KV 字节，worker 解码取得缓冲 | 消息传输 slot 信息，worker 直接读取共享 CPU 区域 |
| GPU 回填 | worker 按 block ID scatter 到 GPU | worker 同样 scatter，完成设备写入后提交 |
| L1 读预留释放 | 在 prepare 中取得副本后释放 | 等待 commit，确保 worker 读取共享位置期间数据仍在 |

固定 tag 的 CUDA server-driven 路径改由 LMCache 驱动 GPU 搬运。worker 注册 GPU 布局与句柄，服务端用相应的传输机制和完成事件协调。各模式的可用性取决于 GPU、平台 IPC 能力和进程布局。[Inline 复制与释放](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/server_transfer.py#L378) · [SHM 描述与释放](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/modules/server_transfer.py#L609) · [Worker 回填和同步](https://github.com/LMCache/LMCache/blob/v0.5.7.post1/lmcache/v1/multiprocess/transfer_context/worker_transfer.py#L1183)

### 切换 inline、SHM 和 CUDA IPC { #transfer-path }

<div class="lm-exercise" data-lm-module="transfer-path" role="region" aria-labelledby="transfer-path">
<noscript><p>启用 JavaScript 后可在这里运行练习。</p></noscript>
</div>

## 为什么同样的 112 MiB 会有不同延迟

路径的额外成本可能来自 CPU 内存复制、张量打包、RPC 往返、PCIe 传输与 GPU 同步。把 `112 MiB / 某段耗时` 算出的数解释成该路径的有效速率。跨模式比较时保持 token、chunk、L1 介质和 worker 数相同，先确认读回块数一致，再看不同阶段占比。[实测路径与数据](../evaluation/results.md) · [第二轮性能实验](../labs/benchmark.md)
