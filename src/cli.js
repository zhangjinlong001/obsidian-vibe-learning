"use strict";

const fs=require("node:fs");
const path=require("node:path");
const {Study}=require("./study");
const [vault,...args]=process.argv.slice(2);
if (!vault || vault==="--help" || !args.length) {
  console.log("node cli.cjs <vault> context|select|history|list|ask|answer|status|init [arguments]");
  if(vault!=="--help")process.exitCode=1;
} else try {
  const directory=path.resolve(vault,"Vibe Learning");
  if(!fs.existsSync(path.join(directory,"graph.json")))throw Error("请先在此仓库打开 Vibe Learning 并生成索引。");
  const input=args[2]==="-" && ["ask","answer"].includes(args[0])?fs.readFileSync(0,"utf8"):"";
  const result=new Study(directory).command(args,input);
  console.log(JSON.stringify(result,null,2));
} catch(error) {
  console.error(JSON.stringify({ok:false,error:error.message}));
  process.exitCode=1;
}
