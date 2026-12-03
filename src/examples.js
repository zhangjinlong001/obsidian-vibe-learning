"use strict";

// opt-in example notes, containing only synthetic data
function note(id,kind,props,body){
  return "---\nvl_id: vl-demo-"+id+"\nkind: "+kind+"\n"+props+"\n---\n\n"+body+"\n";
}

module.exports={
  "如何用新证据修正估计":note("goal","问题","paper: 概率论","看见乌云以后，下雨的概率和往常一样吗？"),
  "条件概率":note("conditional","定义","paper: 概率论","当 $P(B)>0$ 时，$P(A\\mid B)=P(A\\cap B)/P(B)$。"),
  "全概率公式":note("total","公式","pool: true\npaper: 概率论","若 $0<P(A)<1$，则 $P(B)=P(B\\mid A)P(A)+P(B\\mid A^c)P(A^c)$。"),
  "用两种方式计算交集":note("proof","证明","paper: 概率论","在 $P(A),P(B)>0$ 时，交集概率既是 $P(B\\mid A)P(A)$，也是 $P(A\\mid B)P(B)$。令两式相等，除以 $P(B)$。"),
  "贝叶斯公式":note("bayes","公式","paper: 概率论\npool: true\naliases: [Bayes]\nrequires: [vl-demo-conditional, vl-demo-total, vl-demo-proof, vl-demo-goal]\nweights:\n  基础: 85\n  结论: 100","若 $P(A)$ 和 $P(B)$ 都为正，则\n\n$$\nP(A\\mid B)=\\frac{P(B\\mid A)P(A)}{P(B)}.\n$$\n\n只知道两种情况下的似然和先验时，可用全概率公式算分母。"),
  "天气预报":note("weather","应用","uses: [vl-demo-bayes]\npaper: 天气预报","在假设的 100 天中，有 20 天下雨，其中 16 天有乌云。无雨天里有 24 天有乌云。已知有乌云，降雨的经验频率为 $16/(16+24)=40\\%$。"),
  "文本分类":note("classify","应用","uses: [vl-demo-bayes]\npaper: 文本分类","以主题为事件 $A$，以某个词的出现为事件 $B$，用词频信息修正对主题的判断。"),
  "贝叶斯与拉普拉斯":note("reading","笔记","paper: 思想史","读 [[贝叶斯公式]] 时可以另查发现史。这个引用只用于阅读导航。"),
  "问题如何引出公式":"---\nvl_type: relation\nsource: vl-demo-goal\ntarget: vl-demo-bayes\nkind: 提出问题\nrole: 已知证据在不同假设下出现的频率，希望反过来求看到证据后各假设的概率。\nlocator: 示例笔记 · 如何用新证据修正估计\n---\n\n参见 [[如何用新证据修正估计]] 和 [[贝叶斯公式]]。\n",
  "如何计算分母":"---\nvl_type: relation\nsource: vl-demo-total\ntarget: vl-demo-bayes\nkind: 展开分母\nrole: 在例题只给先验和似然时，对两种互斥情况求和，得到分母。若已经知道证据的概率，可直接使用。\nlocator: 示例笔记 · 全概率公式\nrefs: ['[[全概率公式]]']\n---\n\n用 [[天气预报]] 中两组有乌云的天数进行检验。\n"
};
