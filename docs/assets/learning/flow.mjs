import { chunkExample } from "./chunk-example-data.mjs";
import { CHUNK_SIZE, PAGE_SIZE, chunkInspector } from "./chunk-inspector.mjs";
import { TeachingCache } from "./models.mjs";
import { actions, button, challenge, element, note, selectControl, controls, stats, status, stepper } from "./ui.mjs";

const keys = chunkExample.hashes;
const prefix = chunkExample.prefixTokens.length;
const tail = chunkExample.tails.B.tokens.length;
const pagesPerChunk = CHUNK_SIZE / PAGE_SIZE;

export function lookupPrefix(present) {
  const cache = new TeachingCache(keys.length, false);
  cache.write(keys.filter((_, index) => present[index]));
  const count = cache.readPrefix(keys).l1;
  return { count, matched: count * CHUNK_SIZE, compute: prefix + tail - count * CHUNK_SIZE };
}

// Demonstration page IDs are a permutation, not physical addresses from a trace.
export function pageMap(block, request) {
  return Array.from({ length: pagesPerChunk }, (_, index) => {
    const logical = block * pagesPerChunk + index;
    const start = logical * PAGE_SIZE;
    const id = request === "A" ? (17 * logical + 3) % 101 : (37 * logical + 41) % 101;
    return { logical, id, start, end: start + PAGE_SIZE - 1 };
  });
}

function lane(label, values, question) {
  const row = element("div", "", "lm-flow-row");
  row.append(element("strong", label));
  const states = Array.isArray(values) ? values : keys.map(() => values);
  for (const value of [...states, question]) {
    const cell = element("span", value);
    if (["可读", "已回填", "命中", "已算"].includes(value)) cell.className = "lm-reuse";
    if (["待填", "已收集", "已分配", "在途", "写入中"].includes(value)) cell.className = "lm-compute";
    if (["缺失", "中断"].includes(value)) cell.className = "lm-boundary";
    row.append(cell);
  }
  return row;
}

function board({ a = "—", cache = "空", b = "—", question = "—", aQuestion = a }) {
  const grid = element("div", "", "lm-flow-board");
  grid.setAttribute("role", "group");
  grid.setAttribute("aria-label", "同一份手册的四块 KV 和两条请求各自的问题");
  grid.append(
    lane("每块 256 个位置", keys.map((_, i) => `第 ${i + 1} 块`), "问题尾部"),
    lane("A 的 GPU", a, aQuestion),
    lane("LMCache 内存", cache, "—"),
    lane("B 的 GPU", b, question),
  );
  return grid;
}

function picker(labels, choose) {
  const buttons = labels.map((label, index) => button(label, () => {
    buttons.forEach((item, at) => item.setAttribute("aria-pressed", String(at === index)));
    choose(index);
  }));
  buttons.forEach((item, index) => item.setAttribute("aria-pressed", String(index === 0)));
  return actions(...buttons);
}

export const mpRequestSteps = [
  { stage: "A 查缓存 · LOOKUP", detail: "A 问怎样取消预约。手册首次出现，可复用 0 个位置。", a: "空", written: 0, matched: null, loaded: 0 },
  { stage: "A 计算输入 · Prefill", detail: "GPU 计算手册和问题共 1032 个位置的 KV。", a: "已算", written: 0, matched: null, loaded: 0 },
  { stage: "A 提交写入 · STORE", detail: "本例中四块都在写入，暂时没有可读的块。", a: "已算", cache: "写入中", written: 0, matched: null, loaded: 0 },
  { stage: "A 的 STORE 完成", detail: "A 已结束，手册的四块 KV 由 LMCache 保留。", cache: "可读", written: 4, matched: null, loaded: 0 },
  { stage: "B 查缓存 · LOOKUP", detail: "B 问签到超时怎么办。四块可读，GPU 仍在等数据。", cache: "可读", b: "空", question: "待算", written: 4, matched: 1024, loaded: 0 },
  { stage: "为 B 分配空间", detail: "GPU 已分配 64 个前缀页，等待填入 KV。", cache: "可读", b: "待填", question: "待算", written: 4, matched: 1024, loaded: 0 },
  { stage: "B 读回 · RETRIEVE", detail: "四块 KV 已经回填。LMCache 中仍保有手册副本。", cache: "可读", b: "已回填", question: "待算", written: 4, matched: 1024, loaded: 4 },
  { stage: "B 计算自己的问题", detail: "B 复用手册的 1024 个位置，再算自己的 8 个位置。", cache: "可读", b: "已回填", question: "已算", written: 4, matched: 1024, loaded: 4 },
];

function mpTrace(root, complete) {
  const view = element("div");
  const detail = status();
  const test = element("div");
  const navigation = stepper(() => mpRequestSteps, step => {
    view.replaceChildren(element("strong", step.stage), board(step),
      stats(["可读块数", step.written], ["B 命中位置", step.matched ?? "未查"], ["B 已回填块数", step.loaded]));
    detail.textContent = step.detail;
    test.replaceChildren();
  }, () => challenge(test, "哪一步让 B 的 GPU 真正拿到手册的 KV？", [
    ["查缓存", "查询只确定可读范围。"], ["分配空间", "分配出的页还要填入数据。"], ["读回", "RETRIEVE 把向量放进 B 的页。"],
  ], 2, complete), next => next?.stage ?? "回放结束");
  root.append(view, detail, navigation.view, test);
  navigation.reset();
}

function blockInfo(index) {
  const start = index * CHUNK_SIZE;
  const end = start + CHUNK_SIZE - 1;
  const text = Array.from(chunkExample.prefixText);
  const from = chunkExample.prefixTokens[start][1];
  const excerpt = text.slice(from, from + 13).join("").replaceAll("\n", " ");
  const panel = element("div", "", "lm-flow-key");
  panel.append(element("strong", `第 ${index + 1} 块 · 位置 ${start}–${end}`),
    element("span", `「${excerpt}…」`), note(`对象键中的块哈希 · ${keys[index].slice(0, 12)}…`));
  return panel;
}

function pagePanel(index, request) {
  const panel = element("details", "", "lm-inspect-details");
  const mapping = pageMap(index, request);
  const grid = element("div", "", "lm-flow-pages");
  for (const page of mapping) {
    const tile = element("div");
    tile.append(element("strong", `页号 ${page.id}`), element("span", `${page.start}–${page.end}`));
    grid.append(tile);
  }
  panel.append(element("summary", `展开第 ${index + 1} 块在 ${request} 的 16 个 GPU 页`),
    note("每格上方是示例物理页号，下方是该页的输入位置。"), grid);
  return panel;
}

const blockLabels = keys.map((_, index) => `第 ${index + 1} 块`);

function lookup(root, complete, cold) {
  const present = keys.map(() => !cold);
  const result = element("div");
  const selected = element("div");
  const message = status();
  const display = element("div");
  let current = 0;
  const toggle = button("", () => {
    present[current] = !present[current];
    refresh();
  });
  const blocks = picker(blockLabels, index => {
    current = index;
    inspect();
  });

  function inspect() {
    selected.replaceChildren(blockInfo(current));
    toggle.textContent = present[current] ? `移除第 ${current + 1} 块` : `恢复第 ${current + 1} 块`;
  }

  function refresh() {
    display.replaceChildren(board({
      a: cold ? "空" : "—", cache: present.map(value => value ? "可读" : "缺失"),
      b: cold ? "—" : "空", question: cold ? "—" : "待算",
    }));
    inspect();
    result.replaceChildren();
    predict.input.value = "";
    message.textContent = "尚未查询。先预测从第 1 块开始能连续读到几块。";
  }

  const predict = selectControl("预计连续命中", [
    ["", "先选一个块数"], ...Array.from({ length: keys.length + 1 }, (_, i) => [i, `${i} 块`]),
  ]);
  const run = button("执行 LOOKUP", () => {
    if (!predict.input.value) {
      message.textContent = "先选一个块数，再执行查询来验证预测。";
      predict.input.focus();
      return;
    }
    const { count, matched, compute } = lookupPrefix(present);
    const row = present.map((value, i) => i < count ? "命中" : i === count ? "中断" : "跳过");
    result.replaceChildren(lane("连续前缀", row, "—"),
      stats(["可复用位置", matched], ["已回填 GPU", "0 块"], ["仍需计算", compute]));
    const correct = Number(predict.input.value) === count;
    const reason = count === keys.length ? "四块连续可读。" : `第 ${count + 1} 块缺失，查询在这里停止。`;
    message.textContent = (correct ? "预测正确。" : "再试一次。") + reason +
      (cold ? "现在交给 GPU 计算。" : "查询只报告范围，回填将在后面进行。");
    if (correct) complete();
  }, true);
  root.append(display, blocks, selected);
  if (!cold) root.append(actions(toggle, button("恢复全部四块", () => { present.fill(true); refresh(); })));
  predict.input.addEventListener("input", () => {
    result.replaceChildren();
    message.textContent = "预测已更新，再执行一次查询。";
  });
  root.append(controls(predict), actions(run), result, message);
  refresh();
}

function prefill(root, complete) {
  const view = element("div");
  const detail = status();
  const test = element("div");
  const run = button("在 GPU 上计算 1032 个位置", () => {
    view.replaceChildren(board({ a: "已算" }));
    detail.textContent = "手册与问题都有了 KV。最后 8 个位置只占一页的一部分。";
    run.disabled = true;
    challenge(test, "这些位置能组成几个完整的 256-token 块？", [
      ["4 块", "1024 个手册位置正好组成四块。"], ["5 块", "问题只有 8 个位置，要凑满 256 个才够下一块。"],
    ], 0, complete);
  }, true);
  view.append(board({ a: "待算" }));
  root.append(view, actions(run), detail, test);
}

function store(root, complete) {
  const view = element("div");
  const selected = element("div");
  const message = status();
  const test = element("div");
  const staged = new Set();
  let current = 0;
  let phase = "gather";
  const blocks = picker(blockLabels, index => {
    current = index;
    inspect();
  });
  const gather = button("", () => {
    staged.add(current);
    render();
  });
  const submit = button("提交 STORE", () => {
    phase = "writing";
    render();
  }, true);
  const publish = button("完成写入", () => {
    phase = "ready";
    render();
    challenge(test, "如果 B 在这次写入完成前、四块都还在途中时查询，能读到多少？", [
      ["0 块", "当时没有已发布的块。"], ["4 块", "提交后还要等 LMCache 写完。"],
    ], 0, complete);
  }, true);

  function inspect() {
    selected.replaceChildren(blockInfo(current), pagePanel(current, "A"));
    gather.textContent = staged.has(current) ? `第 ${current + 1} 块已收集` : `收集第 ${current + 1} 块的 16 页`;
    gather.disabled = staged.has(current) || phase !== "gather";
  }

  function render() {
    const state = { gather: "空", writing: "写入中", ready: "可读" }[phase];
    view.replaceChildren(board({ a: "已算", cache: state }));
    if (phase === "gather") {
      view.append(lane("临时缓冲", keys.map((_, i) => staged.has(i) ? "已收集" : "空"), "—"));
    }
    inspect();
    submit.disabled = phase !== "gather" || staged.size !== keys.length;
    publish.disabled = phase !== "writing";
    message.textContent = {
      gather: staged.size === keys.length ? "64 页已收集成四块。现在可以提交写入。" :
        `已收集 ${staged.size} / 4 块。选择尚未收集的块，再收集它的 16 页。`,
      writing: "四块已提交，仍有 0 块可读。点击「完成写入」，观察 LMCache 这一行。",
      ready: "写入完成。四块手册 KV 可读，问题尾部仍只在 A 的 GPU 上。",
    }[phase];
  }

  root.append(view, blocks, selected, actions(gather, submit, publish, button("重新写入", () => {
    staged.clear();
    phase = "gather";
    test.replaceChildren();
    render();
  })), message, test);
  const inspector = element("section", "", "lm-chunk-inspector");
  const inspectDetails = element("details", "", "lm-inspect-details");
  inspectDetails.append(element("summary", "进阶 · 从一个位置追到 KV 向量的字节范围"),
    note("这里按输入顺序从 0 标记逻辑页。上面的示例页号表示 GPU 实际分配的位置，两者通过页表对应。"), inspector);
  inspectDetails.addEventListener("toggle", () => {
    if (inspectDetails.open && !inspector.childElementCount) chunkInspector(inspector);
  });
  root.append(inspectDetails);
  render();
}

function publication(root, complete) {
  let published = false;
  let early = "未查";
  let late = "未查";
  const view = element("div");
  const message = status();
  const query = button("现在发 B 查一次", () => {
    const { count } = lookupPrefix(keys.map(() => published));
    if (published) late = count;
    else early = count;
    render();
    if (published) complete();
  }, true);
  const finish = button("让 A 写完四块", () => {
    published = true;
    render();
  });
  function render() {
    view.replaceChildren(board({ cache: published ? "可读" : "写入中" }),
      stats(["写入增量（块）", published ? 4 : 0], ["写完前查询（块）", early], ["写完后查询（块）", late]));
    finish.disabled = published || early === "未查";
    query.disabled = (published ? late : early) !== "未查";
    message.textContent = early === "未查" ? "先在写入途中发一次 B。" :
      !published ? "这次只查到 0 块。现在让 A 写完。" :
      late === "未查" ? "写完了。第一次结果仍是 0 块，再发一条相同的 B 对比。" :
      "新请求查到 4 块。两次查询都还没有把 KV 搬进 GPU。";
  }
  root.append(view, actions(query, finish, button("重做对照", () => {
    published = false;
    early = late = "未查";
    render();
  })), message);
  render();
}

function allocate(root, complete) {
  const view = element("div");
  const detail = element("div");
  const test = element("div");
  function compare(index) {
    const a = pageMap(index, "A")[0];
    const b = pageMap(index, "B")[0];
    detail.replaceChildren(note(`位置 ${a.start}–${a.end} 在 A 用的是页号 ${a.id}。B 为它们分到页号 ${b.id}，现在里面还没有 KV。`),
      pagePanel(index, "B"));
  }
  view.append(board({ cache: "可读", b: "空", question: "待算" }));
  root.append(view, test, detail);
  challenge(test, "只给命中的 1024 个位置分配空间，每页 16 个位置，要多少页？", [
    ["4 页", "4 是手册的块数，一块还需要 16 页。"],
    ["16 页", "这只能放下第 1 块。"],
    ["64 页", "64 页已分配。点选一块，看看 B 会把它放到哪里。"],
  ], 2, () => {
    detail.replaceChildren();
    test.querySelectorAll("button").forEach(item => { item.disabled = true; });
    view.replaceChildren(board({ cache: "可读", b: "待填", question: "待算" }), picker(blockLabels, compare));
    compare(0);
    complete();
  });
}

function retrieve(root, complete) {
  const scenario = selectControl("查询结果", [["full", "四块连续命中"], ["gap", "第 3 块缺失"]]);
  const view = element("div");
  const selected = element("div");
  const message = status();
  const test = element("div");
  const filled = new Set();
  let current, pending, present, match, done;
  const blocks = picker(blockLabels, index => {
    current = index;
    render();
  });
  const read = button("", () => {
    pending = current;
    render();
  }, true);
  const fill = button("", () => {
    filled.add(pending);
    pending = null;
    render();
  }, true);
  const compute = button("计算剩余位置", () => {
    if (filled.size < match.count) {
      message.textContent = `还有 ${match.count - filled.size} 块命中的 KV 没有回填。先把它们放进 B 的 GPU 页。`;
      return;
    }
    done = true;
    render();
    challenge(test, "这次 GPU 新算了多少个输入位置？", [
      ["8 个", match.count === keys.length ? "四块回填后只需算问题。" : "只回填了两块，还要计算后半份手册。"],
      ["520 个", match.count === keys.length ? "本轮四块都已回填，后半份手册也能复用。" : "从第 3 块算到问题末尾，共 512 + 8 个位置。"],
      ["1032 个", "这是假设完全没有复用的计算量。"],
    ], match.count === keys.length ? 0 : 1, complete);
  });

  function render() {
    const eligible = current < match.count;
    const state = keys.map((_, i) => i >= match.count ? (done ? "已算" : "待算") :
      filled.has(i) ? "已回填" : i === pending ? "在途" : "待填");
    view.replaceChildren(board({ cache: present.map(value => value ? "可读" : "缺失"), b: state, question: done ? "已算" : "待算" }),
      stats(["命中位置", match.matched], ["已回填位置", filled.size * CHUNK_SIZE], ["已填前缀页", filled.size * pagesPerChunk]));
    selected.replaceChildren(blockInfo(current));
    if (eligible) selected.append(pagePanel(current, "B"));
    for (const block of blocks.children) block.disabled = pending !== null;
    read.disabled = !eligible || pending !== null || filled.has(current);
    read.textContent = `读取第 ${current + 1} 块`;
    fill.disabled = pending === null;
    fill.textContent = pending === null ? "回填到 GPU" : `回填第 ${pending + 1} 块的 16 页`;
    compute.disabled = done;
    message.textContent = done ? "计算结束。对照 B 的 GPU，区分已回填和已算的位置。" :
      pending !== null ? `第 ${pending + 1} 块已读出，仍在途中。按 B 的页号回填。` :
      filled.size === match.count ? "命中的块已全部就位，可以计算剩余位置。" :
      !eligible ? "第 3 块断开了前缀。即使第 4 块可读，这次也不能单独取它。" :
      filled.has(current) ? "这块已经回填，选择下一个待填的块。" : "先从 LMCache 读取选中的块，再把 KV 放进 B 的 16 页。";
  }

  function reset() {
    present = keys.map((_, i) => scenario.input.value === "full" || i !== 2);
    match = lookupPrefix(present);
    filled.clear();
    pending = null;
    done = false;
    test.replaceChildren();
    blocks.firstElementChild.click();
  }

  root.append(controls(scenario), view, blocks, selected, actions(read, fill, compute, button("重新读回", reset)), message, test);
  scenario.input.addEventListener("input", reset);
  reset();
}

export const flow = {
  "mp-trace": mpTrace,
  "lookup-cold": (root, complete) => lookup(root, complete, true),
  "prefill-kv": prefill,
  "store-chunks": store,
  "counter-trace": publication,
  "lookup-prefix": (root, complete) => lookup(root, complete, false),
  "allocate-pages": allocate,
  "retrieve-chunks": retrieve,
};
