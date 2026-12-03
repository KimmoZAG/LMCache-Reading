import { promotePrefix, TeachingCache } from "./models.mjs";
import {
  actions, button, checkbox, controls, element, note, onInput, quiz,
  selectControl, stats, status, stepper, strip,
} from "./ui.mjs";

export const mpRequestSteps = [
  {
    stage: "A · LOOKUP 未命中",
    detail: "A 想取消明天的自习室预约。手册前缀首次出现，1032 个位置进入 prefill。",
    written: 0, matched: null, loaded: 0,
  },
  {
    stage: "A · Prefill",
    detail: "GPU 计算全部输入，前 1024 个位置组成四个完整 chunk。",
    written: 0, matched: null, loaded: 0,
  },
  {
    stage: "A · STORE 在途",
    detail: "Worker 收集完整 chunk 并提交写回。A 的生成结果可以先返回。",
    written: 0, matched: null, loaded: 0,
  },
  {
    stage: "A · STORE 完成",
    detail: "K0 至 K3 写入 CPU L1。探针观察到写入增加四块后才提交 B。",
    written: 4, matched: null, loaded: 0,
  },
  {
    stage: "B · LOOKUP 命中",
    detail: "B 问超过十五分钟未签到怎么办。相同手册的 1024-token 前缀可读，调度器分配 64 个 16-token GPU block。",
    written: 4, matched: 1024, loaded: 0,
  },
  {
    stage: "B · RETRIEVE 完成",
    detail: "Worker 将四个 chunk 的约 112 MiB KV 回填到新分配的 GPU block。",
    written: 4, matched: 1024, loaded: 4,
  },
  {
    stage: "B · 计算尾部",
    detail: "复用已回填的前缀，为新尾部的八个位置做 prefill，然后采样首个生成 token。",
    written: 4, matched: 1024, loaded: 4,
  },
];

function mpTrace(root, complete) {
  const view = element("div", "", "lm-stage");
  const explanation = status();
  const navigation = stepper(() => mpRequestSteps, ({ stage, detail, written, matched, loaded }) => {
    const available = matched === null ? "待查询" : `${matched} tokens`;
    view.replaceChildren(
      element("strong", stage),
      stats(["A 已写入（块）", written], ["B LOOKUP 可读", available], ["B 已回填（块）", loaded]),
    );
    explanation.textContent = detail;
  }, complete);
  root.append(view, navigation.view, explanation);
  navigation.reset();
}

function apcCoverage(root, complete) {
  const values = [0, 256, 512, 768, 1024].map(value => [value, `${value} tokens`]);
  const gpu = selectControl("GPU APC 已覆盖的前缀", values, 512);
  const external = selectControl("外部可补齐的连续范围", values, 512);
  const result = element("div");
  const explanation = status();

  function render(mark) {
    const used = promotePrefix(1032, 1024, Number(gpu.input.value), Number(external.input.value));
    result.replaceChildren(
      strip([{ value: used.gpu, kind: "gpu" }, { value: used.external, kind: "reuse" }, { value: used.compute, kind: "compute" }]),
      stats(["GPU 已有", used.gpu], ["LMCache 回填", used.external], ["剩余 prefill", used.compute]),
    );
    explanation.textContent = used.gpu === 1024
      ? "GPU APC 已覆盖完整的 1024-token 前缀，只需处理新尾巴。"
      : `外部查询从第 ${used.gpu + 1} 个位置开始，上限是 1024-token 前缀的末尾。`;
    if (mark) complete();
  }

  onInput([gpu, external], () => render(true));
  root.append(note("输入共 1032 个 token。前缀分成四个 256-token chunk，APC 已覆盖的位置按 chunk 对齐。"), controls(gpu, external), result, explanation);
  render(false);
}

const transferSteps = {
  inline: [
    ["Prepare", "LMCache 从 L1 准备可读张量，inline 将载荷编码进回复。"],
    ["消息返回", "ZMQ 或 gRPC 的响应携带张量数据，worker 侧解码。"],
    ["GPU 回填", "Worker 把连续 chunk scatter 到已分配的 GPU blocks，提交完成。"],
  ],
  shm: [
    ["Prepare", "LMCache 将可读取数据放进可共享的 CPU slots。"],
    ["交换 slots", "控制消息携带 slots 等元数据，worker 通过共享内存读取载荷。"],
    ["GPU 回填", "Worker 搬运到 GPU blocks，提交读完成并释放对共享 slots 的占用。"],
  ],
  server: [
    ["注册与请求", "Worker 先向 LMCache 注册 GPU KV 布局和相应的 IPC 句柄。"],
    ["服务端搬运", "LMCache 按注册信息和目标 block IDs 调度数据搬运。"],
    ["事件交接", "传输完成信号用于协调 GPU KV 的可用时点与缓冲区生命周期。"],
  ],
};

function transferPath(root, complete) {
  const mode = selectControl("传输方式", [
    ["inline", "engine_driven · inline"],
    ["shm", "engine_driven · SHM"],
    ["server", "lmcache_driven · CUDA IPC"],
  ]);
  const chunks = selectControl("读取块数", [[1, "1 块"], [3, "3 块"], [4, "4 块"], [8, "8 块"]], 4);
  const statBlock = element("div");
  const route = element("ol", "", "lm-route");
  const explanation = status();
  const navigation = stepper(() => transferSteps[mode.input.value], ([, details], index) => {
    const steps = transferSteps[mode.input.value];
    route.replaceChildren(...steps.map(([name], position) => {
      const item = element("li", name);
      if (position === index) item.setAttribute("aria-current", "step");
      return item;
    }));
    const size = Number(chunks.input.value) * 28;
    statBlock.replaceChildren(stats(["裸 KV 载荷", `${size} MiB`], ["主要搬运方", mode.input.value === "server" ? "LMCache server" : "vLLM worker"]));
    explanation.textContent = details;
  }, complete);

  onInput([mode, chunks], navigation.reset);
  root.append(note("用实验中的 28 MiB/chunk 对照三条读路径。消息中的元数据与 KV 载荷分别观察。"), controls(mode, chunks), statBlock, route, navigation.view, explanation);
  navigation.reset();
}

function lruPlayground(root, complete) {
  const capacity = selectControl("L1 容量", [[3, "3 块"], [4, "4 块"], [5, "5 块"]], 4);
  const persistent = checkbox("模拟可恢复的 L2 副本");
  const view = element("div");
  const explanation = status();
  const aKeys = ["A₀", "A₁"];
  let cache;
  let engine = 1;

  function show(message) {
    const l1 = Array.from(cache.l1);
    const l2 = cache.l2 ? Array.from(cache.l2) : [];
    const cpu = l1.length ? l1.join(" → ") : "空";
    const secondary = !cache.l2 ? "未启用" : l2.length ? l2.join("、") : "空";
    view.replaceChildren(stats(["L1 · 从最旧到最新", cpu], ["L2 副本", secondary], ["当前引擎", `vLLM #${engine}`]));
    explanation.textContent = message;
  }

  function reset() {
    engine = 1;
    cache = new TeachingCache(Number(capacity.input.value), persistent.input.checked);
    show("实例刚启动。先写入 A，再观察同一前缀 B 的读取结果。");
  }

  onInput([capacity, persistent], reset);
  root.append(
    note("A 与 B 共享两块，C₀～C₂ 是无关数据。改变存储配置会重新开始这个模拟。"),
    controls(capacity, persistent),
    actions(
      button("写入 A", () => {
        cache.write(aKeys);
        show("已写入 A₀ 与 A₁。可以让新引擎读 B，也可以先挤占 L1。");
      }, true),
      button("写三个无关块", () => {
        cache.write(["C₀", "C₁", "C₂"]);
        show("容量不足时淘汰顺序最旧的 L1 块。现在读 B，检查连续前缀。");
      }),
      button("读 B", () => {
        const hit = cache.readPrefix(aKeys);
        show(`B 读回 ${hit.l1} 块 L1 和 ${hit.l2} 块 L2，共 ${4 * (hit.l1 + hit.l2)} 个 token。`);
        complete();
      }),
      button("更换 vLLM", () => {
        engine += 1;
        show("新 vLLM 使用原 LMCache 实例。现在读 B，观察先前写入的键。");
      }),
      button("重启 LMCache", () => {
        cache.restart();
        show(cache.l2 ? "L1 已清空，后端副本继续可查询。" : "L1 随缓存进程清空。新实例将从冷缓存开始。");
      }),
      button("重新开始", reset),
    ),
    view,
    explanation,
  );
  reset();
}

function restartQuiz(root, complete) {
  quiz(root, [
    {
      title: "只换 vLLM 进程",
      prompt: "A 已经发布四块。LMCache 一直运行，模型、token 和 salt 一致。新的 vLLM 首次发 B，会读回多少外部块？",
      answer: 1,
      choices: [["0 块", "GPU 释放后仍可从独立服务的 CPU L1 加载。"], ["4 块", "四个块仍由 LMCache 持有，新引擎可通过同一身份读回。"]],
    },
    {
      title: "重启 L1-only LMCache",
      prompt: "起初四块都写入了 CPU L1。只使用这一层的 LMCache 重启，新进程处理同一前缀，会读回多少外部块？",
      answer: 0,
      choices: [["0 块", "CPU L1 随 LMCache 进程退出而释放，下一次需要重新写入。"], ["4 块", "恢复读回需要另一个持续保有数据的层。"]],
    },
    {
      title: "重启后有可用 L2 副本",
      prompt: "四块已提交到可恢复的 L2。LMCache 重启后重新打开后端，键一致且预取成功。能读回多少外部块？",
      answer: 1,
      choices: [["0 块", "L1 为空时仍可从恢复成功的 L2 预取。"], ["4 块", "L2 预取将四块放回 L1，随后交给 worker。"]],
    },
  ], complete);
}

const counterSteps = {
  early: [
    ["A 调用返回", "A 的 KV 已算出，异步写回还在途中。", 0, 0],
    ["B 开始 lookup", "本轮示例里 A 尚未发布。B 读不到这段外部前缀。", 0, 0],
    ["A 写入完成", "四块出现在 L1。已经完成查询的 B 不会在这条时间线上重新查询。", 4, 0],
  ],
  wait: [
    ["A 调用返回", "A 的 KV 已算出，异步写回还在途中。", 0, 0],
    ["观察写入完成", "A 的 L1 写入 counter 增加四块。此时发送 B。", 4, 0],
    ["B 读回", "B 查询到四个完整块，读取结束事件增加加载计数。", 4, 4],
  ],
};

function counterTrace(root, complete) {
  const timing = selectControl("何时提交 B", [["early", "A 的生成一返回就提交"], ["wait", "等 A 的 L1 写计数增加再提交"]]);
  const view = element("div", "", "lm-stage");
  const explanation = status();
  const navigation = stepper(() => counterSteps[timing.input.value], ([title, text, writes, loads]) => {
    view.replaceChildren(
      element("strong", title),
      stats(["A 的 L1 写入增量", writes], ["B 的外部加载增量", loads]),
    );
    explanation.textContent = text;
  }, complete);

  onInput([timing], navigation.reset);
  root.append(note("模拟写回晚于生成返回的情况，逐步比较两条请求时序。"), controls(timing), view, navigation.view, explanation);
  navigation.reset();
}

export const systems = {
  "mp-trace": mpTrace,
  "apc-coverage": apcCoverage,
  "transfer-path": transferPath,
  "lru-playground": lruPlayground,
  "restart-quiz": restartQuiz,
  "counter-trace": counterTrace,
};
