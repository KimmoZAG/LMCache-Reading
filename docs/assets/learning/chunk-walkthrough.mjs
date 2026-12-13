import { chunkExample } from "./chunk-example-data.mjs";
import { CHUNK_SIZE } from "./chunk-inspector.mjs";
import { challenge, element, note, stepper } from "./ui.mjs";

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
  const { prefixTokens, hashes } = chunkExample;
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

  const test = element("div");
  const steps = ["第 1 块 · 从起始值开始", "第 2 块 · 接上第 1 块的哈希"];
  const navigation = stepper(() => steps, (label, index) => {
    title.textContent = label;
    showHashes({ index });
    test.replaceChildren();
  }, () => challenge(test, "第 2 块的哈希由什么算出？", [
    ["最后一个 token ID", "这只描述一个词表项，无法代表前面的内容。"],
    ["第 2 块的 256 个编号", "还缺第 1 块传下来的值。"],
    ["前一块的哈希和本块的 256 个编号", "第 2 块的结果包含了前两块的上下文。"],
  ], 2, complete), next => next ? "把这个哈希传给第 2 块" : "已传给第 2 块");
  root.append(title, content, navigation.view, test);
  navigation.reset();
}
