// Yoho OJ frontend: a small dependency-free SPA using the same-origin JSON API.
import { renderMarkdown } from './markdown.js';

const $ = (s) => document.querySelector(s);
const app = $('#app');
const state = { user: null, csrf: null, setupRequired: false, timer: null, selectedConcept: null, graph: null, admin: null };

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value == null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'value') node.value = value;
    else if (key === 'checked') node.checked = !!value;
    else if (key === 'disabled') node.disabled = !!value;
    else if (key === 'hidden') node.hidden = !!value;
    else if (key === 'selected') node.selected = !!value;
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  const add = (child) => {
    if (child == null || child === false) return;
    if (Array.isArray(child)) child.forEach(add);
    else if (child instanceof Node) node.appendChild(child);
    else node.appendChild(document.createTextNode(String(child)));
  };
  children.forEach(add);
  return node;
}

function h(tag, attrs, text) { return el(tag, attrs, text); }
function card(...children) { return el('div', { class: 'card' }, ...children); }
function softCard(...children) { return el('div', { class: 'card soft' }, ...children); }
function pill(text, cls = '') { return el('span', { class: 'pill ' + cls }, text); }
function notice(text, cls = '') { return el('div', { class: 'notice ' + cls }, text); }
function button(text, fn, cls = 'btn') { return el('button', { class: cls, type: 'button', onclick: fn }, text); }
function link(href, text) { return el('a', { href, class: 'text-link' }, text); }
function markdownNode(text, cls = 'md markdown') {
  const node = el('div', { class: cls });
  node.innerHTML = renderMarkdown(text || '');
  return node;
}
const CODE_MODES = { 'c++17': 'text/x-c++src', 'c++14': 'text/x-c++src', 'python3': 'text/x-python' };
function createCodeEditor(textareaEl, initial = '', language = 'c++17') {
  let cm = null;
  if (window.CodeMirror) {
    cm = window.CodeMirror.fromTextArea(textareaEl, {
      mode: CODE_MODES[language] || 'text/x-c++src', lineNumbers: true, lineWrapping: false,
      indentUnit: 4, tabSize: 4, indentWithTabs: false, matchBrackets: true, autoCloseBrackets: true,
      styleActiveLine: true, viewportMargin: Infinity, inputStyle: 'textarea',
    });
    cm.setValue(initial);
  } else {
    textareaEl.value = initial;
  }
  return {
    cm,
    getValue: () => cm ? cm.getValue() : textareaEl.value,
    setValue: (value) => { if (cm) cm.setValue(value); else textareaEl.value = value; },
    setLanguage: (lang) => { if (cm) cm.setOption('mode', CODE_MODES[lang] || 'text/x-c++src'); },
    refresh: () => { if (cm) cm.refresh(); },
    focus: () => { if (cm) cm.focus(); else textareaEl.focus(); },
  };
}
function field(label, input) { return el('div', { class: 'field' }, el('label', {}, label), input); }
function input(attrs = {}) { return el('input', { ...attrs }); }
function textarea(attrs = {}, value = '') { const t = el('textarea', { ...attrs }); t.value = value; return t; }
function select(options, value) {
  const s = el('select');
  for (const [v, label] of options) s.appendChild(el('option', { value: v, selected: String(v) === String(value) }, label));
  return s;
}
function toast(text, bad = false) {
  const t = el('div', { class: 'notice' + (bad ? ' error' : ''), style: 'margin-bottom:8px;background:var(--raise)' }, text);
  $('#toast').appendChild(t);
  setTimeout(() => t.remove(), bad ? 6000 : 3500);
}
function fmt(ts) {
  if (!ts) return '—';
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ts));
}
function fmtSeconds(ms) {
  if (ms <= 0) return '00:00:00';
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const hh = String(Math.floor(s % 86400 / 3600)).padStart(2, '0');
  const mm = String(Math.floor(s % 3600 / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return (d ? d + ' 天 ' : '') + `${hh}:${mm}:${ss}`;
}

async function api(path, opts = {}) {
  const method = opts.method || 'GET';
  const headers = {};
  const init = { method, headers, credentials: 'same-origin' };
  if (state.csrf) headers['X-CSRF-Token'] = state.csrf;
  if (opts.body !== undefined) { headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.body); }
  let res;
  try { res = await fetch(path, init); } catch { throw new Error('服务器不可达，请稍后再试'); }
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok) throw new Error(data?.error || `请求失败（${res.status}）`);
  return data;
}
function handleError(e) { console.error(e); toast(e.message || String(e), true); }

function openModal(title, content) {
  $('#dialogTitle').textContent = title;
  $('#dialogBody').replaceChildren(content);
  $('#modal').classList.remove('hidden');
}
function closeModal() { $('#modal').classList.add('hidden'); }

function clearTimer() { if (state.timer) { clearInterval(state.timer); state.timer = null; } }

function navItems() {
  const items = [
    ['home', '首页'], ['graph', '知识图谱'], ['problems', '题库'], ['contests', '比赛'],
    ['plans', '训练计划'], ['ai', 'AI 助教'],
  ];
  if (state.user?.role === 'admin') items.push(['admin', '管理台']);
  return items;
}
function renderNav(active) {
  const nav = $('#nav');
  nav.replaceChildren();
  for (const [key, label] of navItems()) {
    nav.appendChild(el('a', { href: '#/' + key, class: active === key ? 'active' : '' }, label));
  }
  nav.appendChild(el('span', { class: 'spacer' }));
  if (state.user) nav.appendChild(el('span', { class: 'muted small' }, `${state.user.name}${state.user.role === 'admin' ? ' · 管理员' : ''}`));
  $('#logoutBtn').hidden = !state.user;
}
function render(node) { app.replaceChildren(node); }

// ---------- auth ----------
function renderAuth() {
  clearTimer();
  renderNav('');
  const setup = state.setupRequired;
  const name = input({ placeholder: '用户名（1-40 字符）', autocomplete: 'username', maxlength: 40 });
  const password = input({ type: 'password', placeholder: setup ? '密码（至少 10 字符）' : '密码', autocomplete: setup ? 'new-password' : 'current-password' });
  const submit = button(setup ? '创建管理员并开始使用' : '登录', async () => {
    try {
      const data = await api(setup ? '/api/setup' : '/api/login', { method: 'POST', body: { name: name.value.trim(), password: password.value } });
      state.user = data.user; state.csrf = data.csrf; state.setupRequired = false;
      toast('欢迎使用 Yoho OJ');
      location.hash = '#/home'; renderNav('home'); route();
    } catch (e) { handleError(e); }
  });
  const form = el('form', { onsubmit: (e) => { e.preventDefault(); submit.click(); } }, field('用户名', name), field('密码', password), submit);
  const box = el('section');
  box.appendChild(el('div', { class: 'intro' },
    el('div', {}, el('p', { class: 'eyebrow' }, 'YOHO OJ / ALPHA'),
      el('h1', {}, setup ? '把练习，留在自己的系统里。' : '继续今天的练习。'),
      el('p', {}, setup ? '首次启动：创建唯一的管理员账号。数据保存在本机 SQLite，模型和评测服务可随后在管理台配置。' : '从真实提交里找薄弱点，按计划完成下一道题。'))));
  const grid = el('div', { class: 'split' });
  const loginCard = card(el('p', { class: 'eyebrow' }, setup ? '初始化管理员' : '账号登录'), form);
  const info = softCard(
    el('p', { class: 'eyebrow' }, '这个版本能做什么'),
    el('p', {}, '• Hydro 标准 ZIP 题包导入为草稿，人工核验后发布'),
    el('p', {}, '• 知识图谱按真实做题记录标记待验证、薄弱与较稳定'),
    el('p', {}, '• 四套赛制的计分与封榜；CSP 赛后本地收卷客户端'),
    el('p', {}, '• 可选的 AI 助教与每日 AI 管理员任务（默认人工确认）'),
    el('p', { class: 'small muted' }, '注意：源代码评测由独立评测服务完成，部署时需配置 YOHO_JUDGE_URL；本版本不会在网页进程里直接运行提交的代码。'),
  );
  grid.append(loginCard, info);
  box.appendChild(grid);
  render(box);
}

// ---------- home ----------
function levelLabel(level) { return ({ untested: '待验证', weak: '薄弱', learning: '练习中', steady: '较稳定' })[level] || level; }
function goalLabel(g) { return `${g.exam.toUpperCase()}${g.level ? '-' + g.level : ''}`; }

async function renderHome() {
  const d = await api('/api/overview');
  const box = el('section');
  box.appendChild(el('div', { class: 'intro' },
    el('div', {}, el('p', { class: 'eyebrow' }, 'YOUR PRACTICE, IN FOCUS'),
      el('h1', {}, `你好，${d.user.name}。`),
      el('p', {}, '不被刷题数量推着走。今天补一个真正薄弱的地方，留下可复现的进步。')),
    el('div', { class: 'actions' }, button('开始今日训练', () => { location.hash = '#/plans'; }), button('知识图谱', () => { location.hash = '#/graph'; }, 'btn ghost'))));

  const stats = el('div', { class: 'grid four' });
  const weak = d.graph.weak || [];
  stats.append(
    card(el('p', { class: 'mini-title' }, '待补知识点'), el('div', { class: 'big' }, String(weak.length)), el('p', { class: 'small' }, weak.slice(0, 3).map((n) => n.name).join('、') || '暂无薄弱项')),
    card(el('p', { class: 'mini-title' }, '考试目标'), el('div', { class: 'big' }, String(d.goals.length)), el('p', { class: 'small' }, d.goals[0] ? `${goalLabel(d.goals[0])} · 还剩 ${Math.max(0, d.goals[0].daysLeft)} 天` : '还没有设置目标')),
    card(el('p', { class: 'mini-title' }, '即将开始'), el('div', { class: 'big' }, String(d.upcoming.length)), el('p', { class: 'small' }, d.upcoming[0]?.title || '暂无已发布比赛')),
    card(el('p', { class: 'mini-title' }, '能力开关'), el('div', { class: 'actions' },
      pill(d.features.ai ? 'AI 已配置' : 'AI 未配置', d.features.ai ? 'ready' : 'warn'),
      pill(d.features.judge ? '评测已配置' : '评测未配置', d.features.judge ? 'ready' : 'warn'),
      pill(d.features.hydro ? 'Hydro 已配置' : 'Hydro 未配置', d.features.hydro ? 'ready' : 'warn'))),
  );
  box.appendChild(stats);

  const split = el('div', { class: 'split', style: 'margin-top:18px' });
  const left = el('div', { class: 'stack' });
  // plan
  const planCard = card();
  planCard.appendChild(el('div', { class: 'section-head' }, el('h2', {}, '今日训练'), d.todayPlan ? pill(d.todayPlan.origin === 'ai' ? 'AI 起草' : '规则起草') : null));
  if (!d.todayPlan) {
    planCard.appendChild(el('p', {}, '今天还没有计划。生成一份草案，由你确认后开始。'));
    planCard.appendChild(button('生成今日计划草案', async () => {
      try { await api('/api/plans/generate', { method: 'POST', body: {} }); toast('计划草案已生成'); route(); } catch (e) { handleError(e); }
    }));
  } else {
    planCard.appendChild(el('h3', {}, d.todayPlan.title));
    for (const item of d.todayPlan.items) {
      planCard.appendChild(el('div', { class: 'list-item' },
        el('div', { class: 'item-head' }, el('strong', {}, item.concept), pill(item.minutes + ' 分钟')),
        el('p', { class: 'small' }, item.task)));
    }
    const actions = el('div', { class: 'actions' });
    if (d.todayPlan.status === 'draft') actions.appendChild(button('确认并开始今日计划', async () => {
      try { await api(`/api/plans/${d.todayPlan.id}/accept`, { method: 'POST', body: {} }); toast('计划已生效'); route(); } catch (e) { handleError(e); }
    }));
    else actions.appendChild(pill(d.todayPlan.status === 'active' ? '计划生效中' : d.todayPlan.status, 'ready'));
    planCard.appendChild(actions);
  }
  left.appendChild(planCard);

  // weak concepts
  const weakCard = card(el('h2', {}, '优先照顾的薄弱点'));
  if (!weak.length) weakCard.appendChild(el('p', {}, '暂时没有待补项。你可以导入题目开始练习。'));
  for (const n of weak) {
    weakCard.appendChild(el('div', { class: 'list-item item-ledger' },
      el('div', {}, el('strong', {}, n.name), el('p', { class: 'small muted' }, n.summary)),
      el('div', { class: 'actions' }, pill(levelLabel(n.mastery.level), n.mastery.level === 'weak' ? 'error' : 'warn'),
        button('查看', () => { state.selectedConcept = n.id; location.hash = '#/graph'; }, 'btn ghost mini'))));
  }
  left.appendChild(weakCard);
  split.appendChild(left);

  const right = el('div', { class: 'stack' });
  const goalCard = card();
  goalCard.appendChild(el('div', { class: 'section-head' }, el('h2', {}, '考试目标'), button('＋ 添加', goalDialog, 'btn ghost mini')));
  if (!d.goals.length) goalCard.appendChild(el('p', {}, '填写 GESP / CSP 的未来考试日期。倒计时不足 5 天时，系统按每 2 天创建一场模拟赛草稿。'));
  for (const g of d.goals) {
    goalCard.appendChild(el('div', { class: 'list-item item-ledger' },
      el('div', {}, el('strong', {}, goalLabel(g)), el('p', { class: 'small muted' }, g.date + ' · 北京时间 08:00')),
      pill((g.daysLeft > 0 ? '还剩 ' + g.daysLeft + ' 天' : '已到考试日'), g.daysLeft > 0 && g.daysLeft < 5 ? 'warn' : '')));
  }
  right.appendChild(goalCard);

  const upCard = card(el('h2', {}, '即将到来'));
  if (!d.upcoming.length) upCard.appendChild(el('p', {}, '还没有已发布的比赛。管理员可创建练习赛，或在目标临近时补齐自动生成的模拟赛草稿。'));
  for (const c of d.upcoming) {
    upCard.appendChild(el('div', { class: 'list-item item-ledger' },
      el('div', {}, el('strong', {}, c.title), el('p', { class: 'small muted' }, `${fmt(c.start)} – ${fmt(c.end)} · ${c.format.toUpperCase()}`)),
      el('div', { class: 'actions' }, pill(c.status === 'running' ? '进行中' : '未开始', c.status === 'running' ? 'ready' : ''), button('进入', () => { location.hash = '#/contest/' + c.id; }, 'btn ghost mini'))));
  }
  right.appendChild(upCard);
  split.appendChild(right);
  box.appendChild(split);
  render(box);
}

function goalDialog() {
  const exam = select([['csp', 'CSP-J / CSP-S'], ['gesp', 'GESP']], 'csp');
  const level = select([['J', 'CSP-J'], ['S', 'CSP-S'], ['1', 'GESP 1 级'], ['2', 'GESP 2 级'], ['3', 'GESP 3 级'], ['4', 'GESP 4 级'], ['5', 'GESP 5 级'], ['6', 'GESP 6 级'], ['7', 'GESP 7 级'], ['8', 'GESP 8 级']], 'J');
  const date = input({ type: 'date' });
  const submit = button('保存目标', async () => {
    try {
      await api('/api/goals', { method: 'POST', body: { exam: exam.value, level: level.value, date: date.value } });
      closeModal(); toast('目标已保存'); route();
    } catch (e) { handleError(e); }
  });
  openModal('添加考试目标', el('div', {},
    notice('倒计时不足 5 天时，系统会按“今天起每 2 天”创建模拟赛草稿（不会自动发布未核验的题目）。'),
    field('考试类别', exam), field('级别（CSP 选 J/S，GESP 选 1-8）', level), field('考试日期', date), submit));
}

// ---------- graph ----------
async function renderGraph() {
  const d = await api('/api/graph');
  state.graph = d;
  const selected = d.nodes.find((n) => n.id === state.selectedConcept) || d.nodes.find((n) => n.mastery.level === 'weak') || d.nodes[0];
  state.selectedConcept = selected.id;
  const box = el('section');
  box.appendChild(el('div', { class: 'intro' }, el('div', {},
    el('p', { class: 'eyebrow' }, 'KNOWLEDGE MAP'), el('h1', {}, '薄弱点背后的先修关系'),
    el('p', {}, '节点的颜色来自真实提交和独立检查。待验证 ≠ 薄弱：没做过题只是没有证据。'))));
  const split = el('div', { class: 'split' });
  const map = el('div', { class: 'stack' });
  for (const branch of ['基础', '进阶']) {
    const branchCard = card(el('h2', {}, branch));
    const grid = el('div', { class: 'band-grid' });
    const nodes = d.nodes.filter((n) => n.branch === branch).sort((a, b) => a.level_no - b.level_no);
    for (let start = 0; start < nodes.length; start += 5) {
      const col = el('div', { class: 'band' });
      for (const n of nodes.slice(start, start + 5)) {
        const cls = 'node' + (n.id === selected.id ? ' selected' : '');
        col.appendChild(el('button', { class: cls, type: 'button', onclick: () => { state.selectedConcept = n.id; route(); } },
          n.name, el('span', { class: 'nscore' }, n.mastery.total ? `${n.mastery.success}/${n.mastery.total}` : levelLabel(n.mastery.level))));
      }
      grid.appendChild(col);
    }
    branchCard.appendChild(grid);
    branchCard.appendChild(el('p', { class: 'graph-note' }, '右侧数字：通过次数 / 做题次数；待验证表示还没有记录。'));
    map.appendChild(branchCard);
  }
  map.appendChild(notice('知识图谱的“较稳定”只是根据当前记录给出的练习建议，不是官方能力等级，也不代表考试分数。',''));

  const side = card();
  side.appendChild(el('p', { class: 'eyebrow' }, selected.branch + ' · ' + selected.name));
  side.appendChild(el('h2', {}, selected.name));
  side.appendChild(el('p', {}, selected.summary));
  const rate = selected.mastery.total ? Math.round(100 * selected.mastery.success / selected.mastery.total) : 0;
  const bar = el('div', { class: 'progress' }, el('i', { style: `width:${rate}%` }));
  side.appendChild(bar);
  side.appendChild(el('p', { class: 'small muted' }, `状态：${levelLabel(selected.mastery.level)} · 记录 ${selected.mastery.total} 次 · 通过 ${selected.mastery.success} 次`));
  side.appendChild(el('p', { class: 'mini-title' }, '先修'));
  side.appendChild(el('p', {}, selected.prerequisites.length ? selected.prerequisites.map((p) => p.name).join('、') : '入门层，无先修'));
  const ex = d.checkers[selected.checker];
  if (ex) side.appendChild(el('div', { class: 'notice' }, el('strong', {}, '自测练习卡：' + ex.name), el('p', { style: 'margin:6px 0 0' }, ex.description)));
  if (selected.problems.length) {
    side.appendChild(el('p', { class: 'mini-title' }, '关联题目'));
    for (const id of selected.problems) side.appendChild(el('div', { class: 'list-item' }, link('#/problem/' + id, '打开题目 →')));
  }
  side.appendChild(el('div', { class: 'actions', style: 'margin-top:12px' }, button('去题库', () => { location.hash = '#/problems'; }), button('问 AI 怎么补', () => { location.hash = '#/ai'; }, 'btn ghost')));
  split.append(map, side);
  box.appendChild(split);
  render(box);
}

// ---------- problems ----------
async function renderProblems() {
  const rows = await api('/api/problems');
  const box = el('section');
  const actions = el('div', { class: 'actions' });
  actions.appendChild(button('＋ 创建题目', problemDialog));
  actions.appendChild(button('＋ 创建客观题', objectiveDialog));
  actions.appendChild(button('导入洛谷题目', luoguDialog));
  if (state.user.role === 'admin') {
    actions.appendChild(button('导入 Hydro ZIP', importDialog));
    actions.appendChild(button('AI 批量打标签/难度', classifyProblemsDialog));
  }
  box.appendChild(el('div', { class: 'intro' },
    el('div', {}, el('p', { class: 'eyebrow' }, 'PROBLEM SET'), el('h1', {}, '用有来源的题练扎实'),
      el('p', {}, '用户可以创建题目并上传附件；管理员导入 Hydro 本地/远程题包或授权抓取洛谷题面。')),
    actions));
  if (!rows.length) box.appendChild(softCard(el('h2', {}, '题库还是空的'), el('p', {}, '点击“创建题目”写下第一道题；管理员也可以导入有授权的 Hydro 题包。')));
  const grid = el('div', { class: 'stack' });
  for (const p of rows) {
    const head = el('div', { class: 'item-head' },
      el('div', {}, link('#/problem/' + p.id, `${p.pid} · ${p.title}`), el('p', { class: 'small muted' }, `${p.source || '自建题'} · ${p.license || '许可未填写'}`)),
      el('div', { class: 'actions' },
        pill(p.status === 'published' ? '已发布' : '草稿', p.status === 'published' ? 'ready' : 'warn'),
        p.aiDraft ? pill('AI 草稿', 'warn') : null,
        p.difficulty ? pill(`难度：${p.difficulty}`, 'warn') : (state.user.role === 'admin' ? pill('未分类', 'warn') : null),
        p.type === 'objective' ? pill('客观题', 'ready') : null,
        p.type === 'remote_judge' ? pill('Hydro 远程评测', 'warn') : null,
        p.needsJudge && p.type !== 'remote_judge' ? pill('缺测试数据', 'error') : null));
    const meta = el('div', { class: 'actions', style: 'margin-top:10px' },
      p.type === 'objective' ? pill('单选题') : pill(p.fileIo ? `文件 IO：${p.fileIo}.in / ${p.fileIo}.out` : '标准 IO'),
      p.difficulty ? pill(`难度 ${p.difficulty}`) : null,
      p.type === 'objective' ? null : pill(`${p.timeMs} ms / ${p.memoryMb} MiB`),
      p.type === 'objective' ? pill(`${p.options?.length || 0} 个选项`) : pill(p.type === 'remote_judge' ? (p.remote?.target || '远程目标未设置') : `${p.casesCount} 个测试点`),
      ...p.concepts.map((c) => pill(c.name)));
    grid.appendChild(card(head, meta));
  }
  box.appendChild(grid);
  render(box);
}

async function base64FromFile(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < buf.length; i += chunk) binary += String.fromCharCode(...buf.subarray(i, i + chunk));
  return btoa(binary);
}

function classifyProblemsDialog() {
  const onlyMissing = input({ type: 'checkbox', checked: true });
  const output = el('div');
  const submit = button('开始 AI 分类', async () => {
    try {
      submit.disabled = true;
      output.replaceChildren(notice('AI 正在逐个分析题目，题目多时需要几分钟…'));
      const r = await api('/api/admin/classify-problems', { method: 'POST', body: { onlyMissing: onlyMissing.checked, limit: 100 } });
      output.replaceChildren(notice(`已分析 ${r.total} 道：成功 ${r.classified} 道，失败 ${r.errors.length} 道。`, r.errors.length ? 'warn' : ''));
      toast(`AI 分类完成：${r.classified}/${r.total}`); route();
    } catch (e) {
      output.replaceChildren(notice(e.message, 'error'));
      submit.disabled = false;
    }
  });
  openModal('AI 批量打标签 / 难度', el('div', {},
    notice('会给题目打上难度（入门 / 普及- / 普及 / 普及+/提高- / 提高+/省选- / 省选 / NOI / NOI+ / CTSC / CANT）和知识点。默认只处理还没有难度的题目，最多一次 100 道；可以多次执行。', 'warn'),
    el('label', { class: 'field inline' }, onlyMissing, '只处理未分类题目'),
    submit, output));
}

function importDialog() {
  const file = input({ type: 'file', accept: '.zip,application/zip' });
  const source = input({ placeholder: '作者/仓库链接/授权说明' });
  const license = input({ placeholder: '该题包的许可证或授权说明' });
  const submit = button('解析题包并保存为草稿', async () => {
    try {
      const f = file.files[0];
      if (!f) throw new Error('请选择 ZIP 题包');
      if (f.size > 64 * 1024 * 1024) throw new Error('题包不能超过 64 MiB');
      const archiveBase64 = await base64FromFile(f);
      const p = await api('/api/problems/import', { method: 'POST', body: { archiveBase64, source: source.value, license: license.value } });
      closeModal();
      if (Array.isArray(p.problems)) {
        toast(`已导入 ${p.imported} 道题，跳过 ${p.skipped || 0} 道`);
        location.hash = '#/problems'; route();
      } else {
        toast(`已导入草稿：${p.pid} ${p.title}`); location.hash = '#/problem/' + p.id; route();
      }
    } catch (e) { handleError(e); }
  });
  openModal('导入 Hydro 题包', el('div', {}, notice('支持 Hydro 题包合集（例如 ybtbas.zip，内含多道题）、普通程序题与 remote_judge 题。题包会保存为草稿；远程题需要在管理台配置 Hydro 后才能发布评测。'),
    field('题包文件', file), field('来源', source), field('许可证/授权', license), submit));
}

function problemDialog() {
  const title = input({ placeholder: '例如：小 Y 的区间和' });
  const statement = textarea({ rows: 10, placeholder: '支持 Markdown/文本题面：描述、输入格式、输出格式、数据范围与样例。' });
  const timeMs = input({ type: 'number', value: 1000, min: 100, max: 60000 });
  const memoryMb = input({ type: 'number', value: 256, min: 16, max: 1024 });
  const filename = input({ placeholder: '留空为标准 IO；文件 IO 示例：sum' });
  const casesBox = el('div', { class: 'stack' });
  const caseRows = [];
  const addCase = () => {
    const inputArea = textarea({ rows: 3, placeholder: '测试输入（可以为空输入的题目写空文本）' });
    const outputArea = textarea({ rows: 3, placeholder: '测试输出' });
    const row = el('div', { class: 'card soft' },
      el('p', { class: 'mini-title' }, `测试点 ${caseRows.length + 1}`),
      field('输入', inputArea), field('输出', outputArea),
      button('删除测试点', () => { caseRows.splice(caseRows.indexOf(row), 1); row.remove(); }, 'btn ghost mini'));
    row._fields = { inputArea, outputArea };
    caseRows.push(row);
    casesBox.appendChild(row);
  };
  addCase();
  const submit = button('保存为题目草稿', async () => {
    try {
      const cases = caseRows.map((row) => ({ input: row._fields.inputArea.value, output: row._fields.outputArea.value }))
        .filter((c) => c.input !== '' || c.output !== '');
      if (!title.value.trim()) throw new Error('请填写题目名称');
      if (!statement.value.trim()) throw new Error('请填写题面');
      const p = await api('/api/problems', { method: 'POST', body: {
        title: title.value.trim(), statement: statement.value.trim(),
        timeMs: Number(timeMs.value), memoryMb: Number(memoryMb.value),
        filename: filename.value.trim(), cases,
      } });
      closeModal(); toast(`题目草稿已创建：${p.pid}；发布需管理员审核`); location.hash = '#/problem/' + p.id; route();
    } catch (e) { handleError(e); }
  });
  openModal('创建题目', el('div', {},
    notice('题目先保存为草稿，由管理员审核并发布后，其他用户才能在题库或比赛中看到。至少填写一个测试点后才可发布；留空可以先保存为草稿。'),
    field('题目名称', title), field('题面', statement),
    el('div', { class: 'form-row' }, field('时间限制（ms）', timeMs), field('内存限制（MiB）', memoryMb), field('文件 IO 前缀', filename)),
    el('p', { class: 'mini-title' }, '测试点'), casesBox,
    button('＋ 添加测试点', addCase, 'btn ghost mini'), submit));
}

function luoguDialog() {
  const uid = input({ placeholder: '例如 P1001-P1010 或 1001-1010；多个题目用空格或逗号分隔，最多 99 道' });
  const license = input({ placeholder: '授权/许可说明，例如：已获授权自用 / 个人学习引用' });
  const authorized = input({ type: 'checkbox' });
  const submit = button('导入并让 AI 生成测试数据', async () => {
    try {
      if (!authorized.checked) throw new Error('请先确认题面使用授权');
      if (!license.value.trim()) throw new Error('请填写授权/许可说明');
      const r = await api('/api/luogu/import', { method: 'POST', body: {
        uids: uid.value.trim(), license: license.value.trim(), authorized: authorized.checked,
      } });
      closeModal();
      const aiText = !r.aiConfigured ? '；未配置 AI 模型，已保存为无测试点草稿' : (r.aiErrors?.length ? `；AI 生成失败 ${r.aiErrors.length} 道` : '；AI 已生成测试数据（需复核）');
      toast(`已导入 ${r.imported} 道洛谷题${r.skipped ? `（跳过 ${r.skipped} 道）` : ''}${aiText}`);
      location.hash = '#/problems'; route();
    } catch (e) { handleError(e); }
  });
  openModal('导入洛谷题目', el('div', {},
    notice('支持单个题号、多个题号或范围（如 P1001-P1010、1001-1010），一次最多 99 道。只读取公开题面，按题号逐个低速请求，不登录、不保存 Cookie、不绕过验证码/403/429。洛谷题目按本地题保存，不使用远端评测；若已配置 AI 模型，会自动让 AI 生成测试数据，生成结果未经独立验题，发布前请复核。洛谷题面并非自动开放许可，请只导入已获授权或允许个人学习引用的题目。', 'warn'),
    field('洛谷题号 / 范围（最多 99 道）', uid), field('授权/许可说明', license),
    el('label', { class: 'field inline' }, authorized, '我已获得该题面的使用授权，或仅在允许的个人学习范围内引用'),
    submit));
}

function objectiveDialog() {
  const title = input({ placeholder: '例如：GESP 二级 运算符优先级单选题' });
  const statement = textarea({ rows: 8, placeholder: '输入客观题题面（支持 Markdown/文本）' });
  const letters = ['A', 'B', 'C', 'D'];
  const optionInputs = letters.map((key) => input({ placeholder: `选项 ${key}` }));
  const answer = select(letters.map((key) => [key, key]), 'A');
  const explanation = textarea({ rows: 4, placeholder: '可选：提交后向用户展示的解析' });
  const submit = button('保存客观题草稿', async () => {
    try {
      if (title.value.trim().length < 2) throw new Error('请填写题目名称');
      if (!statement.value.trim()) throw new Error('请填写题面');
      if (optionInputs.some((node) => !node.value.trim())) throw new Error('请填写 A-D 四个选项');
      const p = await api('/api/problems', { method: 'POST', body: {
        type: 'objective', title: title.value.trim(), statement: statement.value.trim(),
        options: letters.map((key, index) => ({ key, text: optionInputs[index].value.trim() })),
        answer: answer.value, explanation: explanation.value.trim(),
      } });
      closeModal(); toast(`客观题草稿已创建：${p.pid}，发布后可用`); location.hash = '#/problem/' + p.id; route();
    } catch (e) { handleError(e); }
  });
  openModal('创建客观题（GESP 单选题）', el('div', {},
    notice('题目先保存为草稿，由管理员审核并发布后，其他用户才能看到和作答。答案只在服务端校验，提交后显示解析。'),
    field('题目名称', title), field('题面', statement),
    ...letters.map((key, index) => field(`选项 ${key}`, optionInputs[index])),
    field('正确答案', answer), field('解析（可选）', explanation), submit));
}

function testdataDialog(p) {
  const casesBox = el('div', { class: 'stack' });
  const caseRows = [];
  const addCase = () => {
    const inputArea = textarea({ rows: 3, placeholder: '测试输入' });
    const outputArea = textarea({ rows: 3, placeholder: '测试输出' });
    const row = el('div', { class: 'card soft' },
      el('p', { class: 'mini-title' }, `测试点 ${caseRows.length + 1}`),
      field('输入', inputArea), field('输出', outputArea),
      button('删除测试点', () => { caseRows.splice(caseRows.indexOf(row), 1); row.remove(); }, 'btn ghost mini'));
    row._fields = { inputArea, outputArea };
    caseRows.push(row);
    casesBox.appendChild(row);
  };
  addCase();
  const submit = button('替换全部测试点', async () => {
    try {
      const cases = caseRows.map((row) => ({ input: row._fields.inputArea.value, output: row._fields.outputArea.value }));
      if (!cases.length) throw new Error('至少需要一个测试点');
      const updated = await api(`/api/problems/${p.id}/testdata`, { method: 'POST', body: { cases } });
      closeModal(); toast(`测试点已更新（${updated.casesCount} 个）`); route();
    } catch (e) { handleError(e); }
  });
  openModal('更新测试点', el('div', {},
    notice('这会替换该题原有全部本地测试点；题目当前标题、题面、时间/内存限制和文件 IO 前缀保持不变。'),
    casesBox, button('＋ 添加测试点', addCase, 'btn ghost mini'), submit));
}

function generateTestsDialog(p) {
  const out = el('div');
  const start = button('确认让 AI 生成并替换测试点', async () => {
    start.disabled = true;
    out.replaceChildren(notice('AI 正在生成测试数据，可能需要几十秒…'));
    try {
      const r = await api(`/api/problems/${p.id}/generate-tests`, { method: 'POST', body: { confirm: true } });
      closeModal(); toast(`AI 已生成 ${r.casesCount} 个测试点；请用参考程序复核`); route();
    } catch (e) {
      out.replaceChildren(notice(e.message, 'error'));
      start.disabled = false;
    }
  }, 'btn');
  openModal('AI 生成测试数据', el('div', {},
    notice('AI 会根据题面和标程思路生成 10–20 组输入输出，但模型输出可能出错；这会替换现有测试点，发布或比赛前请用参考程序或人工逐组验题。', 'warn'),
    start, out));
}

async function renderProblem(id) {
  const p = await api('/api/problems/' + encodeURIComponent(id));
  let mySubmissions = [];
  try { mySubmissions = await api(`/api/problems/${p.id}/submissions`); } catch {}
  if (state.user.role === 'admin' && !state.graph) {
    try { state.graph = await api('/api/graph'); } catch {}
  }
  const canManage = state.user.role === 'admin' || p.owner === state.user.id;
  const box = el('section');
  box.appendChild(el('div', { class: 'intro' }, el('div', {},
    el('p', { class: 'eyebrow' }, `${p.type} · ${p.status === 'published' ? '已发布' : '草稿'}`),
    el('h1', {}, `${p.pid} · ${p.title}`),
    el('p', {}, `${p.source || '自建题'} · 许可：${p.license || '未填写'}`))));
  const grid = el('div', { class: 'split' });
  const main = card(el('p', { class: 'mini-title' }, '题面'), markdownNode(p.statement || '（暂无题面）'));
  if (p.type === 'remote_judge') {
    main.appendChild(notice(`Hydro 远程评测：${p.remote?.subType || '?'} / ${p.remote?.target || '?'}。提交会发送到管理员配置的 Hydro 站点，由远端沙箱评测；本地不会运行这份代码。`));
  } else if (p.needsJudge) {
    main.appendChild(notice(p.aiDraft ? '这是 AI 原创题草稿：尚未生成测试数据、标程和标准答案，不能直接比赛。' : '该题尚未绑定可评测测试数据。', 'warn'));
  }
  if (p.aiTests) main.appendChild(notice('本题测试点由 AI 生成，尚未独立验题；发布或用于比赛前请用参考程序复核。', 'warn'));
  if (p.samples?.length) {
    main.appendChild(el('h3', {}, '样例（AI 草稿或手动声明，未经独立验证）'));
    for (const [i, s] of p.samples.entries()) main.appendChild(markdownNode(`### 样例 ${i + 1}\n\n\`\`\`input\n${s.input}\n\`\`\`\n\n\`\`\`output\n${s.output}\n\`\`\``));
  }
  const attachments = card(el('h3', {}, '题目附件'));
  if (!p.attachments?.length) attachments.appendChild(el('p', { class: 'small muted' }, '暂无附件。'));
  for (const a of p.attachments || []) {
    const row = el('div', { class: 'list-item item-ledger' },
      el('div', {}, el('a', { href: a.download, class: 'text-link' }, a.name),
        el('p', { class: 'small muted' }, `${a.mime} · ${a.size} 字节`)));
    if (canManage) row.appendChild(button('删除', async () => {
      try { await api(`/api/problems/${p.id}/attachments/${a.id}`, { method: 'DELETE' }); toast('附件已删除'); route(); } catch (e) { handleError(e); }
    }, 'btn ghost mini'));
    attachments.appendChild(row);
  }
  if (canManage) {
    const file = input({ type: 'file' });
    attachments.append(field('选择文件（单个不超过 8 MiB，题目最多 20 个附件）', file),
      button('上传附件', async () => {
        try {
          const f = file.files[0];
          if (!f) throw new Error('请选择文件');
          if (f.size > 8 * 1024 * 1024) throw new Error('单个附件不能超过 8 MiB');
          const contentBase64 = await base64FromFile(f);
          await api(`/api/problems/${p.id}/attachments`, { method: 'POST', body: { name: f.name, contentBase64 } });
          toast('附件已上传'); route();
        } catch (e) { handleError(e); }
      }, 'btn ghost mini'));
  }
  main.appendChild(attachments);
  const side = el('div', { class: 'stack' });
  const meta = softCard(el('h3', {}, '评测信息'),
    el('p', {}, `难度：${p.difficulty || '未分类'}`),
    p.type === 'objective'
      ? el('p', {}, `客观题（单选题） · ${p.options?.length || 0} 个选项`)
      : p.type === 'remote_judge'
      ? el('p', {}, `远程目标：${p.remote?.subType || '?'} / ${p.remote?.target || '?'}`)
      : el('p', {}, p.fileIo ? `题库练习：标准 IO；CSP 比赛：${p.fileIo}.in / ${p.fileIo}.out` : '标准 IO'),
    p.type === 'objective' ? null : el('p', { class: 'small muted' }, `${p.timeMs} ms / ${p.memoryMb} MiB · ${p.type === 'remote_judge' ? '远程评测' : p.casesCount + ' 个测试点'}`),
    ...p.subtasks.map((s) => el('p', { class: 'small' }, `子任务 ${s.points} 分 · ${s.type} · ${s.cases} 点 · ${s.timeMs} ms / ${s.memoryMb} MiB`)));
  side.appendChild(meta);
  if (state.user.role === 'admin') {
    const admin = card(el('h3', {}, '管理员操作'));
    if (p.status !== 'published') admin.appendChild(button('发布这道题', async () => {
      try { await api(`/api/problems/${p.id}/publish`, { method: 'POST', body: {} }); toast('题目已发布'); route(); } catch (e) { handleError(e); }
    }));
    else admin.appendChild(pill('已发布', 'ready'));
    if (p.type === 'default') {
      admin.appendChild(button('更新测试点', () => testdataDialog(p), 'btn ghost mini'));
      admin.appendChild(button('AI 生成测试数据', () => generateTestsDialog(p), 'btn ghost mini'));
    }
    if (p.spec?.solution) admin.appendChild(el('p', { class: 'small muted' }, '标程思路：' + p.spec.solution));
    const conceptSel = select([['', '（不关联知识点）'], ...state.graph?.nodes?.map((n) => [n.id, n.name]) || []], p.concepts[0]?.id || '');
    admin.appendChild(field('关联知识点', conceptSel));
    admin.appendChild(button('更新知识点', async () => {
      if (!conceptSel.value) { toast('请选择知识点', true); return; }
      try { await api(`/api/problems/${p.id}/concept`, { method: 'POST', body: { conceptId: conceptSel.value } }); toast('已更新知识点'); route(); } catch (e) { handleError(e); }
    }, 'btn ghost mini'));
    admin.appendChild(button('让 AI 给提示', () => explainDialog(p.id), 'btn ghost mini'));
    if (p.type === 'remote_judge') {
      const target = String(p.remote?.target || '');
      const parts = target.split('/');
      const domainInput = input({ value: p.remoteDomain || '', placeholder: '留空使用管理台配置的默认域（默认 system）' });
      const pidInput = input({ value: p.remotePid || (parts.length > 1 ? parts.slice(1).join('/') : target), placeholder: 'Hydro 题目 UID，例如 P1' });
      admin.appendChild(el('p', { class: 'mini-title' }, 'Hydro 远程题目映射'));
      admin.appendChild(el('p', { class: 'small muted' }, `题包 target：${target}。默认取 target 的题号作为 Hydro 题目 UID，并提交到管理台配置的域；如果你的 Hydro 导入到了别的域或改了题号，可在这里覆盖。`));
      admin.appendChild(field('Hydro 域 ID', domainInput));
      admin.appendChild(field('Hydro 题目 UID', pidInput));
      admin.appendChild(button('保存远程映射', async () => {
        try {
          await api(`/api/problems/${p.id}/remote`, { method: 'POST', body: { remoteDomain: domainInput.value.trim(), remotePid: pidInput.value.trim() } });
          toast('远程映射已保存'); route();
        } catch (e) { handleError(e); }
      }, 'btn ghost mini'));
    }
    side.appendChild(admin);
  } else {
    if (p.status !== 'published') side.appendChild(notice('这是你的题目草稿，管理员发布后其他用户才能看到。', 'warn'));
    if (canManage && p.type === 'default') {
      side.appendChild(button('更新测试点', () => testdataDialog(p), 'btn ghost mini'));
      side.appendChild(button('AI 生成测试数据', () => generateTestsDialog(p), 'btn ghost mini'));
    }
    side.appendChild(button('让 AI 给提示', () => explainDialog(p.id), 'btn ghost'));
  }
  side.appendChild(button('返回题库', () => { location.hash = '#/problems'; }, 'btn ghost'));
  grid.append(main, side);
  box.appendChild(grid);
  if ((p.status === 'published' || canManage) && p.type === 'objective') {
    const solve = card(el('h2', {}, '在线做题 · 单选题'), el('p', { class: 'small muted' }, '选择你认为正确的选项后提交，系统立即判分。'));
    const form = el('form', { class: 'stack' });
    for (const option of p.options || []) {
      const radio = input({ type: 'radio', name: 'answer', value: option.key });
      form.appendChild(el('label', { class: 'field inline' }, radio, `${option.key}. ${option.text}`));
    }
    const resultBox = el('div', { class: 'result-box' });
    const historyBox = el('div', { class: 'stack' });
    const renderObjectiveHistory = () => {
      if (!mySubmissions.length) { historyBox.replaceChildren(el('p', { class: 'small muted' }, '还没有练习提交。')); return; }
      historyBox.replaceChildren(...mySubmissions.slice(0, 10).map((s) => el('div', { class: 'list-item' },
        el('strong', {}, `${fmt(s.submittedAt)} · 选择 ${s.code} · ${s.status === 'done' ? s.verdict + ' · ' + s.score + ' 分' : s.status}`),
        s.message ? el('pre', { class: 'md' }, s.message) : null)));
    };
    renderObjectiveHistory();
    const submitBtn = button('提交答案', async () => {
      try {
        const chosen = form.querySelector('input[name="answer"]:checked')?.value;
        if (!chosen) throw new Error('请选择一个选项');
        submitBtn.disabled = true;
        resultBox.replaceChildren(notice('正在判分…'));
        const r = await api(`/api/problems/${p.id}/submit`, { method: 'POST', body: { answer: chosen } });
        resultBox.replaceChildren(submissionResultNode(r));
        toast(r.verdict === 'accepted' ? '回答正确！' : '回答错误', r.verdict !== 'accepted');
        mySubmissions = await api(`/api/problems/${p.id}/submissions`);
        renderObjectiveHistory();
      } catch (e) {
        resultBox.replaceChildren(notice(e.message, 'error'));
      } finally { submitBtn.disabled = false; }
    }, 'btn');
    form.appendChild(submitBtn);
    solve.append(form, resultBox, el('h3', { style: 'margin-top:18px' }, '最近提交'), historyBox);
    box.appendChild(solve);
  } else if (p.status === 'published' || canManage) {
    const solve = card(el('h2', {}, '在线做题'), el('p', { class: 'small muted' }, p.type === 'remote_judge'
      ? '提交会发送到已配置的 Hydro 远程评测，由远端返回结果。'
      : '提交会在独立的隔离评测服务中编译运行，不会在网页进程执行代码。'));
    if (p.type !== 'remote_judge' && p.needsJudge) solve.appendChild(notice('这道题还没有测试数据，暂时无法得到评测结果；请联系题目创建者或管理员补充。', 'warn'));
    const toolbar = el('div', { class: 'editor-toolbar' });
    const langSel = select([['c++17', 'C++17'], ['c++14', 'C++14'], ['python3', 'Python 3']], 'c++17');
    const resetBtn = button('清空代码', () => codeEditor.setValue(''), 'btn ghost mini');
    toolbar.append(el('label', { class: 'small muted' }, '语言'), langSel, resetBtn);
    const codeArea = textarea({ rows: 14, placeholder: '// 在这里写代码，Ctrl+Enter 提交' });
    const editorHost = el('div', { class: 'editor-shell' }, codeArea);
    const resultBox = el('div', { class: 'result-box' });
    const historyBox = el('div', { class: 'stack' });
    const renderHistory = () => {
      if (!mySubmissions.length) { historyBox.replaceChildren(el('p', { class: 'small muted' }, '还没有练习提交。')); return; }
      historyBox.replaceChildren(...mySubmissions.slice(0, 10).map((s) => {
        const det = el('details', { class: 'list-item' },
          el('summary', {}, `${fmt(s.submittedAt)} · ${s.language} · ${s.status === 'done' ? s.verdict : s.status}${s.score != null ? ' · ' + s.score + ' 分' : ''}`),
          el('pre', { class: 'md' }, s.code));
        if (s.message) det.appendChild(el('pre', { class: 'md' }, s.message));
        return det;
      }));
    };
    renderHistory();
    const submitBtn = button('提交并评测', async () => {
      try {
        const code = codeEditor.getValue();
        if (!code.trim()) throw new Error('请先写代码');
        submitBtn.disabled = true;
        resultBox.replaceChildren(notice('正在评测，请稍候…'));
        const r = await api(`/api/problems/${p.id}/submit`, { method: 'POST', body: { language: langSel.value, code } });
        resultBox.replaceChildren(submissionResultNode(r));
        toast(r.status === 'done' && r.verdict === 'accepted' ? '通过！' : '评测完成', !(r.status === 'done' && r.verdict === 'accepted'));
        mySubmissions = await api(`/api/problems/${p.id}/submissions`);
        renderHistory();
      } catch (e) {
        resultBox.replaceChildren(notice(e.message, 'error'));
      } finally { submitBtn.disabled = false; }
    }, 'btn');
    const codeEditor = createCodeEditor(codeArea, '', 'c++17');
    if (codeEditor.cm) codeEditor.cm.setOption('extraKeys', { 'Ctrl-Enter': () => submitBtn.click() });
    langSel.addEventListener('change', () => codeEditor.setLanguage(langSel.value));
    toolbar.appendChild(submitBtn);
    solve.append(toolbar, editorHost, resultBox, el('h3', { style: 'margin-top:18px' }, '最近提交'), historyBox);
    box.appendChild(solve);
  }
  render(box);
  if (typeof codeEditor !== 'undefined') setTimeout(() => codeEditor.refresh(), 0);
}

function appealDialog(c, submission) {
  const reason = textarea({ rows: 5, placeholder: '说明对判题结果或题目数据的疑问（最多 2000 字）' });
  const submit = button('提交申诉', async () => {
    try {
      if (!reason.value.trim()) throw new Error('请填写申诉说明');
      await api(`/api/contests/${c.id}/submissions/${submission.id}/appeal`, { method: 'POST', body: { reason: reason.value.trim() } });
      closeModal(); toast('申诉已提交，等待管理员处理'); route();
    } catch (e) { handleError(e); }
  });
  openModal('提交申诉', el('div', {},
    notice('比赛结束后才可申诉；管理员处理前不能重复提交同一提交的申诉。') ,
    field('申诉说明', reason), submit));
}

function explainDialog(problemId) {
  const problems = state.problemList || [];
  const code = textarea({ rows: 7, placeholder: '粘贴相关代码片段（可选，不要放账号密钥）' });
  const question = input({ placeholder: '例如：我的边界条件哪里漏了？' });
  const output = el('div');
  const submit = button('获取提示', async () => {
    try {
      const r = await api('/api/ai/explain', { method: 'POST', body: { problemId, code: code.value, question: question.value } });
      output.replaceChildren(
        el('div', { class: 'notice' }, el('strong', {}, '下一步提示'), el('p', {}, r.hint)),
        el('div', { class: 'notice' }, el('strong', {}, '一个反例或验证步骤'), el('p', {}, r.counterexample || '先自己构造一个小输入验证。')),
        el('p', { class: 'small muted' }, `来自 ${r.model} 的建议；它不改变评测成绩。`));
    } catch (e) { output.replaceChildren(notice(e.message, 'error')); }
  });
  openModal('AI 助教 · 给下一步提示', el('div', {},
    notice('只把当前题面、代码片段和问题发送到你配置的模型服务；不要粘贴密钥或他人隐私。'),
    field('你的问题', question), field('相关代码片段', code), submit, output));
}

// ---------- contests ----------
async function renderContests() {
  const rows = await api('/api/contests');
  const box = el('section');
  const actions = el('div', { class: 'actions' });
  if (state.user.role === 'admin') actions.appendChild(button('＋ 创建比赛', () => contestDialog()));
  box.appendChild(el('div', { class: 'intro' },
    el('div', {}, el('p', { class: 'eyebrow' }, 'CONTEST HUB'), el('h1', {}, '模拟一次真实考试'),
      el('p', {}, '四套赛制分别计分。比赛结束后由管理员触发统一评测，避免提前泄露结果。')), actions));
  if (!rows.length) box.appendChild(softCard(el('h2', {}, '还没有比赛'), el('p', {}, '管理员可以手动创建比赛，或设置 GESP/CSP 考试目标后由系统在考前 5 天内生成模拟赛草稿。')));
  const list = el('div', { class: 'stack' });
  for (const c of rows) {
    list.appendChild(card(el('div', { class: 'item-head' },
      el('div', {}, link('#/contest/' + c.id, c.title), el('p', { class: 'small muted' }, `${fmt(c.start)} – ${fmt(c.end)} · ${c.problemCount} 题`)),
      el('div', { class: 'actions' },
        pill(c.format.toUpperCase()), pill(c.status === 'running' ? '进行中' : c.status === 'planned' ? '未开始' : '已结束', c.status === 'running' ? 'ready' : ''),
        c.auto ? pill('自动排赛草稿') : null, c.collector ? pill('CSP 文件收卷') : null,
        c.maxAttempts ? pill(`每题限 ${c.maxAttempts} 次`) : null,
        c.problemVisibility === 'after_end' ? pill('结束前隐藏题', 'warn') : c.problemVisibility === 'contestants' ? pill('仅参赛者', 'warn') : null,
        c.published ? pill('已发布', 'ready') : pill('草稿', 'warn')))));
  }
  box.appendChild(list);
  render(box);
}

function toLocalInput(ts) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function contestDialog(existing = null) {
  const title = input({ value: existing?.title || 'Yoho 练习赛' });
  const format = select([['icpc', 'ICPC'], ['ioi', 'IOI'], ['csp', 'CSP（文件 IO 收卷）'], ['gesp', 'GESP']], existing?.format || 'icpc');
  const start = input({ type: 'datetime-local', value: toLocalInput(existing?.start || Date.now() + 5 * 60000) });
  const duration = input({ type: 'number', value: Math.max(5, Math.round(((existing?.end || Date.now() + 65 * 60000) - (existing?.start || Date.now() + 5 * 60000)) / 60000)) });
  const freezeMin = input({ type: 'number', placeholder: '留空表示不封榜', value: existing?.freeze != null ? Math.round((existing.end - existing.freeze) / 60000) : '' });
  const maxAttempts = input({ type: 'number', min: 1, max: 1000, placeholder: '留空表示不限次数', value: existing?.maxAttempts ?? '' });
  const initialUids = existing ? (existing.problems || []).map((p) => p.pid || p.id).join(' ') : '';
    const problemUid = input({ id: 'contestProblemUids', list: 'problemUidOptions', value: initialUids, placeholder: '输入题目 UID，例如 P1001 P1002（空格/逗号/换行分隔）' });
  const datalist = el('datalist', { id: 'problemUidOptions' },
    ...(state.problemList || []).filter((p) => p.status === 'published').map((p) => el('option', { value: p.pid }, `${p.pid} · ${p.title}`)));
  const problemRisk = select([
    ['all', '全部已发布题目'],
    ['easy', '入门 / 普及- / 普及'],
    ['medium', '普及+/提高- / 提高+/省选-'],
    ['noi', '省选 / NOI / NOI+ / CTSC / CANT'],
    ['unclassified', '未分类题目'],
  ], 'all');
  const riskButtons = el('div', { class: 'actions' });
  for (const [key, label] of [['easy', '加入入门/普及题'], ['medium', '加入提高题'], ['noi', '加入 NOI 级题'], ['unclassified', '加入未分类题']]) {
    riskButtons.appendChild(button(label, () => {
      const risk = key;
      const chosen = (state.problemList || []).filter((p) => p.status === 'published' && (
        risk === 'unclassified' ? !p.difficulty
          : risk === 'easy' ? ['入门', '普及-', '普及'].includes(p.difficulty)
          : risk === 'medium' ? ['普及+/提高-', '提高+/省选-'].includes(p.difficulty)
          : ['省选', 'NOI', 'NOI+', 'CTSC', 'CANT'].includes(p.difficulty)));
      const current = new Set(problemUid.value.split(/[\s,，;；]+/).filter(Boolean));
      for (const p of chosen) current.add(p.pid);
      problemUid.value = [...current].join(' ');
      toast(`已加入 ${chosen.length} 道（${label}）`);
    }, 'btn ghost mini'));
  }
  const visibility = select([
    ['public', '公开：未开始时只隐藏题面，题库可见'],
    ['contestants', '比赛结束前仅管理员和本场参赛者可见'],
    ['after_end', '比赛结束前所有人不可见（管理员可预览）'],
  ], existing?.problemVisibility || 'public');
  const initialPoints = new Map((existing?.problems || []).map((p) => [p.pid || p.id, p.points ?? 100]));
  const publish = input({ type: 'checkbox', checked: existing ? !!existing.published : true });
  const collector = input({ type: 'checkbox', checked: existing ? !!existing.collector : true });
  const submit = button(existing ? '保存比赛配置' : '创建比赛', async () => {
    try {
      const startMs = new Date(start.value).getTime();
      const mins = Number(duration.value);
      if (!Number.isFinite(startMs) || !(mins > 0)) throw new Error('时间或时长无效');
      const endMs = startMs + mins * 60000;
      const freeze = freezeMin.value === '' ? null : endMs - Number(freezeMin.value) * 60000;
      const uids = problemUid.value.split(/[\s,，;；]+/).filter(Boolean);
      if (!uids.length) throw new Error('请输入至少一个题目 UID');
      const body = {
        title: title.value.trim(), format: format.value, start: startMs, end: endMs, freeze,
        publish: publish.checked,
        collector: format.value === 'csp' ? collector.checked : false,
        problemUids: uids.map((uid) => ({ uid, points: initialPoints.get(uid) ?? 100 })),
        problemVisibility: visibility.value,
        maxAttempts: maxAttempts.value === '' ? null : Number(maxAttempts.value),
      };
      let result;
      if (existing) result = await api(`/api/contests/${existing.id}/configure`, { method: 'POST', body });
      else result = await api('/api/contests', { method: 'POST', body });
      closeModal(); toast('比赛已保存' + (result.collectorToken ? '，收卷令牌只在此处和管理员详情中显示' : ''));
      location.hash = '#/contest/' + result.id; route();
    } catch (e) { handleError(e); }
  });
  openModal(existing ? '配置自动模拟赛' : '创建比赛', el('div', {},
    field('标题', title), el('div', { class: 'form-row' }, field('赛制', format), field('开始时间（本机时区）', start)),
    el('div', { class: 'form-row three' }, field('时长（分钟）', duration), field('封榜距结束（分钟）', freezeMin), field('每题最大提交次数（留空不限）', maxAttempts)),
    el('label', { class: 'field inline' }, publish, '发布并允许提交'),
    el('label', { class: 'field inline' }, collector, 'CSP：使用本地文件夹收卷（赛前把题目配置为文件 IO）'),
    field('题目 UID（必填，已发布题目；可输入题号或内部 UID）', problemUid), datalist,
    el('p', { class: 'small muted' }, `按题库当前难度筛选（共 ${(state.problemList || []).filter((p) => p.status === 'published').length} 道已发布题）；输入框仍可手动编辑 UID。`),
    riskButtons,
    field('查看某难度区间的已发布题目', el('div', {}, problemRisk, button('加入该区间全部题目', () => {
        const risk = problemRisk.value;
        const chosen = (state.problemList || []).filter((p) => {
          if (p.status !== 'published') return false;
          if (risk === 'all') return true;
          if (risk === 'easy') return ['入门', '普及-', '普及'].includes(p.difficulty);
          if (risk === 'medium') return ['普及+/提高-', '提高+/省选-'].includes(p.difficulty);
          if (risk === 'noi') return ['省选', 'NOI', 'NOI+', 'CTSC', 'CANT'].includes(p.difficulty);
          return !p.difficulty;
        });
        problemUid.value = [...new Set([...problemUid.value.split(/[\s,，;；]+/).filter(Boolean), ...chosen.map((p) => p.pid)])].join(' ');
        toast(`已加入 ${chosen.length} 道（${chosen[0]?.difficulty || '未分类'}）`);
      }, 'btn ghost mini'))),
    field('题目可见性', visibility),
    el('p', { class: 'small muted' }, '“比赛结束前不可见”会隐藏题面、标题、附件和提交入口；管理员始终可以预览。'),
    submit));
}

async function renderContest(id) {
  const c = await api('/api/contests/' + encodeURIComponent(id));
  const box = el('section');
  box.appendChild(el('div', { class: 'intro' }, el('div', {},
    link('#/contests', '← 返回比赛列表'), el('p', { class: 'eyebrow', style: 'margin-top:10px' }, `${c.format.toUpperCase()} · ${c.status === 'running' ? '进行中' : c.status === 'planned' ? '未开始' : '已结束'}`),
    el('h1', {}, c.title), el('p', {}, `${fmt(c.start)} – ${fmt(c.end)}（北京时间） · ${c.published ? '已发布' : '草稿'}`)),
    el('div', { class: 'timer', id: 'contestClock' }, '')));
  if (c.collector && c.status === 'ended') box.appendChild(notice('本场为 CSP 本地收卷赛：比赛结束后，选手使用收码器把本机文件夹上传，管理员再统一评测。'));
  if (!c.published) box.appendChild(notice('当前是未发布草稿，只有管理员可以预览。配置好题目并勾选发布后选手才能看到和提交。', 'warn'));
  if (c.problemsHidden) box.appendChild(notice(c.problemVisibility === 'after_end' ? '本场比赛的题目在比赛结束前不可见。' : '本场比赛的题目目前仅管理员和参赛者可见。', 'warn'));
  box.appendChild(notice(c.rules));

  const updateClock = () => {
    const elc = $('#contestClock'); if (!elc) return;
    const target = c.status === 'planned' ? c.start : c.end;
    const now = Date.now();
    elc.textContent = (c.status === 'planned' ? '距开始 ' : c.status === 'running' ? '距结束 ' : '已结束 ') + (c.status === 'ended' ? '' : fmtSeconds(target - now));
    elc.className = 'timer' + (c.status === 'ended' ? ' over' : '');
  };
  updateClock();
  state.timer = setInterval(updateClock, 1000);
  let contestEditor = null;

  // admin panel
  if (state.user.role === 'admin') {
    const admin = card(el('h2', {}, '管理员操作'));
    const actions = el('div', { class: 'actions' });
    actions.appendChild(button('配置题目 / 发布 / 时间', () => contestDialog(c), 'btn ghost mini'));
    if (c.status === 'ended') actions.appendChild(button('统一评测所有待评测提交', async () => {
      try { await api(`/api/contests/${c.id}/judge`, { method: 'POST', body: {} }); toast('评测完成或已记录错误'); route(); } catch (e) { handleError(e); }
    }, 'btn mini'));
    actions.appendChild(button('刷新', () => route(), 'btn ghost mini'));
    admin.appendChild(actions);
    if (c.collectorToken) {
      admin.appendChild(el('p', { class: 'mini-title' }, '本机收码器令牌与命令'));
      admin.appendChild(el('pre', { class: 'md' }, `node src/collector.js --server ${location.origin} --token ${c.collectorToken} --root <考试根目录>`));
      admin.appendChild(el('p', { class: 'small muted' }, '目录结构：<根目录>/<准考证号或考号>/<题目英文名>/<题目英文名>.cpp（也支持 .cc / .c）。只有服务器时间晚于结束时间后才会扫描并上传。'));
    }
    if (c.meta?.auto) admin.appendChild(el('p', { class: 'small warn' }, '这是系统为考试目标自动创建的模拟赛草稿，请配置并核验题目后再发布。'));
    box.appendChild(admin);
  }

  // problem statements
  for (const p of c.problems) {
    const pc = card();
    pc.appendChild(el('div', { class: 'item-head' },
      el('h3', { style: 'margin:0' }, `${p.pid} · ${p.title}`),
      el('div', { class: 'actions' }, pill(p.points + ' 分'), pill(p.fileIo ? `文件 IO ${p.fileIo}.in / .out` : '标准 IO'))));
    if (p.hidden) pc.appendChild(el('p', { class: 'small muted' }, '比赛开始后可见题面。'));
    else if (p.statement) pc.appendChild(markdownNode(p.statement));
    if (!p.hidden && p.attachments?.length) {
      const al = el('div', { class: 'actions' });
      al.appendChild(el('span', { class: 'small muted' }, '题目附件：'));
      for (const a of p.attachments) al.appendChild(el('a', { href: a.download, class: 'text-link' }, a.name));
      pc.appendChild(al);
    }
    box.appendChild(pc);
  }

  // submit form
  if (c.status === 'running' && c.published && c.problems.length && !c.problemsHidden) {
    const problemSel = select(c.problems.map((p) => [p.id, `${p.pid} · ${p.title}`]), c.problems[0].id);
    const lang = select([['c++17', 'C++17'], ['c++14', 'C++14'], ['python3', 'Python 3']], 'c++17');
    const mode = select([['points', 'points（测试点分数）'], ['full', 'full（仅整题 AC）']], 'full');
    const langField = field('语言', lang);
    const modeField = field('IOI 模式', mode);
    const answerSelect = select([], '');
    const answerField = field('选择答案', answerSelect);
    answerField.hidden = true;
    const code = textarea({ rows: 12, placeholder: '// 在这里写代码，Ctrl+Enter 提交' });
    const editorHost = el('div', { class: 'editor-shell' }, code);
    const box2 = el('div', { class: 'form-row' }, field('题目', problemSel), langField);
    const submitBtn = button('提交', async () => {
        try {
          const selected = c.problems.find((p) => p.id === problemSel.value);
          const body = selected?.type === 'objective'
            ? { problemId: problemSel.value, answer: answerSelect.value }
            : { problemId: problemSel.value, language: lang.value, code: contestEditor.getValue(), mode: mode.value };
          const r = await api(`/api/contests/${c.id}/submit`, { method: 'POST', body });
          if (selected?.type === 'objective') toast(r.verdict === 'accepted' ? '回答正确！' : '回答错误', r.verdict !== 'accepted');
          else toast('已提交，等待比赛结束后统一评测');
          route();
        } catch (e) { handleError(e); }
      });
    const form = card(el('h2', {}, '提交代码'), box2, modeField, answerField,
      el('p', { class: 'mini-title' }, '源代码 · IDE'), editorHost, el('div', { class: 'editor-toolbar' }, submitBtn));
    box.appendChild(form);
    contestEditor = createCodeEditor(code, '', 'c++17');
    if (contestEditor.cm) contestEditor.cm.setOption('extraKeys', { 'Ctrl-Enter': () => submitBtn.click() });
    lang.addEventListener('change', () => contestEditor.setLanguage(lang.value));
    const syncProblemInput = () => {
      const selected = c.problems.find((p) => p.id === problemSel.value);
      const isObjective = selected?.type === 'objective';
      answerField.hidden = !isObjective;
      langField.hidden = isObjective;
      modeField.hidden = isObjective || c.format !== 'ioi';
      editorHost.hidden = isObjective;
      if (isObjective) {
        answerSelect.replaceChildren(...(selected.options || []).map((o) => el('option', { value: o.key }, `${o.key}. ${o.text}`)));
      } else if (contestEditor.cm) {
        setTimeout(() => contestEditor.refresh(), 0);
      }
    };
    problemSel.addEventListener('change', syncProblemInput);
    syncProblemInput();
  } else if (c.status === 'running' && c.collector) {
    box.appendChild(notice('本场使用 CSP 本地收卷：请直接在本机文件夹编写代码，比赛结束后由收码器统一收取。'));
  }

  // board
  if (c.published && c.board.length) {
    const t = el('table'), thead = el('thead'), head = el('tr');
    const cols = ['排名', '选手', c.format === 'icpc' ? '解出' : '分数', c.format === 'icpc' ? '罚时（分钟）' : '最近得分'];
    for (const hstr of cols) head.appendChild(el('th', {}, hstr));
    thead.appendChild(head); t.appendChild(thead);
    const tbody = el('tbody');
    for (const r of c.board) {
      const tr = el('tr', { class: r.uid === state.user.id ? 'you' : '' });
      tr.append(el('td', {}, String(r.rank)), el('td', {}, r.name + (r.uid === state.user.id ? '（我）' : '')),
        el('td', {}, c.format === 'icpc' ? String(r.solved) : (Math.round(r.score * 100) / 100).toString()),
        el('td', {}, c.format === 'icpc' ? String(r.penalty) : fmt(r.last)));
      tbody.appendChild(tr);
    }
    t.appendChild(tbody);
    box.appendChild(card(el('h2', {}, c.frozen ? '实时榜单（封榜中）' : '成绩榜单'), el('div', { class: 'table-wrap' }, t)));
  }

  // submissions
  if (c.submissions.length) {
    const sc = card(el('h2', {}, state.user.role === 'admin' ? '提交与评测' : '我的提交'));
    for (const s of c.submissions) {
      const ptitle = c.problems.find((p) => p.id === s.problemId)?.title || s.problemId;
      const statusText = s.status === 'done' ? `${s.verdict}${s.score != null ? ' · ' + s.score + ' 分' : ''}` : s.status === 'queued' ? '等待统一评测' : '评测出错';
      const item = el('div', { class: 'list-item' },
        el('div', { class: 'item-head' },
          el('strong', {}, ptitle + (state.user.role === 'admin' && s.name ? ' · ' + s.name : '')),
          pill(statusText, s.status === 'done' ? (s.verdict === 'accepted' ? 'ready' : 'warn') : '')),
        el('p', { class: 'small muted' }, `${fmt(s.submittedAt)} · ${s.language} · ${s.source === 'csp-file' ? 'CSP 收卷' : '在线提交'}`),
        s.verdict ? el('p', { class: 'small' }, diagnosis(s.verdict)) : null,
        s.message ? el('pre', { class: 'md' }, s.message) : null);
      if (state.user.role === 'admin') {
        const det = el('details'); det.appendChild(el('summary', {}, '查看代码')); det.appendChild(el('pre', { class: 'md' }, s.code));
        item.appendChild(det);
      }
      if (state.user.role !== 'admin' && c.status === 'ended') {
        const openAppeal = (c.appeals || []).find((a) => a.submission === s.id && a.status === 'open');
        const appealBtn = button(openAppeal ? '申诉处理中' : '提交申诉', () => appealDialog(c, s), 'btn ghost mini');
        if (openAppeal) appealBtn.disabled = true;
        item.appendChild(el('div', { class: 'actions' }, appealBtn));
      }
      sc.appendChild(item);
    }
    box.appendChild(sc);
  }
  if (state.user.role === 'admin' && c.appeals?.length) {
    const appeals = card(el('h2', {}, '申诉'));
    for (const a of c.appeals) {
      const row = el('div', { class: 'list-item' },
        el('div', { class: 'item-head' }, el('strong', {}, `${a.name || '用户'} · 申诉`), pill(a.status, a.status === 'open' ? 'warn' : 'ready')),
        el('p', { class: 'small muted' }, `提交 ID：${a.submission} · ${fmt(a.created)}`),
        el('pre', { class: 'md' }, a.reason));
      if (a.status === 'open') {
        const response = textarea({ rows: 2, placeholder: '处理说明（可选）' });
        row.append(response, el('div', { class: 'actions' },
          button('接受申诉', async () => {
            try { await api(`/api/contests/${c.id}/appeals/${a.id}/resolve`, { method: 'POST', body: { decision: 'accepted', response: response.value } }); toast('已接受申诉'); route(); } catch (e) { handleError(e); }
          }, 'btn mini'),
          button('拒绝申诉', async () => {
            try { await api(`/api/contests/${c.id}/appeals/${a.id}/resolve`, { method: 'POST', body: { decision: 'rejected', response: response.value } }); toast('已拒绝申诉'); route(); } catch (e) { handleError(e); }
          }, 'btn ghost mini')));
      } else if (a.response) row.appendChild(el('p', { class: 'small' }, a.response));
      appeals.appendChild(row);
    }
    box.appendChild(appeals);
  }
  render(box);
  if (contestEditor) setTimeout(() => contestEditor.refresh(), 0);
}

function diagnosis(verdict) {
  const map = {
    accepted: '通过了。隔一天再做一道同类变式题确认稳定。',
    partial: '部分点通过，检查未通过测试点的边界与复杂度。',
    wrong_answer: '输出不匹配：核对输入输出格式、范围与边界。',
    time_limit_exceeded: '超时：先估算复杂度，检查重复计算与剪枝。',
    memory_limit_exceeded: '内存超限：检查数组上限、递归深度和状态数。',
    runtime_error: '运行错误：检查越界、下标、除零与递归终止。',
    compile_error: '编译错误：先从第一条报错开始修。',
  };
  return map[verdict] || '';
}

function submissionResultNode(s) {
  const ok = s.status === 'done' && s.verdict === 'accepted';
  const statusText = s.status === 'done'
    ? `${s.verdict}${s.score != null ? ' · ' + s.score + ' 分' : ''}`
    : s.status === 'error' ? '评测服务出错' : '等待评测';
  const box = el('div', { class: 'stack' },
    el('div', { class: 'notice' + (ok ? '' : ' warn') },
      el('strong', {}, statusText), s.status === 'done' ? el('p', {}, diagnosis(s.verdict)) : null));
  if (s.cases?.length) {
    const table = el('table'), head = el('tr');
    for (const h of ['#', '状态', '耗时', '内存']) head.appendChild(el('th', {}, h));
    const thead = el('thead', {}, head), tbody = el('tbody');
    for (const c of s.cases) tbody.appendChild(el('tr', {},
      el('td', {}, String(c.id)), el('td', {}, c.status || '—'),
      el('td', {}, c.time_ms != null ? c.time_ms + ' ms' : '—'), el('td', {}, c.memory_kb != null ? Math.round(c.memory_kb / 1024) + ' MiB' : '—')));
    table.append(thead, tbody);
    box.appendChild(el('div', { class: 'table-wrap' }, table));
  }
  if (s.message) box.appendChild(el('pre', { class: 'md' }, s.message));
  return box;
}

// ---------- plans ----------
async function renderPlans() {
  const d = await api('/api/plans');
  const box = el('section');
  box.appendChild(el('div', { class: 'intro' }, el('div', {},
    el('p', { class: 'eyebrow' }, 'TRAINING RHYTHM'), el('h1', {}, '把计划变成可完成的小步'),
    el('p', {}, '确认草案后生效；完成任务时打勾。AI 不可用时使用规则草案。'))));
  if (!d.today) {
    box.appendChild(softCard(el('h2', {}, '今天还没有计划'), el('p', {}, '根据知识图谱的薄弱点生成一份草案，你可以先确认再开始。'),
      button('生成今日计划草案', async () => { try { await api('/api/plans/generate', { method: 'POST', body: {} }); route(); } catch (e) { handleError(e); } })));
  } else {
    const p = d.today;
    const pc = card(el('p', { class: 'eyebrow' }, `${p.date} · ${p.origin === 'ai' ? 'AI 起草' : '规则起草'} · ${p.status === 'draft' ? '待确认' : p.status === 'active' ? '生效中' : p.status}`), el('h2', {}, p.title));
    for (const [i, item] of p.items.entries()) {
      const cb = input({ type: 'checkbox', checked: !!item.done, onchange: async () => {
        try { await api(`/api/plans/${p.id}/item`, { method: 'POST', body: { index: i, done: cb.checked } }); } catch (e) { handleError(e); cb.checked = !cb.checked; }
      } });
      const row = el('div', { class: 'list-item' }, el('label', { class: 'field inline' }, cb, el('strong', {}, item.concept)),
        el('p', { class: 'small' }, item.task), pill(item.minutes + ' 分钟'));
      if (item.done) row.style.opacity = '0.65';
      pc.appendChild(row);
    }
    if (p.status === 'draft') pc.appendChild(button('确认并开始', async () => {
      try { await api(`/api/plans/${p.id}/accept`, { method: 'POST', body: {} }); toast('计划已生效'); route(); } catch (e) { handleError(e); }
    }));
    box.appendChild(pc);
  }
  if (d.history.length) {
    const hist = card(el('h2', {}, '历史计划'));
    for (const h of d.history) hist.appendChild(el('div', { class: 'list-item item-ledger' }, el('span', {}, `${h.date} · ${h.title}`), pill(h.status)));
    box.appendChild(hist);
  }
  render(box);
}

// ---------- AI ----------
async function renderAI() {
  const problems = (await api('/api/problems')).filter((p) => p.status === 'published');
  const selectEl = select(problems.length ? problems.map((p) => [p.id, `${p.pid} · ${p.title}`]) : [['', '（暂无已发布题目）']], '');
  const code = textarea({ rows: 9, placeholder: '粘贴你的代码片段（可选）' });
  const question = input({ placeholder: '例如：我的边界条件哪里漏了？' });
  const output = el('div');
  const submit = button('获取下一步提示', async () => {
    try {
      if (!selectEl.value) throw new Error('先发布一道题');
      const r = await api('/api/ai/explain', { method: 'POST', body: { problemId: selectEl.value, code: code.value, question: question.value } });
      output.replaceChildren(
        el('div', { class: 'notice' }, el('strong', {}, '下一步提示'), el('p', {}, r.hint)),
        el('div', { class: 'notice' }, el('strong', {}, '反例或验证步骤'), el('p', {}, r.counterexample || '尝试手算一个更小的输入。')),
        el('p', { class: 'small muted' }, `来自 ${r.model} 的草稿建议，不会修改评测成绩。`));
    } catch (e) { output.replaceChildren(notice(e.message, 'error')); }
  });
  const box = el('section');
  box.appendChild(el('div', { class: 'intro' }, el('div', {},
    el('p', { class: 'eyebrow' }, 'AI COACH'), el('h1', {}, '下一小步，不急着给答案'),
    el('p', {}, '助教给提示、一个反例或验证步骤，不替代你自己做题。模型未配置时请管理员在管理台设置。'))));
  box.appendChild(card(el('p', { class: 'small muted' }, '只发送你选择的题目、代码片段和问题；不要粘贴账号密钥或他人隐私。'),
    field('题目', selectEl), field('问题', question), field('相关代码片段（可选）', code), submit, output));
  render(box);
}

// ---------- admin ----------
async function renderAdmin() {
  const d = await api('/api/admin');
  state.admin = d;
  const box = el('section');
  box.appendChild(el('div', { class: 'intro' }, el('div', {},
    el('p', { class: 'eyebrow' }, 'KEEPER DESK'), el('h1', {}, '自动化有边界，发布有依据'),
    el('p', {}, 'AI 管理员每天生成计划与原创题草稿；默认由人工确认后才执行。'))));

  // settings
  const settings = el('div', { class: 'grid two' });
  const aiEndpoint = input({ placeholder: 'https://api.example.com/v1', value: d.settings.ai.endpoint });
  const aiModel = input({ placeholder: '模型名，例如 gpt-4o-mini', value: d.settings.ai.model });
  const aiKey = input({ type: 'password', placeholder: d.settings.ai.hasKey ? '已设置，留空保持不变' : 'API Key（只保存在服务器）' });
  const aiCard = card(el('h2', {}, 'AI 模型'), el('p', { class: 'small muted' }, d.envLocked.ai ? '当前由环境变量提供，界面修改不会覆盖环境变量。' : '兼容 OpenAI Chat Completions。密钥不会回显给前端。'),
    field('接口地址', aiEndpoint), field('模型', aiModel), field('API Key', aiKey),
    button('保存 AI 配置', async () => {
      try { await api('/api/admin/ai', { method: 'POST', body: { endpoint: aiEndpoint.value.trim(), model: aiModel.value.trim(), apiKey: aiKey.value } }); toast('AI 配置已保存'); route(); } catch (e) { handleError(e); }
    }));
  const judgeUrl = input({ placeholder: 'https://judge.example.com/evaluate', value: d.settings.judge.url });
  const judgeToken = input({ type: 'password', placeholder: d.settings.judge.hasToken ? '已设置，留空保持不变' : '评测服务令牌（可选）' });
  const judgeCard = card(el('h2', {}, '独立评测服务'), el('p', { class: 'small muted' }, d.envLocked.judge ? '当前由环境变量提供。' : 'YOHO_JUDGE_URL 指向受信任的隔离评测服务；Yoho 不在网页进程里运行提交的代码。'),
    field('评测服务地址（POST JSON）', judgeUrl), field('令牌（可选）', judgeToken),
    button('保存评测服务配置', async () => {
      try { await api('/api/admin/judge', { method: 'POST', body: { url: judgeUrl.value.trim(), token: judgeToken.value } }); toast('评测服务配置已保存'); route(); } catch (e) { handleError(e); }
    }));
  const hcfg = d.settings.hydro;
  const hydroUrl = input({ placeholder: 'https://hydro.example.com', value: hcfg.url });
  const hydroDomain = input({ placeholder: 'system', value: hcfg.domain });
  const hydroUser = input({ placeholder: '有提交权限的机器人账号', value: hcfg.username });
  const hydroPass = input({ type: 'password', placeholder: hcfg.hasPassword ? '已设置，留空保持不变' : '账号密码（不推荐与个人账号共用）' });
  const hydroCookie = textarea({ rows: 3, placeholder: hcfg.hasCookie ? '已设置 Cookie，留空保持不变' : '可选：登录后的 Cookie（有验证码/2FA 时优先用新 Cookie）' });
  const hydroCard = card(el('h2', {}, 'Hydro 远程评测（含 ybtbas 远程题包）'),
    el('p', { class: 'small muted' }, d.envLocked.hydro ? '当前由环境变量提供，界面修改不会覆盖环境变量。' : 'Yoho 会使用这个 Hydro 站点提交代码并轮询记录；建议使用专门的机器人账号和最小权限。密码/Cookie 只保存在服务器，不会回显。'),
    field('Hydro 站点地址', hydroUrl), field('域 ID（默认 system）', hydroDomain),
    field('机器人用户名', hydroUser), field('机器人密码', hydroPass), field('登录 Cookie（可选）', hydroCookie),
    el('div', { class: 'actions' },
      button('保存 Hydro 配置', async () => {
        try {
          await api('/api/admin/hydro', { method: 'POST', body: {
            url: hydroUrl.value.trim(), domain: hydroDomain.value.trim(), username: hydroUser.value.trim(),
            password: hydroPass.value, cookie: hydroCookie.value.trim(),
          } });
          toast('Hydro 配置已保存'); route();
        } catch (e) { handleError(e); }
      }),
      button('清除密码', async () => {
        try { await api('/api/admin/hydro', { method: 'POST', body: { clearPassword: true } }); toast('Hydro 密码已清除'); route(); } catch (e) { handleError(e); }
      }, 'btn ghost mini'),
      button('清除 Cookie', async () => {
        try { await api('/api/admin/hydro', { method: 'POST', body: { clearCookie: true } }); toast('Hydro Cookie 已清除'); route(); } catch (e) { handleError(e); }
      }, 'btn ghost mini')));
  settings.append(aiCard, judgeCard, hydroCard);
  box.appendChild(settings);

  const ag = d.settings.agent;
  const agEnabled = input({ type: 'checkbox', checked: ag.enabled });
  const agAuto = input({ type: 'checkbox', checked: ag.autoApprove });
  const agPlan = input({ type: 'checkbox', checked: ag.dailyPlan });
  const agProblem = input({ type: 'checkbox', checked: ag.dailyProblem });
  const agImport = input({ type: 'checkbox', checked: ag.dailyImport });
  const feedUrl = input({ placeholder: 'https://github.com/owner/repo/releases/download/.../problems.zip', value: ag.feedUrl });
  const feedLicense = input({ placeholder: '该题包明确的许可证或授权说明', value: ag.feedLicense });
  const agentCard = card(el('h2', {}, 'AI 管理员'),
    el('p', { class: 'small muted' }, '开启后每天按服务器日期（北京时间）创建任务：计划总是可选；原创题需要 AI 模型；抓题只接受 HTTPS 且必须填写授权说明。自动批准会直接执行，请谨慎开启。'),
    el('label', { class: 'field inline' }, agEnabled, '启用每日管理员调度'),
    el('label', { class: 'field inline' }, agAuto, '自动批准并执行（默认关闭，需人工确认）'),
    el('label', { class: 'field inline' }, agPlan, '每日训练计划'),
    el('label', { class: 'field inline' }, agProblem, '每日原创题草稿（需要 AI）'),
    el('label', { class: 'field inline' }, agImport, '每日抓取授权题包'),
    field('抓题 ZIP 地址（HTTPS）', feedUrl), field('抓题许可证/授权说明', feedLicense),
    el('div', { class: 'actions' },
      button('保存管理员设置', async () => {
        try {
          await api('/api/admin/agent', { method: 'POST', body: {
            enabled: agEnabled.checked, autoApprove: agAuto.checked, dailyPlan: agPlan.checked,
            dailyProblem: agProblem.checked, dailyImport: agImport.checked,
            feedUrl: feedUrl.value.trim(), feedLicense: feedLicense.value.trim(),
          } }); toast('管理员设置已保存'); route();
        } catch (e) { handleError(e); }
      }),
      button('立即运行一次调度', async () => {
        try { await api('/api/admin/run-scheduler', { method: 'POST', body: {} }); toast('调度已运行'); route(); } catch (e) { handleError(e); }
      }, 'btn ghost')));
  box.appendChild(agentCard);

  const cf = d.settings.cloudflare || {};
  const cfHost = input({ placeholder: 'oj.example.com（Cloudflare 中被代理的域名）', value: cf.hostname || '' });
  const cfToken = input({ type: 'password', placeholder: cf.hasToken ? '已设置 Tunnel Token，留空保持不变' : 'Cloudflare Tunnel Token（Zero Trust → Networks → Tunnels）' });
  const cfState = softCard(el('h3', {}, 'Cloudflare Tunnel 状态'),
    el('p', {}, `域名：${cf.hostname || '未设置'} · 状态：${cf.running ? '运行中' : '未运行'}${cf.pid ? '（PID ' + cf.pid + '）' : ''}`),
    cf.error ? notice('错误：' + cf.error, 'error') : null,
    cf.log ? el('pre', { class: 'md' }, cf.log) : null);
  const cloudflareCard = card(el('h2', {}, 'Cloudflare Tunnel 公网入口'),
    el('p', { class: 'small muted' }, '在 Cloudflare 控制台把域名代理到 Tunnel，并在 Tunnel 的 Public Hostname 里把 Subdomain/Domain 指向 http://localhost:3000；这里填写同一域名和 Tunnel Token 后启动。Yoho 会自动运行 cloudflared 把域名转发到本机 3000。Token 只保存在服务器，不回显。'),
    field('绑定域名', cfHost), field('Tunnel Token', cfToken),
    el('div', { class: 'actions' },
      button('保存并启动 Tunnel', async () => {
        try {
          await api('/api/admin/cloudflare', { method: 'POST', body: { hostname: cfHost.value.trim(), token: cfToken.value.trim() } });
          await api('/api/admin/cloudflare/start', { method: 'POST', body: {} });
          toast('Cloudflare Tunnel 已启动'); route();
        } catch (e) { handleError(e); }
      }),
      button('仅保存', async () => {
        try {
          await api('/api/admin/cloudflare', { method: 'POST', body: { hostname: cfHost.value.trim(), token: cfToken.value.trim() } });
          toast('Cloudflare 设置已保存'); route();
        } catch (e) { handleError(e); }
      }, 'btn ghost mini'),
      button('启动', async () => {
        try { await api('/api/admin/cloudflare/start', { method: 'POST', body: {} }); toast('Tunnel 已启动'); route(); } catch (e) { handleError(e); }
      }, 'btn ghost mini'),
      button('停止', async () => {
        try { await api('/api/admin/cloudflare/stop', { method: 'POST', body: {} }); toast('Tunnel 已停止'); route(); } catch (e) { handleError(e); }
      }, 'btn ghost mini'),
      button('清除 Token', async () => {
        try { await api('/api/admin/cloudflare', { method: 'POST', body: { clearToken: true } }); toast('Token 已清除'); route(); } catch (e) { handleError(e); }
      }, 'btn ghost mini')),
    cfState);
  box.appendChild(cloudflareCard);

  // jobs
  const jobs = card(el('h2', {}, '待确认任务与历史'));
  const newJob = async (kind, extra = {}) => {
    try { await api('/api/admin/jobs', { method: 'POST', body: { kind, ...extra } }); toast('任务已加入待确认队列'); route(); } catch (e) { handleError(e); }
  };
  jobs.appendChild(el('div', { class: 'actions' },
    button('新建训练计划任务', () => newJob('plan'), 'btn ghost mini'),
    button('新建 AI 原创题任务', () => newJob('problem'), 'btn ghost mini'),
    button('新抓取授权题包任务', () => newJob('import', { feedUrl: feedUrl.value.trim(), feedLicense: feedLicense.value.trim() }), 'btn ghost mini')));
  if (!d.jobs.length) jobs.appendChild(el('p', {}, '还没有任务。'));
  for (const j of d.jobs) {
    const actions = el('div', { class: 'actions' });
    if (j.status === 'draft') {
      actions.append(button('批准并执行', async () => {
        try { const r = await api(`/api/admin/jobs/${j.id}/decision`, { method: 'POST', body: { approve: true } }); toast(r.status === 'done' ? '任务已完成' : '任务执行失败：' + (r.error || '')); route(); } catch (e) { handleError(e); }
      }, 'btn mini'), button('放弃', async () => {
        try { await api(`/api/admin/jobs/${j.id}/decision`, { method: 'POST', body: { approve: false } }); toast('已放弃'); route(); } catch (e) { handleError(e); }
      }, 'btn ghost mini'));
    }
    jobs.appendChild(el('div', { class: 'list-item' },
      el('div', { class: 'item-head' }, el('strong', {}, j.title), pill(j.status, j.status === 'done' ? 'ready' : j.status === 'failed' ? 'error' : 'warn')),
      el('p', { class: 'small muted' }, `创建于 ${fmt(j.created)}${j.error ? ' · ' + j.error : ''}`),
      j.result?.problemId ? el('p', { class: 'small' }, link('#/problem/' + j.result.problemId, '打开生成的题目草稿 →')) : null,
      j.result?.planId ? el('p', { class: 'small' }, '今日计划草稿已生成。') : null,
      j.result?.problemIds && j.result.problemIds.length && !j.result?.problemId ? el('p', { class: 'small' }, '已导入题包草稿：' + j.result.problemIds.length + ' 道') : null,
      actions));
  }
  box.appendChild(jobs);

  // users
  const users = card(el('h2', {}, '用户'));
  for (const u of d.users) users.appendChild(el('div', { class: 'list-item item-ledger' }, el('span', {}, `${u.name} · ${u.role}`), el('span', { class: 'small muted' }, fmt(u.created))));
  users.appendChild(button('＋ 新建用户', () => userDialog(), 'btn ghost mini'));
  box.appendChild(users);
  render(box);
}

function userDialog() {
  const name = input({ placeholder: '用户名' });
  const password = input({ type: 'password', placeholder: '密码至少 10 个字符' });
  const role = select([['user', '普通用户'], ['admin', '管理员']], 'user');
  openModal('新建用户', el('div', {}, field('用户名', name), field('密码', password), field('角色', role),
    button('创建', async () => {
      try { await api('/api/admin/users', { method: 'POST', body: { name: name.value.trim(), password: password.value, role: role.value } }); closeModal(); toast('用户已创建'); route(); } catch (e) { handleError(e); }
    })));
}

// ---------- routing ----------
let routeChain = Promise.resolve();
function route() {
  routeChain = routeChain.catch(() => {}).then(renderRouteOnce);
  return routeChain;
}
async function renderRouteOnce() {
  if (!state.user) { renderAuth(); return; }
  clearTimer();
  const hash = location.hash.replace(/^#\/?/, '') || 'home';
  const [name, arg] = hash.split('/');
  renderNav(name);
  try {
    if (name === 'home') await renderHome();
    else if (name === 'graph') await renderGraph();
    else if (name === 'problems') { state.problemList = await api('/api/problems'); await renderProblems(); }
    else if (name === 'problem' && arg) await renderProblem(decodeURIComponent(arg));
    else if (name === 'contests') { state.problemList = await api('/api/problems'); await renderContests(); }
    else if (name === 'contest' && arg) { state.problemList = await api('/api/problems'); await renderContest(decodeURIComponent(arg)); }
    else if (name === 'plans') await renderPlans();
    else if (name === 'ai') await renderAI();
    else if (name === 'admin') await renderAdmin();
    else { location.hash = '#/home'; }
  } catch (e) {
    if (String(e.message).includes('请先登录')) { state.user = null; renderAuth(); return; }
    console.error(e);
    render(el('section', {}, softCard(el('h2', {}, '页面加载失败'), el('p', {}, e.message), button('重试', route), button('返回首页', () => { location.hash = '#/home'; }, 'btn ghost'))));
  }
}

async function boot() {
  try {
    const s = await api('/api/auth/state');
    state.user = s.user; state.csrf = s.csrf; state.setupRequired = s.setupRequired;
    if (!state.user) { renderAuth(); return; }
    renderNav('home');
    if (!location.hash) location.hash = '#/home';
    await route();
  } catch (e) {
    render(el('section', {}, softCard(el('h2', {}, '无法连接服务器'), el('p', {}, e.message), button('重试', boot))));
  }
}

$('#logoutBtn').addEventListener('click', async () => {
  try { await api('/api/logout', { method: 'POST', body: {} }); } catch {}
  state.user = null; state.csrf = null; location.hash = ''; renderAuth();
});
$('#closeDialog').addEventListener('click', closeModal);
$('#modal').addEventListener('click', (e) => { if (e.target === $('#modal')) closeModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
$('#themeBtn').addEventListener('click', () => {
  const cur = document.documentElement.dataset.theme === 'day' ? '' : 'day';
  document.documentElement.dataset.theme = cur;
  try { localStorage.setItem('yoho-theme', cur); } catch {}
});
try { if (localStorage.getItem('yoho-theme') === 'day') document.documentElement.dataset.theme = 'day'; } catch {}
window.addEventListener('hashchange', () => { if (state.user) route(); });
boot();
