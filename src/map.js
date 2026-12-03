// An SVG diagram rendered by the Obsidian view. Positions are local to this view.
const roleColors = {
  问题: '#b56342', 基础: '#14877d', 对象: '#9963b1', 构造: '#c08726',
  前提: '#517eab', 证明: '#44735a', 结论: '#525ac2', 应用: '#bd557e'
};
const defaultReadingKinds = ['笔记引用', '定义分项', '同名语境', '审读引用'];
const svgUri = 'http://www.w3.org/2000/svg';

function primary(node, roles) {
  return roles.reduce((best, name) => (node.weights?.[name] || 0) > (node.weights?.[best] || 0) ? name : best, '未分类');
}

function groupName(node) {
  if (node.pool) return '基础知识池';
  if (node.papers?.length) return node.papers[0];
  if (node.topic) return String(node.topic);
  if (node.path?.includes('/')) return node.path.split('/')[0];
  return '其他笔记';
}

function reference(node) {
  const count = node.papers?.length || 0;
  const label = node.pool ? '基础池' : (count > 1 ? groupName(node) + ' +' + (count - 1) : groupName(node));
  return [label, node.kind].filter(Boolean).join(' · ');
}

// Role weights describe *what* a note does. Importance describes its place
// in the argument. Count distinct neighbours, never multiple citations of one.
function importanceFor(nodes, edges, readingKinds = defaultReadingKinds, overrides = {}) {
  const weak = new Set(readingKinds ?? defaultReadingKinds);
  const stats = new Map(nodes.map(n => [n.id, {before:new Set(), after:new Set(), reading:new Set()}]));
  for (const {source,target,kind} of edges) {
    const a = stats.get(source), b = stats.get(target);
    if (!a || !b || a===b) continue;
    if (weak.has(kind)) {
      a.reading.add(target); b.reading.add(source);
    } else {
      a.after.add(target); b.before.add(source);
    }
  }
  const valid = n => Number.isFinite(n) && n >= 0 && n <= 100;
  const result = new Map();
  for (const n of nodes) {
    const {before,after,reading} = stats.get(n.id);
    for(const id of before) reading.delete(id);
    for(const id of after) reading.delete(id);
    const a=before.size, b=after.size, c=reading.size;
    const major = /^(主定理|核心构造|main theorem|main result)$/i.test(n.kind);
    const key = /^(定理|构造|问题|结论|研究对象|theorem|construction|question|result|conclusion|object)$/i.test(n.kind);
    const prior = major ? 36 : key ? 14 : n.pool ? 4 : 0;
    const connected = 48*(1-Math.exp(-(a+b)/4)) + 13*(1-Math.exp(-Math.min(a,b)/2));
    const references = 13*(1-Math.exp(-c/4));
    const auto = Math.min(90,Math.round(8+prior+connected+references));
    const manual = Object.hasOwn(overrides,n.id) && valid(overrides[n.id]);
    const score = manual ? overrides[n.id] : valid(n.importance) ? n.importance : auto;
    const origin = manual ? '手动设定' : valid(n.importance) ? n.importanceReason || '笔记属性 importance' : '按节点类别和相邻关系估算';
    result.set(n.id,{score, reason:origin+' · '+a+' 项逻辑输入，'+b+' 处后续用途，'+c+' 个阅读关联'});
  }
  return result;
}

function prominence(score,roleWeight) {
  const value = Math.max(0,Math.min(1,score/100));
  const t = roleWeight == null ? value : Math.max(0, Math.min(1,roleWeight/100))*(.36+.64*value);
  return {
    radius: +(7 + 25*Math.pow(t,1.4)).toFixed(2),
    opacity: +(.50 + .50*Math.sqrt(t)).toFixed(3),
    ink: Math.round(60+40*t),
    halo: +(.01 + .20*t*t).toFixed(3)
  };
}

function neighborhood(nodes, links, focus, mode, direction) {
  const index = new Map(nodes.map(n => [n.id, n]));
  const incoming = new Map(), outgoing = new Map();
  const valid = links.filter(e => e.source !== e.target && index.has(e.source) && index.has(e.target));
  for (const e of valid) {
    if (!incoming.has(e.target)) incoming.set(e.target, []);
    if (!outgoing.has(e.source)) outgoing.set(e.source, []);
    incoming.get(e.target).push(e.source);
    outgoing.get(e.source).push(e.target);
  }
  // Both directions are followed separately, so a sibling is never shown as a prerequisite.
  const layer = new Map([[focus, 0]]);
  const max = mode === 'near' ? 1 : mode === 'deep' ? 2 : Infinity;
  function follow(list, sign) {
    const seen = new Set([focus]);
    let queue = [focus];
    for (let depth = 1; depth <= max && queue.length; depth++) {
      const next = [];
      for (const point of queue) {
        for (const id of list.get(point) || []) {
          if (seen.has(id)) continue;
          seen.add(id);
          next.push(id);
          if (!layer.has(id) || Math.abs(layer.get(id)) > depth) layer.set(id, sign * depth);
        }
      }
      queue = next;
    }
  }
  const all = mode === 'all' && direction === 'both';
  if (!all && direction !== 'out') follow(incoming, -1);
  if (!all && direction !== 'in') follow(outgoing, 1);
  const visible = nodes.filter(n => all || layer.has(n.id));
  const edges = valid.filter(e => {
    if (all) return true;
    if (!layer.has(e.source) || !layer.has(e.target)) return false;
    if (direction === 'in' && e.source === focus) return false;
    if (direction === 'out' && e.target === focus) return false;
    return mode !== 'near' || e.source === focus || e.target === focus;
  });
  return { visible, edges, layer, incoming, outgoing };
}

function positions(data, focus, mode, aspect, rank) {
  const { visible, layer, incoming, outgoing } = data;
  const result = new Map(), groups = [];
  const degree = n => (incoming.get(n.id)?.length || 0) + (outgoing.get(n.id)?.length || 0);
  const collator = new Intl.Collator('zh-CN', {numeric: true});
  const byId = (a, b) => collator.compare(a.id, b.id);
  if (mode === 'all') {
    const buckets = new Map();
    for (const node of visible) {
      const key = groupName(node);
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(node);
    }
    // Pack variable-size groups by row. A single large source shouldn't set the
    // cell size for all of the small folders in a general-purpose vault.
    const items = [...buckets].map(([name, group]) => {
      const radius = Math.sqrt(group.length - 1) * 52 + 52;
      return { name, group, radius, width: Math.max(310, radius * 2 + 70), height: radius * 2 + 148 };
    }).sort((a, b) => b.group.length - a.group.length || collator.compare(a.name, b.name));
    const area = items.reduce((sum, g) => sum + g.width * g.height, 0);
    const balanced = items.length===4 && aspect>=.85 && aspect<=2.35 && items[3].width>items[0].width*.5;
    const target = balanced ? (items[0].width + items[1].width)*Math.min(1.45,Math.max(1,aspect*.90)) :
      Math.max(items[0].width, Math.sqrt(area * Math.min(3, Math.max(.6, aspect))) * 1.13);
    let left = 0, top = 0, rowHeight = 0;
    items.forEach(({name, group, radius, width, height},i) => {
      if (balanced ? i===2 : left && left + width > target) { top += rowHeight; left = 0; rowHeight = 0; }
      const cx = balanced ? target*(i%2===0 ? .25 : .75) : left+width/2;
      const cy = top + radius + 70;
      groups.push({name, x: cx, y: cy - radius - 20, cy, radius, count: group.length, width, members:group, only: group.length === 1 && group[0].id});
      left += width;
      rowHeight = Math.max(rowHeight, height);
      group.sort((a, b) => rank(b) - rank(a) || degree(b) - degree(a) || byId(a, b));
      group.forEach((node, j) => {
        const angle = j * Math.PI * (3 - Math.sqrt(5));
        const r = Math.sqrt(j) * 52 + (j ? 22 : 0);
        result.set(node.id, {x: cx + r * Math.cos(angle), y: cy + r * Math.sin(angle), groupX:cx, column: 0});
      });
    });
  } else {
    const cols = new Map();
    for (const node of visible) {
      const col = layer.get(node.id);
      if (!cols.has(col)) cols.set(col, []);
      cols.get(col).push(node);
    }
    const rows = Math.max(...[...cols.values()].map(a => a.length));
    const near = mode === 'near';
    const step = near ? Math.max(168, Math.min(302, (rows * 70 * aspect - 400) / 2)) : 170;
    for (const col of [0, -1, 1, -2, 2]) {
      const list = cols.get(col);
      if (!list) continue;
      function parentY(n) {
        const neighbors = (col < 0 ? outgoing : incoming).get(n.id) || [];
        const ys = neighbors.map(id => result.get(id)?.y).filter(Number.isFinite);
        return ys.reduce((total, y) => total + y, 0) / (ys.length || 1);
      }
      list.sort((a, b) => parentY(a) - parentY(b) || byId(a, b));
      const spacing = near ? 70 : Math.abs(col) === 2 ? 66 : 98;
      list.forEach((node, i) => {
        result.set(node.id, {x: col * step, y: (i - (list.length - 1) / 2) * spacing, column: col});
      });
    }
  }
  return {result, groups};
}

module.exports = function mountMap(container, options = {}) {
  const { nodes = [], edges = [], roles = Object.keys(roleColors), mode = 'near', direction = 'both',
          highlightRole, onNode = () => {}, onEdge = () => {} } = options;
  const readingLinks = new Set(options.readingKinds ?? defaultReadingKinds);
  const doc = container.ownerDocument;
  function html(tag, parent, cls, content) {
    const el = doc.createElement(tag);
    el.className = cls;
    if (content) el.textContent = content;
    parent.appendChild(el);
    return el;
  }
  function svg(tag, parent, attrs, text) {
    const el = doc.createElementNS(svgUri, tag);
    for (const [k, value] of Object.entries(attrs)) el.setAttribute(k, String(value));
    if (text) el.textContent = text;
    parent.appendChild(el);
    return el;
  }
  const root = html('div', container, 'vlm-root');
  if (!nodes.length) {
    html('div', root, 'vlm-empty', '当前条件下没有可显示的节点');
    return {destroy: () => root.remove(), fit() {}};
  }
  const focus = nodes.some(n => n.id === options.focus) ? options.focus : nodes[0].id;
  const data = neighborhood(nodes, edges, focus, mode, direction);
  const overview = mode === 'all', near = mode === 'near';
  const scores = options.importanceScores || importanceFor(nodes, edges, readingLinks, options.importanceOverrides);
  const ref = options.referenceLabel || reference;
  const roleWeight = n => n.weights?.[highlightRole || primary(n, roles)] || 0;
  const score = n => scores.get(n.id).score;
  const visual = new Map(data.visible.map(n => [n.id, prominence(score(n),highlightRole ? roleWeight(n) : null)]));
  const rank = n => visual.get(n.id).radius;
  const stage = html('div', root, 'vlm-stage');
  const chart = svg('svg', stage, {class: 'vlm-canvas', width: '100%', height: '100%', role: 'group',
    'aria-label': '逻辑关系图，点击节点切换焦点，点击箭头查阅依据'});
  const markerId = 'vlm-' + Math.random().toString(36).slice(2);
  const defs = svg('defs', chart, {});
  for (const style of ['plain', 'active', 'reading']) {
    const marker = svg('marker', defs, {id: markerId + style, viewBox: '0 0 10 10',
      refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto', markerUnits: 'strokeWidth'});
    svg('path', marker, {d: 'M0,0 L10,5 L0,10 L2,5 Z', class: 'vlm-marker-' + style});
  }
  const world = svg('g', chart, {});
  const titleLayer = svg('g', world, {class: 'vlm-group-titles'});
  const linkLayer = svg('g', world, {class: 'vlm-links'});
  const nodeLayer = svg('g', world, {class: 'vlm-nodes'});
  const controls = html('div', stage, 'vlm-controls');
  function button(label, text, action) {
    const b = html('button', controls, 'vlm-control', text);
    b.title = label;
    b.type = 'button';
    b.setAttribute('aria-label', label);
    b.addEventListener('click', action);
    return b;
  }
  button('缩小', '−', () => zoom(1 / 1.25));
  const fitButton = button('显示全部可见节点', '适应', () => fit());
  button('放大', '＋', () => zoom(1.25));
  const tip = html('div', stage, 'vlm-tip');
  tip.hidden = true;
  const legend = html('div', root, 'vlm-key');
  const roleSet = new Set(data.visible.map(n => primary(n, roles)));
  for (const role of [...roles, '未分类'].filter(name => roleSet.has(name))) {
    const item = html('span', legend, 'vlm-code', role);
    item.style.setProperty('--vlm-dot', roleColors[role] || '#607d9b');
  }
  if(overview){
    const key=html('span',legend,'vlm-size-key vlm-importance-key');
    html('span',key,'',highlightRole ? highlightRole+'权重 × 重要度' : '重要度');
    html('span',key,'','低');
    for(const s of [10,50,100]){
      const dot=html('i',key,'');
      const style=prominence(s);
      dot.style.width=dot.style.height=(style.radius*.46)+'px';
      dot.style.opacity=style.opacity*style.ink/100;
    }
    html('span',key,'','高');
    html('span',key,'vlm-ring-key','当前');
  }else html('span', legend, 'vlm-size-key', '大小随' + (highlightRole || '主角色') + '权重变化');
  if (data.edges.some(e => readingLinks.has(e.kind))) html('span', legend, 'vlm-dashed-key', '虚线为阅读关联');
  if (data.visible.length === 1) html('div', stage, 'vlm-lone', '当前方向暂无连线');

  const cx = doc.createElement('canvas').getContext('2d');
  cx.font = '13px "Microsoft YaHei", sans-serif';
  const segmenter = new Intl.Segmenter('zh-CN', {granularity: 'word'});
  function ellipsis(text, width) {
    if (cx.measureText(text).width <= width) return text;
    let out = '';
    for (const char of text) {
      if (cx.measureText(out + char + '…').width > width) break;
      out += char;
    }
    return out + '…';
  }
  function wrap(text, width) {
    const measure = s => cx.measureText(s).width;
    if (measure(text) <= width) return [text];
    const words = measure(text) <= width * 2 ? [...segmenter.segment(text)].map(item => item.segment) : [];
    let result, min = Infinity;
    for (let i = 1; i < words.length; i++) {
      const first = words.slice(0, i).join('').trimEnd();
      const second = words.slice(i).join('').trimStart();
      const score = Math.abs(measure(first) - measure(second)) + (/^[？！。，、）]/.test(second) ? 50 : 0);
      if (score < min && Math.max(measure(first), measure(second)) <= width) {
        min = score;
        result = [first, second];
      }
    }
    if (result) return result;
    const chars = Array.from(text);
    const lines = ['', ''];
    for (const i of [0, 1]) {
      while (chars.length && measure(lines[i] + chars[0]) < width - 8) lines[i] += chars.shift();
    }
    if (chars.length) lines[1] += '…';
    return lines;
  }
  const dimensions = stage.getBoundingClientRect();
  const {result: pos, groups} = positions(data, focus, mode, dimensions.width / (dimensions.height || 1), rank);
  const allById = new Map(data.visible.map(n => [n.id, n]));
  const nodeEls = new Map(), edgeEls = [];
  const singletons = new Set(groups.filter(g => g.count === 1).map(g => g.only));
  const radius = n => overview ? rank(n) : (n.id === focus ? 16 : 5) + roleWeight(n) * 0.084;
  const groupLabels = groups.map(g => {
    const label = svg('text', titleLayer, {x: g.x, y: g.y, 'text-anchor': 'middle'}, ellipsis(g.name, 140) + ' · ' + g.count);
    svg('title', label, {}, g.name);
    return label;
  });
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  function bounds(x, y, w, h) {
    left = Math.min(left, x); top = Math.min(top, y);
    right = Math.max(right, x + w); bottom = Math.max(bottom, y + h);
  }
  for (const g of groups) bounds(g.x - 135, g.y - 50, 270, 60);
  let drag = null, ignoreClick = false, scale = 1, tx = 0, ty = 0;
  let current = null;
  function showTip(event, title, caption, location) {
    if (drag) return;
    const stageRect = stage.getBoundingClientRect();
    const rect = event.currentTarget.getBoundingClientRect();
    const px = (event.clientX || rect.left + rect.width / 2) - stageRect.left;
    const py = (event.clientY || rect.top + rect.height / 2) - stageRect.top;
    tip.replaceChildren();
    html('strong', tip, '', title);
    if (caption) html('div', tip, '', caption);
    if (location) html('small', tip, '', location);
    tip.hidden = false;
    tip.style.left = Math.max(6, Math.min(px + 14, stageRect.width - tip.offsetWidth - 8)) + 'px';
    tip.style.top = Math.max(6, py + tip.offsetHeight + 18 > stageRect.height ? py - tip.offsetHeight - 12 : py + 14) + 'px';
  }
  const selected = options.selectedEdge == null ? null : data.edges.find(e => e.id === options.selectedEdge);
  function highlight(id, edge) {
    if (!id && !edge) edge = selected;
    current = id || edge;
    const related = new Set(id ? [id] : []);
    for (const item of edgeEls) {
      const e = item.edge;
      const active = edge ? e === edge : id && (e.source === id || e.target === id);
      if (active) {
        related.add(e.source); related.add(e.target);
      }
      if (item.active !== !!active) {
        item.active = !!active;
        item.el.classList.toggle('vlm-active', item.active);
        item.line.setAttribute('marker-end', 'url(#' + markerId + (active ? 'active' : item.style) + ')');
      }
    }
    for (const [key, el] of nodeEls) el.classList.toggle('vlm-active', related.has(key));
    world.classList.toggle('vlm-tracing', !!current);
  }
  function bind(el, activate, hover) {
    el.addEventListener('click', event => {
      if (ignoreClick) return;
      event.stopPropagation();
      tip.hidden = true;
      activate();
    });
    el.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        event.stopPropagation();
        activate();
      }
    });
    function clear() { tip.hidden = true; highlight(null); }
    el.addEventListener('pointerenter', event => { if (!drag) hover(event); });
    el.addEventListener('pointerleave', clear);
    el.addEventListener('focus', event => { if (el.matches(':focus-visible')) hover(event); });
    el.addEventListener('blur', clear);
  }

  const pairs = new Map();
  for (const edge of data.edges) {
    const key = JSON.stringify([edge.source, edge.target]);
    if (!pairs.has(key)) pairs.set(key, []);
    pairs.get(key).push(edge);
  }
  for (const parallel of pairs.values()) parallel.forEach((edge, i) => {
    const a = pos.get(edge.source), b = pos.get(edge.target);
    const source = allById.get(edge.source), target = allById.get(edge.target);
    const dx = b.x - a.x, dy = b.y - a.y;
    const offset = (i - (parallel.length - 1) / 2) * 25;
    const dir = dx < 0 ? -1 : 1;
    const same = dx === 0;
    const arm = near ? Math.abs(dx) * .45 : Math.abs(dx) * .42;
    const p1 = { x: a.x + (overview ? dx * .34 : same ? 66 : dir * arm),
      y: a.y + (overview ? dy * .34 : 0) + offset };
    const p2 = { x: b.x - (overview ? dx * .34 : same ? -66 : dir * arm),
      y: b.y - (overview ? dy * .34 : 0) + offset };
    if (near && edge.target === focus) {
      p2.y += Math.max(-135, Math.min(48, -dy * (dy < 0 ? .22 : .55)));
      p2.x -= 20;
    }
    if (near && edge.source === focus) {
      p1.y += Math.max(-135, Math.min(48, dy * (dy > 0 ? .22 : .55)));
      p1.x += 20;
    }
    function rim(center, control, node) {
      const x = control.x - center.x, y = control.y - center.y;
      const d = Math.hypot(x, y) || 1;
      const r = radius(node) + (node.id === focus ? 7 : 4);
      return (center.x + x * r / d) + ',' + (center.y + y * r / d);
    }
    const d = 'M' + rim(a, p1, source) + ' C' + p1.x + ',' + p1.y + ' ' + p2.x + ',' + p2.y + ' ' + rim(b, p2, target);
    const style = readingLinks.has(edge.kind) ? 'reading' : 'plain';
    const focused = edge.source === focus || edge.target === focus;
    const el = svg('g', linkLayer, {class: 'vlm-edge vlm-' + style + (focused ? ' vlm-direct' : ''),
      role: 'button', tabindex: overview && !focused ? -1 : 0, 'aria-label': source.title + ' → ' + target.title + '，' + edge.kind});
    const line = svg('path', el, {d, class: 'vlm-line', 'marker-end': 'url(#' + markerId + style + ')'});
    svg('path', el, {d, class: 'vlm-hit'});
    if (near && !same && parallel.length === 1) {
      const incoming = edge.target === focus;
      const anchor = incoming ? a : b;
      const lab = svg('text', el, {x: anchor.x + (incoming ? 52 : -52), y: anchor.y - 8, 'text-anchor': 'middle'}, edge.kind);
      if (edge.kind.length > 7) lab.textContent = edge.kind.slice(0, 6) + '…';
    }
    edgeEls.push({el, edge, line, style, active: false});
    bind(el, () => onEdge(edge), event => {
      highlight(null, edge);
      showTip(event, source.title + ' → ' + target.title, edge.kind + ' · ' + (edge.role || ''), edge.locator);
    });
  });

  for (const node of data.visible) {
    const point = pos.get(node.id);
    const {x, y, column} = point;
    const isFocus = node.id === focus;
    const name = primary(node, roles);
    const r = radius(node);
    const el = svg('g', nodeLayer, {
      transform: 'translate(' + x + ' ' + y + ')',
      class: 'vlm-node' + (isFocus ? ' vlm-chosen' : '') + (singletons.has(node.id) ? ' vlm-singleton' : '') +
        (highlightRole && !roleWeight(node) ? ' vlm-unweighted' : ''),
      role: 'button', tabindex: 0, 'data-importance':score(node),
      'aria-label': node.title + '，' + ref(node) + '，重要度 ' + score(node)
    });
    nodeEls.set(node.id, el);
    el.style.setProperty('--vlm-dot', roleColors[name] || '#607d9b');
    if (overview) {
      const v = visual.get(node.id);
      el.style.setProperty('--vlm-alpha',String(v.opacity));
      el.style.setProperty('--vlm-ink',v.ink+'%');
      el.style.setProperty('--vlm-glow',String(v.halo));
      svg('circle',el,{r:Math.max(22,r+6),class:'vlm-touch'});
    }
    svg('circle', el, {r: r + 8, class: 'vlm-halo'});
    svg('circle', el, {r: r + 4, class: 'vlm-outline'});
    svg('circle', el, {r, class: 'vlm-dot'});
    if (isFocus) svg('circle', el, {r: overview?Math.min(5,r*.28):4, class: 'vlm-core'});
    const side = near ? column !== 0 : Math.abs(column) === 2;
    const captionX = side ? Math.sign(column) * 23 : 0;
    const captionY = side ? -13 : r + (isFocus ? 28 : 16);
    const anchor = side ? (column < 0 ? 'end' : 'start') : 'middle';
    const lines = wrap(node.title, isFocus ? 130 : side ? 166 : 150);
    const label = svg('g', el, {class: 'vlm-label', 'text-anchor': anchor});
    if (!singletons.has(node.id)) {
      svg('text', label, {x: captionX, y: captionY, class: 'vlm-ref'}, ellipsis(ref(node), side ? 185 : 164));
    }
    lines.forEach((line, i) => svg('text', label,
      {x: captionX, y: captionY + (singletons.has(node.id) ? 0 : 19) + i * 17, class: 'vlm-title'}, line));
    const half = isFocus ? 114 : 99;
    bounds(x + (side ? (column < 0 ? -204 : -18) : -half), y - 30,
      side ? 222 : half * 2, side ? 62 : captionY + 75);
    bind(el, () => onNode(node.id), event => {
      highlight(node.id);
      const weights = roles.filter(k => node.weights?.[k]).sort((a,b) => node.weights[b] - node.weights[a]);
      const info = [ref(node), '重要度 '+score(node), weights.map(k => k + ' ' + node.weights[k]).join(' · ')];
      showTip(event, node.title, info.filter(Boolean).join(' ｜ '), node.locator);
    });
  }
  if (selected) highlight(null);
  world.classList.toggle('vlm-overview', overview);
  const center = pos.get(focus);
  // Keep the most important titles readable at fit-to-window scale. Label
  // geometry lives in screen coordinates so zoom never shrinks the type.
  const captions = overview && svg('g',chart,{class:'vlm-captions','aria-hidden':'true'});
  const headline = new Map();
  for(const group of groups)group.members.forEach((n,i)=>headline.set(n.id,i));
  const ordered=overview ? [...data.visible].sort((a,b)=>
    Number(b.id===focus)-Number(a.id===focus) ||
    headline.get(a.id)-headline.get(b.id) || rank(b)-rank(a)) : [];
  function labelOverview(){
    if(!overview)return;
    const width=stage.clientWidth, height=stage.clientHeight;
    const large=width>=800 && height>=520;
    const count=scale>.65?10:large?3:2;
    const limit=Math.max(4,Math.floor(width*height/17500));
    const occupied=[{x:width-135,y:0,w:135,h:48}];
    for(const g of groups)occupied.push({x:tx+scale*g.x-67,y:ty+scale*g.y-16,w:134,h:23});
    const points=ordered.map(n=>({n,x:tx+pos.get(n.id).x*scale,y:ty+pos.get(n.id).y*scale,
      r:radius(n)*scale})).filter(p=>p.x>=0 && p.x<width && p.y>=0 && p.y<height);
    const blocked=points.filter(p=>p.r>=5 || p.n.id===focus || headline.get(p.n.id)<3);
    function intersects(box,a) {
      return box.x<a.x+a.w && box.x+box.w>a.x && box.y<a.y+a.h && box.y+box.h>a.y;
    }
    const fragment=doc.createDocumentFragment();
    let placed=0, attempts=0;
    for(const {x,y,r,n} of points){
      if(placed>=limit)break;
      const place=headline.get(n.id), chosen=n.id===focus;
      if(!chosen && ((place>=count && scale<.68) || (highlightRole && !roleWeight(n))))continue;
      if(!chosen && place>0 && score(n)<30 && scale<.68)continue;
      if(++attempts>limit*5)break;
      const text=ellipsis(n.shortLabel || n.title,large ? 180 : 148);
      const w=Math.ceil(cx.measureText(text).width)+6,h=19;
      if(!text)continue;
      const g=pos.get(n.id);
      const side=g.x>=g.groupX ? 1 : -1;
      let best=null,cost=Infinity;
      for (const dir of [side,-side]) {
        for(const shift of [0,-20,20,-39,39,-59,59]){
          const gap=r+9+Math.abs(shift)*.4;
          const box={x:x+dir*gap-(dir<0?w:0),y:y-h/2+shift,w,h};
          if(box.x<4 || box.y<3 || box.x+w>width-4 || box.y+h>height-3)continue;
          if(occupied.some(a=>intersects(box,a)))continue;
          let penalty=Math.abs(shift)*.26+(dir===side?0:3);
          for(const p of blocked){
            const size=p.r+2;
            if(intersects(box,{x:p.x-size,y:p.y-size,w:2*size,h:2*size}))penalty+=80;
          }
          if(penalty<cost){best={box,dir};cost=penalty;}
        }
      }
      if(!best || (!chosen && cost>=80))continue;
      const {box,dir}=best;
      const endX=dir>0?box.x:box.x+w, endY=box.y+h/2;
      const dx=endX-x,dy=endY-y, k=(r+2)/(Math.hypot(dx,dy)||1);
      const el=svg('g',fragment,{class:chosen?'vlm-focused':'vlm-featured'});
      svg('path',el,{d:'M'+(x+k*dx)+','+(y+k*dy)+' L'+endX+','+endY});
      svg('text',el,{x:endX+dir*3,y:endY+4,'text-anchor':dir>0?'start':'end'},text);
      occupied.push(box);
      placed++;
    }
    captions.replaceChildren(fragment);
  }
  function transform() {
    world.setAttribute('transform', 'translate(' + tx + ' ' + ty + ') scale(' + scale + ')');
    world.classList.toggle('vlm-far', scale < (overview ? .62 : .48));
    fitButton.textContent = Math.round(100 * scale) + '%';
    groupLabels.forEach((title, i) => {
      title.style.fontSize = Math.min(groups[i].width / 15, 112, Math.max(17, 14 / scale)) + 'px';
    });
    labelOverview();
  }
  function fit(initial = false) {
    const width = stage.clientWidth, height = stage.clientHeight;
    const whole = Math.min(1.24, (width - 30) / (right - left), (height - 62) / (bottom - top));
    scale = Math.max(.025, initial && !overview ? Math.max(.7, whole) : whole);
    tx = width / 2 - scale * (left + right) / 2;
    ty = height / 2 + 13 - scale * (bottom + top) / 2;
    if (initial && scale > whole && !overview) {
      tx = Math.min(width - 120, Math.max(120, tx + scale * center.x)) - scale * center.x;
      ty = Math.min(height - 100, Math.max(90, ty + scale * center.y)) - scale * center.y;
    }
    transform();
  }
  function zoom(factor, x = stage.clientWidth / 2, y = stage.clientHeight / 2) {
    const old = scale;
    scale = Math.min(3.8, Math.max(.025, old * factor));
    tx = x - (x - tx) * scale / old;
    ty = y - (y - ty) * scale / old;
    tip.hidden = true;
    transform();
  }
  chart.addEventListener('wheel', event => {
    event.preventDefault();
    const box = chart.getBoundingClientRect();
    zoom(Math.exp(-Math.min(160, Math.max(-160, event.deltaY)) * .0023), event.clientX - box.left, event.clientY - box.top);
  }, {passive: false});
  chart.addEventListener('pointerdown', event => {
    if (event.button || !event.isPrimary) return;
    ignoreClick = false;
    drag = {pointer: event.pointerId, x: event.clientX, y: event.clientY, tx, ty};
  });
  chart.addEventListener('pointermove', event => {
    if (!drag || drag.pointer !== event.pointerId) return;
    const x = event.clientX - drag.x, y = event.clientY - drag.y;
    if (!ignoreClick && Math.hypot(x, y) < 4) return;
    if (!ignoreClick) {
      ignoreClick = true;
      chart.setPointerCapture(event.pointerId);
      chart.classList.add('vlm-panning');
      tip.hidden = true;
      highlight(null);
    }
    tx = drag.tx + x; ty = drag.ty + y;
    transform();
  });
  function release() { drag = null; chart.classList.remove('vlm-panning'); }
  chart.addEventListener('pointerup', release);
  chart.addEventListener('pointercancel', release);
  chart.addEventListener('pointerleave', event => { if (!chart.hasPointerCapture(event.pointerId)) release(); });
  const observer = new doc.defaultView.ResizeObserver(() => fit(true));
  observer.observe(stage);
  fit(true);
  return {destroy() {observer.disconnect(); root.remove();}, fit: () => fit()};
};

module.exports.importanceFor = importanceFor;
module.exports.prominence = prominence;
