import { chunkExample } from "./chunk-example-data.mjs";
import { CHUNK_SIZE, packedTokenBytes } from "./chunk-inspector.mjs";
import { actions, button, element, note, stats, stepper } from "./ui.mjs";

export function chunkWalkthrough(root, complete) {
  const { prefixText, prefixTokens, hashes, tails } = chunkExample;
  const source = Array.from(prefixText);
  const inputLength = prefixTokens.length + tails.A.tokens.length;
  const k0Hash = `${hashes[0].slice(0, 12)}…`;
  const title = element("h4", "", "lm-walkthrough-title");
  title.setAttribute("aria-live", "polite");
  const content = element("div");
  let openingPosition = 0;

  function showTokens() {
    const selected = element("div");
    selected.setAttribute("aria-live", "polite");
    const pieces = prefixTokens.slice(0, 3).map(([, start, end]) => source.slice(start, end).join(""));
    const choices = pieces.map((piece, position) => button(piece, () => select(position)));

    function select(position) {
      openingPosition = position;
      choices.forEach((choice, index) => choice.setAttribute("aria-pressed", String(index === position)));
      selected.replaceChildren(stats(
        ["文本片段", `「${pieces[position]}」`],
        ["Qwen3 词表编号（token ID）", prefixTokens[position][0]],
        ["在这次输入中的位置（从 0 开始）", position],
      ));
    }

    const picker = actions(...choices);
    picker.setAttribute("role", "group");
    picker.setAttribute("aria-label", "请选择「请阅读下面」里的一个片段");
    content.replaceChildren(
      note("两条请求都从「请阅读下面」开始。Qwen3-0.6B 的分词器切出三个片段，点一下就能看到它在词表里的编号。"),
      picker,
      selected,
    );
    select(openingPosition);
  }

  function showHashes() {
    const formula = element("div");
    const choices = [0, 1].map(index => button(`K${index}`, () => select(index)));
    const picker = actions(...choices);
    picker.setAttribute("role", "group");
    picker.setAttribute("aria-label", "比较前两个完整 chunk");

    function select(index) {
      choices.forEach((choice, at) => choice.setAttribute("aria-pressed", String(at === index)));
      const chunk = `K${index}`;
      const position = index === 0 ? openingPosition : CHUNK_SIZE;
      const [id, start, end] = prefixTokens[position];
      const piece = source.slice(start, end).join("");
      const [previousLabel, previousValue] = index === 0
        ? ["前序输入", "第一块用固定起始哈希"]
        : ["前序输入 · K0 块哈希", k0Hash];
      const result = element("p", "", "lm-hash-result");
      result.setAttribute("role", "status");
      result.append(element("strong", `${chunk} 的块哈希`), element("code", `${hashes[index].slice(0, 12)}…`));
      const fullHash = element("details", "", "lm-inspect-details");
      fullHash.append(
        element("summary", `展开 ${chunk} 的完整块哈希（32 字节）`),
        element("code", hashes[index], "lm-inspect-hash"),
      );
      formula.replaceChildren(
        stats(
          [`「${piece}」的 token ID`, id],
          ["同一个编号写成 4 字节", packedTokenBytes(id)],
        ),
        note(`上面这 4 字节先放高位（大端），排在 ${chunk} 编号序列的第 ${position % CHUNK_SIZE + 1} 位。`),
        stats(
          [previousLabel, previousValue],
          [`${chunk} 的编号序列`, `${CHUNK_SIZE} 个 ID × 4 字节，共 1024 字节`],
        ),
        note("BLAKE3 先读前序哈希，再读本块所有编号的字节，得到本块的哈希。"),
        result,
        fullHash,
      );
    }

    content.replaceChildren(
      note("每个完整 chunk 是一段连续的 256 个 token 位置。点 K1 可以看到它怎样接上 K0 的结果。"),
      picker,
      formula,
    );
    select(0);
  }

  function showOperation({ explanation, written, outcome }) {
    content.replaceChildren(
      note(explanation),
      stats(
        ["跟踪的 K0 块哈希", k0Hash],
        ["LMCache 内存里 K0 的内容", written ? "第 0–255 个位置的 K/V 向量" : "空"],
        ["这一步的结果", outcome],
      ),
    );
  }

  const operations = [
    {
      action: "发起 A 的 LOOKUP",
      title: "A 查缓存时，K0 还没有写入",
      explanation: `A 问「${tails.A.text}」LMCache 用 K0 的块哈希等字段组成对象键，检查有没有对应的 KV。此时缓存为空，GPU 需要计算 A 的全部 ${inputLength} 个位置。`,
      written: false,
      outcome: "0 个位置可复用",
    },
    {
      action: "计算 KV，再执行 STORE",
      title: "A 算完 KV，STORE 写入缓存",
      explanation: "模型已经算出 A 的 K/V 向量。STORE 沿用刚才查询的对象键，把 K0 对应位置的向量写进 LMCache。K1 到 K3 也按各自的键写入。",
      written: true,
      outcome: `${hashes.length} 个完整块已写入`,
    },
    {
      action: "发起 B 的 LOOKUP",
      title: "B 查到 A 留下的整块 KV",
      explanation: `B 问「${tails.B.text}」手册开头的编号相同，四个整块的哈希也相同。在相同的模型和缓存配置下，B 用同一组键找到 A 写入的 KV。LOOKUP 报告可复用的连续范围。`,
      written: true,
      outcome: `${prefixTokens.length} 个位置可复用`,
    },
    {
      action: "读回 B 的 KV",
      title: "B 通过 RETRIEVE 把 KV 放回 GPU",
      explanation: `RETRIEVE 将这四个块的 K/V 向量放入 B 的 GPU 空间。B 接着计算自己的 ${tails.B.tokens.length} 个问题 token。`,
      written: true,
      outcome: `${hashes.length} 个完整块已回填 GPU`,
    },
  ];
  const steps = [
    { title: "从原文片段找到词表编号", show: showTokens },
    { action: "用编号算块哈希", title: "整块编号怎样变成一个哈希", show: showHashes },
    ...operations.map(step => ({ ...step, show: showOperation })),
  ];
  const navigation = stepper(() => steps, step => {
    title.textContent = step.title;
    step.show(step);
  }, complete, next => next?.action ?? "演示完成");
  root.append(title, content, navigation.view);
  navigation.reset();
}
