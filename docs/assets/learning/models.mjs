export function parseTokenIds(input) {
  const parts = input.trim().split(/[\s,，]+/u).filter(Boolean);
  if (parts.length > 24 || parts.some(part => !/^\d+$/u.test(part) || Number(part) > 0xffffffff)) {
    throw new RangeError("每组最多 24 个整数 token ID，范围为 0 到 4294967295。");
  }
  return parts.map(Number);
}

export function commonPrefix(left, right) {
  let length = 0;
  while (length < left.length && length < right.length && left[length] === right[length]) {
    length += 1;
  }
  return length;
}

export function chunkCoverage(prefixTokens, chunkSize) {
  const chunks = Math.floor(prefixTokens / chunkSize);
  const covered = chunks * chunkSize;
  return { chunks, covered, remainder: prefixTokens - covered };
}

export const identityFields = ["hash", "model", "rank", "group", "salt"];

export function differentKeyFields(left, right) {
  return identityFields.filter(field => left[field] !== right[field]);
}

export function kvBytesPerToken(layers, heads, headDim, elementBytes) {
  return 2 * layers * heads * headDim * elementBytes;
}

export function promotePrefix(promptTokens, alignedPrefix, gpuTokens, availableExternal) {
  const external = Math.min(availableExternal, alignedPrefix - gpuTokens);
  return { gpu: gpuTokens, external, compute: promptTokens - gpuTokens - external };
}

export class TeachingCache {
  constructor(capacity, keepL2) {
    this.capacity = capacity;
    this.l1 = new Set();
    this.l2 = keepL2 ? new Set() : null;
  }

  touch(key) {
    this.l1.delete(key);
    this.l1.add(key);
    if (this.l1.size > this.capacity) this.l1.delete(this.l1.values().next().value);
  }

  write(keys) {
    for (const key of keys) {
      this.touch(key);
      this.l2?.add(key);
    }
  }

  readPrefix(keys) {
    let l1 = 0;
    const staged = [];
    for (const key of keys) {
      if (this.l1.has(key)) {
        this.touch(key);
        l1 += 1;
      } else if (this.l2?.has(key)) {
        staged.push(key);
      } else {
        break;
      }
    }

    // Stage after the scan so the required L1 chunks are touched before promotion.
    for (const key of staged) this.touch(key);
    return { l1, l2: staged.length };
  }

  restart() {
    this.l1.clear();
  }
}

const observedSamples = [
  { seed: 42, cold: [57.5, 79.4], shared: [57.4, 1633.5], changed: [50.1, 64.5] },
  { seed: 43, cold: [55.3, 67.0], shared: [55.4, 1377.6], changed: [57.6, 66.3] },
  { seed: 44, cold: [54.2, 62.3], shared: [59.9, 1698.7], changed: [52.7, 61.8] },
];

export function benchmarkRows(request) {
  const loaded = request === "shared" ? 4 : 0;
  return observedSamples.map(sample => {
    const [baseline, mp] = sample[request];
    return { seed: sample.seed, baseline, mp, loaded };
  });
}

export function median(values) {
  const ordered = [...values].sort((a, b) => a - b);
  const lower = Math.floor((ordered.length - 1) / 2);
  const upper = Math.floor(ordered.length / 2);
  return (ordered[lower] + ordered[upper]) / 2;
}

export function cacheEconomics(p, saved, read, lookup, missWrite) {
  const slope = saved - read + missWrite;
  const fixedCost = lookup + missWrite;
  const gain = p * slope - fixedCost;
  const threshold = slope > fixedCost ? fixedCost / slope : null;
  return { gain, threshold };
}

export function scheduleRequests(count, gap, prefill, handoff, decode) {
  let monoFree = 0;
  let prefillFree = 0;
  let linkFree = 0;
  let decodeFree = 0;
  const mixed = [];
  const split = [];

  for (let i = 0; i < count; i += 1) {
    const arrival = i * gap;
    const mixedStart = Math.max(arrival, monoFree);
    const mixedDecode = mixedStart + prefill;
    monoFree = mixedDecode + decode;
    mixed.push({ arrival, start: mixedStart, prefillEnd: mixedDecode, decodeStart: mixedDecode, end: monoFree });

    const start = Math.max(arrival, prefillFree);
    prefillFree = start + prefill;
    const handoffStart = Math.max(prefillFree, linkFree);
    linkFree = handoffStart + handoff;
    const decodeStart = Math.max(linkFree, decodeFree);
    decodeFree = decodeStart + decode;
    split.push({
      arrival,
      start,
      prefillEnd: prefillFree,
      handoffStart,
      handoffEnd: linkFree,
      decodeStart,
      end: decodeFree,
    });
  }
  return { mixed, split };
}

export function reorderedDocuments(reference, current, sizes, systemTokens) {
  const count = commonPrefix(reference, current);
  const prefixTokens = current.slice(0, count).reduce((sum, id) => sum + sizes[id], systemTokens);
  const candidateTokens = current.slice(count).filter(id => reference.includes(id))
    .reduce((sum, id) => sum + sizes[id], 0);
  return { count, prefixTokens, candidateTokens };
}
