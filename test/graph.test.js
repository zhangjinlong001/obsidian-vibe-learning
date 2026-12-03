"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {buildGraph, ROLES} = require("../src/graph");

const note = (path, frontmatter = {}, links = [], body = "") => ({path, frontmatter, links, body});
const find = (graph, id) => graph.nodes.find(n => n.id === id);
const pairs = graph => graph.edges.map(e => [e.source, e.target]).sort();

test("a shared concept keeps its identity and collects direct subjects", () => {
  const notes = [
    note("Common/Scale.md", {vl_id: "scale", kind: "Concept", aliases: ["比例"]}),
    note("Music.md", {paper: "Music", uses: "scale"}, [{path: "Common/Scale.md"}]),
    note("绘画.md", {papers: ["绘画", "设计"], requires: ["[[Common/Scale#简介|比例]]"]}),
    note("Craft.md", {paper: "Craft"}, [{path: "Common/Scale.md", anchor: "^intro"}]),
    note("Lecture.md", {paper: "Other", requires: "Music"})
  ];
  const g = buildGraph(notes);
  assert.deepEqual(g.warnings, []);
  assert.equal(g.nodes.length, 5);
  const root = find(g, "scale");
  assert.equal(root.pool, true);
  assert.deepEqual(root.papers, ["Craft", "Music", "绘画", "设计"]);
  assert.equal(root.weights.基础, 100);
  assert.equal(root.weights.前提, 90);
  assert.equal(g.edges.filter(e => e.source === root.id).length, 3);
  assert.equal(g.edges.find(e => e.target === "Craft").kind, "笔记引用");
  assert.deepEqual(g.edges.map(e => e.id).sort(), buildGraph([...notes].reverse()).edges.map(e => e.id).sort());
});

test("requires and uses are inputs, applications are outputs, plain references are weak", () => {
  const g = buildGraph([
    note("Paper A.md", {id: "A", title: "观察", applications: ["B", "[[Example]]"]}),
    note("Paper B.md", {id: "B", requires: "A", uses: "[[C]]"}, [{path: "Paper A.md"}, {path: "C.md"}]),
    note("C.md"), note("Example.md", {type: "例子"}), note("D.md", {}, [{path: "Example.md"}, {path: "Example.md"}])
  ]);
  assert.deepEqual(pairs(g), [["A","B"], ["A","Example"], ["C","B"], ["Example","D"]]);
  assert.equal(find(g, "A").weights.前提, 90);
  assert.equal(find(g, "B").weights.应用, 85);
  assert.equal(g.edges.find(e => e.source === "A" && e.target === "B").path, "Paper B.md");
  assert.deepEqual(g.edges.filter(e => g.readingKinds.includes(e.kind)).map(e => e.target), ["D"]);
  assert.equal(find(g, "Example").weights.前提, 0);
  assert.equal(find(g, "D").weights.结论, 0);
});

test("explicit notes preserve provenance, parallel edges and both languages", () => {
  const g = buildGraph([
    note("Author.md", {id: "theory", aliases: "假说", requires: "[[Question]]"}, [{path: "Question.md"}]),
    note("Question.md", {kind: "问题"}, [{path: "Author.md"}]),
    note("Links/First.md", {record_type:"关系", id:"motivation", source:"[[Question]]", target:"假说",
      kind:"引出构造", role:"比较不同解释。", locator:"§3", evidence:"直接讨论",
      refs:["[[Reading.pdf#page=7|第 7 页]]", {path:"Notes.md", anchor:"#^source", label:"原段"}]},
      [{path:"Reading.pdf", anchor:"page=7"}, {path:"Author.md"}]),
    note("Links/Second.md", {vl_type:"relation", source:"Question", target:"theory", kind:"alternative"}, [], "A different argument.")
  ]);
  assert.equal(g.nodes.length, 2);
  assert.equal(g.edges.length, 2);
  const e = g.edges.find(x => x.id === "motivation");
  assert.deepEqual([e.source, e.target, e.path, e.locator, e.evidence, e.role],
    ["Question","theory","Links/First.md","§3","直接讨论","比较不同解释。"]);
  assert.deepEqual(e.refs, [{path:"Reading.pdf",anchor:"page=7",label:"第 7 页"},{path:"Notes.md",anchor:"^source",label:"原段"}]);
  assert.equal(find(g, "theory").weights.构造, 75);
  assert.equal(g.edges[1].role, "A different argument.");
});

test("referenced documents stay local and retain page or block anchors", () => {
  const g = buildGraph([note("Entry.md", {locator:"chapter 3"}, [
    {path:"Source.pdf", anchor:"#page=2", label:"page 2"},
    {path:"Archive/Source.md", anchor:"^detail"}, {path:"Source.pdf", anchor:"page=2"},
    {path:"https://example.invalid/topic"}, {path:"Entry.md", anchor:"self"}
  ])]);
  assert.equal(g.edges.length, 0);
  assert.deepEqual(g.nodes[0].refs.map(r => [r.path,r.anchor]), [["Source.pdf","page=2"],["Archive/Source.md","^detail"]]);
});

test("each role can be overridden independently, including zero", () => {
  const g = buildGraph([
    note("Concept.md", {type:"定义", pool:false, weights:{基础:0, prerequisite:28, construction:"72", madeup:3, 问题:-5, 结论:101}}),
    note("Procedure.md", {kind:"method", requires:"Concept"}),
    note("Finding.md", {kind:"theorem", pool:true})
  ]);
  const n = find(g, "Concept");
  assert.equal(n.pool, false);
  assert.deepEqual(Object.keys(n.weights), ROLES);
  assert.deepEqual(Object.values(n.weights), [0,0,0,72,28,0,0,0]);
  assert.match(n.reasons.前提, /weights/);
  assert.equal(find(g, "Procedure").weights.构造, 100);
  assert.equal(find(g, "Finding").weights.结论, 100);
  assert.equal(find(g, "Finding").pool, true);
  assert.equal(g.warnings.length, 3);
});

test("ambiguous names, duplicate IDs and invalid endpoints produce diagnostics", () => {
  const g = buildGraph([
    note("One/Base.md"), note("Two/Base.md"),
    note("first.md", {id:"repeat"}), note("second.md", {id:"repeat"}),
    note("End.md", {requires:["[[Base]]","repeat","missing","End"]}),
    note("Broken.md", {vl_type:"relation",source:"End"}),
    note("OK.md", {requires:"[[Two/Base]]"})
  ]);
  assert.deepEqual(pairs(g), [["Two/Base","OK"]]);
  assert.equal(find(g, "repeat"), undefined);
  for (const message of ["歧义","重复","missing","自指","target"]) assert.ok(g.warnings.some(s => s.includes(message)));
});

test("empty vault and multiline math previews are supported", () => {
  assert.deepEqual(buildGraph([]).nodes, []);
  const formula = "$$\n" + "x".repeat(410) + "\n\n+y\n$$";
  const g = buildGraph([note("Preview.md", {}, [], "# Title\n\n" + formula + "\n\n" + "y".repeat(200))]);
  assert.equal(g.nodes[0].summary, formula + "\n\n…");
});
