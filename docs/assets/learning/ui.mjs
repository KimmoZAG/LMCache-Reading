export function element(tag, text = "", className = "") {
  const node = document.createElement(tag);
  if (text !== "") node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function button(label, action, primary = false) {
  const node = element("button", label, primary ? "lm-button lm-primary" : "lm-button");
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

export function labelControl(label, input) {
  const field = element("label", "", "lm-field");
  field.append(element("span", label), input);
  return { field, input };
}

export function selectControl(label, options, selected = options[0][0]) {
  const select = element("select");
  for (const [value, caption] of options) {
    const option = element("option", caption);
    option.value = value;
    select.append(option);
  }
  select.value = selected;
  return labelControl(label, select);
}

export function numberControl(label, value, min, max, options = {}) {
  const input = element("input");
  input.type = options.type ?? "number";
  input.min = min;
  input.max = max;
  input.step = options.step ?? 1;
  input.value = value;
  input.required = true;
  return labelControl(label, input);
}

export function checkbox(label, checked = false) {
  const input = element("input");
  input.type = "checkbox";
  input.checked = checked;
  const field = element("label", "", "lm-check");
  field.append(input, element("span", label));
  return { field, input };
}

export function controls(...items) {
  const group = element("div", "", "lm-controls");
  group.append(...items.map(item => item.field));
  return group;
}

export function onInput(items, listener) {
  for (const item of items) item.input.addEventListener("input", listener);
}

export function numberValues(...items) {
  const fields = items.map(item => item.input);
  if (fields.some(input => !input.validity.valid || !Number.isFinite(input.valueAsNumber))) return null;
  return fields.map(input => input.valueAsNumber);
}

export function actions(...items) {
  const group = element("div", "", "lm-actions");
  group.append(...items);
  return group;
}

export function status(message = "") {
  const node = element("p", message, "lm-status");
  node.setAttribute("role", "status");
  return node;
}

export function note(message) {
  return element("p", message, "lm-note");
}

export function stats(...values) {
  const grid = element("dl", "", "lm-stats");
  for (const [label, value] of values) {
    const card = element("div");
    card.append(element("dt", label), element("dd", value));
    grid.append(card);
  }
  return grid;
}

export function strip(parts, total = parts.reduce((sum, item) => sum + item.value, 0)) {
  const bar = element("div", "", "lm-strip");
  bar.setAttribute("aria-hidden", "true");
  for (const { value, kind } of parts) {
    if (!value) continue;
    const segment = element("span", "", `lm-fill lm-${kind}`);
    segment.style.flexBasis = `${(value / total) * 100}%`;
    bar.append(segment);
  }
  return bar;
}

export function table(headers, rows) {
  const wrapper = element("div", "", "lm-table");
  const result = element("table");
  const head = element("thead");
  const headRow = element("tr");
  for (const header of headers) {
    const th = element("th", header);
    th.scope = "col";
    headRow.append(th);
  }
  head.append(headRow);
  const body = element("tbody");
  for (const row of rows) {
    const tr = element("tr");
    row.forEach((value, index) => {
      const cell = element(index === 0 ? "th" : "td");
      if (index === 0) cell.scope = "row";
      if (value instanceof Node) cell.append(value);
      else cell.textContent = value;
      tr.append(cell);
    });
    body.append(tr);
  }
  result.append(head, body);
  wrapper.append(result);
  return wrapper;
}

export function stepper(getSteps, render, complete, nextLabel = () => "下一步") {
  let index = 0;
  const counter = element("span", "", "lm-step-count");
  const previous = button("上一步", () => {
    index -= 1;
    update();
  });
  const next = button("下一步", () => {
    index += 1;
    update();
    if (next.disabled) complete();
  }, true);

  function update() {
    const steps = getSteps();
    previous.disabled = index === 0;
    next.disabled = index === steps.length - 1;
    next.textContent = nextLabel(steps[index + 1]);
    counter.textContent = `第 ${index + 1} 步 / 共 ${steps.length} 步`;
    render(steps[index], index);
  }

  return {
    view: actions(previous, next, counter),
    reset() {
      index = 0;
      update();
    },
  };
}

export function quiz(root, scenarios, complete) {
  const scenario = selectControl("练习情景", scenarios.map((item, index) => [index, item.title]));
  const prompt = element("p");
  const choices = element("div", "", "lm-choices");
  const feedback = status();
  const tally = note("");
  const solved = new Set();

  function show() {
    const index = Number(scenario.input.value);
    const item = scenarios[index];
    prompt.textContent = item.prompt;
    feedback.textContent = "";
    choices.replaceChildren();
    item.choices.forEach(([title, explanation], choiceIdx) => {
      const option = button(title, () => {
        const correct = choiceIdx === item.answer;
        if (correct) solved.add(index);
        for (const sibling of choices.children) {
          sibling.setAttribute("aria-pressed", String(sibling === option));
        }
        feedback.textContent = `${correct ? "判断正确" : "再想一步"}。${explanation}`;
        tally.textContent = `已答对 ${solved.size} / ${scenarios.length} 个情景`;
        if (solved.size === scenarios.length) complete();
      });
      option.setAttribute("aria-pressed", "false");
      choices.append(option);
    });
    tally.textContent = `已答对 ${solved.size} / ${scenarios.length} 个情景`;
  }

  onInput([scenario], show);
  root.append(controls(scenario), prompt, choices, feedback, tally);
  show();
}

export function challenge(root, question, choices, answer, complete) {
  const response = status();
  const options = choices.map(([label, reason], index) => button(label, () => {
    const correct = index === answer;
    response.textContent = (correct ? "答对了。" : "再看一眼图。") + reason;
    options.forEach((item, at) => item.setAttribute("aria-pressed", String(at === index)));
    if (correct) complete();
  }));
  root.replaceChildren(element("strong", question), actions(...options), response);
}
