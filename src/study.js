"use strict";

const fs = require("fs");
const path = require("path");
const { createHash, randomUUID } = require("crypto");

const STATES = ["未学", "在学", "待复习", "已学"];
const QUESTION = "\n## 提问\n";
const ANSWER = "\n## 回答\n";
const RECORD = /^Q-[a-zA-Z0-9_-]+\.md$/;
const now = () => new Date().toISOString();
const read = file => fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");

function check(file, directory = false) {
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (info && (directory ? !info.isDirectory() : !info.isFile())) {
    throw new Error("学习目录中不支持符号链接或特殊文件：" + path.basename(file));
  }
  return info;
}

function json(file, fallback) {
  return check(file) ? JSON.parse(read(file)) : fallback;
}

function publish(file, text, expected) {
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(temp, text, { flag: "wx", mode: 0o600 });
    const info = check(file);
    if (expected !== undefined && (info ? read(file) : null) !== expected) {
      throw new Error("文件已修改，请刷新后重试：" + path.basename(file));
    }
    fs.renameSync(temp, file);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}

function link(item, label = item.title) {
  const target = (item.path || "").replace(/\.md$/i, "");
  const anchor = item.anchor ? "#" + item.anchor.replace(/^#/, "") : "";
  const caption = String(label || item.id).replace(/[\r\n|\[\]]/g, " ");
  return target ? "[[" + target + anchor + "|" + caption + "]]" : caption;
}

function parseRecord(raw, name, folder) {
  const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(raw);
  const fields = {};
  for (const line of (frontmatter?.[1] || "").split("\n")) {
    const entry = /^(id|node|parent|paper|created|updated|edgeId):\s*(.*?)\s*$/.exec(line);
    if (!entry) continue;
    const value = entry[2];
    fields[entry[1]] = value.startsWith('"') ? JSON.parse(value) : value.replace(/^'(.*)'$/, "$1");
  }
  const start = raw.indexOf(QUESTION);
  const cut = (raw + "\n").indexOf(ANSWER, start + QUESTION.length);
  const question = raw.slice(start + QUESTION.length, cut).trim();
  if (!fields.node || fields.id + ".md" !== name || !fields.created || !fields.updated ||
      start < 0 || cut < 0 || !question || Object.values(fields).some(v => typeof v !== "string")) {
    throw new Error("请检查记录属性和提问、回答标题。");
  }
  const answer = raw.slice(cut + ANSWER.length).trim();
  return { ...fields, parent: fields.parent || null, edgeId: fields.edgeId || null,
    paper: fields.paper || "", path: folder + "/records/" + name, question, answer, pending: !answer };
}

function options(args, allowed) {
  const result = {};
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    if (!allowed.includes(flag) || !args[i + 1]) throw new Error("无效选项或缺少参数：" + flag);
    result[flag.slice(2)] = args[i + 1];
  }
  return result;
}

function content(arg, stdin) {
  const value = (arg === "-" ? stdin : arg)?.replace(/\r\n?/g, "\n").trim();
  if (!value) throw new Error("正文不能为空。");
  return value;
}

class Study {
  constructor(directory, folder = "Vibe Learning") {
    if (!path.isAbsolute(directory)) throw new Error("请指定学习目录的绝对路径。");
    this.folder = folder.replace(/\\/g, "/").replace(/\/+$/, "");
    if (this.folder.split("/").some(p => !p || p === "." || p === ".." || /[:\r\n]/.test(p))) {
      throw new Error("学习目录应为仓库内的相对路径。");
    }
    if (!check(directory, true)) fs.mkdirSync(directory, { recursive: true });
    this.base = fs.realpathSync(directory);
    this.records = path.join(this.base, "records");
    this.current = path.join(this.base, "current.json");
    this.progress = path.join(this.records, "progress.md");
    this.cache = new Map();
  }

  run(...args) { return this.command(args); }

  command(args, stdin = "") {
    check(this.base, true);
    if (!check(this.records, true)) fs.mkdirSync(this.records, { recursive: true });
    if (!["ask", "answer", "status"].includes(args[0])) return this.execute(args, stdin);
    // The desktop plugin and the optional CLI can write to the same directory.
    const lock = path.join(this.base, ".study.lock");
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: "wx" });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      throw new Error("学习记录正在写入，请稍后重试。若上次异常退出，请确认没有写入任务再移除 .study.lock。");
    }
    try { return this.execute(args, stdin); }
    finally { fs.unlinkSync(lock); }
  }

  index(warnings) {
    const records = [];
    const files = new Set(fs.readdirSync(this.records).filter(name => RECORD.test(name)));
    for (const name of this.cache.keys()) if (!files.has(name)) this.cache.delete(name);
    for (const name of files) {
      const file = path.join(this.records, name);
      const info = check(file);
      if (!info) continue;
      try {
        const version = [info.ino, info.ctimeMs, info.mtimeMs, info.size].join(":");
        let entry = this.cache.get(name);
        if (entry?.version !== version) {
          entry = { version, record: parseRecord(read(file), name, this.folder) };
          this.cache.set(name, entry);
        }
        records.push({ ...entry.record });
      } catch (error) {
        warnings.push(name + " · " + error.message);
      }
    }
    return records.sort((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
  }

  execute(args, stdin) {
    const [cmd, key, text] = args;
    const warnings = [];
    const graph = json(path.join(this.base, "graph.json"), { nodes: [], edges: [] });
    const nodes = new Map(graph.nodes.map(n => [n.id, n]));
    const selection = (cmd === "context" || (!key && cmd === "history"))
      ? json(this.current, {}) : {};
    const rows = cmd === "select" && !args.includes("--reply-to") ? [] : this.index(warnings);
    const progress = check(this.progress) ? read(this.progress) : null;
    const statuses = new Map();
    for (const line of (progress || "").split("\n")) {
      const match = /^<!-- progress (.*) -->$/.exec(line);
      if (!match) continue;
      try {
        const state = JSON.parse(match[1]);
        if (!state.node || !STATES.includes(state.status)) throw new Error();
        statuses.set(state.node, state.status);
      } catch { warnings.push("progress.md 含无法解析的进度记录。"); }
    }
    const result = { ok: true, warnings };
    if (cmd === "init") return { ...result, nodes: nodes.size, edges: graph.edges.length,
      records: rows.length, states: statuses.size };
    if (cmd === "list") return { ...result, records: args.includes("--pending") ?
      rows.filter(r => r.pending) : rows, statuses: Object.fromEntries(statuses) };
    const original = cmd === "answer" ? rows.find(r => r.id === key) : null;
    if (cmd === "answer" && !original) throw new Error("问题记录不存在或格式无效。");
    const id = original?.node ?? key ?? selection.id;
    const node = nodes.get(id);
    if (!node) throw new Error(id ? "图中找不到节点：" + id : "请先选择节点。");
    const records = rows.filter(r => r.node === id);
    const adjacent = graph.edges.filter(e => e.source === id || e.target === id);
    const edgeFor = value => {
      if (!value) return null;
      const edge = adjacent.find(e => e.id === value);
      if (!edge) throw new Error("找不到连接当前节点的关系：" + value);
      return edge;
    };
    const parentFor = value => {
      if (value && !records.some(r => r.id === value)) throw new Error("上一轮问题与当前节点不符。");
      return value || null;
    };

    if (cmd === "select") {
      const opts = options(args.slice(2), ["--edge", "--reply-to"]);
      const selected = { id, title: node.title, path: node.path, anchor: node.anchor || "", updated: now() };
      if (opts.edge) selected.edgeId = edgeFor(opts.edge).id;
      if (opts["reply-to"]) selected.replyTo = parentFor(opts["reply-to"]);
      publish(this.current, JSON.stringify(selected, null, 2) + "\n");
      return { ...result, ...selected };
    }

    if (cmd === "ask") {
      const opts = options(args.slice(3), ["--paper", "--edge", "--parent", "--request-id"]);
      const edge = edgeFor(opts.edge);
      const parent = parentFor(opts.parent);
      const question = content(text, stdin);
      if (("\n" + question + "\n").includes(ANSWER)) throw new Error("请勿在问题中单独一行使用 ## 回答。");
      const request = opts["request-id"];
      const recordId = "Q-" + (request ? createHash("sha256").update(request).digest("hex").slice(0, 32)
        : randomUUID().replace(/-/g, ""));
      const paper = opts.paper || "";
      const prior = rows.find(r => r.id === recordId);
      if (prior) {
        if (prior.node !== id || prior.question !== question || prior.paper !== paper ||
            prior.parent !== parent || prior.edgeId !== (edge?.id || null)) {
          throw new Error("此请求编号已经用于另一条问题。");
        }
        result.record = prior;
      } else {
        const when = now();
        const fields = { id: recordId, node: id, paper, parent: parent || "", created: when, updated: when };
        if (edge) fields.edgeId = edge.id;
        const head = Object.entries(fields).map(([k, v]) => k + ": " + JSON.stringify(v)).join("\n");
        let raw = "---\n" + head + "\n---\n\n# " + node.title + "\n\n" + link(node);
        if (parent) raw += " · [[" + this.folder + "/records/" + parent + "|上一轮]]";
        if (edge) raw += "\n\n关系　" + link(edge, edge.source + " → " + edge.target + " · " + edge.kind);
        raw += "\n" + QUESTION + "\n" + question + "\n" + ANSWER + "\n";
        const name = recordId + ".md";
        result.record = parseRecord(raw, name, this.folder);
        publish(path.join(this.records, name), raw, null);
        records.push(result.record);
      }
    } else if (cmd === "answer") {
      const answer = content(text, stdin);
      if (!original.pending && original.answer !== answer) throw new Error("已有答复，请另建追问。");
      result.record = original;
      if (original.pending) {
        const name = original.id + ".md";
        const file = path.join(this.records, name);
        check(file);
        const before = read(file);
        const current = parseRecord(before, name, this.folder);
        if (!current.pending || current.node !== id || current.question !== original.question) {
          throw new Error("问题或回答已更新，请刷新。");
        }
        const updated = before.replace(/^updated:.*$/m, "updated: " + JSON.stringify(now()));
        const raw = updated.trimEnd() + "\n\n" + answer + "\n";
        result.record = parseRecord(raw, name, this.folder);
        publish(file, raw, before);
        this.cache.delete(name);
        records[records.indexOf(original)] = result.record;
      }
    } else if (cmd === "status") {
      if (!STATES.includes(text)) throw new Error("未知学习状态。");
      if ((statuses.get(id) || STATES[0]) !== text) {
        const change = { node: id, updated: now(), status: text };
        const line = "\n- " + change.updated + " · " + link(node) + " · **" + text + "**\n";
        publish(this.progress, (progress || "# 学习进度变更\n") + line +
          "<!-- progress " + JSON.stringify(change) + " -->\n", progress);
        statuses.set(id, text);
      }
    } else if (cmd === "context") {
      const active = selection.id === id ? selection : {};
      const overrides = json(path.join(this.base, "weights.json"), {})[id] || {};
      for (const [role, value] of Object.entries(overrides)) {
        if (Object.hasOwn(node.weights || {}, role) && Number.isFinite(value) && value >= 0 && value <= 100) {
          node.weights[role] = value;
        }
      }
      const ids = new Set(adjacent.map(e => e.source === id ? e.target : e.source));
      Object.assign(result, {
        node, body: node.body || node.summary || "",
        incoming: adjacent.filter(e => e.target === id), outgoing: adjacent.filter(e => e.source === id),
        related: [...ids].map(other => nodes.get(other)).filter(Boolean).map(n => ({
          id: n.id, title: n.title, papers: n.papers, pool: n.pool, status: statuses.get(n.id) || STATES[0]
        })),
        selectedEdge: adjacent.find(e => e.id === active.edgeId) || null,
        replyTo: records.find(r => r.id === active.replyTo)?.id || null
      });
    } else if (cmd !== "history") throw new Error("未知学习命令：" + cmd);
    return { ...result, id, records, status: statuses.get(id) || STATES[0] };
  }
}

module.exports = { Study };
