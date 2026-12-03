"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { compileFunction } = require("node:vm");
const { createRequire } = require("node:module");

// Model the Obsidian boundary only. The index, compiler, example generator and
// study store below are the real modules and use a fresh on-disk vault.
function getFrontMatterInfo(text) {
  const hit = /^---\n([\s\S]*?)\n---\n/.exec(text);
  return { exists: !!hit, frontmatter: hit?.[1], contentStart: hit?.[0].length || 0 };
}

// Only the scalars, inline lists and one-level weights used by these fixtures.
function parseYaml(text) {
  const result = {};
  let group;
  for (const line of text.split("\n")) {
    const parsed = /^( *)([^:]+):\s*(.*)$/.exec(line);
    if (!parsed) throw Error("Invalid fixture");
    const [, indent, name, value] = parsed;
    const dest = indent ? group : result;
    if (!value) group = dest[name] = {};
    else if (value.startsWith("[")) dest[name] = value.slice(1, -1).split(/,\s*/).map(v => v.replace(/^'|'$/g, ""));
    else dest[name] = value === "true" ? true : value;
  }
  return result;
}

function loadPlugin() {
  const filename = require.resolve("../main.js");
  const local = createRequire(filename);
  const sdk = {
    ItemView: class {}, PluginSettingTab: class {}, Modal: class {}, Notice: class {},
    getFrontMatterInfo, parseYaml, setIcon() {},
    parseLinktext(link) {
      const [name, subpath] = link.split("#");
      return { path: name, subpath: subpath ? "#" + subpath : "" };
    },
    Plugin: class {
      loadData() { return { folder: this.folder }; }
      registerView(type, create) { this.makeView = create; }
      register(callback) { this.dispose = callback; }
      registerEvent() {}
      addSettingTab() {}
      addRibbonIcon() {}
      addCommand() {}
      registerObsidianProtocolHandler() {}
    }
  };
  const mod = { exports: {} };
  compileFunction(fs.readFileSync(filename, "utf8"), ["require", "module"], { filename })(
    name => name === "obsidian" ? sdk : local(name), mod);
  return mod.exports;
}

async function fixture(t, folder = "") {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "vl-plugin-"));
  const Plugin = loadPlugin();
  const plugin = new Plugin();
  t.after(() => {
    plugin.dispose?.();
    if (path.dirname(base) === path.resolve(os.tmpdir()) && path.basename(base).startsWith("vl-plugin-")) {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
  const name = p => path.join(base, p);
  const file = p => ({ path: p, basename: path.posix.parse(p).name });
  const files = () => fs.readdirSync(base, { recursive: true })
    .map(n => n.replace(/\\/g, "/")).filter(n => fs.statSync(name(n)).isFile()).map(file);
  const events = {};
  const vault = {
    adapter: { getBasePath: () => base },
    getMarkdownFiles: () => files().filter(f => f.path.endsWith(".md")),
    getAbstractFileByPath: p => fs.existsSync(name(p)) ? file(p) : null,
    createFolder: p => fs.mkdirSync(name(p), { recursive: true }),
    create: (p, body) => {
      fs.mkdirSync(path.dirname(name(p)), { recursive: true });
      fs.writeFileSync(name(p), body, { flag: "wx" });
    },
    cachedRead: f => fs.readFileSync(name(f.path), "utf8"),
    on: (event, callback) => { events[event] = callback; }
  };
  const metadataCache = {
    on() {},
    getFileCache(f) {
      const raw = vault.cachedRead(f);
      const body = raw.slice(getFrontMatterInfo(raw).contentStart);
      const meta = { links: [], embeds: [] };
      for (const hit of body.matchAll(/(!?)\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g)) {
        meta[hit[1] ? "embeds" : "links"].push({ link: hit[2], displayText: hit[3] });
      }
      return meta;
    },
    getFirstLinkpathDest: p => files().find(f => [f.path, f.basename, f.path.replace(/\.md$/, "")].includes(p))
  };
  const workspace = { on() {}, getLeavesOfType: () => [], onLayoutReady(cb) { this.ready = cb; } };
  plugin.folder = folder;
  plugin.app = { vault, metadataCache, workspace };
  await plugin.onload();
  plugin.open = async (id, edge) => { plugin.opened = { id, edge }; };
  return { plugin, vault, events, workspace, name, file,
    graph: () => JSON.parse(fs.readFileSync(plugin.graphFile, "utf8")) };
}

test("empty vault starts without generating examples or an invalid selection", async t => {
  const { plugin, graph, workspace, vault } = await fixture(t);
  workspace.ready();
  await plugin.ensureIndex();
  assert.deepEqual(graph().nodes, []);
  const view = plugin.makeView({});
  view.load();
  const copy = [];
  view.contentEl = {
    empty() {}, createDiv() { return this; }, createSpan() { return this; },
    createEl(tag, props) { if (props.text) copy.push(props.text); return this; }
  };
  view.draw();
  assert.ok(copy.includes("从一篇笔记开始"));
  assert.equal(fs.existsSync(plugin.current), false);
  assert.equal(vault.getMarkdownFiles().length, 0);
});

test("demo is repeatable, preserves edits and supports two-way study selection", async t => {
  const { plugin, graph, vault, name, file, events } = await fixture(t, "课程");
  await plugin.demo();
  const sample = "课程/Vibe Learning 示例/贝叶斯公式.md";
  const count = vault.getMarkdownFiles().length;
  assert.equal(count, Object.keys(require("../src/examples")).length);
  assert.equal(plugin.opened.id, "vl-demo-bayes");
  fs.appendFileSync(name(sample), "\n个人批注\n");
  await plugin.demo();
  assert.equal(vault.getMarkdownFiles().length, count);
  const index = graph();
  assert.deepEqual(index.warnings, []);
  assert.match(index.nodes.find(n => n.id === plugin.opened.id).summary, /个人批注/);
  const edge = index.edges.find(e => e.kind === "展开分母");
  assert.equal(edge.target, "vl-demo-bayes");
  await plugin.locate(file(edge.path));
  assert.deepEqual(plugin.opened, { id: edge.target, edge: edge.id });
  await plugin.run("select", edge.target, "--edge", edge.id);
  const view = plugin.makeView({});
  view.load();
  view.draw = () => {};
  view.redrawMap = () => {};
  const initial = view.importanceScores.get(edge.target).score;
  const roleWeights = {...view.lookup.get(edge.target).weights};
  view.saveImportance(edge.source, 13);
  view.saveImportance(edge.target, 100);
  view.load();
  assert.equal(view.importanceScores.get(edge.target).score,100);
  view.saveImportance(edge.target, undefined);
  assert.equal(view.importanceScores.get(edge.target).score,initial);
  assert.equal(view.importanceScores.get(edge.source).score,13);
  assert.deepEqual(view.lookup.get(edge.target).weights,roleWeights);
  view.watch();
  assert.equal(view.edge.id, edge.id);
  assert.equal(view.panel, "edge");
  view.focusNode(edge.source);
  const context = await plugin.run("context");
  assert.equal(context.id, edge.source);
  assert.equal(context.selectedEdge, null);
  const q = (await plugin.run("ask", edge.source, "为什么？", "--edge", edge.id)).record;
  events.create(file(q.path));
  assert.equal(plugin.dirty, false);
  plugin.folder = "";
  await plugin.rebuild();
  assert.deepEqual(graph().nodes.map(n => n.id), index.nodes.map(n => n.id));
  assert.equal((await plugin.run("context")).records[0].question, "为什么？");
  const { execFileSync } = require("node:child_process");
  const cli = (...args) => JSON.parse(execFileSync(process.execPath,
    [require.resolve("../cli.cjs"), name(""), ...args], {encoding:"utf8"}));
  assert.equal(cli("context").id,edge.source);
  cli("answer", q.id, "按互斥事件分解。");
  assert.equal((await plugin.run("history",edge.source)).records[0].answer,"按互斥事件分解。");
  cli("select",edge.source,"--edge",edge.id,"--reply-to",q.id);
  view.details=()=>{};
  view.watch();
  assert.equal(view.replyTo.id,q.id);
  assert.equal(view.edge.id,edge.id);
});

test("folder scope, ignored notes, malformed metadata, Markdown links and PDF anchors", async t => {
  const { plugin, vault, graph, events, file } = await fixture(t, "课程");
  vault.create("课程/子目录/概念.md", "---\nvl_id: concept\nkind: 定义\n---\n课程内容");
  vault.create("课程/使用.md", "[[概念#说明]] ![[资料/课本.pdf#page=8|教材第八页]] [[Vibe Learning/records/Q-temp]]");
  vault.create("资料/课本.pdf", "");
  vault.create("课程/排除.md", "---\nvl_ignore: true\n---\n不应索引");
  vault.create("课程/错误.md", "---\nbad metadata\n---\n不应索引");
  vault.create("课程补充/其他.md", "不同目录");
  vault.create("Vibe Learning/records/Q-temp.md", "生成数据");
  await plugin.ensureIndex();
  const index = graph();
  assert.equal(index.nodes.length, 2);
  assert.ok(index.warnings.some(w => w.includes("错误.md")));
  assert.equal(index.edges.length, 1);
  assert.equal(index.edges[0].kind, "笔记引用");
  assert.equal(index.edges[0].source, "concept");
  const node = index.nodes.find(n => n.path === "课程/使用.md");
  assert.deepEqual(node.refs, [{ path: "资料/课本.pdf", anchor: "page=8", label: "教材第八页" }]);
  events.modify(file("课程补充/其他.md"));
  assert.equal(plugin.dirty, false);
  events.rename(file("其他/概念.md"), "课程/子目录/概念.md");
  assert.equal(plugin.dirty, true);
});
