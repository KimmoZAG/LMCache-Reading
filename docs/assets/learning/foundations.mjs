import { chunkExample } from "./chunk-example-data.mjs";
import { CHUNK_SIZE, packedTokenBytes } from "./chunk-inspector.mjs";
import { chunkWalkthrough } from "./chunk-walkthrough.mjs";
import {
  chunkCoverage, commonPrefix, differentKeyFields, kvBytesPerToken, parseTokenIds,
} from "./models.mjs";
import {
  actions, button, challenge, checkbox, controls, element, labelControl, note, numberControl, numberValues,
  onInput, selectControl, stats, status, stepper, strip, table,
} from "./ui.mjs";

function kvTimeline(root, complete) {
  const mode = selectControl("B 读手册时", [["cold", "没有可复用的 KV"], ["hot", "手册的 KV 已在 GPU 上"]]);
  const view = element("div");
  const explanation = status();
  const test = element("div");
  const steps = [
    "输入就绪。手册与提示共 1024 个位置，后面是 8 个位置的签到问题。",
    "处理输入（Prefill）。",
    "模型选出回答的第一个 token。它还没有作为新的输入被处理。",
    "继续生成（Decode）。处理刚选出的 token，追加它的 KV，再选出下一个 token。",
  ];
  const navigation = stepper(() => steps, (text, index) => {
    const reused = mode.input.value === "hot" ? 1024 : 0;
    const computed = index > 0 ? 1032 - reused : 0;
    view.replaceChildren(
      stats(["手册和提示", reused ? "复用 1024" : index > 0 ? "已算 1024" : "待算 1024"],
        ["签到问题", index > 0 ? "已算 8" : "待算 8"], ["已选出回答 token", Math.max(0, index - 1)]),
      strip([{value: reused, kind: "reuse"}, {value: computed, kind: "compute"}], 1032),
    );
    explanation.textContent = text + (index === 1 ? `本轮新算了 ${computed} 个输入位置。` : "");
    test.replaceChildren();
  }, () => challenge(test, "如果手册的 KV 已在 GPU 上，B 的输入有多少位置还要新算？", [
    ["1032 个", "没有复用时才要从头处理整份手册。"],
    ["8 个", "签到问题是新内容，手册的 KV 可以继续用。"],
    ["0 个", "两位读者的问题不同，仍需处理新问题。"],
  ], 1, complete), next => ["处理输入", "选出第一个回答 token", "继续生成"][steps.indexOf(next) - 1] ?? "已完成生成示例");
  onInput([mode], navigation.reset);
  root.append(controls(mode), view, navigation.view, explanation, test);
  navigation.reset();
}

function tokenEditor(label, value) {
  const input = element("input");
  input.type = "text";
  input.value = value;
  input.maxLength = 290;
  input.spellcheck = false;
  input.autocomplete = "off";
  return labelControl(label, input);
}

function tokenPair(root, complete) {
  const sharedEnd = chunkExample.prefixTokens.slice(-8).map(([id]) => id);
  const requestA = [...sharedEnd, ...chunkExample.tails.A.tokens.map(([id]) => id)];
  const requestB = [...sharedEnd, ...chunkExample.tails.B.tokens.map(([id]) => id)];
  const changedSeventh = [...requestA];
  changedSeventh[6] += 1;
  const a = tokenEditor("请求 A 末段的 token ID", requestA.join(" "));
  const b = tokenEditor("请求 B 末段的 token ID", requestB.join(" "));
  const result = element("div");
  const explanation = status();

  function render(mark) {
    let left;
    let right;
    try {
      left = parseTokenIds(a.input.value);
      right = parseTokenIds(b.input.value);
    } catch (error) {
      result.replaceChildren();
      explanation.textContent = error.message;
      return;
    }
    const prefix = commonPrefix(left, right);
    result.replaceChildren();
    for (const [request, sequence] of [["A", left], ["B", right]]) {
      const row = element("div", "", "lm-tokens");
      row.append(element("strong", request));
      sequence.forEach((token, index) => {
        const kind = index < prefix ? "reuse" : index === prefix ? "boundary" : "pending";
        row.append(element("span", token, `lm-token lm-${kind}`));
      });
      if (!sequence.length) row.append(element("span", "空序列"));
      result.append(row);
    }
    if (prefix < Math.min(left.length, right.length)) {
      explanation.textContent = `共有 ${prefix} 个前缀 token。第 ${prefix + 1} 个位置首次不同。`;
    } else {
      explanation.textContent = `共有 ${prefix} 个前缀 token，到较短序列的结尾。`;
    }
    if (mark) complete();
  }

  function loadPreset(sequence) {
    a.input.value = requestA.join(" ");
    b.input.value = sequence.join(" ");
    render(true);
  }

  onInput([a, b], () => render(true));
  const { prefixTokens, prefixText, tails } = chunkExample;
  const source = Array.from(prefixText);
  const comparison = element("div");
  const conclusion = status();
  const positions = [0, 1, 2, prefixTokens.length - 1, prefixTokens.length];
  const choices = positions.map(position => button(`位置 ${position}`, () => {
    compare(position);
    complete();
  }));

  function compare(position) {
    choices.forEach((choice, index) => choice.setAttribute("aria-pressed", String(positions[index] === position)));
    const shared = position < prefixTokens.length;
    const values = Object.entries(tails).map(([label, tail]) => {
      const [id, start, end] = shared ? prefixTokens[position] : tail.tokens[0];
      const chars = shared ? source : Array.from(tail.text);
      const piece = chars.slice(start, end).join("").replace("\n", "换行");
      return [`请求 ${label}`, `「${piece}」 · ID ${id}`];
    });
    comparison.replaceChildren(stats(...values));
    conclusion.textContent = shared
      ? `位置 ${position} 的两个编号相同。`
      : `位置 ${position} 首次不同。前面连续相同的 ${position} 个 token 就是共同前缀。`;
  }

  const encoding = element("details", "", "lm-inspect-details");
  encoding.append(
    element("summary", "编号 14880 在传输时怎样表示"),
    note(`把「请」的编号 14880 写成十六进制并补足 4 字节，高位在前，就得到 ${packedTokenBytes(prefixTokens[0][0])}。两种写法表示同一个整数。`),
  );
  const editor = element("details", "", "lm-inspect-details");
  editor.append(
    element("summary", "自己改一段编号，重新比较"),
    note("这里截取手册末尾 8 个 token，再接上各自的问题。可编辑 ID，橙色标出短序列里的第一个差异。"),
    controls(a, b),
    actions(
      button("比较原来的两个问题", () => loadPreset(requestB)),
      button("改第 7 个", () => loadPreset(changedSeventh)),
      button("增添前置 token", () => loadPreset([requestA[0] + 1, ...requestA])),
    ),
    result,
    explanation,
  );
  root.append(
    element("strong", "同一份手册，两个问题"),
    note(`A 问「${tails.A.text}」`),
    note(`B 问「${tails.B.text}」`),
    note("从开头几个位置看起，再跳到手册末尾的 1023 和问题开头的 1024。"),
    actions(...choices),
    comparison,
    conclusion,
    encoding,
    editor,
  );
  compare(0);
  render(false);
}

function chunkAlign(root, complete) {
  const walkthrough = element("section", "", "lm-chunk-walkthrough");
  walkthrough.setAttribute("aria-label", "前两块的哈希计算");
  chunkWalkthrough(walkthrough, complete);

  const prefix = numberControl("共有前缀 token", 1024, 0, 8192);
  const chunk = selectControl("LMCache chunk 大小", [[128, "128 tokens"], [256, "256 tokens"], [512, "512 tokens"]], 256);
  const results = element("div");
  const explanation = status();

  function render(mark) {
    const values = numberValues(prefix);
    if (!values) {
      results.replaceChildren();
      explanation.textContent = "请输入 0 到 8192 之间的整数 token 数。";
      return;
    }
    const [tokens] = values;
    const size = Number(chunk.input.value);
    const { chunks, covered, remainder } = chunkCoverage(tokens, size);
    results.replaceChildren(
      stats(["完整 chunk", chunks], ["整块覆盖位置", covered], ["共有但未对齐", remainder]),
      strip([{ value: covered, kind: "reuse" }, { value: remainder, kind: "boundary" }, { value: 8, kind: "compute" }]),
    );
    explanation.textContent = `共有前缀 ${tokens} 加 8 个新尾部 token，整块以外还有 ${remainder + 8} 个位置。`;
    if (mark) complete();
  }

  onInput([prefix, chunk], () => render(true));
  const presets = [255, 256, 257, 1000, 1024].map(value => button(String(value), () => {
    prefix.input.value = value;
    chunk.input.value = 256;
    render(true);
  }));
  const boundaryDetails = element("details", "", "lm-inspect-details");
  boundaryDetails.append(
    element("summary", "试算前缀长度和分块边界"),
    note("只数从开头起能放入完整块的位置。"),
    controls(prefix, chunk),
    actions(...presets),
    results,
    explanation,
  );
  root.append(walkthrough, boundaryDetails);
  render(false);
}

function hashChain(root, complete) {
  const { hashes, prefixTokens, changedHashes } = chunkExample;
  const scenarios = [
    { label: "只换问题", position: prefixTokens.length, values: hashes },
    { label: "改第 1 块的取消时限", position: 210, values: changedHashes[210] },
    { label: "改第 2 块的签到时限", position: 325, values: changedHashes[325] },
  ];
  const description = note("");
  const display = element("div", "", "lm-chain-rows");
  const explanation = status();
  const choices = scenarios.map(scenario => button(scenario.label, () => {
    render(scenario);
    complete();
  }));

  function render(scenario) {
    choices.forEach((choice, index) => choice.setAttribute("aria-pressed", String(scenario === scenarios[index])));
    const { position, values } = scenario;
    const changedBlock = Math.floor(position / CHUNK_SIZE);
    if (position === prefixTokens.length) {
      description.textContent = "B 把问题开头的「怎样」换成「超过」。差异从位置 1024 开始，落在四个完整块之后。";
    } else {
      const [id, start, end] = prefixTokens[position];
      const piece = Array.from(chunkExample.prefixText).slice(start, end).join("");
      description.textContent = `B 只替换手册位置 ${position} 的一个编号，把「${piece}」${id} 改成「三十」105134。A 仍用原手册。`;
    }
    const matched = commonPrefix(hashes, values);
    display.replaceChildren(...hashes.map((original, index) => {
      const same = original === values[index];
      const row = element("div", "", "lm-chain-row");
      const reason = element("span", "", "lm-token");
      if (same) {
        reason.classList.add("lm-reuse");
        reason.textContent = "两项输入都相同";
      } else if (index === changedBlock) {
        reason.classList.add("lm-boundary");
        reason.textContent = "本块改了 1 个编号";
      } else {
        reason.classList.add("lm-compute");
        reason.textContent = "本块编号相同，前序哈希变了";
      }
      const pair = element("div", "", "lm-chain-digests");
      pair.append(
        element("code", `A ${original.slice(0, 12)}…`),
        element("code", `B ${values[index].slice(0, 12)}…`),
      );
      row.append(element("strong", `第 ${index + 1} 块`), pair, reason);
      return row;
    }));
    explanation.textContent = `从头连续命中 ${matched} 个整块，可复用 ${matched * CHUNK_SIZE} 个位置的 KV。`;
  }

  root.append(
    actions(...choices),
    description,
    element("strong", "逐块比较 A 和 B 的哈希（各显示前 12 位）"),
    display,
    explanation,
  );
  render(scenarios[0]);
}

function keyIdentity(root, complete) {
  const choices = [
    ["model", "更换模型名", "qwen-demo-v1", "qwen-demo-v2"],
    ["rank", "更换 KV rank", "0", "1"],
    ["group", "更换对象组", "0", "1"],
    ["salt", "更换缓存域", "team-a", "team-b"],
    ["requestId", "更换请求 ID", "request-a", "request-b"],
  ].map(([key, label, original, changed]) => ({ key, label, original, changed, ...checkbox(label) }));
  const display = element("div");
  const explanation = status();

  function render(mark) {
    const baseline = { hash: chunkExample.hashes[3] };
    const variant = { ...baseline };
    const preview = baseline.hash.slice(0, 12) + "…";
    for (const choice of choices) {
      baseline[choice.key] = choice.original;
      variant[choice.key] = choice.input.checked ? choice.changed : choice.original;
    }
    const differences = differentKeyFields(baseline, variant);
    const fields = [
      ["第 4 块的哈希", preview, preview, "参与"],
      ...choices.map(choice => [choice.key, baseline[choice.key], variant[choice.key], choice.key === "requestId" ? "用于会话跟踪" : "参与"]),
    ];
    display.replaceChildren(table(["字段", "请求 A", "请求 B", "作用"], fields));
    explanation.textContent = differences.length
      ? `对象键改变。变化的身份字段为 ${differences.join("、")}。`
      : "两次查询指向同一个对象键。对象仍可读时可以复用。";
    if (mark) complete();
  }

  onInput(choices, () => render(true));
  root.append(note("保持块哈希相同，逐个变更 B 的字段。"), controls(...choices), display, explanation);
  render(false);
}

const formatSize = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });

function kvBudget(root, complete) {
  const layers = numberControl("注意力层数", 28, 1, 256);
  const heads = numberControl("KV 头数", 8, 1, 256);
  const dim = numberControl("head_dim", 128, 1, 1024);
  const dtype = selectControl("KV 每元素字节", [[1, "1 字节"], [2, "2 字节 · FP16 / BF16"], [4, "4 字节 · FP32"]], 2);
  const chunk = numberControl("每块 token", 256, 1, 2048);
  const prefix = numberControl("回填 token 上限", 1024, 0, 131072);
  const capacity = numberControl("L1 容量（MiB）", 512, 1, 262144);
  const display = element("div");
  const explanation = status();
  const items = [layers, heads, dim, chunk, prefix, capacity];

  function render(mark) {
    const values = numberValues(...items);
    if (!values) {
      display.replaceChildren();
      explanation.textContent = "为各项填写有效范围内的整数。";
      return;
    }
    const [layerCount, headCount, headDim, chunkTokens, prefixTokens, l1MiB] = values;
    const tokenBytes = kvBytesPerToken(layerCount, headCount, headDim, Number(dtype.input.value));
    const chunkMiB = tokenBytes * chunkTokens / 1024 ** 2;
    const { covered } = chunkCoverage(prefixTokens, chunkTokens);
    const usedMiB = tokenBytes * covered / 1024 ** 2;
    const slots = Math.floor(l1MiB / chunkMiB);
    display.replaceChildren(stats(
      ["每 token", `${formatSize.format(tokenBytes / 1024)} KiB`],
      ["每 chunk", `${formatSize.format(chunkMiB)} MiB`],
      ["回填载荷", `${formatSize.format(usedMiB)} MiB`],
      ["L1 理论容量", `${formatSize.format(slots)} 块`],
    ));
    explanation.textContent = `以 ${covered} 个完整块覆盖的 token 估算载荷。L1 理论容量按裸 KV 字节计算。`;
    if (mark) complete();
  }

  onInput([...items, dtype], () => render(true));
  const reset = button("用 Qwen3-0.6B 实验配置", () => {
    items.forEach((item, index) => { item.input.value = [28, 8, 128, 256, 1024, 512][index]; });
    dtype.input.value = 2;
    render(true);
  });
  root.append(note("按各层形状相同的全注意力和单一 KV 分片计算。"), controls(layers, heads, dim, dtype, chunk, prefix, capacity), actions(reset), display, explanation);
  render(false);
}

export const foundations = {
  "kv-timeline": kvTimeline,
  "token-pair": tokenPair,
  "chunk-align": chunkAlign,
  "hash-chain": hashChain,
  "key-identity": keyIdentity,
  "kv-budget": kvBudget,
};
