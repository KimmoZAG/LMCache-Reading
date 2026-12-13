import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { chunkExample } from "../docs/assets/learning/chunk-example-data.mjs";
import { kvHeadSlice, packedTokenBytes, tokenLocation } from "../docs/assets/learning/chunk-inspector.mjs";
import { evaluation } from "../docs/assets/learning/evaluation.mjs";
import { foundations } from "../docs/assets/learning/foundations.mjs";
import {
  benchmarkRows, cacheEconomics, chunkCoverage, commonPrefix, differentKeyFields, kvBytesPerToken,
  median, parseTokenIds, promotePrefix, reorderedDocuments, scheduleRequests, TeachingCache,
} from "../docs/assets/learning/models.mjs";
import { lookupPrefix, mpRequestSteps, pageMap } from "../docs/assets/learning/flow.mjs";
import { systems } from "../docs/assets/learning/systems.mjs";

test("every registered exercise has a linked section and a unique catalog entry", () => {
  const modules = { ...foundations, ...systems, ...evaluation };
  const catalog = readFileSync(new URL("../docs/interactive.md", import.meta.url), "utf8");
  const entries = [...catalog.matchAll(/\]\(([^#)]+)#([^)\s]+)\)\{ data-lm-link="([^"]+)" \}/g)];
  assert.equal(entries.length, 24);
  assert.deepEqual(entries.map(([, , , id]) => id).sort(), Object.keys(modules).sort());

  for (const [, path, anchor, id] of entries) {
    const chapter = readFileSync(new URL(`../docs/${path}`, import.meta.url), "utf8");
    assert.equal(anchor, id);
    assert.ok(chapter.includes(`{ #${anchor} }`), path);
    assert.equal(chapter.split(`data-lm-module="${id}"`).length, 2, path);
  }
});

test("the prefix comparison accepts token separators and stops at the first change", () => {
  assert.deepEqual(parseTokenIds("1， 2, 3  4294967295"), [1, 2, 3, 4294967295]);
  assert.deepEqual(parseTokenIds(" "), []);
  assert.throws(() => parseTokenIds("1 -9"), RangeError);
  assert.throws(() => parseTokenIds("4294967296"), RangeError);
  assert.throws(() => parseTokenIds("1 ".repeat(25)), RangeError);
  assert.equal(commonPrefix([1, 2, 3], [9, 2, 3]), 0);
  assert.equal(commonPrefix([1, 2, 3], [1, 2]), 2);
  assert.deepEqual(chunkCoverage(1000, 256), { chunks: 3, covered: 768, remainder: 232 });
  assert.deepEqual(chunkCoverage(1024, 256), { chunks: 4, covered: 1024, remainder: 0 });
});

test("the study room requests split into four shared chunks and separate question tails", () => {
  const { prefixText, prefixTokens, hashes, tails } = chunkExample;
  const prefixChars = Array.from(prefixText);
  const opening = prefixTokens.slice(0, 3)
    .map(([id, start, end]) => [prefixChars.slice(start, end).join(""), id]);
  assert.deepEqual(opening, [["请", 14880], ["阅读", 101113], ["下面", 100431]]);
  const shared = prefixTokens.map(([id]) => id);
  const requestA = [...shared, ...tails.A.tokens.map(([id]) => id)];
  const requestB = [...shared, ...tails.B.tokens.map(([id]) => id)];
  assert.equal(requestA.length, 1032);
  assert.equal(requestB.length, 1032);
  assert.equal(commonPrefix(requestA, requestB), 1024);
  assert.equal(hashes.length, 4);
  assert.equal(new Set(hashes).size, 4);
  assert.ok(hashes.every(hash => /^[a-f0-9]{64}$/u.test(hash)));
  assert.equal(hashes[0].slice(0, 12), "b833017e10c0");
  assert.deepEqual([requestA[1024], requestB[1024]], [102066, 100381]);

  for (const { text, tokens } of [{ text: prefixText, tokens: prefixTokens }, ...Object.values(tails)]) {
    const length = Array.from(text).length;
    for (const [id, start, end] of tokens) {
      assert.ok(Number.isInteger(id) && id >= 0 && id < 151936);
      assert.ok(Number.isInteger(start) && Number.isInteger(end) && 0 <= start && start < end && end <= length);
    }
  }

  const homepage = readFileSync(new URL("../docs/index.md", import.meta.url), "utf8");
  for (const { text } of Object.values(tails)) assert.ok(homepage.includes(text));
});

test("changing one manual ID alters its block hash and every later digest", () => {
  const { prefixTokens, hashes, changedHashes } = chunkExample;
  assert.equal(prefixTokens[210][0], 104294);
  assert.equal(prefixTokens[325][0], 101510);
  for (const [position, variant] of Object.entries(changedHashes)) {
    const firstChanged = Math.floor(Number(position) / 256);
    assert.equal(variant.length, hashes.length);
    assert.equal(commonPrefix(hashes, variant), firstChanged);
    for (let index = firstChanged; index < hashes.length; index += 1) {
      assert.match(variant[index], /^[a-f0-9]{64}$/u);
      assert.notEqual(variant[index], hashes[index]);
    }
  }
});

test("the chunk viewer separates wire IDs, GPU pages and FP16 KV bytes", () => {
  assert.equal(packedTokenBytes(14880), "00 00 3A 20");
  assert.equal(packedTokenBytes(102066), "00 01 8E B2");
  assert.deepEqual(tokenLocation(255), { page: 15, pageSlot: 15, chunkSlot: 255 });
  assert.deepEqual(tokenLocation(256), { page: 16, pageSlot: 0, chunkSlot: 0 });
  assert.deepEqual(tokenLocation(1024), { page: 64, pageSlot: 0, chunkSlot: 0 });
  assert.deepEqual(kvHeadSlice(0, 0, 0, 0), { start: 0, end: 128, firstByte: 0, endByte: 256 });
  assert.equal(kvHeadSlice(1, 0, 0, 0).firstByte, 14 * 1024 ** 2);
  assert.equal(kvHeadSlice(1, 27, 255, 7).endByte, 28 * 1024 ** 2);
});

test("request ID is distinct from the five stored key fields", () => {
  const original = { hash: "h4", model: "demo", rank: 0, group: 0, salt: "a", requestId: "1" };
  assert.deepEqual(differentKeyFields(original, { ...original, requestId: "2" }), []);
  assert.deepEqual(differentKeyFields(original, { ...original, salt: "b", rank: 1 }), ["rank", "salt"]);
});

test("the capacity and GPU coverage controls reproduce the documented Qwen example", () => {
  const perToken = kvBytesPerToken(28, 8, 128, 2);
  assert.equal(perToken, 112 * 1024);
  assert.equal(perToken * 256, 28 * 1024 ** 2);
  assert.deepEqual(promotePrefix(1032, 1024, 512, 1024), { gpu: 512, external: 512, compute: 8 });
  assert.deepEqual(promotePrefix(1032, 1024, 1024, 256), { gpu: 1024, external: 0, compute: 8 });
});

test("L2 can recover a missing leading block and survive the modelled cache restart", () => {
  const a = ["A0", "A1"];
  const pressure = ["C0", "C1", "C2"];
  for (const keepL2 of [false, true]) {
    const cache = new TeachingCache(4, keepL2);
    cache.write(a);
    assert.deepEqual(cache.readPrefix(a), { l1: 2, l2: 0 });
    cache.write(pressure);
    assert.deepEqual(Array.from(cache.l1), ["A1", ...pressure]);
    assert.deepEqual(cache.readPrefix(a), keepL2 ? { l1: 1, l2: 1 } : { l1: 0, l2: 0 });
    cache.restart();
    assert.deepEqual(cache.readPrefix(a), keepL2 ? { l1: 0, l2: 2 } : { l1: 0, l2: 0 });
  }
});

test("the replay retains the measured median and the gain model handles an uneconomic path", () => {
  const shared = benchmarkRows("shared");
  assert.equal(median(shared.map(row => row.baseline)), 57.4);
  assert.equal(median(shared.map(row => row.mp)), 1633.5);
  assert.deepEqual(shared.map(row => row.loaded), [4, 4, 4]);
  assert.deepEqual(cacheEconomics(0.6, 120, 35, 5, 10), { gain: 42, threshold: 15 / 95 });
  assert.equal(cacheEconomics(1, 10, 20, 5, 0).threshold, null);
});

test("P/D reserves the handoff and decode stages before another request can use them", () => {
  const { mixed, split } = scheduleRequests(4, 30, 80, 20, 120);
  assert.equal(mixed.at(-1).end, 800);
  assert.equal(split.at(-1).end, 580);
  assert.equal(split[1].decodeStart, split[0].end);
  const slowLink = scheduleRequests(2, 0, 80, 240, 120).split;
  assert.equal(slowLink[1].handoffStart, slowLink[0].handoffEnd);
});

test("swapping document order preserves candidate fragments and shrinks the true prefix", () => {
  const original = ["D1", "D2", "D3"];
  assert.deepEqual(reorderedDocuments(original, ["D2", "D1", "D3"], { D1: 256, D2: 512, D3: 256 }, 256), {
    count: 0, prefixTokens: 256, candidateTokens: 1024,
  });
});


test("the MP exercise publishes A before B looks up, then retrieves before B computes", () => {
  assert.deepEqual(mpRequestSteps.map(({ written, matched, loaded }) => [written, matched, loaded]), [
    [0, null, 0],
    [0, null, 0],
    [0, null, 0],
    [4, null, 0],
    [4, 1024, 0],
    [4, 1024, 0],
    [4, 1024, 4],
    [4, 1024, 4],
  ]);
  assert.match(mpRequestSteps[3].stage, /STORE/u);
  assert.match(mpRequestSteps[4].stage, /LOOKUP/u);
  assert.match(mpRequestSteps[6].stage, /RETRIEVE/u);
});

test("LOOKUP stops at the first missing chunk for every subset of the manual", () => {
  for (let mask = 0; mask < 16; mask++) {
    const present = Array.from({length: 4}, (_, index) => Boolean(mask & (1 << index)));
    const count = [...present, false].indexOf(false);
    assert.deepEqual(lookupPrefix(present), { count, matched: count * 256, compute: 1032 - count * 256 });
  }
});

test("STORE and RETRIEVE cover the same input positions with separate page maps", () => {
  for (const request of ["A", "B"]) {
    const pages = [0, 1, 2, 3].flatMap(index => pageMap(index, request));
    assert.equal(pages.length, 64);
    assert.equal(new Set(pages.map(page => page.id)).size, 64);
    pages.forEach(({ logical, start, end }, i) => {
      assert.deepEqual([logical, start, end], [i, i * 16, i * 16 + 15]);
    });
  }
  assert.deepEqual(pageMap(0, "A").map(p => p.id).filter((_, i) => [0, 1, 15].includes(i)), [3, 20, 56]);
  assert.equal(pageMap(0, "B")[0].id, 41);
});
