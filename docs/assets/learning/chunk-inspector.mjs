import { chunkExample } from "./chunk-example-data.mjs";
import { kvBytesPerToken } from "./models.mjs";
import { button, controls, element, note, onInput, selectControl, stats, status } from "./ui.mjs";

export const CHUNK_SIZE = 256;
const PAGE_SIZE = 16;
const LAYERS = 28;
const KV_HEADS = 8;
const HEAD_DIM = 128;
const ELEMENT_BYTES = 2;
const HIDDEN_SIZE = KV_HEADS * HEAD_DIM;
const PREFIX_SIZE = chunkExample.prefixTokens.length;
const CHUNK_BYTES = kvBytesPerToken(LAYERS, KV_HEADS, HEAD_DIM, ELEMENT_BYTES) * CHUNK_SIZE;
const format = new Intl.NumberFormat("zh-CN");

export function tokenLocation(position) {
  return {
    page: Math.floor(position / PAGE_SIZE),
    pageSlot: position % PAGE_SIZE,
    chunkSlot: position % CHUNK_SIZE,
  };
}

export function packedTokenBytes(tokenId) {
  return tokenId.toString(16).padStart(8, "0").match(/../g).join(" ").toUpperCase();
}

export function kvHeadSlice(plane, layer, chunkSlot, head) {
  const start = head * HEAD_DIM;
  const end = start + HEAD_DIM;
  const elementsBefore = ((plane * LAYERS + layer) * CHUNK_SIZE + chunkSlot) * HIDDEN_SIZE;
  return {
    start,
    end,
    firstByte: (elementsBefore + start) * ELEMENT_BYTES,
    endByte: (elementsBefore + end) * ELEMENT_BYTES,
  };
}

function displayPiece(piece) {
  return piece.replace(/\n/g, "↵").replace(/ /g, "␠") || "∅";
}

function tile(title, caption, label, onClick, kind) {
  const control = button("", onClick);
  control.classList.add("lm-inspect-tile", kind);
  control.append(element("strong", title), element("span", caption));
  control.setAttribute("aria-label", label);
  control.setAttribute("aria-pressed", "false");
  return control;
}

function selectTile(tiles, index) {
  tiles.forEach((control, at) => control.setAttribute("aria-pressed", String(at === index)));
}

export function chunkInspector(root, complete) {
  const { prefixText, prefixTokens, hashes, tails } = chunkExample;
  const prompt = {
    shared: { chars: Array.from(prefixText), tokens: prefixTokens, start: 0 },
    A: { chars: Array.from(tails.A.text), tokens: tails.A.tokens, start: PREFIX_SIZE },
    B: { chars: Array.from(tails.B.text), tokens: tails.B.tokens, start: PREFIX_SIZE },
  };

  const tracks = element("div", "", "lm-inspect-tracks");
  const chunkTiles = {};
  const selection = status();
  const pages = element("div", "", "lm-inspect-grid lm-inspect-pages");
  pages.setAttribute("role", "group");
  pages.setAttribute("aria-label", "GPU 逻辑页");
  const pageText = element("p", "", "lm-inspect-excerpt");
  const tokens = element("div", "", "lm-inspect-grid lm-inspect-tokens");
  tokens.setAttribute("role", "group");
  tokens.setAttribute("aria-label", "当前页的 token");
  const tokenData = element("div");
  const tensorPanel = element("div", "", "lm-inspect-tensor");
  const hashDetails = element("details", "", "lm-inspect-details");
  const hashText = element("code", "", "lm-inspect-hash");
  const hashLabel = element("summary");
  hashDetails.append(
    hashLabel,
    note("下方结果属于整块的 256 个位置。切换页或点选原文片段时，仍在查看同一块。"),
    hashText,
  );
  const plane = selectControl("张量分量", [[0, "K"], [1, "V"]]);
  const layer = selectControl("层", Array.from({ length: LAYERS }, (_, index) => [index, String(index)]));
  const head = selectControl("KV 头", Array.from({ length: KV_HEADS }, (_, index) => [index, String(index)]));
  const tensorSlice = element("code");
  const byteRange = status();
  tensorPanel.append(
    element("strong", "STORE 写进 L1 的 K/V 向量"),
    note("形状 [2, 28, 256, 1024] 对应 K/V、层、块内位置、8 个 KV 头的连续分量。每个 FP16 元素占 2 字节。"),
    controls(plane, layer, head),
    tensorSlice,
    byteRange,
  );

  let chunkStart = 0;
  let chunkEnd = 0;
  let pageStart = 0;
  let selectedPosition = 0;
  let pageTiles = [];
  let tokenTiles = [];
  let segment = prompt.shared;

  function readToken(position) {
    const [id, start, end] = segment.tokens[position - segment.start];
    return { id, piece: segment.chars.slice(start, end).join("") };
  }

  function showSlice() {
    if (segment !== prompt.shared) return;
    const { chunkSlot } = tokenLocation(selectedPosition);
    const axes = [plane, layer, head].map(field => Number(field.input.value));
    const [selectedPlane, selectedLayer, selectedHead] = axes;
    const slice = kvHeadSlice(selectedPlane, selectedLayer, chunkSlot, selectedHead);
    tensorSlice.textContent = `tensor[${selectedPlane}, ${selectedLayer}, ${chunkSlot}, ${slice.start}:${slice.end}]`;
    byteRange.textContent = `对象内字节 [${format.format(slice.firstByte)}, ${format.format(slice.endByte)})，共 ${slice.endByte - slice.firstByte} 字节。`;
  }

  function showToken(position) {
    selectedPosition = position;
    selectTile(tokenTiles, position - pageStart);
    const { id, piece } = readToken(position);
    const { page, pageSlot, chunkSlot } = tokenLocation(position);
    const wire = note("所选 token 的编号用 4 字节表示为 ");
    wire.append(element("code", packedTokenBytes(id)));
    tokenData.replaceChildren(
      stats(
        ["输入位置", position],
        ["片段 → 词表编号", `「${displayPiece(piece)}」→ ${id}`],
        ["GPU 逻辑页 / 页内格", `${page} / ${pageSlot}`],
        ["L1 块内位置", segment === prompt.shared ? chunkSlot : "这个尾部由模型计算"],
      ),
      wire,
    );
    showSlice();
  }

  function showPage(index) {
    selectTile(pageTiles, index);
    pageStart = chunkStart + index * PAGE_SIZE;
    const pageEnd = Math.min(pageStart + PAGE_SIZE, chunkEnd);
    const [first, last] = [pageStart, pageEnd - 1].map(at => segment.tokens[at - segment.start]);
    pageText.textContent = displayPiece(segment.chars.slice(first[1], last[2]).join(""));
    tokenTiles = [];
    for (let position = pageStart; position < pageEnd; position += 1) {
      const { id, piece } = readToken(position);
      const shown = displayPiece(piece);
      tokenTiles.push(tile(shown, String(id), `位置 ${position}，${shown}，ID ${id}`, () => {
        showToken(position);
        complete();
      }, "lm-inspect-token"));
    }
    tokens.replaceChildren(...tokenTiles);
    showToken(pageStart);
  }

  function showChunk(label, index) {
    const tail = index === hashes.length;
    segment = tail ? prompt[label] : prompt.shared;
    chunkStart = index * CHUNK_SIZE;
    chunkEnd = tail ? PREFIX_SIZE + segment.tokens.length : chunkStart + CHUNK_SIZE;
    for (const [row, tiles] of Object.entries(chunkTiles)) {
      selectTile(tiles, row === label ? index : -1);
    }

    const pageCount = Math.ceil((chunkEnd - chunkStart) / PAGE_SIZE);
    selection.textContent = tail
      ? `${label} 的问题尾部，位置 [${chunkStart}, ${chunkEnd})。LOOKUP 以完整的 256 个位置为一块。尾部的 ${segment.tokens.length} 个位置由各自的请求计算。`
      : `${label} · 第 ${index + 1} 块，位置 [${chunkStart}, ${chunkEnd})，由 ${pageCount} 个 GPU 页承载。A 写入的 KV 供 B 读回，这个 L1 对象占 ${CHUNK_BYTES / 1024 ** 2} MiB。`;
    tensorPanel.hidden = tail;
    hashDetails.hidden = tail;
    if (!tail) {
      hashDetails.open = false;
      hashLabel.textContent = `第 ${index + 1} 块的完整哈希 · ${hashes[index].slice(0, 12)}…`;
      hashText.textContent = hashes[index];
    }
    pageTiles = Array.from({ length: pageCount }, (_, at) => {
      const start = chunkStart + at * PAGE_SIZE;
      const end = Math.min(chunkEnd, start + PAGE_SIZE) - 1;
      const page = tokenLocation(start).page;
      return tile(`页 ${page}`, `${start}–${end}`, `GPU 逻辑页 ${page}，位置 ${start} 至 ${end}`, () => showPage(at), "lm-inspect-page");
    });
    pages.replaceChildren(...pageTiles);
    showPage(0);
  }

  for (const [label, tail] of Object.entries(tails)) {
    const row = element("div");
    row.append(element("strong", `${label} · ${tail.text}`, "lm-inspect-request"));
    const blocks = element("div", "", "lm-inspect-grid lm-inspect-chunks");
    blocks.setAttribute("role", "group");
    blocks.setAttribute("aria-label", `请求 ${label} 的分块`);
    chunkTiles[label] = Array.from({ length: hashes.length + 1 }, (_, index) => {
      const isTail = index === hashes.length;
      const start = index * CHUNK_SIZE;
      const count = isTail ? tail.tokens.length : CHUNK_SIZE;
      const title = isTail ? "尾部" : `第 ${index + 1} 块`;
      const range = `${start}–${start + count - 1}`;
      return tile(title, range, `${label} 的${title}，位置 ${range}`, () => {
        showChunk(label, index);
        complete();
      }, isTail ? "lm-inspect-tail" : "lm-inspect-shared");
    });
    blocks.append(...chunkTiles[label]);
    row.append(blocks);
    tracks.append(row);
  }

  const legend = element("div", "", "lm-inspect-legend");
  legend.append(
    element("span", "共享整块 · 256 token", "lm-token lm-reuse"),
    element("span", "问题尾部 · 8 token", "lm-token lm-compute"),
  );
  const fullText = element("details", "", "lm-inspect-details");
  fullText.append(element("summary", "查看两条请求共用的完整手册（1024 token）"), element("pre", prefixText, "lm-inspect-source"));
  const detail = element("div", "", "lm-inspect-detail");
  detail.append(
    selection,
    hashDetails,
    element("strong", "GPU 逻辑页 · 每页 16 个位置"),
    pages,
    pageText,
    tokens,
    tokenData,
    tensorPanel,
  );
  root.append(
    note("点一个 chunk，再选一个 GPU 页和页内的 token。每页存 16 个位置的 KV，完整块用 16 页。图中的页号是请求内的顺序，实际 GPU block 由 vLLM 分配。"),
    legend,
    tracks,
    fullText,
    detail,
  );
  onInput([plane, layer, head], showSlice);
  showChunk("A", 0);
}
