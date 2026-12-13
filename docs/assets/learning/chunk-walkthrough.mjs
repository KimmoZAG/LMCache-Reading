import { chunkExample } from "./chunk-example-data.mjs";
import { CHUNK_SIZE } from "./chunk-inspector.mjs";
import { element, note, stats, stepper } from "./ui.mjs";

function hashDiagram(index, ids) {
  const { hashes } = chunkExample;
  const start = index * CHUNK_SIZE;
  const name = `第 ${index + 1} 块`;
  const diagram = element("div", "", "lm-hash-diagram");
  const previous = element("div", "", "lm-hash-previous");
  previous.append(
    element("span", index === 0 ? "固定的起始值" : `第 ${index} 块传来的哈希`),
    element("strong", index === 0 ? "从这里开始" : hashes[index - 1].slice(0, 12) + "…"),
  );
  const block = element("div", "", "lm-hash-block");
  block.append(
    element("strong", `${name} · 位置 ${start}–${start + CHUNK_SIZE - 1}`),
    element("code", `${ids.slice(0, 3).join("  ")}  …  ${ids.at(-1)}`),
    element("span", "按原顺序排列的 256 个 token ID"),
  );
  const result = element("div", "", "lm-hash-result");
  result.append(
    element("strong", `${name}的哈希`),
    element("code", hashes[index].slice(0, 12) + "…"),
    element("span", `取决于位置 0–${start + CHUNK_SIZE - 1}`),
  );
  diagram.append(previous, element("strong", "＋"), block);
  const group = element("div");
  group.append(diagram, element("p", "↓  两项一起交给 BLAKE3 计算一次", "lm-hash-arrow"), result);
  return group;
}

export function chunkWalkthrough(root, complete) {
  const { prefixTokens, hashes, tails } = chunkExample;
  const inputLength = prefixTokens.length + tails.A.tokens.length;
  const title = element("h4", "", "lm-walkthrough-title");
  title.setAttribute("aria-live", "polite");
  const content = element("div");

  function showHashes({ index }) {
    const details = element("details", "", "lm-inspect-details");
    const ids = prefixTokens.slice(index * CHUNK_SIZE, (index + 1) * CHUNK_SIZE).map(([id]) => id);
    details.append(
      element("summary", "核对本块的全部 256 个编号和完整哈希"),
      element("pre", ids.join(" "), "lm-inspect-source"),
      note("这 256 个编号连同前序值一起算出下面这一个 32 字节的结果。"),
      element("code", hashes[index], "lm-inspect-hash"),
    );
    const explanation = index === 0
      ? "开头三个编号来自「请」「阅读」「下面」。省略号代表这一块中间的 252 个编号，计算时全部用上。"
      : "第 1 块的完整哈希和第 2 块的 256 个编号一起参与计算。图中只显示哈希的前 12 位。";
    content.replaceChildren(note(explanation), hashDiagram(index, ids), details);
  }

  function showOperation({ explanation, written, outcome }) {
    content.replaceChildren(
      note(explanation),
      stats(
        ["第 1 块的哈希（节选）", hashes[0].slice(0, 12) + "…"],
        ["缓存里第 1 块的内容", written ? "位置 0–255 的 K/V 向量" : "空"],
        ["这一步的结果", outcome],
      ),
    );
  }

  const steps = [
    { title: "第 1 块 · 256 个编号算出一个块哈希", index: 0, show: showHashes },
    { action: "把这个哈希传给第 2 块", title: "第 2 块 · 接上第 1 块的哈希", index: 1, show: showHashes },
    {
      action: "A 查缓存 · LOOKUP",
      title: "A 第一次查，缓存为空",
      explanation: `A 问「${tails.A.text}」四个完整块各有一个哈希。用每个块的哈希和模型等信息组成查找用的键。LOOKUP 从头检查哪些块已经有 KV，这次 GPU 需要计算全部 ${inputLength} 个位置。`,
      written: false,
      outcome: "0 个位置可复用",
      show: showOperation,
    },
    {
      action: "A 写入 KV · STORE",
      title: "A 算完后，把四块 KV 存起来",
      explanation: "STORE 按刚才的四个键，分别写入 GPU 算出的 K/V 向量。每块保存 256 个位置的计算结果。最后 8 个问题 token 留在整块之外。",
      written: true,
      outcome: `${hashes.length} 个完整块已写入`,
      show: showOperation,
    },
    {
      action: "B 查缓存 · LOOKUP",
      title: "B 用相同的键查到四块 KV",
      explanation: `B 问「${tails.B.text}」问题从位置 1024 开始变化。在此之前，四块的编号和前序哈希都相同。模型和缓存配置也相同，所以 LOOKUP 能找到 A 写入的四块。`,
      written: true,
      outcome: `${prefixTokens.length} 个位置可复用`,
      show: showOperation,
    },
    {
      action: "B 读回 KV · RETRIEVE",
      title: "B 把四块 KV 读回 GPU",
      explanation: `RETRIEVE 将这四个块的 K/V 向量放入 B 的 GPU 空间。B 接着计算自己的 ${tails.B.tokens.length} 个问题 token。`,
      written: true,
      outcome: `${hashes.length} 个完整块已回填 GPU`,
      show: showOperation,
    },
  ];
  const navigation = stepper(() => steps, step => {
    title.textContent = step.title;
    step.show(step);
  }, complete, next => next?.action ?? "演示完成");
  root.append(title, content, navigation.view);
  navigation.reset();
}
