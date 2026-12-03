"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Study } = require("../src/study.js");

function fixture(t, folder = "Vibe Learning") {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), "vl-study-"));
  t.after(() => {
    if (path.dirname(vault) === path.resolve(os.tmpdir()) && path.basename(vault).startsWith("vl-study-")) {
      fs.rmSync(vault, { recursive: true, force: true });
    }
  });
  const dir = path.join(vault, folder);
  const open = () => new Study(dir, folder);
  const study = open();
  const graph = {
    nodes: [
      { id: "A", title: "共用原则", path: "原理/甲.md", weights: { 基础: 75, 前提: 40 },
        summary: "一处定义", anchor: "^a", pool: true, papers: ["甲", "乙"] },
      { id: "B", title: "用例", path: "乙.md", papers: ["乙"] },
      { id: "C", title: "其他", path: "丙.md" }
    ],
    edges: [{ id: "ab", source: "A", target: "B", kind: "提供前提", path: "关系/使用.md",
      anchor: "证明", locator: "第 2 页" }]
  };
  const save = (name, data) => fs.writeFileSync(path.join(dir, name), JSON.stringify(data));
  save("graph.json", graph);
  return { study, vault, dir, save, open, graph };
}

test("selection validates both endpoints, related status, weights and source", t => {
  const { study: s, save, open } = fixture(t);
  assert.throws(() => s.run("context"), /先选择/);
  s.run("status", "B", "在学");
  save("weights.json", { A: { 基础: 99, 前提: 101, 未知: 1 } });
  s.run("select", "A", "--edge", "ab");
  assert.throws(() => s.run("select", "C", "--edge", "ab"), /关系/);
  const current = open().run("context");
  assert.equal(current.id, "A");
  assert.equal(current.body, "一处定义");
  assert.equal(current.selectedEdge.locator, "第 2 页");
  assert.deepEqual(current.node.weights, { 基础: 99, 前提: 40 });
  assert.equal(current.related[0].status, "在学");
  assert.equal(current.outgoing[0].target, "B");
  assert.equal(s.run("context", "B").selectedEdge, null);
  s.run("select", "B", "--edge", "ab");
  assert.equal(s.run("context").incoming[0].source, "A");
  s.run("select", "B");
  assert.equal(s.run("context").selectedEdge, null);
  assert.throws(() => s.run("status", "B", "other"), /状态/);
  assert.equal(s.run("list").statuses.B, "在学");
});

test("editable Markdown keeps a question, its source and replies across restarts", t => {
  const { vault, study: s, open } = fixture(t, "自定义目录/学习 记录");
  const args = ["ask", "A", "-", "--edge", "ab", "--paper", "甲", "--request-id", "request-1"];
  const first = s.command(args, "本次使用\r\n为何成立？").record;
  assert.equal(first.question, "本次使用\n为何成立？");
  assert.equal(first.pending, true);
  assert.equal(first.edgeId, "ab");
  assert.equal(s.command(args, first.question).record.id, first.id);
  assert.throws(() => s.command(args, "不同问题"), /请求编号/);
  const file = path.join(vault, first.path);
  const raw = fs.readFileSync(file, "utf8");
  assert.match(raw, /原理\/甲#\^a\|共用原则/);
  assert.match(raw, /关系\/使用#证明/);
  assert.equal(s.run("list", "--pending").records.length, 1);
  fs.writeFileSync(file, "\uFEFF" + raw.replace("为何成立", "为何可以这样用").replace(/\n/g, "\r\n"));
  const response = "看定义。\n\n$$x \\mapsto x+1$$";
  const answer = s.command(["answer", first.id, "-"], response).record;
  assert.equal(answer.answer, response);
  assert.equal(answer.pending, false);
  assert.equal(answer.question, "本次使用\n为何可以这样用？");
  assert.equal(open().run("answer", first.id, response).record.updated, answer.updated);
  assert.throws(() => s.run("answer", first.id, "覆盖"), /已有答复/);
  assert.equal(open().run("list", "--pending").records.length, 0);
  s.run("select", "A", "--reply-to", first.id);
  assert.equal(open().run("context").replyTo, first.id);
  const followup = s.run("ask", "A", "另一篇呢？", "--parent", first.id, "--paper", "乙").record;
  assert.equal(followup.parent, first.id);
  assert.ok(fs.readFileSync(path.join(vault, followup.path), "utf8").includes(first.id + "|上一轮"));
  assert.deepEqual(open().run("history").records.map(r => r.paper).sort(), ["乙", "甲"]);
  assert.throws(() => s.run("ask", "B", "异处", "--parent", first.id), /上一轮/);
  assert.throws(() => s.run("ask", "C", "异处", "--edge", "ab"), /关系/);
  assert.throws(() => s.run("ask", "A", " "), /正文/);
  assert.throws(() => s.run("ask", "A", "哪里？\n## 回答"), /回答/);
  assert.equal(s.run("init").records, 2);
});

test("bad file is reported without losing other questions or writing outside the data folder", t => {
  const { study: s, dir } = fixture(t);
  assert.throws(() => new Study(dir, "../other"), /相对路径/);
  assert.throws(() => new Study("relative"), /绝对路径/);
  assert.throws(() => s.run("answer", "../unrelated", "bad"), /问题记录/);
  const rec = s.run("ask", "A", "正常记录").record;
  fs.writeFileSync(path.join(dir, "records", "Q-broken.md"), "unfinished");
  const list = s.run("list");
  assert.equal(list.records[0].id, rec.id);
  assert.match(list.warnings[0], /Q-broken/);
  assert.equal(s.run("history", "A").records.length, 1);
  fs.writeFileSync(path.join(dir, ".study.lock"), "another writer");
  assert.throws(() => s.run("answer", rec.id, "冲突"), /正在写入/);
  assert.equal(s.run("history", "A").records[0].pending, true);
});

test("records directory cannot redirect writes to another location", t => {
  const { study: s, vault, dir } = fixture(t);
  // Emulate lstat of a directory link even on hosts that prohibit creating links.
  const stat = fs.lstatSync;
  t.mock.method(fs, "lstatSync", (name, options) => name === path.join(dir, "records")
    ? { isDirectory: () => false, isSymbolicLink: () => true }
    : stat(name, options));
  assert.throws(() => s.run("ask", "A", "test"), /符号链接/);
  assert.equal(fs.readdirSync(vault).length, 1);
});
