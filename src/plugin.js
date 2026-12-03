const { Plugin, ItemView, Notice, Modal, MarkdownRenderer, Component, setIcon,
  PluginSettingTab, Setting, parseLinktext, getFrontMatterInfo, parseYaml } = require("obsidian");
const fs = require("fs");
const path = require("path");
const { buildGraph } = require("./graph");
const { Study } = require("./study");
const mountMap = require("./map");
const { randomUUID } = require("crypto");
const VIEW = "vibe-learning";
const DATA = "Vibe Learning";
const STATES = ["未学", "在学", "待复习", "已学"];

function button(parent, label, action, cls = "", icon = "") {
  const b = parent.createEl("button", { cls, attr: { "aria-label": label, title: label } });
  if (icon) setIcon(b.createSpan(), icon);
  if (!cls.includes("vl-icon")) b.createSpan({text:label});
  b.onclick = () => Promise.resolve().then(action).catch(report);
  return b;
}
function report(e) { new Notice("学习逻辑图 · " + e.message, 8000); }
function options(parent, pairs, initial, change) {
  const el = parent.createEl("select");
  pairs.forEach(([v, text]) => el.createEl("option", {text, attr:{value:v}}));
  el.value = initial;
  el.onchange = () => Promise.resolve().then(() => change(el.value)).catch(report);
  return el;
}
function tabs(parent, pairs, initial, change) {
  const row = parent.createDiv("vl-switch");
  for (const [value, label] of pairs) {
    const b = button(row, label, () => {
      for (const other of row.children) other.classList.toggle("on", other === b);
      change(value);
    });
    b.classList.toggle("on", value === initial);
  }
}
function read(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}
function write(file, data) {
  const next = file + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(next, JSON.stringify(data, null, 2), "utf8");
    fs.renameSync(next, file);
  } finally { if (fs.existsSync(next)) fs.unlinkSync(next); }
}
function topRole(n) {
  return Object.keys(n.weights).sort((a,b) => n.weights[b] - n.weights[a])[0];
}

class NodePicker extends Modal {
  constructor(view, pool) { super(view.app); this.view = view; this.pool = pool; }
  async onOpen() {
    const view = this.view;
    this.setTitle(this.pool ? "基础知识池" : "查找节点");
    const body = this.contentEl;
    body.addClass("vl-picker");
    const input = body.createEl("input", {attr:{placeholder:"输入中文、英文、编号或定义别名",type:"search"}});
    const filters = body.createDiv("vl-line");
    const items = view.nodes.filter(n => !this.pool || n.pool);
    const papers = [...new Set(items.flatMap(n=>n.papers))].sort();
    const paper = options(filters, [["","全部主题"],["shared","跨主题共用"],...papers.map(p=>[p,p])],"",refresh);
    const role = options(filters, [["","全部角色"], ...view.graph.roles.map(r=>[r,r])],"",refresh);
    const status = options(filters, [["","全部进度"],...STATES.map(s=>[s,s])],"",refresh);
    const counts = filters.createSpan({cls:"vl-hint"});
    const results = body.createDiv("vl-results");
    let progress = {};
    const modal = this;
    function refresh() {
      if (!results) return;
      const q=input.value.trim().toLocaleLowerCase();
      const rows = items.filter(n => (!q || [n.id,n.title,n.locator,...(n.aliases||[])].join(" ").toLocaleLowerCase().includes(q))
        && (!paper.value || (paper.value === "shared" ? n.papers.length>1 : n.papers.includes(paper.value)))
        && (!role.value || n.weights[role.value]>0)
        && (!status.value || (progress[n.id]||"未学")===status.value));
      rows.sort((a,b) => Number(b.id.toLowerCase()===q)-Number(a.id.toLowerCase()===q)
        || (role.value ? b.weights[role.value]-a.weights[role.value] : b.papers.length-a.papers.length));
      counts.setText(rows.length+" 项");
      results.empty();
      for (const n of rows) {
        const r = button(results,n.title,()=>{ modal.close(); view.focusNode(n.id); },"vl-result");
        const tag = role.value||topRole(n);
        r.createEl("small",{text:[n.id,n.papers.join(" · "),"重要度 "+view.importanceScores.get(n.id).score,tag+" "+n.weights[tag],progress[n.id]||"未学"].filter(Boolean).join("　")});
      }
      if (!rows.length) results.createDiv({text:"没有符合这组条件的节点。",cls:"vl-hint"});
    }
    input.oninput=refresh;
    input.onkeydown=e=>{ if(e.key==="Enter") results.querySelector("button")?.click(); };
    refresh(); input.focus();
    try { progress=(await view.plugin.run("list")).statuses||{}; refresh(); } catch(e){report(e);}
  }
}

class LogicView extends ItemView {
  constructor(leaf,plugin) {
    super(leaf);
    this.plugin=plugin; this.mode="near"; this.direction="both"; this.role="";
    this.back=[]; this.drafts=new Map(); this.panel="details"; this.epoch=0;
  }
  getViewType(){return VIEW;}
  getDisplayText(){return "学习逻辑图";}
  getIcon(){return "waypoints";}
  async onOpen(){
    this.contentEl.addClass("vl-root");
    this.contentEl.setText("正在读取知识库…");
    try {
      await this.plugin.ensureIndex();
      this.load();
      const current=read(this.plugin.current,{});
      this.id=this.lookup.has(current.id)?current.id:this.nodes[0]?.id;
      this.edge=this.graph.edges.find(e=>e.id===current.edgeId && [e.source,e.target].includes(this.id));
      if(this.edge)this.panel="edge";
      if(current.replyTo && this.id===current.id)this.restoreReply(current.replyTo);
      this.draw();
      if (this.id && current.id!==this.id) this.sync();
      this.registerInterval(window.setInterval(()=>this.watch(),700));
    }catch(e){
      this.contentEl.empty();
      this.contentEl.createEl("p",{text:"载入失败 · "+e.message});
      button(this.contentEl,"重新生成",async()=>{ await this.plugin.rebuild(); await this.onOpen(); });
    }
  }
  load(){
    this.graph=read(this.plugin.graphFile);
    if (!this.graph?.nodes) throw Error("无法读取图谱。");
    this.overrides=read(this.plugin.weights,{});
    this.nodes=this.graph.nodes.map(n=>({...n,weights:{...n.weights,...this.overrides[n.id]}}));
    this.lookup=new Map(this.nodes.map(n=>[n.id,n]));
    this.refreshImportance();
  }
  refreshImportance(){
    this.importanceOverrides=Object.assign(Object.create(null),read(this.plugin.importance,{}));
    this.importanceScores=this.plugin.mount.importanceFor(this.nodes,this.graph.edges,this.graph.readingKinds,this.importanceOverrides);
  }
  saveImportance(id,value){
    const overrides=Object.assign(Object.create(null),read(this.plugin.importance,{}));
    if(value===undefined)delete overrides[id];
    else if(Number.isFinite(value) && value>=0 && value<=100)overrides[id]=value;
    else throw Error("全图重要度应在 0–100 之间。");
    write(this.plugin.importance,overrides);
    this.refreshImportance();
    this.redrawMap();
  }
  importanceEditor(body,n,badge){
    body.createEl("h4",{text:"全图重要度"});
    const row=body.createDiv("vl-slider");
    row.createSpan({text:"分值"});
    const slider=row.createEl("input",{attr:{type:"range",min:"0",max:"100",step:"1","aria-label":"全图重要度"}});
    const val=row.createEl("strong");
    const reason=body.createDiv("vl-explain");
    const reset=button(body,"恢复建议重要度",()=>commit());
    const update=()=>{
      const item=this.importanceScores.get(n.id);
      slider.value=String(item.score);
      val.setText(String(item.score));
      reason.setText(item.reason);
      reset.disabled=!Object.hasOwn(this.importanceOverrides,n.id);
      badge.setText("全图重要度 "+item.score);
      badge.setAttribute("aria-label","全图重要度 "+item.score);
      badge.title=item.reason;
    };
    const commit=value=>{
      try{this.saveImportance(n.id,value);}
      catch(error){report(error);}
      update();
    };
    slider.oninput=()=>val.setText(slider.value);
    slider.onchange=()=>commit(Number(slider.value));
    update();
    body.createEl("h4",{text:"角色权重"});
  }
  restoreReply(key){
    this.replyTo=key && this.plugin.study.run("history",this.id).records.find(r=>r.id===key);
    if(this.replyTo)this.panel="chat";
  }
  sync(){
    const {id,title,path,anchor}=this.lookup.get(this.id);
    const replyTo=this.replyTo?.node===id ? this.replyTo.id : undefined;
    write(this.plugin.current,{id,title,path,anchor,updated:new Date().toISOString(),edgeId:this.edge?.id,replyTo});
  }
  watch(){
    try {
      const current=read(this.plugin.current,{});
      const edge=this.graph.edges.find(e=>e.id===current.edgeId && [e.source,e.target].includes(current.id));
      if(this.lookup.has(current.id) && (current.id!==this.id || edge?.id!==this.edge?.id || current.replyTo!==this.replyTo?.id)){
        this.focusNode(current.id,false,edge);
        if(current.replyTo){this.restoreReply(current.replyTo);this.details();}
      }
    } catch(e) { this.syncState?.setText("选择同步失败 · "+e.message); }
  }
  focusNode(id,save=true,edge=null,push=true){
    if (!this.lookup?.has(id)) return new Notice("未找到节点 "+id);
    if(this.id!==id && push) this.back.push(this.id);
    this.replyTo=null;
    this.id=id; this.edge=edge||null;
    this.panel=edge?"edge":"details";
    if(save)this.sync();
    this.draw();
  }
  draw(){
    this.map?.destroy();
    const root=this.contentEl;
    root.empty();
    const header=root.createDiv("vl-header");
    const brand=header.createDiv("vl-brand");
    setIcon(brand.createSpan(),"waypoints");
    brand.createEl("strong",{text:"学习逻辑图"});
    if(this.graph.warnings.length)button(header,this.graph.warnings.length+" 条提示",()=>{
      const modal=new Modal(this.app);
      modal.setTitle("索引提示");
      for(const w of this.graph.warnings) modal.contentEl.createEl("p",{text:w});
      modal.open();
    });
    if(!this.nodes.length){
      const empty=root.createDiv("vl-empty");
      empty.createEl("h2",{text:"从一篇笔记开始"});
      empty.createEl("p",{text:"添加 Markdown 笔记，用 requires 指定前提。普通双链显示为虚线。也可以先试读一组带有前提、证明和用途的示例。"});
      button(empty,"创建示例笔记",()=>this.plugin.demo(),"mod-cta");
      button(empty,"重新扫描",()=>this.plugin.rebuild(true));
      return;
    }
    button(header,"查找节点",()=>new NodePicker(this,false).open(),"vl-search","search");
    button(header,"基础知识池",()=>new NodePicker(this,true).open(),"","library");
    button(header,"学习记录",()=>this.recordsBrowser(),"","history");
    button(header,"重建图谱",()=>this.plugin.rebuild(true),"vl-icon","refresh-cw");
    const main=root.createDiv("vl-main");
    const center=main.createDiv("vl-center");
    const controls=center.createDiv("vl-controls");
    button(controls,"返回上一节点",()=>this.focusNode(this.back.pop(),true,null,false),"vl-icon","arrow-left").disabled=!this.back.length;
    tabs(controls,[["near","一层"],["deep","两层"],["all","全图"]],this.mode,v=>{this.mode=v;this.redrawMap();});
    options(controls,[["both","前提和用途"],["in","只看前提"],["out","只看用途"]],this.direction,v=>{this.direction=v;this.redrawMap();});
    options(controls,[["","全部角色"],...this.graph.roles.map(r=>[r,r+"权重"])],this.role,v=>{this.role=v;this.redrawMap();});
    this.canvas=center.createDiv("vl-canvas");
    const footer=center.createDiv("vl-foot");
    this.syncState=footer.createSpan({text:"本地已记录当前选择"});
    footer.createSpan({text:this.nodes.length+" 个节点 · "+this.graph.edges.length+" 条关系"});
    this.side=main.createDiv("vl-side");
    this.redrawMap(); this.details();
  }
  redrawMap(){
    this.map?.destroy();
    this.canvas.empty();
    this.map=this.plugin.mount(this.canvas,{nodes:this.nodes,edges:this.graph.edges,roles:this.graph.roles,readingKinds:this.graph.readingKinds,focus:this.id,mode:this.mode,direction:this.direction,highlightRole:this.role,
      importanceScores:this.importanceScores,
      selectedEdge:this.edge?.id,onNode:id=>this.focusNode(id),
      onEdge:e=>{
        const id=[e.source,e.target].includes(this.id)?this.id:e.target;
        this.focusNode(id,true,e);
      }});
  }
  async recordsBrowser(){
    const modal=new Modal(this.app);
    modal.setTitle("跨主题学习记录");
    modal.contentEl.addClass("vl-picker");
    const query=modal.contentEl.createEl("input",{attr:{type:"search",placeholder:"搜索节点、问题或答案"}});
    const rows=modal.contentEl.createDiv("vl-results");
    modal.open();
    const {records}=await this.plugin.run("list");
    const refresh=()=>{
      rows.empty();
      for(const r of records.filter(r=>[r.node,r.question,r.answer,r.paper].join(" ").toLowerCase().includes(query.value.toLowerCase())).sort((a,b)=>b.updated.localeCompare(a.updated))){
        const b=button(rows,r.question,()=>{
          modal.close();
          if(!this.lookup.has(r.node))return this.openSource(r);
          this.focusNode(r.node,true,this.graph.edges.find(e=>e.id===r.edgeId));this.panel="chat";this.details();
        },"vl-result");
        b.createEl("small",{text:[this.lookup.get(r.node)?.title||r.node,r.paper,r.pending?"待回答":"已答",r.updated.slice(0,10)].filter(Boolean).join(" · ")});
      }
      if(!rows.children.length)rows.createDiv({text:"没有匹配的记录。",cls:"vl-hint"});
    };
    query.oninput=refresh; refresh();
  }
  openSource(obj){
    const anchor=obj.anchor ? "#"+obj.anchor.replace(/^#/,"") : "";
    if(!this.app.metadataCache.getFirstLinkpathDest(obj.path,""))return new Notice("未找到库内来源 · "+obj.path);
    return this.app.workspace.openLinkText(obj.path+anchor,"", "tab");
  }
  sources(el,obj){
    const line=el.createDiv("vl-line");
    if(obj.path)button(line,obj.source?"关系记录":"打开笔记",()=>this.openSource(obj),"","book-open");
    let group=line;
    const refs=(obj.refs||[]).filter(r=>r.path);
    for(const [i,ref] of refs.entries()){
      if(i===3){
        const extra=el.createEl("details");
        extra.createEl("summary",{text:"其余 "+(refs.length-3)+" 处出处",cls:"vl-hint"});
        group=extra.createDiv("vl-line");
      }
      const b=button(group,ref.label||ref.path,()=>this.openSource(ref),"vl-ref");
      b.title=[ref.label,ref.path,ref.anchor].filter(Boolean).join(" · ");
    }
  }
  markdown(parent,text,source){
    const el=parent.createDiv("vl-md");
    MarkdownRenderer.render(this.app,text||"",el,source||"",this.md).catch(report);
  }
  details(){
    if(this.md)this.removeChild(this.md);
    this.md=this.addChild(new Component());
    const n=this.lookup.get(this.id);
    const el=this.side;
    const token=++this.epoch;
    el.empty();
    const tag=el.createDiv("vl-meta");
    tag.createSpan({text:n.papers.join(" · ")||"共享"});
    tag.createSpan({text:n.kind});
    el.createEl("h3",{text:n.title});
    const idLine=el.createDiv("vl-id");
    idLine.addClass("vl-line");
    idLine.createSpan({text:n.id});
    const importance=this.importanceScores.get(n.id);
    const badge=button(idLine,"全图重要度 "+importance.score,()=>{this.panel="weights";this.details();},"vl-link");
    badge.title=importance.reason;
    const input=el.createDiv("vl-askline");
    button(input,"在桌面对话追问",()=>{this.panel="chat";this.details();this.side.querySelector("textarea")?.focus();},"mod-cta","messages-square");
    button(input,"复制节点引用",()=>this.copyRef(n),"vl-icon","copy");
    const pages=[["details","内容"],["edges","关系"],["weights","权重"],["chat","问答"]];
    if(this.edge)pages.unshift(["edge","连线"]);
    tabs(el,pages,this.panel,v=>{this.panel=v;this.details();});
    const body=el.createDiv("vl-detail-body");
    if(this.panel==="edge"){
      const e=this.edge;
      body.createEl("h4",{text:e.kind});
      for(const [k,label] of [["source","起点"],["target","使用处"]]){
        button(body,label+" · "+this.lookup.get(e[k]).title,()=>this.focusNode(e[k]),"vl-link");
      }
      this.markdown(body,e.role,e.path);
      body.createDiv({text:[e.locator,e.evidence].filter(Boolean).join(" · "),cls:"vl-hint"});
      this.sources(body,e);
    } else if(this.panel==="weights"){
      this.importanceEditor(body,n,badge);
      body.createDiv({text:"各角色独立计分，范围 0–100。调整后会保存到知识库。",cls:"vl-hint"});
      for(const role of this.graph.roles){
        const row=body.createDiv("vl-slider");
        row.createSpan({text:role});
        const slider=row.createEl("input",{attr:{type:"range",min:"0",max:"100","aria-label":role}});
        slider.value=n.weights[role]||0;
        const val=row.createEl("strong",{text:slider.value});
        slider.oninput=()=>val.setText(slider.value);
        slider.onchange=()=>{
          this.overrides=read(this.plugin.weights,{});
          this.overrides=Object.assign(Object.create(null),this.overrides);
          (this.overrides[n.id]??={})[role]=Number(slider.value);
          write(this.plugin.weights,this.overrides);
          n.weights[role]=Number(slider.value);this.redrawMap();
        };
        if(n.reasons?.[role])body.createDiv({text:String(n.reasons[role]),cls:"vl-explain"});
      }
      button(body,"恢复此节点的建议权重",()=>{
        const all=read(this.plugin.weights,{});delete all[n.id];
        write(this.plugin.weights,all);this.load();this.redrawMap();this.details();
      });
    } else if(this.panel==="edges"){
      for(const [k,label,other] of [["target","前提与相关输入","source"],["source","后续用途与引用","target"]]){
        const edges=this.graph.edges.filter(e=>e[k]===n.id);
        body.createEl("h4",{text:label+" · "+edges.length});
        for(const e of edges){
          const b=button(body,this.lookup.get(e[other]).title,()=>this.focusNode(n.id,true,e),"vl-result");
          b.createEl("small",{text:e.kind+" · "+(e.locator||"查看关系")});
        }
      }
    } else if(this.panel==="chat"){
      this.chat(body,n,token);
    } else {
      const line=body.createDiv("vl-line");
      line.createSpan({text:"学习进度",cls:"vl-hint"});
      const state=options(line,STATES.map(s=>[s,s]),"未学",async value=>{
        state.disabled=true;
        try{await this.plugin.run("status",n.id,value);}
        finally{state.disabled=false;}
      });
      state.disabled=true;
      this.plugin.run("history",n.id).then(data=>{
        if(token===this.epoch){
          state.value=data.status||"未学";state.disabled=false;
          button(line,data.records.length+" 条问答",()=>{this.panel="chat";this.details();},"vl-link");
        }
      }).catch(report);
      this.markdown(body,n.summary,n.path);
      if(n.comparison){
        body.createEl("h4",{text:"同一定义在各篇中的用法"});
        this.markdown(body,n.comparison,n.path);
      }
      body.createDiv({text:n.locator||"",cls:"vl-hint"});
      this.sources(body,n);
      const roles=Object.entries(n.weights).sort((a,b)=>b[1]-a[1]).filter(([,w])=>w>0).slice(0,4);
      for(const [role,w] of roles){
        const row=body.createDiv("vl-slider");
        row.createSpan({text:role});
        row.createEl("progress",{attr:{max:"100",value:String(w)}});
        row.createSpan({text:String(w)});
      }
    }
  }
  async copyRef(n){
    const e=this.edge;
    const identity=e?"关系 "+e.id+"（"+e.source+" → "+e.target+"）":"节点 "+n.id+" · "+n.title;
    await navigator.clipboard.writeText(["请接续 Obsidian "+identity,n.title,n.path,n.summary,e?.role,e?.locator||n.locator,this.replyTo?.question,this.drafts.get(n.id)].filter(Boolean).join("\n\n"));
    new Notice("已复制节点上下文。");
  }
  async chat(body,n,token){
    body.createDiv({text:"已定位。已配置本地助手时，可切回桌面项目对话提问。也可以复制引用，或先在这里记下问题。",cls:"vl-hint"});
    if(this.edge)body.createDiv({text:this.edge.source+" → "+this.edge.target+" · "+this.edge.kind,cls:"vl-hint"});
    const input=body.createEl("textarea",{attr:{placeholder:"写下要追问的地方…",rows:"3"}});
    input.value=this.drafts.get(n.id)||"";
    input.oninput=()=>this.drafts.set(n.id,input.value);
    const line=body.createDiv("vl-line");
    const paper=options(line,[["","共用"],...n.papers.map(p=>[p,p])],n.papers.length===1?n.papers[0]:"",()=>{});
    const history=body.createDiv("vl-history");
    const save=button(line,"存为待答问题",async()=>{
      const q=input.value.trim();
      if(!q)return new Notice("请先写下问题。");
      const args=["ask",n.id,"-","--request-id",randomUUID()];
      if(this.edge)args.push("--edge",this.edge.id);
      if(paper.value)args.push("--paper",paper.value);
      if(this.replyTo?.node===n.id)args.push("--parent",this.replyTo.id);
      save.disabled=true;
      try{
        await this.plugin.study.command(args,q);
        this.drafts.delete(n.id);this.replyTo=null;
        if(token===this.epoch){this.sync();this.details();}
        new Notice("已保存到本库的学习记录。");
      }finally{save.disabled=false;}
    },"mod-cta");
    if(this.replyTo?.node===n.id){
      button(line,"取消接续",()=>{this.replyTo=null;this.sync();this.details();});
      line.createDiv({cls:"vl-hint",text:"接续问题 · "+this.replyTo.question});
    }
    try{
      const result=await this.plugin.run("history",n.id);
      if(token!==this.epoch)return;
      for(const r of [...result.records].sort((a,b)=>b.updated.localeCompare(a.updated))){
        const item=history.createDiv("vl-entry");
        item.createDiv({cls:"vl-hint",text:[r.paper,r.created.slice(0,10),r.pending?"待回答":"已答"].filter(Boolean).join(" · ")});
        this.markdown(item,r.question,r.path);
        if(r.answer)this.markdown(item,r.answer,r.path);
        const tools=item.createDiv("vl-line");
        const edge=this.graph.edges.find(e=>e.id===r.edgeId);
        if(edge)button(tools,"回到连线",()=>this.focusNode(n.id,true,edge));
        button(tools,"接着问",()=>{this.replyTo=r;this.edge=edge;this.sync();this.redrawMap();this.details();this.side.querySelector("textarea")?.focus();});
        button(tools,"查看记录",()=>this.openSource(r));
      }
    }catch(e){report(e);}
  }
  async onClose(){this.map?.destroy();this.epoch++;}
}

class Preferences extends PluginSettingTab {
  display(){
    const root=this.containerEl;
    root.empty();
    let value=this.plugin.folder;
    new Setting(root).setName("来源文件夹")
      .setDesc("填入库内的文件夹路径，包含子文件夹。留空可读取全部笔记。Vibe Learning 数据目录和标有 vl_ignore: true 的笔记始终排除。")
      .addText(input=>input.setPlaceholder("例如 课程/概率论").setValue(value).onChange(v=>value=v))
      .addButton(b=>b.setButtonText("应用").onClick(async()=>{
        try{
          const folder=value.trim().replace(/\\/g,"/").replace(/^\/+|\/+$/g,"");
          if(folder && (!this.app.vault.getFolderByPath(folder) || isData(folder)))
            throw Error("请指定库中已有的笔记文件夹。");
          this.plugin.folder=folder;
          await this.plugin.saveData({folder});
          await this.plugin.rebuild(true);
        }catch(error){report(error);}
      }));
    root.createEl("p",{text:"本地索引包含笔记摘要和关系，学习记录保存在 Vibe Learning/records。更改索引范围会保留已有问答。"});
  }
}

function isData(name){
  return name===DATA || name.startsWith(DATA+"/");
}

module.exports=class VibeLearning extends Plugin {
  async run(...args){return this.study.run(...args);}
  views(){return this.app.workspace.getLeavesOfType(VIEW).map(l=>l.view).filter(v=>v instanceof LogicView);}
  includes(name){
    return !!name && name.endsWith(".md") && !isData(name) && (!this.folder || name.startsWith(this.folder+"/"));
  }
  async scan(){
    const {metadataCache:cache,vault}=this.app;
    const notes=[], warnings=[];
    const files=vault.getMarkdownFiles().filter(f=>this.includes(f.path)).sort((a,b)=>a.path.localeCompare(b.path));
    for(let i=0;i<files.length;i+=24){
      const batch=await Promise.all(files.slice(i,i+24).map(async file=>{
        const meta=cache.getFileCache(file);
        const source=await vault.cachedRead(file);
        const info=getFrontMatterInfo(source);
        let frontmatter;
        try {
          frontmatter=info.exists?parseYaml(info.frontmatter)||{}:{};
        } catch {
          warnings.push(file.path+" · 无法解析笔记属性，已跳过。");
          return;
        }
        if(frontmatter.vl_ignore===true)return;
        const links=[];
        for(const ref of [...(meta?.links||[]),...(meta?.embeds||[])]){
          const {path:link,subpath}=parseLinktext(ref.link);
          if(!link)continue;
          const dest=cache.getFirstLinkpathDest(link,file.path);
          if(!dest || isData(dest.path))continue;
          links.push({path:dest.path,anchor:subpath.replace(/^#/,""),label:ref.displayText || dest.basename});
        }
        return {path:file.path,frontmatter,body:source.slice(info.contentStart),links};
      }));
      notes.push(...batch.filter(Boolean));
    }
    const graph=buildGraph(notes);
    graph.warnings.push(...warnings);
    return graph;
  }
  async ensureIndex(){
    if(this.building)return this.building;
    if(!this.indexed || this.dirty)return this.rebuild();
  }
  async rebuild(user=false){
    if(this.building){this.again=true;return this.building;}
    this.building=(async()=>{
      let graph;
      do{
        this.again=false;
        graph=await this.scan();
      }while(this.again);
      if(this.stopped)return;
      write(this.graphFile,graph);
      this.indexed=true;this.dirty=false;
      for(const view of this.views()){
        if(!view.lookup)continue;
        view.load();
        view.back=view.back.filter(id=>view.lookup.has(id));
        const old=view.id, previousEdge=view.edge?.id;
        if(!view.lookup.has(old)){view.id=graph.nodes[0]?.id;view.replyTo=null;view.panel="details";}
        view.edge=graph.edges.find(e=>e.id===previousEdge && [e.source,e.target].includes(view.id));
        if(!view.edge && view.panel==="edge")view.panel="details";
        if(view.id && (view.id!==old || previousEdge!==view.edge?.id))view.sync();
        view.draw();
      }
      if(user)new Notice("索引完成 · "+graph.nodes.length+" 个节点 · "+graph.edges.length+" 条关系");
    })();
    try{await this.building;}finally{this.building=null;}
  }
  async open(id,edgeId){
    const ws=this.app.workspace;
    let leaf=ws.getLeavesOfType(VIEW)[0];
    if(!leaf){leaf=ws.getLeaf("tab");await leaf.setViewState({type:VIEW,active:true});}
    await ws.revealLeaf(leaf);
    if(id && leaf.view.lookup)leaf.view.focusNode(id,true,leaf.view.graph.edges.find(e=>e.id===edgeId && [e.source,e.target].includes(id)));
  }
  async locate(file){
    await this.ensureIndex();
    const graph=read(this.graphFile);
    const node=graph.nodes.find(n=>n.path===file?.path);
    const edge=graph.edges.find(e=>e.path===file?.path);
    if(!node&&!edge)new Notice("当前文件未被索引，可检查来源文件夹和笔记属性。");
    return this.open(node?.id || edge?.target,node?undefined:edge?.id);
  }
  async demo(){
    const vault=this.app.vault;
    const dir=(this.folder?this.folder+"/":"")+"Vibe Learning 示例";
    const items=require("./examples");
    if(!vault.getAbstractFileByPath(dir))await vault.createFolder(dir);
    for(const [name,content] of Object.entries(items)){
      const file=dir+"/"+name+".md";
      if(!vault.getAbstractFileByPath(file))await vault.create(file,content);
    }
    await this.rebuild();
    return this.locate(vault.getAbstractFileByPath(dir+"/贝叶斯公式.md"));
  }
  async onload(){
    this.folder=(await this.loadData())?.folder || "";
    const study=path.join(this.app.vault.adapter.getBasePath(),DATA);
    this.study=new Study(study,DATA);
    this.current=this.study.current;
    this.weights=path.join(study,"weights.json");
    this.importance=path.join(study,"importance.json");
    this.graphFile=path.join(study,"graph.json");
    this.mount=mountMap;
    this.registerView(VIEW,leaf=>new LogicView(leaf,this));
    this.addSettingTab(new Preferences(this.app,this));
    const open=()=>this.open().catch(report);
    this.addRibbonIcon("waypoints","学习逻辑图",open);
    this.addCommand({id:"open-logic",name:"打开学习逻辑图",callback:open});
    this.addCommand({id:"focus-note",name:"在图中定位当前笔记",callback:()=>this.locate(this.app.workspace.getActiveFile()).catch(report)});
    this.addCommand({id:"refresh",name:"重建学习图谱",callback:()=>this.rebuild(true).catch(report)});
    this.addCommand({id:"demo",name:"创建示例笔记",callback:()=>this.demo().catch(report)});
    this.registerObsidianProtocolHandler("vibe-learning",params=>this.open(params.id,params.edge).catch(report));
    this.registerEvent(this.app.workspace.on("file-menu",(menu,file)=>{
      if(this.includes(file.path))menu.addItem(i=>i.setTitle("在学习逻辑图中定位").setIcon("waypoints").onClick(()=>this.locate(file).catch(report)));
    }));
    let timer,historyTimer;
    const changed=(file,oldPath)=>{
      const p=file.path;
      if(p.startsWith(DATA+"/records/")){
        clearTimeout(historyTimer);
        historyTimer=setTimeout(()=>this.views().forEach(v=>{
          if(v.id && (v.panel==="chat"||v.panel==="details") && !v.side?.querySelector("textarea:focus"))v.details();
        }),350);
      }
      if(!this.includes(p) && !(typeof oldPath==="string"&&this.includes(oldPath)))return;
      this.dirty=true;
      if(!this.indexed && !this.building)return;
      clearTimeout(timer);timer=setTimeout(()=>this.rebuild().catch(report),800);
    };
    this.register(()=>{this.stopped=true;clearTimeout(timer);clearTimeout(historyTimer);});
    for(const event of ["create","delete","rename","modify"])this.registerEvent(this.app.vault.on(event,changed));
    this.registerEvent(this.app.metadataCache.on("changed",file=>changed(file)));
    this.registerEvent(this.app.metadataCache.on("resolved",()=>{
      if(this.needsResolution){this.needsResolution=false;this.rebuild().catch(report);}
    }));
    this.app.workspace.onLayoutReady(()=>{
      if(this.stopped)return;
      this.needsResolution=true;
      this.rebuild().catch(report);
    });
  }
};
