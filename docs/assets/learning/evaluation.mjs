import { benchmarkRows, cacheEconomics, median, reorderedDocuments, scheduleRequests } from "./models.mjs";
import {
  actions, button, controls, element, labelControl, note, numberControl, numberValues, onInput, quiz,
  selectControl, stats, status, strip, table,
} from "./ui.mjs";

const format = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });

function benchmarkReplay(root, complete) {
  const request = selectControl("请求类型", [["cold", "A · 冷请求"], ["shared", "B · 共享前缀"], ["changed", "C · 改首 token"]], "shared");
  const sample = selectControl("选择样本", [["all", "三轮中位数"], [42, "Seed 42"], [43, "Seed 43"], [44, "Seed 44"]]);
  const comparison = element("div");
  const explanation = status();

  function render(mark) {
    const allRows = benchmarkRows(request.input.value);
    const rows = allRows.filter(row => sample.input.value === "all" || row.seed === Number(sample.input.value));
    const baseline = median(rows.map(row => row.baseline));
    const mp = median(rows.map(row => row.mp));
    const max = Math.max(baseline, mp);
    const [first] = rows;
    comparison.replaceChildren(
      stats(["纯 vLLM", `${format.format(baseline)} ms`], ["MP inline", `${format.format(mp)} ms`], ["每请求外部加载", `${first.loaded} 块`]),
      table(["路径", "耗时（同一比例尺）"], [
        ["纯 vLLM", strip([{ value: baseline, kind: "gpu" }], max)],
        ["MP inline", strip([{ value: mp, kind: "reuse" }], max)],
      ]),
      table(["Seed", "纯 vLLM（ms）", "MP inline（ms）", "MP 加载"], rows.map(row => [
        row.seed, row.baseline.toFixed(1), row.mp.toFixed(1), row.loaded,
      ])),
    );
    const delta = mp - baseline;
    explanation.textContent = `MP 与基线的差值为 ${format.format(delta)} ms。负值表示更快，正值表示耗时增加。`;
    if (mark) complete();
  }

  onInput([request, sample], () => render(true));
  root.append(note("回放实测样本。单卡 WSL2、dummy 权重、同一组 token ID 和 inline 路径。"), controls(request, sample), comparison, explanation);
  render(false);
}

function breakEven(root, complete) {
  const rate = numberControl("外部缓存命中率（%）", 60, 0, 100, { type: "range" });
  const saved = numberControl("命中省下的 prefill（ms）", 120, 0, 2000, { step: "any" });
  const read = numberControl("命中读回成本（ms）", 35, 0, 2000, { step: "any" });
  const lookup = numberControl("每次查询成本（ms）", 5, 0, 2000, { step: "any" });
  const write = numberControl("未命中写入成本（ms）", 10, 0, 2000, { step: "any" });
  const inputs = [rate, saved, read, lookup, write];
  const display = element("div");
  const explanation = status();

  function render(mark) {
    const values = numberValues(...inputs);
    if (!values) {
      display.replaceChildren();
      explanation.textContent = "填写 0 到 2000 ms 之间的耗时。";
      return;
    }
    const [ratePct, prefillSaved, readMs, lookupMs, writeMs] = values;
    rate.input.setAttribute("aria-valuetext", `${ratePct}%`);
    const { gain, threshold } = cacheEconomics(ratePct / 100, prefillSaved, readMs, lookupMs, writeMs);
    display.replaceChildren(stats(
      ["当前命中率", `${ratePct}%`],
      ["平均节省", `${format.format(gain)} ms`],
      ["盈亏平衡命中率", threshold === null ? "此配置无正收益区间" : `${format.format(threshold * 100)}%`],
    ));
    explanation.textContent = gain > 0 ? "按当前假设，复用降低平均延迟。" : gain < 0 ? "按当前假设，复用增加平均延迟。" : "按当前假设，平均延迟持平。";
    if (mark) complete();
  }

  onInput(inputs, () => render(true));
  root.append(note("假设同等排队与输出条件。命中节省 prefill，查询和关键路径读写消耗时间。"), controls(...inputs), display, explanation);
  render(false);
}

function diagnosis(root, complete) {
  quiz(root, [
    {
      title: "一改模板就冷了",
      prompt: "请求 B 没有加载，前缀文本看上去相同。你刚更新了聊天模板。优先核对什么？",
      answer: 1,
      choices: [
        ["加倍 L1 容量", "先确认变化的是输入身份还是 L1 驻留。"],
        ["逐位置比较渲染后的 token ID", "角色标记、开头与分隔符会影响真正的前缀。"],
        ["调整采样温度", "温度影响采样，首先检查同一模型的输入序列。"],
      ],
    },
    {
      title: "加载计数有时超出预测",
      prompt: "探针预计 B 读 4 块，聚合指标差值偶尔是 8，同一实例还有其他调用者。先做哪个对照？",
      answer: 0,
      choices: [
        ["用专用实例或匹配请求 ID", "聚合 counter 会包含其他 worker。隔离流量或关联日志后再归因。"],
        ["把 chunk 大小改为一半", "这会同时改掉预计块数和底层行为，无法直接定位聚合来源。"],
        ["给每条请求换模型", "模型身份改变会引入新的缓存域，原问题仍需要按请求归因。"],
      ],
    },
    {
      title: "命中依旧慢",
      prompt: "B 每次都加载 4 块，延迟仍比纯 vLLM 高。下一组证据应从哪里取？",
      answer: 2,
      choices: [
        ["只统计总命中率", "命中率无法告诉你读回是否比重新计算便宜。"],
        ["只看生成结果长度", "当前输出长度一样，还需要看请求的时间线。"],
        ["比较同输入下的读回耗时和重算基线", "结合载荷、retrieve 时间和请求计时，定位在关键路径上的成本。"],
      ],
    },
  ], complete);
}

function timeline(row, span) {
  const parts = [
    { value: row.start, kind: "gap" },
    { value: row.prefillEnd - row.start, kind: "compute" },
  ];
  if (row.handoffStart !== undefined) {
    parts.push(
      { value: row.handoffStart - row.prefillEnd, kind: "gap" },
      { value: row.handoffEnd - row.handoffStart, kind: "boundary" },
      { value: row.decodeStart - row.handoffEnd, kind: "gap" },
    );
  }
  parts.push({ value: row.end - row.decodeStart, kind: "gpu" });
  const bar = strip(parts, span);
  const line = element("div", "", "lm-chart-line");
  line.append(bar, element("span", `${row.end} ms 完成`));
  return line;
}

function pdScheduler(root, complete) {
  const gap = numberControl("请求到达间隔（ms）", 30, 0, 500);
  const prefill = numberControl("每条 prefill（ms）", 80, 1, 1000);
  const handoff = numberControl("每条交接（ms）", 20, 0, 1000);
  const decode = numberControl("每条 decode（ms）", 120, 1, 1000);
  const inputs = [gap, prefill, handoff, decode];
  const display = element("div");
  const explanation = status();

  function render(mark) {
    const values = numberValues(...inputs);
    if (!values) {
      display.replaceChildren();
      explanation.textContent = "按控件允许的范围填写整数耗时。";
      return;
    }
    const { mixed, split } = scheduleRequests(4, ...values);
    const mixedEnd = mixed.at(-1).end;
    const splitEnd = split.at(-1).end;
    const span = Math.max(mixedEnd, splitEnd);
    const bars = mixed.map((row, index) => [`请求 ${index + 1}`, timeline(row, span), timeline(split[index], span)]);
    const waits = mixed.map((row, index) => [
      `请求 ${index + 1}`, row.arrival, row.decodeStart - row.arrival, split[index].decodeStart - row.arrival,
    ]);
    display.replaceChildren(
      stats(["混部全部完成", `${mixedEnd} ms`], ["分离全部完成", `${splitEnd} ms`]),
      table(["请求", "串行混部", "P/D 流水"], bars),
      table(["请求", "到达（ms）", "混部至 decode（ms）", "P/D 至 decode（ms）"], waits),
    );
    explanation.textContent = `此次分离时第 4 条请求于 ${splitEnd} ms 完成。调高交接成本，观察网络什么时候积压。`;
    if (mark) complete();
  }

  onInput(inputs, () => render(true));
  root.append(
    note("简化队列。混部用一条串行执行线，分离用独立 prefill、链路和 decode 三段。两种资源模型用于跟踪阶段与等待。"),
    controls(...inputs),
    note("时间线颜色依次表示黄色 prefill、橙色交接、蓝色 decode。数字以第一个请求抵达为起点。"),
    display,
    explanation,
  );
  render(false);
}

function ragReorder(root, complete) {
  const reference = ["D1", "D2", "D3"];
  const sizes = { D1: 256, D2: 512, D3: 256 };
  let order = [...reference];
  const selected = selectControl("要移动的文档", reference.map(id => [id, `${id} · ${sizes[id]} tokens`]), "D2");
  const board = element("div");
  const explanation = status();
  const previous = button("前移一位", () => move(-1));
  const next = button("后移一位", () => move(1));

  function move(direction) {
    const from = order.indexOf(selected.input.value);
    const to = from + direction;
    if (to < 0 || to >= order.length) return;
    [order[from], order[to]] = [order[to], order[from]];
    draw(true);
  }

  function draw(mark) {
    const { count, prefixTokens, candidateTokens } = reorderedDocuments(reference, order, sizes, 256);
    const position = order.indexOf(selected.input.value);
    previous.disabled = position === 0;
    next.disabled = position === order.length - 1;
    const row = element("div", "", "lm-tokens");
    row.append(element("span", "S · 256", "lm-token lm-reuse"));
    for (const [index, id] of order.entries()) {
      row.append(element("span", `${id} · ${sizes[id]}`, `lm-token lm-${index < count ? "reuse" : "boundary"}`));
    }
    board.replaceChildren(
      row,
      stats(["普通共享前缀", `${prefixTokens} tokens`], ["移动后仍重复的非前缀片段", `${candidateTokens} tokens`]),
    );
    explanation.textContent = candidateTokens
      ? "橙色片段在 A 中出现过，进入 CacheBlend 的候选范围。实际复用量由重算与上下文处理决定。"
      : "文档次序相同，普通前缀缓存已覆盖系统前缀和三份文档。";
    if (mark) complete();
  }

  onInput([selected], () => draw(false));
  root.append(
    note("A 的顺序是 S → D1 → D2 → D3。B 的问题尾巴总是变化，下面只显示问题之前的文档。"),
    controls(selected),
    actions(previous, next, button("交换 D1 / D2", () => {
      order = ["D2", "D1", "D3"];
      draw(true);
    }), button("恢复 A 的顺序", () => {
      order = [...reference];
      draw(true);
    })),
    board,
    explanation,
  );
  draw(false);
}

const trialScenarios = {
  apc: ["同一引擎反复处理长前缀", "vLLM 的 APC", "APC 关闭的同机请求", "GPU 命中 token 与首 token 时间"],
  mp: ["重复前缀分散到多个 vLLM 实例", "APC + LMCache CPU L1", "相同路由下的 APC", "外部加载块数、重启对照和首 token 时间"],
  l2: ["热数据超过 CPU 内存，隔一段时间会回访", "L1 + 单个 L2 adapter", "同容量 L1-only", "L2 写入完成、读回来源和存储尾延迟"],
  pd: ["长 prefill 抢占 decode 的服务时间", "P/D 分离", "同等 GPU 预算的混部", "交接耗时、失败率与输出 token 间隔"],
  blend: ["RAG 文档重复，检索次序经常改变", "CacheBlend", "普通前缀与全量 prefill", "非前缀复用量、重算 token 和回答质量"],
};

function trialPlan(root, complete) {
  const workload = selectControl("工作负载", Object.entries(trialScenarios).map(([key, [name]]) => [key, name]), "mp");
  const metric = selectControl("首要指标", [["p95 TTFT", "p95 TTFT"], ["p95 ITL", "p95 ITL"], ["p95 端到端延迟", "p95 端到端延迟"]]);
  const target = numberControl("目标上限（ms）", 500, 1, 60000);
  const sampleSize = numberControl("每组样本数", 100, 1, 100000);
  const output = element("textarea");
  output.rows = 8;
  output.readOnly = true;
  const result = element("div");
  result.hidden = true;
  const explanation = status();

  function generate() {
    const values = numberValues(target, sampleSize);
    if (!values) {
      explanation.textContent = "请填写有效的目标延迟和样本数。";
      return;
    }
    const [budget, count] = values;
    const [scenario, test, baseline, evidence] = trialScenarios[workload.input.value];
    output.value = [
      "LMCache 试点卡",
      `场景 · ${scenario}`,
      `对照组 · ${baseline}`,
      `接入组 · ${test}`,
      `目标 · ${metric.input.value} ≤ ${budget} ms，每组 ${count} 条请求`,
      "控制 · 固定模型、模板、输入流量、输出长度与并发，记录冷/热状态。",
      `证据 · ${evidence}。`,
      "对照 · 共享前缀和改首 token 各取一组，核对命中与重算。",
    ].join("\n");
    result.hidden = false;
    explanation.textContent = "试点卡已生成，复制后可填入自己的环境与实测结果。";
    complete();
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(output.value);
      explanation.textContent = "试点卡已复制。";
    } catch {
      output.focus();
      output.select();
      explanation.textContent = "已选中试点卡，可以用系统快捷键复制。";
    }
  }

  const card = labelControl("生成的试点卡", output);
  result.append(card.field, actions(button("复制试点卡", copy)));
  onInput([workload, metric, target, sampleSize], () => {
    result.hidden = true;
    explanation.textContent = "";
  });
  root.append(controls(workload, metric, target, sampleSize), actions(button("生成试点卡", generate, true)), result, explanation);
}

export const evaluation = {
  "benchmark-replay": benchmarkReplay,
  "break-even": breakEven,
  "diagnosis": diagnosis,
  "pd-scheduler": pdScheduler,
  "rag-reorder": ragReorder,
  "trial-plan": trialPlan,
};
