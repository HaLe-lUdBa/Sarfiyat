/* app.js — واجهة التطبيق */
'use strict';
const $ = (s, r) => (r || document).querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => (n == null || n === '' ? '' : Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 }));
const p2 = (n) => String(n).padStart(2, '0');

/* ---------------- التخزين المحلي (IndexedDB) ---------------- */
const DB = (() => {
  let db;
  const open = () => new Promise((res, rej) => {
    if (!window.indexedDB) return rej(new Error('no idb'));
    const r = indexedDB.open('sarfiyat', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('tx', { keyPath: 'id' }); r.result.createObjectStore('kv'); };
    r.onsuccess = () => { db = r.result; res(); }; r.onerror = () => rej(r.error);
  });
  const st = (n, m) => { if (!db) return { getAll: () => null, put: () => null, clear: () => null, get: () => null }; return db.transaction(n, m).objectStore(n); };
  const wrap = (rq) => !rq ? Promise.resolve(null) : new Promise((res, rej) => { rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); });
  return {
    open,
    allTx: () => wrap(st('tx', 'readonly').getAll()),
    putTx: (t) => wrap(st('tx', 'readwrite').put(t)),
    putMany: (arr) => !db ? Promise.resolve() : new Promise((res, rej) => { const tr = db.transaction('tx', 'readwrite'); const s = tr.objectStore('tx'); arr.forEach((t) => s.put(t)); tr.oncomplete = res; tr.onerror = () => rej(tr.error); }),
    clearTx: () => wrap(st('tx', 'readwrite').clear()),
    get: (k) => wrap(st('kv', 'readonly').get(k)),
    set: (k, v) => wrap(st('kv', 'readwrite').put(v, k)),
  };
})();

/* ---------------- الحالة ---------------- */
let S = null; // الحالة
let ui = { tab: 'home', month: null, addType: 'exp', wallet: null, toWallet: null, cat: null, logMonth: null, showOld: false, logFilter: '' };

const defaultSettings = () => ({ monthStart: 27, theme: 'auto', glass: 'none', bg: { type: 'none' }, hidden: {}, starts: {}, hideBefore: 0, dropbox: { key: '', folder: '/الصرفيات', token: null, refresh: null, exp: 0, dirty: false, last: 0 } });

async function load() {
  try { await DB.open(); } catch (e) { DB.broken = true; }
  const meta = DB.broken ? null : await DB.get('state');
  const tx = DB.broken ? [] : await DB.allTx();
  if (meta) { S = Object.assign({ salaries: {}, anchorTs: 0, settingsUpd: 0 }, meta, { tx }); S.settings = Object.assign(defaultSettings(), S.settings); S.settings.dropbox = Object.assign(defaultSettings().dropbox, S.settings.dropbox); }
  else {
    S = { wallets: Core.DEFAULT_WALLETS.map((w, i) => ({ id: w.id, name: w.name, color: w.color, logo: null, hidden: false, order: i, opening: 0, upd: 1 })), categories: Core.defaultCategories().map((c) => Object.assign(c, { upd: 1 })), tx: [], salaries: {}, anchorTs: 0, settings: defaultSettings(), settingsUpd: 0 };
    await saveMeta();
  }
}
const saveMeta = () => { const { tx, ...rest } = S; return DB.set('state', rest); };
const touchSettings = () => { S.settingsUpd = Date.now(); markDirty(); return saveMeta(); };
function markDirty() { S.settings.dropbox.dirty = true; saveMeta(); scheduleSync(); }
async function putTx(t) { t.upd = Date.now(); const i = S.tx.findIndex((x) => x.id === t.id); if (i >= 0) S.tx[i] = t; else S.tx.push(t); await DB.putTx(t); markDirty(); }
const touchList = (o) => { o.upd = Date.now(); };

/* ---------------- مساعدات ---------------- */
const curKey = () => Core.monthKey(Core.nowLocalTs(), S.settings.monthStart);
const wallets = (all) => S.wallets.filter((w) => all || !w.hidden).sort((a, b) => a.order - b.order);
const cats = (all) => S.categories.filter((c) => !c.del && (all || !c.hidden)).sort((a, b) => a.order - b.order);
const catKey = (n) => String(n || '').replace(/\s+/g, ' ').trim().toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
async function mergeCatInto(from, to) {
  const moved = S.tx.filter((t) => t.cat === from.id);
  const now = Date.now();
  moved.forEach((t) => { t.cat = to.id; t.upd = now; });
  if (moved.length) await DB.putMany(moved);
  if (!to.logo && from.logo) to.logo = from.logo; if (!to.color && from.color) to.color = from.color; to.upd = now;
  from.del = true; from.hidden = true; from.upd = now + 1;
  return moved.length;
}
async function dedupeCategories() {
  const groups = {}; S.categories.filter((c) => !c.del).forEach((c) => (groups[catKey(c.name)] = groups[catKey(c.name)] || []).push(c));
  const count = {}; S.tx.forEach((t) => { if (t.cat) count[t.cat] = (count[t.cat] || 0) + 1; });
  let n = 0;
  for (const g of Object.values(groups)) {
    if (g.length < 2) continue;
    g.sort((a, b) => (count[b.id] || 0) - (count[a.id] || 0) || (a.hidden ? 1 : 0) - (b.hidden ? 1 : 0) || a.order - b.order || String(a.id).localeCompare(String(b.id)));
    const keep = g[0]; if (keep.hidden && g.some((c) => !c.hidden)) keep.hidden = false;
    for (const c of g.slice(1)) { await mergeCatInto(c, keep); n++; }
  }
  if (n) { await touchSettings(); }
  return n;
}
const wById = (id) => S.wallets.find((w) => w.id === id);
const cById = (id) => S.categories.find((c) => c.id === id);
const APP_VERSION = '9';
const catColor = (id) => { const c = S.categories.find((x) => x.id === id); return c && c.color ? c.color : null; };
const walletIcon = (w, cls) => w && w.logo ? `<img class="wlogo ${cls || ''}" src="${w.logo}" alt="">` : `<div class="wlogo ${cls || ''}" style="background:${esc(w ? w.color || '#1f5fa8' : '#888')}">${esc(w ? w.name.slice(0, 1) : '؟')}</div>`;
function toast(msg, bad) { const t = $('#toast'); t.textContent = msg; t.className = bad ? 'bad' : ''; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), bad ? 6000 : 2600); }
function toastUndo(msg, fn, bad) {
  const t = $('#toast'); t.className = bad ? 'bad' : '';
  t.innerHTML = `<span>${esc(msg)}</span><button class="b sm" id="undoBtn" style="margin-inline-start:12px">تراجع</button>`; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 9000);
  $('#undoBtn').onclick = async () => { t.hidden = true; await fn(); };
}
function modal(html) { const m = $('#modal'); m.innerHTML = `<div class="sheet">${html}</div>`; m.hidden = false; m.onclick = (e) => { if (e.target === m) closeModal(); }; }
function closeModal() { $('#modal').hidden = true; $('#modal').innerHTML = ''; }
const tsToInput = (ts) => { const p = Core.parts(ts); return `${p.y}-${p2(p.m)}-${p2(p.d)}T${p2(p.h)}:${p2(p.mi)}`; };
const inputToTs = (v) => { const m = v.match(/^(\d+)-(\d+)-(\d+)T(\d+):(\d+)/); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : Core.nowLocalTs(); };
const parseNum = (s) => { const n = parseFloat(String(s).replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[,،]/g, '').replace('٫', '.')); return isNaN(n) ? 0 : n; };

/* ---------------- البطاقات القابلة للانكماش ---------------- */
ui.coll = (() => { try { return JSON.parse(localStorage.getItem('sarf_coll') || '{}'); } catch (e) { return {}; } })();
const hid = (id) => !!((S.settings.hidden || {})[id]);
function card(id, title, body, cls, style) {
  if (hid(id)) return '';
  return `<div class="card ${cls || ''} ${title && ui.coll[id] ? 'collapsed' : ''}" data-cid="${id}" ${style ? `style="${style}"` : ''}>${title ? `<div class="ct" data-act="toggleCard" data-id="${esc(id)}">${title}</div>` : ''}<div class="cbody">${body}</div></div>`;
}
const VIS = [
  ['الشاشة الرئيسية', [['t-home', 'شاشة الرئيسية'], ['h-sum', 'ملخص الشهر'], ['h-bars', 'مخطط الأشهر'], ['h-dist', 'توزيع التصنيفات'], ['h-year', 'جداول السنوات']]],
  ['السجل', [['t-log', 'شاشة السجل'], ['l-filter', 'الفلاتر'], ['l-sum', 'ملخص العمليات']]],
  ['المحافظ', [['t-wallets', 'شاشة المحافظ'], ['w-bal', 'الأرصدة الحالية'], ['w-rec', 'المطابقة مع البنك'], ['w-tbl', 'جدول بداية ونهاية الشهر']]],
  ['الإعدادات', [['s-month', 'الأشهر وبداية الاحتساب'], ['s-salary', 'الراتب الشهري'], ['s-wallets', 'المحافظ'], ['s-cats', 'التصنيفات'], ['s-excel', 'Excel'], ['s-dropbox', 'Dropbox'], ['s-backup', 'نسخة احتياطية'], ['s-theme', 'الثيمات والخلفية']]],
];
const GLASS = [['ocean', 'محيط', 210], ['mint', 'نعناع', 160], ['sunset', 'غروب', 18], ['rose', 'ورد', 335], ['violet', 'بنفسج', 268], ['amber', 'عنبر', 40], ['graphite', 'جرافيت', 215], ['teal', 'فيروز', 185], ['lime', 'ليمون', 88], ['crimson', 'ياقوت', 355]];
const BGS = [['none', 'بدون'], ['a1', 'أضواء'], ['a2', 'أورورا'], ['a3', 'شفق'], ['rain', 'مطر']];
const PAL = ['#1f5fa8', '#3b82d6', '#0ea5a4', '#16a34a', '#84cc16', '#eab308', '#f97316', '#ef4444', '#db2777', '#9333ea', '#6366f1', '#64748b', '#78350f', '#111827'];
let bgKey = '', bgMem = null, bgUrl = null;
const effScheme = () => { const t = S.settings.theme; return t === 'dark' || (t === 'auto' && window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light'; };
function applyTheme() {
  const t = S.settings.theme; const root = document.documentElement;
  if (t === 'auto') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', t);
  root.dataset.scheme = effScheme();
  const g = S.settings.glass; if (g && g !== 'none') root.dataset.glass = g; else root.removeAttribute('data-glass');
  const gm = GLASS.find((x) => x[0] === g); root.style.setProperty('--gh', gm ? gm[2] : 215);
  applyBg(); renderTop();
}
if (window.matchMedia) matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (S) applyTheme(); });
function renderTop() { const b = $('#themeBtn'); if (b && S) b.textContent = { auto: '🌓', light: '☀️', dark: '🌙' }[S.settings.theme] || '🌓'; const g = $('#gearBtn'); if (g) g.classList.toggle('on', ui.tab === 'settings'); }
async function applyBg() {
  const el = $('#bg'); if (!el || !S) return; const b = S.settings.bg || { type: 'none' }; let ty = b.type; const glass = S.settings.glass && S.settings.glass !== 'none';
  if (ty === 'none' && glass) ty = 'a1';
  const key = ty + '|' + (b.color || '') + '|' + (b.v || ''); if (key === bgKey) return; bgKey = key;
  el.innerHTML = ''; el.style.background = ''; el.className = 'bg-' + ty;
  if (bgUrl) { URL.revokeObjectURL(bgUrl); bgUrl = null; }
  if (ty === 'none') return;
  if (ty === 'color') { el.style.background = b.color || '#0e1420'; return; }
  if (ty === 'a1') { el.innerHTML = Array.from({ length: 10 }, (_, i) => { const r = (n, m) => (((i + 1) * n * 7919) % m); return `<i style="--x:${r(13, 100)}%;--y:${r(29, 100)}%;--s:${90 + r(37, 160)}px;--o:${(r(53, 90)) - 20};--d:${9 + r(11, 12)}s;--dx:${20 + r(7, 50)}px;--dy:${20 + r(5, 60)}px"></i>`; }).join(''); return; }
  if (ty === 'a2') { el.innerHTML = [0, 70, -60].map((o, i) => `<i style="background:hsl(calc(var(--gh,215) + ${o}) 90% 60%);left:${[-10, 40, 10][i]}%;top:${[-10, 20, 55][i]}%;--d:${16 + i * 5}s"></i>`).join(''); return; }
  if (ty === 'a3') return;
  const mk = (kind, src) => { el.innerHTML = kind === 'video' ? `<video autoplay muted loop playsinline preload="auto" src="${src}"></video>` : `<img src="${src}" alt="">`; const v = el.firstChild; if (kind === 'video') { v.muted = true; v.play && v.play().catch(() => {}); v.onerror = () => { el.innerHTML = ''; el.className = 'bg-a1'; bgKey = ''; }; } };
  if (ty === 'rain') return mk('video', 'bg-rain.mp4');
  if (ty === 'file') {
    let rec = bgMem; if (!rec) { try { rec = await DB.get('bgfile'); } catch (e) { rec = null; } }
    if (!rec || !rec.blob) { S.settings.bg = { type: 'a1' }; bgKey = ''; return applyBg(); }
    el.className = 'bg-file'; bgUrl = URL.createObjectURL(rec.blob); mk(rec.type, bgUrl);
  }
}

/* ---------------- التنقل ---------------- */
ui.open = { h: {}, w: {} };
const isOpen = (sc, y, i) => (ui.open[sc][y] !== undefined ? ui.open[sc][y] : i === 0);
document.addEventListener('toggle', (e) => { const d = e.target; if (d.tagName === 'DETAILS' && d.dataset.yr) ui.open[d.dataset.sc][d.dataset.yr] = d.open; }, true);
function go(tab) { if (tab !== 'add') { ui.prefill = null; ui.sms = null; ui.smsHash = null; } ui.tab = tab; render(); window.scrollTo(0, 0); }
function render() {
  Core.starts = S.settings.starts = S.settings.starts || {}; S.settings.hidden = S.settings.hidden || {};
  ['home', 'log', 'wallets'].forEach((t) => { const b = document.querySelector(`#tabs [data-tab=${t}]`); if (b) b.hidden = hid('t-' + t); });
  if (ui.tab !== 'settings' && ui.tab !== 'add' && hid('t-' + ui.tab)) ui.tab = ['home', 'log', 'wallets'].find((t) => !hid('t-' + t)) || 'add';
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === ui.tab));
  document.body.classList.toggle('addtab', ui.tab === 'add');
  const v = $('#view');
  v.innerHTML = ({ home: vHome, add: vAdd, log: vLog, wallets: vWallets, settings: vSettings })[ui.tab]();
  renderSync(); renderTop();
}
document.addEventListener('click', (e) => {
  const tb = e.target.closest('#tabs button'); if (tb) return go(tb.dataset.tab);
  const a = e.target.closest('[data-act]'); if (!a) return;
  const f = actions[a.dataset.act]; if (f) f(a.dataset, a, e);
});
document.addEventListener('change', (e) => { const a = e.target.closest('[data-chg]'); if (a && actions[a.dataset.chg]) actions[a.dataset.chg](a.dataset, a, e); });

/* ---------------- الرئيسية (لوحة الصرفيات) ---------------- */
function chartsHtml(key, m) {
  const all = Core.monthKeys(S).slice().sort(); const idx = all.indexOf(key);
  const upto = idx >= 0 ? all.slice(Math.max(0, idx - 11), idx + 1) : all.slice(-12);
  const data = upto.map((k) => { const x = Core.monthSummary(S, k); return { k, v: x.salaryExp, sal: x.salary }; });
  const mx = Math.max(1, ...data.map((d) => d.v));
  const bars = data.map((d) => `<div class="bc ${d.k === key ? 'cur' : ''}" data-act="pickMonth" data-k="${d.k}"><div class="bv">${d.v >= 1000 ? Math.round(d.v / 100) / 10 + 'k' : Math.round(d.v)}</div><div class="bb ${d.sal && d.v > d.sal ? 'over' : ''}" style="height:${Math.max(2, (d.v / mx) * 100)}%"></div><div class="bl">${d.k.slice(2)}</div></div>`).join('');
  const ents = Object.entries(m.byCat).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]); const tot = ents.reduce((s2, [, v]) => s2 + v, 0) || 1; const mxc = ents.length ? ents[0][1] : 1;
  const rows = ents.slice(0, 10).map(([id, v]) => { const c = cById(id) || {}; const col = c.color || (c.kind === 'saving' ? 'var(--sav)' : 'var(--acc)'); return `<div class="dr"><div class="dn">${esc(c.name || '؟')}</div><div class="db"><i style="width:${(v / mxc) * 100}%;background:${col}"></i></div><div class="dv">${fmt(v)} <span class="mut">${Math.round((v / tot) * 100)}%</span></div></div>`; }).join('');
  const rest = ents.slice(10).reduce((s2, [, v]) => s2 + v, 0);
  return card('h-bars', 'المصروف خلال الأشهر', `<div class="mut cen" style="margin-bottom:4px">(الأحمر = تجاوز الراتب)</div><div class="bars">${bars}</div>`) +
  card('h-dist', `توزيع شهر ${esc(key)}`, `${rows || '<div class="mut">لا توجد مصروفات</div>'}${rest ? `<div class="mut">وباقي التصنيفات: ${fmt(rest)}</div>` : ''}`);
}
function vHome() {
  const ms = S.settings.monthStart; const key = ui.month || curKey(); ui.month = key;
  const m = Core.monthSummary(S, key);
  const over = m.salary > 0 && m.salaryExp > m.salary;
  const pct = m.salary > 0 ? Math.min(100, (m.salaryExp / m.salary) * 100) : 0;
  const keys = Core.monthKeys(S); if (!keys.includes(key)) keys.unshift(key);
  const visible = keys.filter((k) => S.settings.hideBefore ? Core.monthRange(k, ms)[1] >= S.settings.hideBefore || ui.showOld : true);
  const cs = cats();
  const sums = {}; visible.forEach((k) => (sums[k] = Core.monthSummary(S, k)));
  const usedCats = cs.filter((c) => visible.some((k) => sums[k].byCat[c.id]));
  const years = {}; visible.forEach((k) => (years[k.slice(0, 4)] = years[k.slice(0, 4)] || []).push(k));
  const th = `<tr><th>الفترة</th>${usedCats.map((c) => `<th ${c.color ? `style="box-shadow:inset 0 4px 0 ${c.color}"` : ''}>${esc(c.name)}${c.logo ? `<img src="${c.logo}" style="width:24px;height:24px;border-radius:6px;display:block;margin:4px auto 0">` : ''}</th>`).join('')}<th>نسبة التوفير</th></tr>`;
  const yearTables = Object.keys(years).sort().reverse().map((y, i) => {
    const tot = `<tr class="tot"><td>المجموع</td>${usedCats.map((c) => { const v = years[y].reduce((a, k) => a + (sums[k].byCat[c.id] || 0), 0); return `<td>${v ? fmt(Core.round2(v)) : ''}</td>`; }).join('')}<td></td></tr>`;
    return `<details data-sc="h" data-yr="${y}" ${isOpen('h', y, i) ? 'open' : ''}><summary>${y}</summary><div class="tw"><table>${th}${years[y].map((k) => { const s = sums[k]; return `<tr class="${k === key ? 'sel' : ''}" data-act="pickMonth" data-k="${k}"><td><b>${k}</b></td>${usedCats.map((c) => `<td class="${c.kind === 'saving' ? 'sv' : ''}" ${c.color ? `style="background:${c.color}22"` : ''}>${s.byCat[c.id] ? fmt(s.byCat[c.id]) : ''}</td>`).join('')}<td>${s.salary ? Math.round((s.remaining / s.salary) * 100) + '%' : ''}</td></tr>`; }).join('')}${tot}</table></div></details>`;
  }).join('');
  return `${over ? `<div class="alert">⚠ تنبيه: صرفت ${fmt(m.salaryExp)} وهذا أكثر من راتب هذا الشهر (${fmt(m.salary)}) بزيادة ${fmt(m.salaryExp - m.salary)}</div>` : ''}
  ${card('h-sum', esc(key), `<div class="row"><div class="sp"><div class="mut">مصروف من الراتب</div><div class="big ${over ? 'bad' : ''}">${fmt(m.salaryExp)}</div></div>
  <div class="sp"><div class="mut">المتبقي (التوفير)</div><div class="big ${m.remaining < 0 ? 'bad' : 'good'}">${m.salary ? fmt(m.remaining) : '—'}</div></div></div>
  <div class="bar ${over ? 'over' : ''}"><i style="width:${pct}%"></i></div>`)}${chartsHtml(key, m)}
  ${hid('h-year') ? '' : yearTables}
  ${S.settings.hideBefore ? `<button class="b sm" data-act="toggleOld">${ui.showOld ? 'إخفاء' : 'إظهار'} التواريخ القديمة</button>` : ''}`;
}

/* ---------------- الإضافة ---------------- */
function smsBanner() {
  const r = ui.sms; const kinds = { exp: 'مصروف', income: 'دخل', transfer: 'تحويل' };
  const warn = [];
  if (!r.bank) warn.push('ما قدرت أحدد البنك، اختر المحفظة بنفسك.');
  else if (!ui.smsWalletFound) warn.push(`ما لقيت محفظة لبنك ${Core.BANKS[r.bank]}، اختر المحفظة (أو أضف محفظة جديدة من الإعدادات وحدد نوع رسائلها).`);
  if (r.foreign) warn.push(`المبلغ بعملة ${esc(r.cur)} (${fmt(r.amount)})، اكتب المبلغ بالريال بعد التحويل.`);
  else if (!r.ok) warn.push('ما لقيت مبلغاً في الرسالة، اكتبه بنفسك.');
  if (r.kind === 'transfer') warn.push('تحويل: اختر المحفظة اللي راح تدخل فيها المبلغ.');
  if (ui.smsDup) warn.push('⚠ هذي الرسالة سبق تسجيلها، تأكد ما تكررها.');
  return `<div class="card" style="border-color:var(--acc)"><b>📩 رسالة ${r.bank ? 'من بنك ' + Core.BANKS[r.bank] : ''}</b> — ${kinds[r.kind]}${r.ok && !r.foreign ? ' ' + fmt(r.amount) : ''}${warn.length ? `<div class="mut" style="margin-top:6px">${warn.map((w) => '• ' + w).join('<br>')}</div>` : '<div class="mut">اختر التصنيف ثم اضغط حفظ.</div>'}</div>`;
}
const smsHash = (t) => { let h = 5381; const x = String(t).replace(/\s+/g, ' ').trim(); for (let i = 0; i < x.length; i++) h = ((h << 5) + h + x.charCodeAt(i)) | 0; return String(h); };
const BANK_KEYS = { inv: ['استثمار'], bld: ['بلاد'], rjh: ['راجح'], stc: ['stc'] };
const walletForBank = (b) => b ? wallets().find((w) => w.sms === b) || wallets().find((w) => !w.sms && BANK_KEYS[b].some((k) => w.name.toLowerCase().includes(k))) : null;
function handleSms(text) {
  const r = Core.parseSms(text, Core.nowLocalTs()); const h = smsHash(text);
  ui.sms = r; ui.smsHash = h; ui.smsDup = (S.settings.smsSeen || []).includes(h);
  ui.addType = r.kind; ui.cat = null; ui.pay = null; ui.payManual = false;
  const w = walletForBank(r.bank); ui.smsWalletFound = !!w; if (w) ui.wallet = w.id;
  ui.toWallet = null;
  ui.prefill = { amt: r.ok && !r.foreign ? String(r.amount) : '', fee: r.fee ? String(r.fee) : '', note: r.note + (r.foreign ? ` (${r.cur} ${r.amount})` : ''), shop: shopFor(r.note), ts: r.ts || 0 };
  // اقتراح التصنيف من آخر عملية بنفس الملاحظة
  if (r.kind === 'exp' && r.note) { const prev = S.tx.filter((t) => !t.del && t.type === 'exp' && t.note && t.note === r.note).sort((a, b) => b.ts - a.ts)[0]; if (prev && cById(prev.cat) && !cById(prev.cat).hidden) { ui.cat = prev.cat; ui.pay = prev.pay || cById(prev.cat).kind; } }
  ui.smsOpen = false; go('add');
}
const shopFor = (note) => { if (!note) return ''; const p = S.tx.filter((x) => !x.del && x.type === 'exp' && x.note === note && x.shop).sort((a, b) => b.ts - a.ts)[0]; return p ? p.shop : ''; };
function paySegHtml() { return `<button class="b ${(ui.pay || 'salary') === 'salary' ? 'pri' : ''}" data-act="pickPay" data-p="salary">الراتب</button><button class="b ${ui.pay === 'saving' ? 'pri' : ''}" data-act="pickPay" data-p="saving">التوفير</button>`; }
function catGridHtml() { return cats().map((c) => `<button class="cb ${c.kind === 'saving' ? 'sv' : ''} ${ui.cat === c.id ? 'on' : ''}" ${c.color ? `style="border-color:${c.color};${ui.cat === c.id ? `background:${c.color};color:#fff` : `background:${c.color}1f`}"` : ''} data-act="pickCat" data-id="${c.id}">${c.logo ? `<img src="${c.logo}" style="width:22px;height:22px;border-radius:5px;vertical-align:middle;margin-left:6px">` : ''}${esc(c.name)}</button>`).join(''); }
function vAdd() {
  const ws = wallets(); if (!ui.wallet || !wById(ui.wallet)) ui.wallet = ws[0] && ws[0].id;
  if (ui.addType === 'transfer' && (!ui.toWallet || ui.toWallet === ui.wallet)) ui.toWallet = (ws.find((w) => w.id !== ui.wallet) || {}).id;
  const t = ui.addType;
  const walBtns = (sel, act) => `<div class="wal">${ws.map((w) => `<button class="wb ${sel === w.id ? 'on' : ''}" data-act="${act}" data-id="${w.id}">${walletIcon(w)}<span>${esc(w.name)}</span><span class="mut">${fmt(Core.balances(S)[w.id])}</span></button>`).join('')}</div>`;
  const pf = ui.prefill || {};
  const expTx = S.tx.filter((x) => !x.del && x.type === 'exp' && x.wallet).sort((a, b) => b.ts - a.ts);
  const recent = []; { const seen = new Set(); for (const x of expTx) { if (recent.length >= 6) break; const k = x.cat + '|' + (x.note || '') + '|' + x.amount; if (seen.has(k)) continue; seen.add(k); recent.push(x); } }
  ui.recentList = recent;
  const noteSet = []; { const seen = new Set(); for (const x of expTx.slice(0, 600)) { const n = (x.note || '').trim(); if (!n || n === 'من الداشبورد' || seen.has(n)) continue; seen.add(n); noteSet.push(n); if (noteSet.length >= 80) break; } }
  const recentHtml = t === 'exp' && recent.length ? `<div class="mut" style="margin-bottom:4px">الأخيرة (اضغط لتعبئتها):</div><div class="row" style="gap:6px;margin-bottom:8px">${recent.map((x, i) => `<button class="b sm" data-act="useRecent" data-i="${i}">${esc((cById(x.cat) || {}).name || '؟')} · ${fmt(x.amount)}${x.shop || x.note ? ' · ' + esc((x.shop || x.note).slice(0, 12)) : ''}</button>`).join('')}</div>` : '';
  const smsBox = `${ui.sms ? smsBanner() : ''}<textarea id="sms_in" class="sms" rows="1" data-chg="smsIn" placeholder="📩 الصق رسالة البنك هنا"></textarea>`;
  const shopVal = pf.shop != null && pf.shop !== '' ? pf.shop : shopFor(pf.note);
  const noteLabel = t === 'exp' ? 'الاسم المختصر' : t === 'income' ? 'المصدر' : 'الوصف';
  return `${smsBox}<div class="seg"><button class="${t === 'exp' ? 'on' : ''}" data-act="addType" data-t="exp">مصروف</button><button class="${t === 'transfer' ? 'on' : ''}" data-act="addType" data-t="transfer">تحويل</button><button class="${t === 'income' ? 'on' : ''}" data-act="addType" data-t="income">دخل</button></div>
  <div class="card">
  ${recentHtml}<h3 style="margin-top:0">${t === 'transfer' ? 'من محفظة' : t === 'income' ? 'تدخل في محفظة' : 'ادفع من محفظة'}</h3>${walBtns(ui.wallet, 'pickWallet')}
  ${t === 'transfer' ? `<h3>إلى محفظة</h3>${walBtns(ui.toWallet, 'pickTo')}` : ''}
  ${t === 'exp' ? `<h3>الخصم من</h3><div id="paySeg" class="src">${paySegHtml()}</div><h3>التصنيف</h3><div id="catGrid" class="cats">${catGridHtml()}</div>` : ''}
  <div class="row nw"><div style="width:90px;flex:none"><label class="f">${t === 'exp' ? 'السعر' : 'المبلغ'}</label><input id="f_amt" inputmode="decimal" placeholder="0" value="${esc(pf.amt || '')}"></div>
  ${t === 'exp' ? `<div style="width:45px;flex:none"><label class="f">الكمية</label><input id="f_qty" inputmode="decimal" value="${esc(pf.qty || 1)}" style="padding:0 2px;text-align:center"></div>` : ''}
  ${t === 'transfer' ? `<div style="width:80px;flex:none"><label class="f">+ رسوم</label><input id="f_fee" inputmode="decimal" placeholder="0" value="${esc(pf.fee || '')}"></div>` : ''}
  <div class="sp" style="min-width:0"><label class="f">${noteLabel}</label><input id="f_note" ${t === 'exp' ? 'list="notes_dl" data-chg="noteChg"' : ''} value="${esc(pf.note || '')}"></div></div><datalist id="notes_dl">${noteSet.map((n) => `<option value="${esc(n)}">`).join('')}</datalist>
  ${t === 'exp' ? `<div class="mut" id="totalHint"></div>` : ''}
  <div class="row nw">${t === 'exp' ? `<input id="f_shop" placeholder="اسم المحل" value="${esc(shopVal)}" style="flex:1;min-width:0">` : ''}<input id="f_memo" placeholder="ملاحظات" value="${esc(pf.memo || '')}" style="flex:1;min-width:0"></div>
  <input id="f_ts" type="datetime-local" value="${tsToInput(pf.ts || Core.nowLocalTs())}"></div>
  <div id="saveBar"><button class="b pri" data-act="saveNew">حفظ</button></div>`;
}
document.addEventListener('paste', (e) => { if (e.target && e.target.id === 'sms_in') setTimeout(() => actions.parseSms(), 60); });
document.addEventListener('input', (e) => {
  if (e.target.id && e.target.id.startsWith('rc_')) { const w = e.target.dataset.w; const el = $('#rcd_' + w); const v = e.target.value.trim(); if (!v) { el.textContent = ''; return; } const diff = Core.round2(parseNum(v) - (Core.balances(S)[w] || 0)); el.innerHTML = Math.abs(diff) < 0.005 ? '<span class="good">✓ مطابق</span>' : diff < 0 ? `<span class="bad">البنك أقل من التطبيق بمقدار ${fmt(-diff)} — غالباً مصروف ما سجلته</span>` : `<span class="good">البنك أكثر من التطبيق بمقدار ${fmt(diff)} — غالباً دخل أو تحويل ما سجلته</span>`; return; }
  if (e.target.id === 'f_amt' || e.target.id === 'f_qty') { const h = $('#totalHint'); if (h) h.textContent = 'الإجمالي: ' + fmt(parseNum($('#f_amt').value) * (parseNum($('#f_qty').value) || 1)); }
});

/* ---------------- السجل ---------------- */
function vLog() {
  const ms = S.settings.monthStart; const keys = Core.monthKeys(S); const key = ui.logMonth || ui.month || curKey(); ui.logMonth = key;
  const list = S.tx.filter((t) => !t.del && Core.monthKey(t.ts, ms) === key).filter((t) => !ui.logWallet || t.wallet === ui.logWallet || t.to === ui.logWallet).filter((t) => !ui.logCat || t.cat === ui.logCat).filter((t) => !ui.logFilter || ((cById(t.cat) || {}).name || '').includes(ui.logFilter) || (t.note || '').includes(ui.logFilter) || (t.shop || '').includes(ui.logFilter) || (t.memo || '').includes(ui.logFilter)).sort((a, b) => b.ts - a.ts);
  const byDay = {}; list.forEach((t) => (byDay[Core.fmtDate(t.ts)] = byDay[Core.fmtDate(t.ts)] || []).push(t));
  const sm = 'height:var(--h);margin:0;padding:0 6px;font-size:13px;min-width:0';
  return `${card('l-filter', 'الفلاتر', `<div class="row" style="flex-wrap:nowrap;gap:4px"><select id="logSel" data-chg="logMonth" style="${sm};width:84px;flex:none">${[...new Set([key, ...keys])].sort().reverse().map((k) => `<option value="${k}" ${k === key ? 'selected' : ''}>${k}</option>`).join('')}</select><input id="logQ" placeholder="بحث" value="${esc(ui.logFilter)}" data-chg="logQ" style="${sm};flex:1.2"><select data-chg="logW" style="${sm};flex:1"><option value="">المحافظ</option>${wallets(true).map((w) => `<option value="${w.id}" ${ui.logWallet === w.id ? 'selected' : ''}>${esc(w.name)}</option>`).join('')}</select><select data-chg="logC" style="${sm};flex:1"><option value="">التصنيفات</option>${cats(true).map((c) => `<option value="${c.id}" ${ui.logCat === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>`)}
  ${card('l-sum', `${list.length} عملية`, `<div class="mut cen">مجموع المصروف في العرض الحالي: <b>${fmt(Core.round2(list.filter((t) => t.type === 'exp').reduce((s2, t) => s2 + t.amount, 0)))}</b></div>`)}
  ${Object.keys(byDay).map((d) => card('ld-' + d, d, byDay[d].map(itemHtml).join(''))).join('') || '<div class="card mut cen">لا توجد عمليات</div>'}`;
}
function itemHtml(t) {
  const c = cById(t.cat), w = wById(t.wallet), w2 = wById(t.to);
  let title, tag, amt, cls = '';
  if (t.type === 'transfer') { title = `${esc(w ? w.name : '؟')} ← ${esc(w2 ? w2.name : '؟')}`; tag = '<span class="tag tr">تحويل</span>'; amt = fmt(t.amount) + (t.fee ? ` <span class="mut">(+${fmt(t.fee)})</span>` : ''); }
  else if (t.type === 'adj') { title = 'تسوية رصيد'; tag = `<span class="tag tr">${esc(w ? w.name : '')}</span>`; amt = (t.amount > 0 ? '+' : '') + fmt(t.amount); cls = t.amount < 0 ? 'bad' : 'good'; }
  else if (t.type === 'income') { title = 'دخل'; tag = `<span class="tag">${esc(w ? w.name : '')}</span>`; amt = '+' + fmt(t.amount); cls = 'good'; }
  else { title = (c && c.logo ? `<img src="${c.logo}" style="width:22px;height:22px;border-radius:6px;vertical-align:middle;margin-inline-end:6px">` : '') + (c && c.color && !c.logo ? `<span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${c.color};margin-inline-end:6px"></span>` : '') + esc(c ? c.name : '؟'); tag = `<span class="tag ${c && c.kind === 'saving' ? 'sv' : ''}">${esc(t.legacy ? 'قديم' : w ? w.name : '')}</span>`; amt = fmt(t.amount); }
  return `<div class="item" data-act="editTx" data-id="${esc(t.id)}"><div class="sp"><div><b>${title}</b> ${tag}</div><div class="mut">${Core.fmtTime(t.ts)}${t.qty && t.qty !== 1 ? ' · ×' + t.qty : ''}${t.shop ? ' · ' + esc(t.shop) + (t.note && t.note !== t.shop ? ' <span style="opacity:.7">(' + esc(t.note) + ')</span>' : '') : t.note ? ' · ' + esc(t.note) : ''}${t.memo ? ' · <i>' + esc(t.memo) + '</i>' : ''}</div></div><div class="amt ${cls}">${amt}</div></div>`;
}

/* ---------------- المحافظ ---------------- */
function walletSeries() {
  // الرصيد في أي لحظة = الرصيد الحالي − أثر كل العمليات بعد تلك اللحظة (يشمل ما قبل التثبيت)
  const out = {}; const fin = Core.balances(S);
  wallets(true).forEach((w) => { const arr = []; S.tx.forEach((t) => { if (t.del) return; const e = Core.effect(t, w.id); if (e) arr.push([t.ts, e]); }); arr.sort((x, y) => x[0] - y[0]); const pre = []; let c = 0; arr.forEach(([ts, e]) => { c += e; pre.push([ts, c]); }); out[w.id] = { fin: fin[w.id] || 0, pre, total: c }; });
  return out;
}
function balAt(ser, ts) {
  const c = ser.pre; let lo = 0, hi = c.length - 1, idx = -1; while (lo <= hi) { const mid = (lo + hi) >> 1; if (c[mid][0] <= ts) { idx = mid; lo = mid + 1; } else hi = mid - 1; }
  const upTo = idx < 0 ? 0 : c[idx][1];
  return Core.round2(ser.fin - (ser.total - upTo));
}
function vWallets() {
  const bal = Core.balances(S); const ser = walletSeries(); const ms = S.settings.monthStart; const ws = wallets();
  const total = ws.reduce((s, w) => s + (bal[w.id] || 0), 0);
  const keys = Core.monthKeys(S).filter((k) => Core.monthRange(k, ms)[0] >= (S.anchorTs ? 0 : 0));
  const years = {}; keys.forEach((k) => (years[k.slice(0, 4)] = years[k.slice(0, 4)] || []).push(k));
  const wcol = (w) => w.color || '#1f5fa8'; const tint = (c, p) => `color-mix(in srgb, ${c} ${p}%, var(--card))`;
  const head = `<tr><th rowspan="2">الفترة</th>${ws.map((w) => `<th colspan="3" style="background:${wcol(w)};color:#fff">${esc(w.name)}</th>`).join('')}<th colspan="3">الكلي</th></tr><tr>${[...ws, 0].map((w) => `<th class="hs">بداية الشهر</th><th class="he">نهاية الشهر</th><th ${w ? `style="background:${tint(wcol(w), 38)}"` : ''}>الفرق</th>`).join('')}</tr>`;
  const tbl = Object.keys(years).sort().reverse().map((y, i) => `<details data-sc="w" data-yr="${y}" ${isOpen('w', y, i) ? 'open' : ''}><summary>${y}</summary><div class="tw"><table>${head}${years[y].map((k) => { const [a, b] = Core.monthRange(k, ms); let s0 = 0, s1 = 0; const cells = ws.map((w) => { const x = balAt(ser[w.id], a - 1), y2 = balAt(ser[w.id], b); s0 += x; s1 += y2; return `<td class="cs">${fmt(x)}</td><td class="ce">${fmt(y2)}</td><td class="${y2 - x < 0 ? 'bad' : 'good'}" style="background:${tint(wcol(w), 16)}">${fmt(y2 - x)}</td>`; }).join(''); return `<tr><td><b>${k}</b></td>${cells}<td class="cs">${fmt(s0)}</td><td class="ce">${fmt(s1)}</td><td class="${s1 - s0 < 0 ? 'bad' : 'good'}">${fmt(s1 - s0)}</td></tr>`; }).join('')}</table></div></details>`).join('');
  return card('w-bal', 'الأرصدة الحالية', `<div class="wal">${ws.map((w) => `<div class="wb">${walletIcon(w)}<b>${esc(w.name)}</b><span>${fmt(bal[w.id])}</span></div>`).join('')}</div><div class="row"><div class="sp mut">الكلي</div><div class="big">${fmt(total)}</div></div>
  <div class="mut">الأرصدة تتحدث تلقائياً مع كل عملية. السجلات القديمة (قبل 2020) بدون محفظة ولا تؤثر على الأرصدة.</div>`)
  + card('w-rec', 'المطابقة مع البنك', `<div class="row"><div class="sp"><div class="mut">${S.settings.recon ? 'آخر مطابقة: ' + Core.fmtDate(S.settings.recon.ts) : 'لم تتم مطابقة بعد'}</div></div><button class="b pri" data-act="recon">طابق الآن</button></div>`)
  + card('w-tbl', 'بداية ونهاية كل شهر', tbl);
}

/* ---------------- الإعدادات ---------------- */
function vSettings() {
  const d = S.settings.dropbox;
  const mkeys = [...new Set([...Core.monthKeys(S), curKey()])].sort().reverse(); const sm = ui.salMonth || curKey(); ui.salMonth = sm;
  const bgT = (S.settings.bg || {}).type || 'none';
  const vis = VIS.map(([g, items]) => `<div class="mut" style="margin:6px 0 2px"><b>${g}</b></div><div class="fl">${items.map(([id, n]) => `<label><input type="checkbox" ${hid(id) ? '' : 'checked'} data-chg="toggleVis" data-id="${id}">${n}</label>`).join('')}</div>`).join('');
  return `${card('s-month', 'الأشهر وبداية الاحتساب', `<div class="row nw"><div style="width:78px;flex:none"><label class="f">بداية الشهر</label><input id="s_ms" type="number" inputmode="numeric" min="1" max="28" value="${S.settings.monthStart}" data-chg="setMs" style="text-align:center;padding:0 4px"></div>
  <div class="sp" style="min-width:0"><label class="f">إخفاء الأشهر قبل تاريخ</label><input type="date" value="${S.settings.hideBefore ? Core.fmtDate(S.settings.hideBefore).replace(/\//g, '-') : ''}" data-chg="setHide"></div></div>`)}
  ${card('s-salary', 'الراتب الشهري', `<div class="row nw"><div style="flex:1.2;min-width:0"><label class="f">الشهر</label><select id="sal_m" data-chg="salMonth">${mkeys.map((k) => `<option value="${k}" ${k === sm ? 'selected' : ''}>${k}</option>`).join('')}</select></div><div style="flex:1;min-width:0"><label class="f">الراتب</label><input id="sal_v" inputmode="decimal" placeholder="غير محدد" value="${S.salaries[sm] || ''}" data-chg="salSave"></div><div style="width:64px;flex:none"><label class="f">يوم النزول</label><input id="sal_d" type="number" inputmode="numeric" min="1" max="28" value="${Core.starts[sm] || S.settings.monthStart}" data-chg="salSave" style="text-align:center;padding:0 4px"></div></div><div class="mut cen" id="sal_info">${Core.monthLabel(sm, S.settings.monthStart)}</div>`)}
  ${card('s-wallets', 'المحافظ', `${wallets(true).map((w, i) => `<div class="item">${walletIcon(w, 'mini')}<div class="sp" data-act="editWallet" data-id="${w.id}" style="cursor:pointer"><b>${esc(w.name)}</b>${w.hidden ? ' <span class="mut">(مخفية)</span>' : ''}</div><span class="drag"><button class="b sm" data-act="moveW" data-id="${w.id}" data-d="-1">▲</button><button class="b sm" data-act="moveW" data-id="${w.id}" data-d="1">▼</button></span></div>`).join('')}<button class="b" style="margin-top:6px" data-act="editWallet" data-id="">+ محفظة جديدة</button>`)}
  ${card('s-cats', 'التصنيفات', `<div class="mut">كل تصنيف: يُحسب على راتب الشهر أو على التوفير. الحذف = إخفاء (العمليات القديمة تبقى).</div>${cats(true).map((c) => `<div class="item">${walletIcon({ name: c.name, logo: c.logo, color: c.color || '#6b736e' }, 'mini')}<div class="sp ${c.hidden ? 'mut' : ''}" data-act="editCat" data-id="${c.id}" style="cursor:pointer"><b>${esc(c.name)}</b> <span class="tag ${c.kind === 'saving' ? 'sv' : ''}">${c.kind === 'saving' ? 'توفير' : 'راتب'}</span>${c.hidden ? ' (مخفي)' : ''}</div><span class="drag"><button class="b sm" data-act="moveC" data-id="${c.id}" data-d="-1">▲</button><button class="b sm" data-act="moveC" data-id="${c.id}" data-d="1">▼</button></span></div>`).join('')}<button class="b" style="margin-top:6px" data-act="editCat" data-id="">+ تصنيف جديد</button> <button class="b" style="margin-top:6px" data-act="mergeDups">دمج التصنيفات المكررة</button>`)}
  ${card('s-theme', 'الثيمات والخلفية', `<div class="mut cen" style="margin-bottom:6px">الفاتح/الغامق من زر المظهر في الشريط العلوي، وهذي ثيمات زجاجية تشتغل مع الاثنين.</div>
  <div class="gg"><button class="gt ${!S.settings.glass || S.settings.glass === 'none' ? 'on' : ''}" data-act="setGlass" data-g="none"><i style="background:linear-gradient(135deg,#1f5fa8,#e6eef8)"></i>عادي</button>${GLASS.map(([k, n, h]) => `<button class="gt ${S.settings.glass === k ? 'on' : ''}" data-act="setGlass" data-g="${k}"><i style="background:linear-gradient(135deg,hsl(${h} 80% 62%),hsl(${h + 40} 80% 45%))"></i>${n}</button>`).join('')}</div>
  <div class="mut" style="margin:6px 0 4px"><b>الخلفية</b></div><div class="bgs">${BGS.map(([k, n]) => `<button class="b sm ${bgT === k ? 'on' : ''}" data-act="setBg" data-t="${k}">${n}</button>`).join('')}<label class="b sm ${bgT === 'file' ? 'on' : ''}">صورة / GIF / فيديو<input type="file" accept="image/*,video/*" data-chg="bgFile"></label></div>
  <div class="row nw"><div class="sp mut">لون ثابت للخلفية</div><input type="color" id="bg_col" value="${(S.settings.bg || {}).color || '#0e1420'}" data-chg="setBgColor" style="width:64px;flex:none"></div>
  <div class="mut">الصورة أو الفيديو اللي ترفعه يُحفظ على هذا الجهاز فقط (ما يرفع لـ Dropbox).</div>`)}
  ${card('s-excel', 'Excel', `<div class="row"><label class="b pri sp" style="text-align:center">استيراد من Excel<input type="file" accept=".xlsx,.xls" data-chg="importXlsx"></label><button class="b sp" data-act="exportXlsx">تصدير إلى Excel</button></div><div class="mut" style="margin-top:6px">الاستيراد يكرر نفس عمليات الملف بدون تضاعف لو استوردت مرتين. العمليات اللي أضفتها من التطبيق لا تُمس.</div>`)}
  ${card('s-dropbox', 'Dropbox', `<div class="mut">الربط يخلي ملف Excel يتحدث في مجلد Dropbox بعد كل مزامنة، والعمليات بدون نت تنحفظ وتنرفع لما يرجع النت. الدمج تلقائي حسب الوقت وبدون فقدان بيانات.</div>
  <label class="f">App key (من dropbox.com/developers → Create app → Scoped access → Full Dropbox أو App folder)</label><input id="d_key" value="${esc(d.key)}" data-chg="dbKey" placeholder="App key">
  <label class="f">مجلد Dropbox</label><input id="d_folder" value="${esc(d.folder)}" data-chg="dbFolder">
  <div class="mut">Redirect URI المطلوب إضافته في إعدادات تطبيق Dropbox: <b dir="ltr">${esc(location.origin + location.pathname)}</b></div>
  <div class="row" style="margin-top:6px">${d.token ? `<button class="b pri" data-act="syncNow">مزامنة الآن</button><button class="b dng" data-act="dbLogout">فصل</button>` : `<button class="b pri" data-act="dbLogin">ربط Dropbox</button>`}</div>
  <div class="mut" id="syncInfo">${d.last ? 'آخر مزامنة: ' + new Date(d.last).toLocaleString('ar') : ''}</div>`)}
  ${card('s-backup', 'نسخة احتياطية', `<div class="row"><button class="b sp" data-act="backupJson">حفظ نسخة JSON</button><label class="b sp" style="text-align:center">استرجاع من JSON<input type="file" accept=".json" data-chg="restoreJson"></label></div>`)}
  <div class="card"><div class="ct" data-act="toggleCard" data-id="s-vis">إخفاء بعض البطاقات والشاشات</div><div class="cbody"><div class="mut">الصح = ظاهرة. الشاشات والبطاقات المخفية ما تنحذف بياناتها، تقدر ترجعها من هنا.</div>${vis}</div></div>
  <div class="mut" style="text-align:center;padding:6px">تطبيق الصرفيات — الإصدار ${APP_VERSION}</div>`;
}

/* ---------------- الإجراءات ---------------- */
const actions = {
  toggleCard: (d, el) => { const c = el.closest('.card'); if (!c) return; const on = c.classList.toggle('collapsed'); ui.coll[d.id] = on ? 1 : 0; if (!on) delete ui.coll[d.id]; try { localStorage.setItem('sarf_coll', JSON.stringify(ui.coll)); } catch (e) {} },
  openSettings: () => go(ui.tab === 'settings' ? 'home' : 'settings'),
  toggleVis: async (d, el) => { S.settings.hidden = S.settings.hidden || {}; if (el.checked) delete S.settings.hidden[d.id]; else S.settings.hidden[d.id] = 1; await touchSettings(); const y = window.scrollY; render(); window.scrollTo(0, y); },
  smsIn: () => actions.parseSms(),
  setGlass: async (d) => { S.settings.glass = d.g; if (d.g !== 'none' && (!S.settings.bg || S.settings.bg.type === 'none')) S.settings.bg = { type: 'a1' }; applyTheme(); await touchSettings(); const y = window.scrollY; render(); window.scrollTo(0, y); },
  setBg: async (d) => { S.settings.bg = Object.assign({}, S.settings.bg, { type: d.t, v: Date.now() }); applyTheme(); await touchSettings(); const y = window.scrollY; render(); window.scrollTo(0, y); },
  setBgColor: async (d, el) => { S.settings.bg = { type: 'color', color: el.value, v: Date.now() }; applyTheme(); await touchSettings(); const y = window.scrollY; render(); window.scrollTo(0, y); },
  bgFile: async (d, el) => { const f = el.files[0]; if (!f) return; const kind = f.type.startsWith('video') ? 'video' : f.type.startsWith('image') ? 'image' : null; if (!kind) return toast('اختر صورة أو GIF أو فيديو', true); if (f.size > 40 * 1024 * 1024) return toast('الملف كبير (أكثر من 40MB)، اختر أصغر', true); bgMem = { type: kind, blob: f }; try { await DB.set('bgfile', bgMem); } catch (e) { toast('ما قدرت أحفظ الخلفية على الجهاز، تشتغل حتى تقفل التطبيق', true); } S.settings.bg = { type: 'file', v: Date.now() }; applyTheme(); await touchSettings(); el.value = ''; const y = window.scrollY; render(); window.scrollTo(0, y); },
  parseSms: () => { const t = ((($('#sms_in') || {}).value) || '').trim(); if (!t) return toast('الصق نص الرسالة أولاً', true); handleSms(t); },
  useRecent: (d) => { const x = (ui.recentList || [])[+d.i]; if (!x) return; ui.addType = 'exp'; ui.wallet = x.wallet; ui.cat = x.cat; ui.pay = x.pay || (cById(x.cat) || {}).kind || 'salary'; ui.payManual = true; ui.prefill = { amt: String(x.unit != null && !isNaN(x.unit) ? x.unit : x.amount), qty: x.qty && x.qty !== 1 ? String(x.qty) : '', note: x.note || '', shop: x.shop || '', ts: 0 }; ui.sms = null; ui.smsHash = null; render(); window.scrollTo(0, 0); toast('تمت التعبئة — عدّل المبلغ إذا لزم ثم احفظ'); },
  noteChg: (d, el) => {
    const v = el.value.trim(); if (!v || ui.addType !== 'exp') return;
    const fs = $('#f_shop'); if (fs && !fs.value.trim()) { const sh = shopFor(v); if (sh) { fs.value = sh; toast('اسم المحل: ' + sh); } }
    if (ui.cat) return;
    const prev = S.tx.filter((x) => !x.del && x.type === 'exp' && x.note === v).sort((a, b) => b.ts - a.ts)[0]; if (!prev || !cById(prev.cat) || cById(prev.cat).hidden || cById(prev.cat).del) return;
    ui.cat = prev.cat; if (!ui.payManual) ui.pay = prev.pay || cById(prev.cat).kind; const g = $('#catGrid'), p = $('#paySeg'); if (g) g.innerHTML = catGridHtml(); if (p) p.innerHTML = paySegHtml(); toast('اقترحت التصنيف: ' + cById(prev.cat).name);
  },
  logW: (d, el) => { ui.logWallet = el.value; render(); },
  logC: (d, el) => { ui.logCat = el.value; render(); },
  recon: () => {
    const bal = Core.balances(S);
    modal(`<h2>مطابقة الأرصدة مع البنك</h2><div class="mut" style="margin-bottom:6px">اكتب الرصيد الظاهر الآن في تطبيق كل بنك (اترك الفارغ لتجاهله). يعرض لك الفرق فوراً.</div>${wallets().map((w) => `<div class="item" style="flex-wrap:wrap">${walletIcon(w, 'mini')}<div class="sp"><b>${esc(w.name)}</b><div class="mut">في التطبيق: ${fmt(bal[w.id])}</div></div><input id="rc_${w.id}" data-w="${w.id}" inputmode="decimal" placeholder="الرصيد الفعلي" style="width:130px;margin:0"><div id="rcd_${w.id}" class="mut" style="width:100%"></div></div>`).join('')}<div class="mut" style="margin:8px 0">«تسجيل التسوية» يضيف عملية «تسوية رصيد» تعدّل رصيد المحفظة فقط، ولا تُحسب مصروفاً ولا دخلاً. الأفضل تبحث عن العملية الناقصة أولاً.</div><div class="row"><button class="b pri sp" data-act="saveRecon">تسجيل التسوية</button><button class="b" onclick="closeModal()">إغلاق</button></div>`);
  },
  saveRecon: async () => {
    const bal = Core.balances(S); const now = Core.nowLocalTs(); let n = 0; const items = {}; let anyInput = false;
    for (const w of wallets()) {
      const el = $('#rc_' + w.id); if (!el || el.value.trim() === '') continue; anyInput = true;
      const actual = parseNum(el.value); const diff = Core.round2(actual - bal[w.id]); items[w.id] = { app: bal[w.id], actual };
      if (Math.abs(diff) >= 0.005) { await putTx({ id: Core.uid(), ts: now + n, type: 'adj', wallet: w.id, amount: diff, qty: 1, cat: null, note: 'تسوية رصيد' }); n++; }
    }
    if (!anyInput) return toast('اكتب رصيد محفظة واحدة على الأقل', true);
    S.settings.recon = { ts: now, items }; await touchSettings(); closeModal(); render();
    toast(n ? `تم تسجيل ${n} تسوية` : 'الأرصدة مطابقة ✓');
  },
  pickMonth: (d) => { const y = window.scrollY; ui.month = d.k; render(); window.scrollTo(0, y); },
  toggleOld: () => { ui.showOld = !ui.showOld; render(); },
  addType: (d) => { ui.addType = d.t; ui.cat = null; ui.pay = null; ui.payManual = false; render(); },
  pickWallet: (d) => { keepFields(); ui.wallet = d.id; render(); restoreFields(); },
  pickTo: (d) => { keepFields(); ui.toWallet = d.id; render(); restoreFields(); },
  pickCat: (d) => { keepFields(); ui.cat = d.id; if (!ui.payManual) ui.pay = (cById(d.id) || {}).kind || 'salary'; render(); restoreFields(); },
  pickPay: (d) => { keepFields(); ui.pay = d.p; ui.payManual = true; render(); restoreFields(); },
  logMonth: (d, el) => { ui.logMonth = el.value; render(); },
  logQ: (d, el) => { ui.logFilter = el.value.trim(); render(); const q = $('#logQ'); if (q) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); } },
  salMonth: (d, el) => { ui.salMonth = el.value; const k = el.value; $('#sal_v').value = S.salaries[k] || ''; $('#sal_d').value = Core.starts[k] || S.settings.monthStart; $('#sal_info').textContent = Core.monthLabel(k, S.settings.monthStart); },
  salSave: async () => {
    const k = $('#sal_m').value; const v = parseNum($('#sal_v').value); const day = Math.max(1, Math.min(28, parseInt($('#sal_d').value) || S.settings.monthStart));
    S.salaries[k] = v; (S.salUpd = S.salUpd || {})[k] = Date.now();
    if (day === S.settings.monthStart) delete S.settings.starts[k]; else S.settings.starts[k] = day;
    ui.month = null; ui.logMonth = null; await touchSettings(); $('#sal_info').textContent = Core.monthLabel(k, S.settings.monthStart); toast('تم الحفظ ✓');
  },
  saveNew: async () => {
    const t = ui.addType; const amt = parseNum($('#f_amt').value); if (!amt) return toast('اكتب المبلغ', true);
    if (!ui.wallet) return toast('اختر المحفظة', true);
    const ts = inputToTs($('#f_ts').value); const note = $('#f_note').value.trim(); const memo = ($('#f_memo') ? $('#f_memo').value : '').trim(); const shop = ($('#f_shop') ? $('#f_shop').value : '').trim();
    let rec;
    if (t === 'exp') { if (!ui.cat) return toast('اختر التصنيف', true); const q = parseNum($('#f_qty').value) || 1; rec = { id: Core.uid(), ts, type: 'exp', memo, shop, pay: ui.pay || (cById(ui.cat) || {}).kind || 'salary', wallet: ui.wallet, cat: ui.cat, unit: amt, qty: q, amount: Core.round2(amt * q), note }; }
    else if (t === 'transfer') { if (!ui.toWallet || ui.toWallet === ui.wallet) return toast('اختر محفظتين مختلفتين', true); rec = { id: Core.uid(), ts, type: 'transfer', memo, wallet: ui.wallet, to: ui.toWallet, amount: amt, fee: parseNum($('#f_fee').value), qty: 1, cat: null, note }; }
    else if (t === 'income' && /راتب/.test(note) && !S.settings.starts[Core.parts(ts).y + '-' + String(Core.parts(ts).m).padStart(2, '0')] && Core.parts(ts).d >= 20 && Core.parts(ts).d <= 28 && Core.parts(ts).d !== S.settings.monthStart) { const p = Core.parts(ts); S.settings.starts[`${p.y}-${String(p.m).padStart(2, '0')}`] = p.d; await touchSettings(); Core.starts = S.settings.starts; toast(`تم ضبط بداية الشهر على ${p.d} من نزول الراتب`); rec = { id: Core.uid(), ts, type: 'income', memo, wallet: ui.wallet, amount: amt, qty: 1, cat: null, note }; }
    else rec = { id: Core.uid(), ts, type: 'income', memo, wallet: ui.wallet, amount: amt, qty: 1, cat: null, note };
    if (ui.smsHash && (S.settings.smsSeen || []).includes(ui.smsHash) && !confirm('هذي الرسالة سبق تسجيلها. تبي تسجلها مرة ثانية؟')) return;
    await putTx(rec); ui.lastHash = ui.smsHash || null;
    if (rec.type === 'exp' && rec.shop && rec.note) { const old = S.tx.filter((x) => !x.del && x.type === 'exp' && x.note === rec.note && !x.shop && x.id !== rec.id); if (old.length) { const now = Date.now(); old.forEach((x) => { x.shop = rec.shop; x.upd = now; }); await DB.putMany(old); } }
    if (ui.smsHash) { S.settings.smsSeen = ((S.settings.smsSeen || []).concat(ui.smsHash)).slice(-300); await touchSettings(); }
    ui.prefill = null; ui.sms = null; ui.smsHash = null;
    const k = Core.monthKey(ts, S.settings.monthStart); const m = Core.monthSummary(S, k);
    const over = m.salary > 0 && m.salaryExp > m.salary;
    ui.cat = null; ui.pay = null; ui.payManual = false; ui.month = k; render();
    const hashUsed = ui.lastHash;
    toastUndo(over ? `⚠ تم الحفظ — تجاوزت راتب الشهر بمقدار ${fmt(m.salaryExp - m.salary)}` : 'تم الحفظ ✓', async () => { await putTx(Object.assign({}, rec, { del: true })); if (hashUsed) { S.settings.smsSeen = (S.settings.smsSeen || []).filter((h) => h !== hashUsed); await touchSettings(); } render(); toast('تم التراجع عن العملية'); }, over);
  },
  editTx: (d) => {
    const t = S.tx.find((x) => x.id === d.id); if (!t) return;
    const wOpts = (sel) => wallets(true).map((w) => `<option value="${w.id}" ${w.id === sel ? 'selected' : ''}>${esc(w.name)}</option>`).join('');
    modal(`<h2>تعديل عملية</h2>${t.legacy ? '' : `<label class="f">المحفظة</label><select id="e_w">${wOpts(t.wallet)}</select>`}
    ${t.type === 'transfer' ? `<label class="f">إلى</label><select id="e_to">${wOpts(t.to)}</select><label class="f">الرسوم</label><input id="e_fee" value="${t.fee || 0}" inputmode="decimal">` : ''}
    ${t.type === 'exp' ? `<label class="f">التصنيف</label><select id="e_c">${cats(true).map((c) => `<option value="${c.id}" ${c.id === t.cat ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select><label class="f">الخصم من</label><select id="e_p"><option value="salary" ${(t.pay || (cById(t.cat) || {}).kind) !== 'saving' ? 'selected' : ''}>الراتب</option><option value="saving" ${(t.pay || (cById(t.cat) || {}).kind) === 'saving' ? 'selected' : ''}>التوفير</option></select><label class="f">الكمية</label><input id="e_q" value="${t.qty || 1}" inputmode="decimal"><label class="f">السعر</label><input id="e_u" value="${t.unit != null && !isNaN(t.unit) ? t.unit : Core.round2(t.amount / (t.qty || 1))}" inputmode="decimal">` : `<label class="f">المبلغ</label><input id="e_a" value="${t.amount}" inputmode="decimal">`}
    ${t.type === 'exp' ? `<label class="f">اسم المحل</label><input id="e_s" value="${esc(t.shop || '')}">` : ''}<label class="f">${t.type === 'exp' ? 'الاسم المختصر' : 'الوصف'}</label><input id="e_n" value="${esc(t.note || '')}"><label class="f">ملاحظات</label><input id="e_m" value="${esc(t.memo || '')}"><label class="f">الوقت</label><input id="e_ts" type="datetime-local" value="${tsToInput(t.ts)}">
    <div class="row"><button class="b pri sp" data-act="saveEdit" data-id="${t.id}">حفظ</button><button class="b dng" data-act="delTx" data-id="${t.id}">حذف</button><button class="b" onclick="closeModal()">إلغاء</button></div>`);
  },
  saveEdit: async (d) => {
    const t = Object.assign({}, S.tx.find((x) => x.id === d.id)); const g = (i) => $('#' + i);
    if (g('e_w')) t.wallet = g('e_w').value; if (g('e_to')) { t.to = g('e_to').value; t.fee = parseNum(g('e_fee').value); }
    if (t.type === 'exp') { t.cat = g('e_c').value; t.pay = g('e_p').value; t.qty = parseNum(g('e_q').value) || 1; t.unit = parseNum(g('e_u').value); t.amount = Core.round2(t.unit * t.qty); } else t.amount = parseNum(g('e_a').value);
    if (g('e_s')) t.shop = g('e_s').value.trim(); t.note = g('e_n').value.trim(); t.memo = g('e_m').value.trim(); t.ts = inputToTs(g('e_ts').value);
    await putTx(t); closeModal(); render(); toast('تم التعديل ✓');
  },
  delTx: async (d) => { if (!confirm('حذف العملية؟')) return; const t = Object.assign({}, S.tx.find((x) => x.id === d.id), { del: true }); await putTx(t); closeModal(); render(); toast('تم الحذف'); },
  setMs: async (d, el) => { const v = Math.max(1, Math.min(28, parseInt(el.value) || 1)); S.settings.monthStart = v; ui.month = null; ui.logMonth = null; await touchSettings(); toast('تم الحفظ'); },
  cycleTheme: async () => { const o = ['auto', 'light', 'dark']; S.settings.theme = o[(o.indexOf(S.settings.theme) + 1) % 3]; applyTheme(); await touchSettings(); toast({ auto: 'المظهر: تلقائي', light: 'المظهر: فاتح', dark: 'المظهر: غامق' }[S.settings.theme]); },
  setHide: async (d, el) => { S.settings.hideBefore = el.value ? inputToTs(el.value + 'T00:00') : 0; await touchSettings(); },
  editWallet: (d) => {
    const w = d.id ? wById(d.id) : { id: '', name: '', opening: 0, hidden: false, logo: null };
    ui.tmpLogo = w.logo || null; ui.tmpColor = w.color || '#1f5fa8';
    modal(`<h2>${d.id ? 'تعديل محفظة' : 'محفظة جديدة'}</h2>
    <div class="row" style="flex-wrap:nowrap;align-items:flex-end;gap:6px">
      <div style="flex:none;text-align:center"><label class="f">الشعار</label><div style="position:relative;margin:4px 0 8px"><label style="cursor:pointer;display:block"><span id="w_prev">${walletIcon({ name: w.name || '؟', logo: ui.tmpLogo, color: w.color })}</span><input type="file" accept="image/*" data-chg="logoFile"></label><button class="b sm" id="w_x" data-act="clearLogo" aria-label="إزالة الصورة" style="position:absolute;top:-8px;inset-inline-start:-8px;padding:0 6px;line-height:20px;border-radius:50%;${ui.tmpLogo ? '' : 'display:none'}">✕</button></div></div>
      <div style="flex:2;min-width:0"><label class="f">الاسم</label><input id="w_n" value="${esc(w.name)}"></div>
      <div style="flex:1.5;min-width:0"><label class="f">الرصيد الحالي</label><input id="w_o" value="${d.id ? Core.balances(S)[w.id] : 0}" inputmode="decimal"></div>
      <div style="flex:none"><label class="f">اللون</label>${colBtn()}</div>
    </div><div id="pal" class="pal" hidden>${palHtml(false)}</div>
    <label class="f">نوع رسائل البنك (لقراءة الرسائل تلقائياً)</label><select id="w_s"><option value="">حسب الاسم</option>${Object.entries(Core.BANKS).map(([k, v]) => `<option value="${k}" ${w.sms === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
    <label class="f"><input type="checkbox" id="w_h" ${w.hidden ? 'checked' : ''}> إخفاء المحفظة</label>
    <div class="row"><button class="b pri sp" data-act="saveWallet" data-id="${d.id}">حفظ</button>${d.id ? `<button class="b dng" data-act="delWallet" data-id="${d.id}">حذف</button>` : ''}<button class="b" onclick="closeModal()">إلغاء</button></div>`);
  },
  logoFile: (d, el) => { const f = el.files[0]; if (!f) return; const img = new Image(); const url = URL.createObjectURL(f); img.onload = () => { const c = document.createElement('canvas'); c.width = c.height = 96; const x = c.getContext('2d'); const s = Math.min(img.width, img.height); x.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, 96, 96); ui.tmpLogo = c.toDataURL('image/png'); URL.revokeObjectURL(url); $('#w_prev').innerHTML = walletIcon({ name: '', logo: ui.tmpLogo }); const xb = $('#w_x'); if (xb) xb.style.display = ''; }; img.src = url; el.value = ''; },
  clearLogo: () => { ui.tmpLogo = null; $('#w_prev').innerHTML = walletIcon({ name: ($('#w_n') || $('#c_n')).value || '؟', logo: null }); const x = $('#w_x'); if (x) x.style.display = 'none'; },
  saveWallet: async (d) => {
    const name = $('#w_n').value.trim(); if (!name) return toast('اكتب اسم المحفظة', true);
    let w = d.id ? wById(d.id) : null; const wantBal = parseNum($('#w_o').value);
    if (!w) { w = { id: 'w' + Date.now().toString(36), name, color: '#1f5fa8', logo: null, hidden: false, order: S.wallets.length, opening: 0 }; S.wallets.push(w); }
    const cur = Core.balances(S)[w.id] || 0; w.opening = Core.round2((w.opening || 0) + (wantBal - cur));
    w.name = name; w.logo = ui.tmpLogo; w.color = ui.tmpColor || '#1f5fa8'; w.hidden = $('#w_h').checked; w.sms = $('#w_s').value || null; touchList(w);
    if (!S.anchorTs) S.anchorTs = 1; await touchSettings(); closeModal(); render();
  },
  delWallet: async (d) => { const w = wById(d.id); if (!w || !confirm(`حذف المحفظة «${w.name}»؟\nستختفي من القوائم وتبقى عملياتها السابقة محفوظة، وتقدر تعيدها من التعديل.`)) return; w.hidden = true; touchList(w); await touchSettings(); closeModal(); render(); toast('تم حذف (إخفاء) المحفظة'); },
  mergeDups: async () => { const n = await dedupeCategories(); render(); toast(n ? `تم دمج ${n} تصنيف مكرر` : 'ما فيه تصنيفات مكررة ✓'); },
  delCat: async (d) => { const c = cById(d.id); if (!c || !confirm(`حذف التصنيف «${c.name}»؟\nسيختفي من القوائم وتبقى عملياته السابقة محفوظة، وتقدر تعيده من التعديل.`)) return; c.hidden = true; touchList(c); await touchSettings(); closeModal(); render(); toast('تم حذف (إخفاء) التصنيف'); },
  moveW: async (d) => { const l = wallets(true); const i = l.findIndex((w) => w.id === d.id), j = i + +d.d; if (j < 0 || j >= l.length) return; [l[i].order, l[j].order] = [l[j].order, l[i].order]; touchList(l[i]); touchList(l[j]); await touchSettings(); render(); },
  editCat: (d) => {
    const c = d.id ? cById(d.id) : { name: '', kind: 'salary', hidden: false, logo: null };
    ui.tmpLogo = c.logo || null; ui.tmpColor = c.color || null;
    modal(`<h2>${d.id ? 'تعديل تصنيف' : 'تصنيف جديد'}</h2>
    <div class="row nw" style="gap:6px">
      <div style="flex:none;text-align:center"><label class="f">الصورة</label><div style="position:relative;margin:3px 0 6px"><label style="cursor:pointer;display:block"><span id="w_prev">${walletIcon({ name: c.name || '؟', logo: ui.tmpLogo, color: c.color || '#6b736e' })}</span><input type="file" accept="image/*" data-chg="logoFile"></label><button class="b sm" id="w_x" data-act="clearLogo" aria-label="إزالة الصورة" style="position:absolute;top:-8px;inset-inline-start:-8px;padding:0 6px;height:20px;border-radius:50%;${ui.tmpLogo ? '' : 'display:none'}">✕</button></div></div>
      <div style="flex:1.4;min-width:0"><label class="f">الاسم</label><input id="c_n" value="${esc(c.name)}"></div>
      <div style="flex:1;min-width:0"><label class="f">يحسب على</label><select id="c_k"><option value="salary" ${c.kind === 'salary' ? 'selected' : ''}>الراتب</option><option value="saving" ${c.kind === 'saving' ? 'selected' : ''}>التوفير</option></select></div>
      <div style="flex:none"><label class="f">اللون</label>${colBtn()}</div>
    </div><div id="pal" class="pal" hidden>${palHtml(true)}</div>
    <label class="f"><input type="checkbox" id="c_h" ${c.hidden ? 'checked' : ''}> إخفاء (حذف من القائمة مع بقاء العمليات)</label><div class="row" style="margin-top:6px"><button class="b pri sp" data-act="saveCat" data-id="${d.id}">حفظ</button>${d.id ? `<button class="b dng" data-act="delCat" data-id="${d.id}">حذف</button>` : ''}<button class="b" onclick="closeModal()">إلغاء</button></div>`);
  },
  palToggle: () => { const p = $('#pal'); if (p) p.hidden = !p.hidden; },
  palPick: (d) => { ui.tmpColor = d.c || null; const b = $('#colbtn'); if (b) b.innerHTML = `<span class="sw" style="background:${ui.tmpColor || ''}"></span>`; const p = $('#pal'); if (p) p.hidden = true; },
  palCustom: (d, el) => actions.palPick({ c: el.value }),
  saveCat: async (d) => {
    const name = $('#c_n').value.trim(); if (!name) return toast('اكتب الاسم', true);
    const other = S.categories.find((x) => !x.del && x.id !== d.id && catKey(x.name) === catKey(name));
    if (other) {
      if (!d.id) { if (other.hidden && confirm(`التصنيف «${other.name}» موجود ومخفي. تبي تعيد إظهاره؟`)) { other.hidden = false; touchList(other); await touchSettings(); closeModal(); render(); } else if (!other.hidden) toast(`التصنيف «${other.name}» موجود مسبقاً`, true); return; }
      if (!confirm(`يوجد تصنيف آخر باسم «${other.name}». تبي تدمج هذا التصنيف فيه؟ (تنتقل كل عملياته إليه ويُحذف هذا)`)) return;
      const me = cById(d.id); const n2 = await mergeCatInto(me, other); await touchSettings(); closeModal(); render(); toast(`تم الدمج (${n2} عملية)`); return;
    }
    let c = d.id ? cById(d.id) : null; if (!c) { c = { id: 'c' + Date.now().toString(36), order: S.categories.length }; S.categories.push(c); }
    c.name = name; c.kind = $('#c_k').value; c.hidden = $('#c_h').checked; c.logo = ui.tmpLogo; c.color = ui.tmpColor; touchList(c); await touchSettings(); closeModal(); render();
  },
  moveC: async (d) => { const l = cats(true); const i = l.findIndex((c) => c.id === d.id), j = i + +d.d; if (j < 0 || j >= l.length) return; [l[i].order, l[j].order] = [l[j].order, l[i].order]; touchList(l[i]); touchList(l[j]); await touchSettings(); render(); },
  importXlsx: async (d, el) => {
    const f = el.files[0]; if (!f) return;
    try {
      toast('جاري قراءة الملف…');
      const wb = XLSX.read(await f.arrayBuffer(), { type: 'array' });
      const sheets = {}; wb.SheetNames.forEach((n) => (sheets[n] = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: null })));
      const r = Core.importSheets(sheets);
      const cnt = r.tx.length;
      modal(`<h2>نتيجة قراءة الملف</h2><div class="mut" style="white-space:pre-line">${esc(r.log.join('\n'))}</div><p>سيتم إضافة/تحديث <b>${cnt}</b> عملية، وضبط أرصدة المحافظ حسب آخر شيت، والرواتب (${Object.keys(r.salaries).length} شهر). العمليات اللي أضفتها من التطبيق ما تتغير.</p><div class="row"><button class="b pri sp" data-act="doImport">تأكيد الاستيراد</button><button class="b" onclick="closeModal()">إلغاء</button></div>`);
      ui.pending = r;
    } catch (e2) { toast('تعذر قراءة الملف: ' + e2.message, true); }
    el.value = '';
  },
  doImport: async () => {
    const r = ui.pending; if (!r) return;
    // نحتفظ بالمحافظ/التصنيفات الحالية (تعديلات المستخدم)، ونضيف الناقص
    const keepW = new Set(S.wallets.map((w) => w.id)); const nameW = {}; S.wallets.forEach((w) => (nameW[w.name] = w.id));
    r.wallets.forEach((w) => { if (!keepW.has(w.id) && !nameW[w.name]) { w.upd = Date.now(); S.wallets.push(w); } else { const cur = S.wallets.find((x) => x.id === w.id); if (cur) { cur.opening = w.opening; touchList(cur); } } });
    const idMap = {}; const nameC = {}; S.categories.filter((c) => !c.del).forEach((c) => (nameC[catKey(c.name)] = c));
    r.categories.forEach((c) => { if (nameC[catKey(c.name)]) idMap[c.id] = nameC[catKey(c.name)].id; else { const n = Object.assign({}, c, { id: 'c' + Date.now().toString(36) + c.id, order: S.categories.length, upd: Date.now() }); S.categories.push(n); idMap[c.id] = n.id; nameC[catKey(n.name)] = n; } });
    const now = Date.now(); const fresh = r.tx.map((t) => Object.assign({}, t, { cat: t.cat ? idMap[t.cat] : null, upd: now }));
    const keepOther = S.tx.filter((t) => !String(t.id).startsWith('imp-'));
    S.tx = keepOther.concat(fresh); await DB.clearTx(); await DB.putMany(S.tx);
    Object.assign(S.salaries, r.salaries); S.salUpd = S.salUpd || {}; Object.keys(r.salaries).forEach((k) => { S.salUpd[k] = S.salUpd[k] || 1; }); S.anchorTs = r.anchorTs; await dedupeCategories();
    await touchSettings(); closeModal(); ui.pending = null; ui.month = null; render(); toast(`تم استيراد ${fresh.length} عملية ✓`);
  },
  exportXlsx: () => { const wb = Core.exportWorkbook(XLSX, S); XLSX.writeFile(wb, 'الصرفيات.xlsx'); },
  backupJson: () => { const blob = new Blob([JSON.stringify(S)], { type: 'application/json' }); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'sarfiyat-backup-' + Core.fmtDate(Core.nowLocalTs()).replace(/\//g, '-') + '.json'; a.click(); },
  restoreJson: async (d, el) => { const f = el.files[0]; if (!f) return; try { const o = JSON.parse(await f.text()); if (!confirm('سيتم دمج النسخة مع بياناتك الحالية (بدون حذف). متابعة؟')) return; await applyMerged(Core.mergeStates(S, o)); toast('تم الاسترجاع ✓'); render(); } catch (e) { toast('ملف غير صالح', true); } el.value = ''; },
  dbKey: async (d, el) => { S.settings.dropbox.key = el.value.trim(); await saveMeta(); },
  dbFolder: async (d, el) => { let v = el.value.trim(); if (!v.startsWith('/')) v = '/' + v; S.settings.dropbox.folder = v.replace(/\/$/, ''); await saveMeta(); },
  dbLogin: () => Dropbox.login(),
  dbLogout: async () => { Object.assign(S.settings.dropbox, { token: null, refresh: null, exp: 0 }); await saveMeta(); render(); },
  syncNow: () => syncNow(true),
};
const colBtn = () => `<button class="b" id="colbtn" data-act="palToggle" style="width:46px;padding:0;margin:3px 0 6px" aria-label="اللون"><span class="sw" style="background:${ui.tmpColor || ''}"></span></button>`;
const palHtml = (none) => `${PAL.map((c) => `<button style="background:${c}" data-act="palPick" data-c="${c}" aria-label="${c}"></button>`).join('')}<label class="b" style="padding:0 10px">مخصص<input type="color" data-chg="palCustom"></label>${none ? '<button class="b" data-act="palPick" data-c="">بدون لون</button>' : ''}`;
let kept = {};
function keepFields() { kept = {}; ['f_amt', 'f_qty', 'f_fee', 'f_note', 'f_shop', 'f_memo', 'f_ts'].forEach((i) => { const e = $('#' + i); if (e) kept[i] = e.value; }); }
function restoreFields() { Object.entries(kept).forEach(([i, v]) => { const e = $('#' + i); if (e) e.value = v; }); }

/* ---------------- Dropbox ---------------- */
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const Dropbox = {
  async login() {
    const d = S.settings.dropbox; if (!d.key) return toast('اكتب App key أولاً', true);
    const ver = b64u(crypto.getRandomValues(new Uint8Array(32)));
    const ch = b64u(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ver)));
    sessionStorage.setItem('dbx_ver', ver);
    const redirect = location.origin + location.pathname;
    location.href = `https://www.dropbox.com/oauth2/authorize?client_id=${encodeURIComponent(d.key)}&response_type=code&code_challenge=${ch}&code_challenge_method=S256&token_access_type=offline&redirect_uri=${encodeURIComponent(redirect)}`;
  },
  async finish(code) {
    const d = S.settings.dropbox; const ver = sessionStorage.getItem('dbx_ver');
    const body = new URLSearchParams({ code, grant_type: 'authorization_code', client_id: d.key, code_verifier: ver, redirect_uri: location.origin + location.pathname });
    const r = await fetch('https://api.dropboxapi.com/oauth2/token', { method: 'POST', body }); const j = await r.json();
    if (!j.access_token) throw new Error(j.error_description || 'فشل الربط');
    d.token = j.access_token; d.refresh = j.refresh_token; d.exp = Date.now() + (j.expires_in - 60) * 1000; await saveMeta();
  },
  async tok() {
    const d = S.settings.dropbox; if (!d.token) throw new Error('غير مربوط');
    if (Date.now() > d.exp && d.refresh) {
      const r = await fetch('https://api.dropboxapi.com/oauth2/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: d.refresh, client_id: d.key }) }); const j = await r.json();
      if (!j.access_token) throw new Error('انتهت صلاحية الربط، اربط من جديد'); d.token = j.access_token; d.exp = Date.now() + (j.expires_in - 60) * 1000; await saveMeta();
    }
    return d.token;
  },
  async download(path) {
    const r = await fetch('https://content.dropboxapi.com/2/files/download', { method: 'POST', headers: { Authorization: 'Bearer ' + (await this.tok()), 'Dropbox-API-Arg': JSON.stringify({ path }).replace(/[\u0080-￿]/g, (c) => '\\u' + ('0000' + c.charCodeAt(0).toString(16)).slice(-4)) } });
    if (r.status === 409) return null; if (!r.ok) throw new Error('Dropbox ' + r.status);
    const rev = JSON.parse(r.headers.get('dropbox-api-result') || '{}').rev; return { rev, data: await r.arrayBuffer() };
  },
  async upload(path, data, mode) {
    const arg = JSON.stringify({ path, mode: mode || 'overwrite', mute: true, autorename: false }).replace(/[\u0080-￿]/g, (c) => '\\u' + ('0000' + c.charCodeAt(0).toString(16)).slice(-4));
    const r = await fetch('https://content.dropboxapi.com/2/files/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + (await this.tok()), 'Dropbox-API-Arg': arg, 'Content-Type': 'application/octet-stream' }, body: data });
    if (!r.ok) throw new Error('رفع Dropbox فشل ' + r.status + ' ' + (await r.text()).slice(0, 120)); return r.json();
  },
};
let syncing = false, syncTimer = null;
function scheduleSync() { clearTimeout(syncTimer); if (S && S.settings.dropbox.token) syncTimer = setTimeout(() => syncNow(false), 4000); renderSync(); }
function renderSync() {
  const el = $('#syncState'); if (!el || !S) return; const d = S.settings.dropbox;
  if (!d.token) { el.textContent = ''; el.className = 'sync'; return; }
  if (!navigator.onLine) { el.textContent = d.dirty ? 'بدون نت — محفوظ محلياً' : 'بدون نت'; el.className = 'sync off'; } else if (d.err) { el.textContent = 'خطأ مزامنة'; el.className = 'sync err'; } else { el.textContent = d.dirty ? 'بانتظار المزامنة' : 'متزامن'; el.className = 'sync ok'; }
}
async function applyMerged(m) {
  S.tx = m.tx; S.wallets = m.wallets; S.categories = m.categories; S.salaries = m.salaries; S.salUpd = m.salUpd || {}; S.settingsUpd = m.settingsUpd;
  S.settings = Object.assign({}, m.settings, { dropbox: S.settings.dropbox }); if (m.anchorTs) S.anchorTs = m.anchorTs;
  await DB.clearTx(); await DB.putMany(S.tx); await saveMeta(); applyTheme(); await dedupeCategories();
}
async function syncNow(manual) {
  const d = S.settings.dropbox; if (!d.token || syncing) return; if (!navigator.onLine) { renderSync(); if (manual) toast('ما فيه اتصال، التغييرات محفوظة وتنرفع لاحقاً', true); return; }
  syncing = true; d.err = null;
  try {
    const base = d.folder || '/الصرفيات'; const jpath = base + '/sarfiyat-data.json'; const xpath = base + '/الصرفيات.xlsx';
    // 1) نزّل ملف البيانات، ادمج
    const remote = await Dropbox.download(jpath);
    if (remote) {
      const rs = JSON.parse(new TextDecoder().decode(remote.data));
      // نسخة احتياطية من النسخة البعيدة قبل أي كتابة
      const stamp = Core.fmtDate(Core.nowLocalTs()).replace(/\//g, '-');
      await Dropbox.upload(`${base}/backup/sarfiyat-data-${stamp}.json`, remote.data, 'overwrite');
      await applyMerged(Core.mergeStates(S, rs));
    }
    // 2) ارفع الدمج (شرط rev لمنع الكتابة فوق تغيير حصل أثناء المزامنة)
    const { tx, ...rest } = S; const payload = JSON.stringify(Object.assign({}, rest, { tx, settings: Object.assign({}, rest.settings, { dropbox: undefined }) }));
    await Dropbox.upload(jpath, new TextEncoder().encode(payload), remote ? { '.tag': 'update', update: remote.rev } : 'add');
    // 3) حدّث ملف Excel
    const wb = Core.exportWorkbook(XLSX, S); const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
    await Dropbox.upload(xpath, out, 'overwrite');
    d.dirty = false; d.last = Date.now(); await saveMeta(); if (manual) toast('تمت المزامنة ✓'); if (ui.tab !== 'add') render();
  } catch (e) { d.err = String(e.message || e); if (manual) toast('فشلت المزامنة: ' + d.err, true); if (/rev|conflict|update/i.test(d.err)) syncTimer = setTimeout(() => syncNow(false), 3000); }
  syncing = false; renderSync();
}
window.addEventListener('online', () => { if (S) syncNow(false); renderSync(); });
window.addEventListener('offline', renderSync);

/* ---------------- البدء ---------------- */
(async function boot() {
  await load(); applyTheme();
  const q = new URLSearchParams(location.search);
  if (q.get('code')) { try { await Dropbox.finish(q.get('code')); toast('تم ربط Dropbox ✓'); history.replaceState(null, '', location.pathname); ui.tab = 'settings'; setTimeout(() => syncNow(true), 500); } catch (e) { toast(e.message, true); } }
  { const nd = await dedupeCategories(); if (nd) setTimeout(() => toast(`تم دمج ${nd} تصنيف مكرر تلقائياً`), 800); }
  render();
  { const txt = q.get('sms') || [q.get('title'), q.get('text')].filter(Boolean).join('\n'); if (txt && !q.get('code')) { history.replaceState(null, '', location.pathname); handleSms(txt); } }
  if (DB.broken) toast('تنبيه: المتصفح لا يسمح بالتخزين في هذا الوضع، افتح التطبيق من رابط https حتى تنحفظ بياناتك', true);
  if (location.protocol.startsWith('http') && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (S.settings.dropbox.token && navigator.onLine) syncNow(false);
})();
