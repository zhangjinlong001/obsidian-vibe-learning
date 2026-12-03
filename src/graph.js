"use strict";

// Pure graph compiler. Links in the note body have already been resolved by the vault.
const ROLES = ["问题", "基础", "对象", "构造", "前提", "证明", "结论", "应用"];
const READING = ["笔记引用", "定义分项", "同名语境", "审读引用"];
const groups = [
  ["问题", "提问", "障碍", "question", "problem", "motivation"],
  ["基础", "定义", "基本定义", "概念", "原理", "通用原理", "foundation", "concept", "definition", "principle"],
  ["对象", "研究对象", "object", "model"],
  ["构造", "方法", "步骤", "construction", "method", "procedure"],
  ["前提", "假设", "引理", "prerequisite", "premise", "assumption", "lemma"],
  ["证明", "论证", "论证步骤", "proof", "argument", "evidence"],
  ["结论", "定理", "命题", "推论", "结果", "公式", "result", "conclusion", "theorem", "proposition", "corollary"],
  ["应用", "例子", "示例", "算例", "反例", "用例", "example", "application", "counterexample"]
];
const rolesByName = new Map(groups.flatMap(names => names.map(name => [name, names[0]])));
const roleOf = key => rolesByName.get(key.toLowerCase());
const list = v => v == null ? [] : Array.isArray(v) ? v : [v];
const text = v => typeof v === "string" || typeof v === "number" ? String(v).trim() : "";
const strings = v => [...new Set(list(v).map(text).filter(Boolean))];
const stem = path => path.replace(/\.md$/i, "");
const basename = path => stem(path).split("/").pop();
const pair = (a, b) => JSON.stringify([a, b]);
const stableId = (...parts) => parts.map(encodeURIComponent).join(":");

function parseLink(value) {
  const ref = value && typeof value === "object" ? value : {};
  const raw = text(ref.path ?? value).replace(/^!?\[\[(.*)\]\]$/, "$1");
  const [target, label] = raw.split("|");
  const hash = target.indexOf("#");
  const path = (hash < 0 ? target : target.slice(0, hash)).trim();
  const anchor = text(ref.anchor || (hash < 0 ? "" : target.slice(hash + 1))).replace(/^#/, "");
  return { path, anchor, label: text(ref.label || label) || [basename(path), anchor].filter(Boolean).join(" · ") };
}

function preview(body) {
  // Keep formula and code blocks intact, even when the first paragraph is long.
  const value = text(body).replace(/^# [^\n]*\n+/, "");
  if (value.length <= 550) return value;
  let math = false, fence = "", length = 0;
  for (const line of value.split("\n")) {
    const mark = line.trimStart().match(/^(\x60{3,}|~{3,})/)?.[1];
    if (mark && !math) {
      if (!fence) fence = mark;
      else if (mark.startsWith(fence)) fence = "";
    }
    if (!fence && (line.match(/\$\$/g) || []).length % 2) math = !math;
    if (length >= 380 && !line.trim() && !math && !fence) return value.slice(0, length).trimEnd() + "\n\n…";
    length += line.length + 1;
  }
  return value;
}

function score(node, role, weight, reason) {
  if (node.weights[role] < weight) {
    node.weights[role] = weight;
    node.reasons[role] = reason;
  }
}

function makeNode(note, id) {
  const f = note.frontmatter;
  const kind = text(f.kind || f.type) || "笔记";
  const role = roleOf(kind);
  const pool = f.pool == null ? role === "基础" : /^(true|1|yes|是)$/i.test(String(f.pool));
  const node = {
    id, title: text(f.title) || basename(note.path), kind, path: note.path, anchor: "",
    papers: strings([...list(f.paper), ...list(f.papers)]),
    aliases: strings(f.aliases ?? f.alias), pool, locator: text(f.locator) || note.path,
    summary: text(f.summary) || preview(note.body), refs: [],
    weights: Object.fromEntries(ROLES.map(key => [key, 0])), reasons: {}
  };
  if (pool) score(node, "基础", 100, "此笔记已加入可复用的基础知识池。");
  if (role) score(node, role, role === "前提" ? 85 : 100, "笔记类别为「" + kind + "」。");
  else if (!pool) score(node, "对象", 35, "普通笔记暂作为研究对象显示，可自行指定角色。");
  if (/^(引理|lemma)$/i.test(kind)) score(node, "结论", 65, "引理本身也是一项结论。");
  return node;
}

function buildGraph(notes) {
  const warnings = [], edges = [], records = [], relations = [];
  const byId = new Map(), byPath = new Map(), names = new Map(), duplicates = new Set();
  const candidates = new Map(), edgeIds = new Set(), connected = new Set(), skipped = new Set();
  const warn = (note, message) => warnings.push(note.path + " · " + message);
  for (const input of notes) {
    const note = { ...input, frontmatter: input.frontmatter || {}, links: list(input.links).map(parseLink) };
    const f = note.frontmatter;
    if (!text(note.path)) { warnings.push("跳过缺少文件路径的笔记。"); continue; }
    if (/^(relation|edge|关系)$/i.test(text(f.vl_type || f.record_type))) {
      relations.push(note);
      continue;
    }
    const id = text(f.vl_id) || text(f.id) || stem(note.path);
    if (!candidates.has(id)) candidates.set(id, []);
    candidates.get(id).push(note);
  }
  // Exclude every colliding ID. Keeping the first would attach history to an arbitrary file.
  for (const [id, files] of candidates) {
    if (files.length > 1) {
      duplicates.add(id);
      for (const file of files) skipped.add(stem(file.path));
      warnings.push("节点 ID 重复「" + id + "」，已跳过 " + files.map(n => n.path).join("、"));
      continue;
    }
    const note = files[0], node = makeNode(note, id);
    if (Object.hasOwn(note.frontmatter, "importance")) {
      const raw = text(note.frontmatter.importance);
      const value = Number(raw);
      if (raw && Number.isFinite(value) && value >= 0 && value <= 100) {
        node.importance = value;
        node.importanceReason = "来自笔记的 importance 属性。";
      } else {
        warn(note, "已忽略无效的 importance 属性，请填写 0–100 之间的数值。");
      }
    }
    byId.set(id, node);
    byPath.set(stem(note.path), node);
    records.push({note, node});
    for (const name of [basename(note.path), node.title, ...node.aliases]) {
      if (!names.has(name)) names.set(name, new Set());
      names.get(name).add(node);
    }
  }

  function resolve(value, note, field) {
    const raw = text(value);
    const path = stem(parseLink(value).path);
    if (field && byId.has(raw)) return byId.get(raw);
    if (skipped.has(path) || (field && duplicates.has(raw))) return;
    if (byPath.has(path)) return byPath.get(path);
    if (field && duplicates.has(path)) return;
    if (field && byId.has(path)) return byId.get(path);
    const hits = names.get(path);
    if (hits?.size === 1) return hits.values().next().value;
    if (hits?.size > 1) warn(note, "链接有歧义「" + path + "」，请给出完整路径或唯一 ID。");
    else if (field) warn(note, field + " 缺少有效端点「" + (raw || path) + "」。");
  }

  function refsFor(note) {
    const refs = new Map();
    const explicit = list(note.frontmatter.refs).map(parseLink);
    for (const ref of [...explicit, ...note.links.filter(r => !byPath.has(stem(r.path)))]) {
      if (!ref.path || /^(?:[a-z][a-z\d+.-]*:|[/\\])/i.test(ref.path)) continue;
      const path = byPath.get(stem(ref.path))?.path ?? ref.path;
      const key = pair(path, ref.anchor);
      if (!refs.has(key)) refs.set(key, { ...ref, path });
    }
    return [...refs.values()];
  }

  function add(note, from, to, kind, id, role, evidence, refs) {
    if (!from || !to) return;
    if (from === to) { warn(note, "跳过自指关系「" + from.id + "」。"); return; }
    if (edgeIds.has(id)) { warn(note, "关系 ID 重复「" + id + "」。"); return; }
    const f = note.frontmatter;
    edges.push({ id, source: from.id, target: to.id, kind, role, evidence,
      locator: text(f.locator) || note.path, path: note.path, anchor: "", refs });
    edgeIds.add(id);
    connected.add(pair(from.id, to.id));
    if (READING.includes(kind)) return;
    const reason = "在「" + to.title + "」中承担「" + kind + "」的作用。";
    if (/前提|依赖|用于证明|证明使用|提供原理|requires|prerequisite|depends/i.test(kind)) score(from, "前提", 90, reason);
    if (/用于证明|复用论证|proves/i.test(kind)) score(from, "证明", 80, reason);
    if (/用于证明|得到结论|proves/i.test(kind)) score(to, "结论", 75, "由「" + from.title + "」参与论证。");
    if (/引出构造|说明障碍|motivates/i.test(kind)) score(from, "问题", 75, reason);
    if (/引出构造|展开构造|供给输入|constructs/i.test(kind)) score(to, "构造", 75, "由「" + from.title + "」引出。");
    if (/应用|使用构造|对象使用|applies/i.test(kind)) score(to, "应用", 85, "应用「" + from.title + "」。");
  }

  for (const {note, node} of records) node.refs = refsFor(note);
  for (const note of relations) {
    const f = note.frontmatter, kind = text(f.kind) || "关联";
    const source = resolve(f.source, note, "source"), target = resolve(f.target, note, "target");
    add(note, source, target, kind, text(f.vl_id) || text(f.id) || stableId("relation", stem(note.path)),
      text(f.role) || preview(note.body) || kind, text(f.evidence) || "关系笔记", refsFor(note));
  }
  // Reciprocal metadata can describe the same arrow from both ends. Prefer the
  // dependent note's own explanation regardless of the vault's traversal order.
  const fields = [["requires", "提供前提"], ["uses", "依赖"], ["applications", "应用于"]];
  for (const [field, kind] of fields) {
    for (const {note, node} of records) {
      for (const raw of list(note.frontmatter[field])) {
        const other = resolve(raw, note, field);
        if (!other) continue;
        const [from, to] = field === "applications" ? [node, other] : [other, node];
        if (connected.has(pair(from.id, to.id))) {
          if (field === "applications") score(to, "应用", 85, "应用「" + from.title + "」。");
          else score(from, "前提", 90, "「" + to.title + "」在属性 " + field + " 中引用了这项前提。");
          continue;
        }
        const role = field === "requires" ? "以「" + from.title + "」为前提。" : "「" + to.title + "」使用「" + from.title + "」。";
        add(note, from, to, kind, stableId("property", from.id, to.id), role, "笔记属性 " + field, node.refs);
      }
    }
  }
  for (const {note, node} of records) {
    for (const ref of note.links) {
      const from = resolve(ref, note);
      if (!from || from === node || connected.has(pair(from.id, node.id)) || connected.has(pair(node.id, from.id))) continue;
      add(note, from, node, "笔记引用", stableId("link", from.id, node.id),
        "「" + node.title + "」链接到「" + from.title + "」。该引用仅供阅读导航。", "正文链接", node.refs);
    }
  }

  // Only a direct use contributes its original topic. Never propagate through pooled neighbors.
  const topics = new Map(records.map(({node}) => [node.id, new Set(node.papers)]));
  for (const edge of edges) {
    const from = byId.get(edge.source);
    if (from.pool) for (const paper of byId.get(edge.target).papers) topics.get(from.id).add(paper);
  }
  for (const {note, node} of records) {
    node.papers = [...topics.get(node.id)].sort();
    for (const [name, value] of Object.entries(note.frontmatter.weights || {})) {
      const role = roleOf(name), weight = Number(text(value));
      if (!role || !text(value) || !Number.isFinite(weight) || weight < 0 || weight > 100) {
        warn(note, "忽略无效角色或权重「" + name + "」，分值应为 0–100。");
        continue;
      }
      node.weights[role] = weight;
      node.reasons[role] = "由笔记属性 weights 指定。";
    }
  }
  return { nodes: [...byId.values()], edges, roles: [...ROLES], readingKinds: [...READING], warnings };
}

module.exports = { buildGraph, ROLES };
