import { foundations } from "./foundations.mjs";
import { systems } from "./systems.mjs";
import { evaluation } from "./evaluation.mjs";
import { element } from "./ui.mjs";

const modules = { ...foundations, ...systems, ...evaluation };
const total = Object.keys(modules).length;
const storageKey = "lmcache-reading.learn-progress.v1";
const panels = new Map();
const links = Array.from(document.querySelectorAll("[data-lm-link]"));
const progress = document.querySelector("[data-lm-progress]");
let completed = readProgress();

function readProgress() {
  try {
    const ids = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    return new Set(Array.isArray(ids) ? ids.filter(id => typeof id === "string" && Object.hasOwn(modules, id)) : []);
  } catch {
    return new Set();
  }
}

function renderProgress() {
  for (const [id, badge] of panels) badge.hidden = !completed.has(id);
  for (const link of links) {
    const done = completed.has(link.dataset.lmLink);
    link.classList.toggle("lm-done-link", done);
    if (done) link.setAttribute("aria-label", `${link.textContent.trim()}，已完成`);
    else link.removeAttribute("aria-label");
  }
  if (!progress) return;

  const label = element("strong", `已完成 ${completed.size} / ${total} 个模块`);
  const track = element("progress");
  track.max = total;
  track.value = completed.size;
  track.setAttribute("aria-label", "互动练习进度");
  const next = links.find(link => !completed.has(link.dataset.lmLink));
  progress.replaceChildren(label, track);
  if (next) {
    const resume = element("a", `继续 · ${next.textContent.trim()}`, "lm-button lm-primary");
    resume.href = next.href;
    progress.append(resume);
  }
  progress.hidden = false;
}

function complete(id) {
  if (completed.has(id)) return;
  for (const existing of readProgress()) completed.add(existing);
  completed.add(id);
  try {
    localStorage.setItem(storageKey, JSON.stringify([...completed]));
  } catch {
    // The exercises still run when browser storage is unavailable.
  }
  renderProgress();
}

for (const root of document.querySelectorAll("[data-lm-module]")) {
  const id = root.dataset.lmModule;
  if (!Object.hasOwn(modules, id)) continue;
  const content = element("div", "", "lm-content");
  const completedBadge = element("p", "练习已完成", "lm-completion");
  completedBadge.hidden = true;
  try {
    modules[id](content, () => complete(id));
    root.replaceChildren(content, completedBadge);
    root.dataset.lmReady = "true";
    panels.set(id, completedBadge);
  } catch (error) {
    root.replaceChildren(element("p", "练习加载失败。刷新页面后可重试。", "lm-status"));
    console.error(`Failed to mount learning module ${id}`, error);
  }
}

if (panels.size || progress) {
  renderProgress();
  window.addEventListener("storage", event => {
    if (event.key !== storageKey) return;
    completed = readProgress();
    renderProgress();
  });
  window.addEventListener("pageshow", event => {
    if (!event.persisted) return;
    for (const id of readProgress()) completed.add(id);
    renderProgress();
  });
}
