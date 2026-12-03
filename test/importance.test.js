"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { importanceFor, prominence } = require("../src/map.js");
const { buildGraph } = require("../src/graph.js");

test("equal role weights do not flatten the hierarchy of an argument", () => {
  const notes = ["result","input","example","background"].map(id => ({
    id, kind:"定理", weights:{结论:100}
  }));
  const edges = [
    {source:"input",target:"result",kind:"证明使用"},
    {source:"result",target:"example",kind:"应用"},
    {source:"background",target:"result",kind:"笔记引用"}
  ];
  const scores=importanceFor(notes,edges);
  assert.ok(scores.get("result").score>scores.get("input").score);
  assert.ok(scores.get("input").score>scores.get("background").score);
  assert.deepEqual(importanceFor(notes,[...edges,...edges]),scores);
  assert.deepEqual(importanceFor(notes,[...edges,{...edges[0],kind:"笔记引用"}]),scores);
});

test("manual setting wins over YAML and author values, including zero", () => {
  const graph=buildGraph([0,100,101,-1,"bad"].map((importance,i)=>({
    path:i+".md",frontmatter:{importance},body:""}
  )));
  assert.equal(graph.warnings.length,3);
  const auto=importanceFor(graph.nodes,[]);
  assert.equal(auto.get("0").score,0);
  assert.equal(auto.get("1").score,100);
  const scores=importanceFor(graph.nodes,[],undefined,{"1":0,"2":100,"3":-1});
  assert.equal(scores.get("1").score,0);
  assert.equal(scores.get("2").score,100);
  assert.equal(scores.get("3").score,auto.get("3").score);
});

test("size, opacity, ink and halo rise together, with nonzero targets at zero",()=>{
  let prev=prominence(0);
  assert.ok(prev.radius>0 && prev.opacity>0);
  for(let i=10;i<=100;i+=10){
    const next=prominence(i);
    for (const key of ["radius","opacity","ink","halo"])assert.ok(next[key]>prev[key]);
    prev=next;
  }
  assert.ok(prominence(100).radius>3*prominence(0).radius);
  assert.ok(prominence(80,100).radius>prominence(80,20).radius);
});
