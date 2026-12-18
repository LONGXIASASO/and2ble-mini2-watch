// grid_xlsx.json -> data.json（查询用数据集；只读，不改原表）
// 12-17 定版规则：
//  - 拼车 total 括号价、系数 🐼🐱🐶🐰1.05 / 🐦0.8；位置价 = ceil2(total/5*coef)，行价 = 各位相加
//  - 指定：A 列新格式「数星星1.0 1车 / 80.7r/位置」= 每位置固定价，按格计；上卡下专两行/合并格同拼车
//  - 只买专辑（role2）→ 价格 '-'
//  - 专辑转掉（上排卡位 role1 与下排专辑位 role2 不同人）→ 卡位、专辑位价格都 '-'
//  - 状态：已到货+标黄=已补邮；已到货=已到货；已发货=已发货；其余=未到货
//  - 接龙：批次映射拼车 event（数星星4.0 1-8车 -> 数星星4.0演奏家），只留 已付
const fs = require('fs');
const G = JSON.parse(fs.readFileSync('grid_xlsx.json', 'utf8')).data;
const AMBER = 'FFFFC000';
const POS = [null, '🐼', '🐦', '🐱', '🐶', '🐰'];
const COEF = [0, 1.05, 0.8, 1.05, 1.05, 1.05];
const ceil2 = (x) => Math.ceil(x * 100 - 1e-9) / 100;
// 截止日期 → Excel 日期序列号（1900 日期系统；1899-12-30 为 0）
function toSerial(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return null;
  const m = s.match(/^(\d{4})[.\-\/](\d{1,2})[.\-\/](\d{1,2})$/);
  if (m) return Math.round((Date.UTC(+m[1], +m[2] - 1, +m[3]) - Date.UTC(1899, 11, 30)) / 864e5);
  const n = parseFloat(s);
  if (isFinite(n) && n > 30000 && n < 80000) return Math.round(n);
  return null;
}

function vspan(s) {
  const m = {};
  for (const g of s.merges) if (g.c1 === g.c2 && g.r2 > g.r1) for (let r = g.r1; r <= g.r2; r++) m[g.c1 + ':' + r] = g;
  return m;
}
function mmap(s) {
  const m = {};
  for (const g of s.merges) {
    if (g.r2 === g.r1 && g.c2 === g.c1) continue;
    for (let r = g.r1; r <= g.r2; r++) for (let c = g.c1; c <= g.c2; c++) m[r + ',' + c] = [g.r1, g.c1];
  }
  return m;
}
function parseCell(raw) {
  if (!raw) return null;
  const lines = raw.split(/\r?\n/).map((x) => x.replace(/\uFE0E|\uFE0F/g, '').trim()).filter((x) => x !== '');
  if (!lines.length) return null;
  if (lines[0] === '/' || lines[0] === '^') return null;
  let pos = null;
  const m = lines[0].match(/^([1-5])\u20E3/);
  if (m) { pos = +m[1]; lines.shift(); }
  if (!lines.length) return null;
  const name = lines[0].replace(/^[*^\s]+|[*\s]+$/g, '').trim() || lines[0].trim();
  const wx = lines.length > 1 ? lines[1].trim() : '';
  if (!name && !wx) return null;
  return { pos, name, wx };
}

function parseSheet(name, opt) {
  const S = G[name];
  const vs = vspan(S);
  const mm = mmap(S);
  const rawT = (r, c) => ((S.cells[r + ',' + c] || {}).t || '');
  const mt = (r, c) => { const a = mm[r + ',' + c]; return a ? rawT(a[0], a[1]) : rawT(r, c); };
  const mf = (r, c) => { const a = mm[r + ',' + c]; return a ? ((S.cells[a[0] + ',' + a[1]] || {}).f || null) : ((S.cells[r + ',' + c] || {}).f || null); };
  const cars = [];
  let r = 1;
  while (r <= S.maxR) {
    const sp = vs['0:' + r];
    const r1 = r, r2 = (sp && sp.r2 > r) ? sp.r2 : r;
    const rawName = mt(r1, 0).trim();
    r = r2 + 1;
    if (!rawName) continue;
    const lines = rawName.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    let total = null, isAlbum = false, perPos = null;
    const pm = rawName.match(/[（(]\s*([0-9]+(?:\.[0-9]+)?)\s*([^）)]*)[）)]/);
    if (pm) { total = parseFloat(pm[1]); if (/上卡下专|带专/.test(pm[2] || '')) isAlbum = true; }
    if (/上卡下专|带专/.test(rawName)) isAlbum = true;
    const ppx = rawName.match(/([0-9]+(?:\.[0-9]+)?)\s*r\s*\/\s*位置/i);
    if (ppx) perPos = parseFloat(ppx[1]);
    const tl = lines.filter((x) => !/^[（(]?\s*(上卡下专|带专)\s*[）)]?$/.test(x) && !/^[0-9.]+\s*r\s*\/\s*位置$/i.test(x));
    let title = (tl[0] || lines[0]);
    if (total == null && perPos == null) title = title.replace(/[（(][^）)]*[）)]/g, '').trim();
    const cm = title.match(/(\d+)\s*车/);
    const carNo = cm ? +cm[1] : null;
    let event;
    if (opt.key === 'zd' && tl.length > 1) event = tl.join(' ').replace(/\s*\d+\s*车.*$/, '').trim();
    else event = title.replace(/\s*\d+\s*车.*$/, '').trim();
    if (!event) event = title.trim();
    const stRaw = mt(r1, opt.statusCol).trim();
    const ver = mt(r1, opt.verCol).trim();
    const dl = opt.deadlineCol == null ? null : toSerial(mt(r1, opt.deadlineCol));
    if (opt.key === 'zd') isAlbum = !!ver || isAlbum;
    const slots = [];
    for (let c = 1; c <= opt.cols; c++) {
      const m = vs[c + ':' + r1];
      const full = m && m.r2 === r2 && r2 > r1;
      if (full) {
        const p = parseCell(rawT(r1, c));
        if (p) slots.push({ p: p.pos || c, n: p.name, w: p.wx, r: 3, am: mf(r1, c) === AMBER ? 1 : 0 });
        continue;
      }
      const top = parseCell(rawT(r1, c));
      if (top) {
        const role = (isAlbum && r2 === r1) ? 3 : 1;
        slots.push({ p: top.pos || c, n: top.name, w: top.wx, r: role, am: mf(r1, c) === AMBER ? 1 : 0 });
      }
      if (r2 > r1) {
        const bot = parseCell(rawT(r2, c));
        if (bot) slots.push({ p: bot.pos || (top && top.pos) || c, n: bot.name, w: bot.wx, r: 2, am: mf(r2, c) === AMBER ? 1 : 0 });
      }
    }
    for (const s of slots) if (!(s.p >= 1 && s.p <= 5)) s.p = 1;
    const base = opt.key === 'zd' ? perPos : total;
    for (const s of slots) {
      let pk = 0;
      if (base != null && s.r === 3) pk = 1;
      if (!isAlbum && s.r === 1 && base != null) pk = 1;
      s.pk = pk;
      s.jp = pk ? (opt.key === 'zd' ? perPos : ceil2(total / 5 * COEF[s.p])) : null;
    }
    cars.push({ sh: opt.key, e: event, n: carNo, t: total, pp: perPos, a: isAlbum ? 1 : 0, v: ver, st: stRaw, dl, sl: slots });
  }
  return cars;
}

const cars = [...parseSheet('拼车', { key: 'pc', cols: 5, statusCol: 6, verCol: 8, deadlineCol: 11 }),
  ...parseSheet('指定', { key: 'zd', cols: 15, statusCol: 16, verCol: 20, deadlineCol: 23 })];

// ---- 接龙 ----
const NL = G['专辑（接龙）'];
const nlb = [];
{
  const T = (r, c) => ((NL.cells[r + ',' + c] || {}).t || '').trim();
  for (let r = 2; r <= NL.maxR; r++) {
    const b = T(r, 0), name = T(r, 1);
    if (!b || !name) continue;
    if (T(r, 7) !== '已付') { console.log('  跳过非已付:', b, name, T(r, 7)); continue; }
    nlb.push({ b, name, wx: T(r, 2), cnt: parseFloat(T(r, 3)) || 0, unit: parseFloat(T(r, 4)) || 0, ver: T(r, 6) || 'pb' });
  }
}
// 批次 -> 拼车 event + 状态
function resolveBatch(b) {
  const m = b.match(/^(.*?)\s*(\d+)\s*-\s*(\d+)\s*车/);
  if (!m) return { e: b, st: '未到货', why: '批次格式不识别' };
  const base = m[1].trim(), a = +m[2], z = +m[3];
  const pcs = cars.filter((c) => c.sh === 'pc');
  const evs = [...new Set(pcs.map((c) => c.e))].filter((e) => e === base || e.startsWith(base));
  for (const e of evs) {
    const inRange = pcs.filter((c) => c.e === e && c.n >= a && c.n <= z);
    if (inRange.length) {
      const sts = [...new Set(inRange.map((c) => c.st))];
      let st = '未到货';
      if (sts.length === 1) { const s = sts[0]; st = s === '已到货' ? '已到货' : s === '已发货' ? '已发货' : '未到货'; }
      else console.log('  ⚠ 批次混状态', b, e, JSON.stringify(sts));
      return { e, st, why: 'cars:' + inRange.length, others: evs.filter((x) => x !== e) };
    }
  }
  return { e: base, st: '未到货', why: '未匹配到拼车车次 evs=' + evs.join('/') };
}
for (const x of nlb) {
  const r = resolveBatch(x.b);
  x.e = r.e; x.st = r.st;
  if (r.others && r.others.length) console.log('  ⚠ 批次前缀多候选', x.b, '→ 用', r.e, '其它', r.others.join('/'));
  if (r.why.startsWith('未匹配') || r.why.startsWith('批次格式')) console.log('  ⚠', x.b, r.why);
}

const events = [...new Set([...cars.filter((c) => c.sh === 'zd').map((c) => c.e), ...cars.filter((c) => c.sh === 'pc').map((c) => c.e)])]; // 指定在前，拼车在后
const batches = [...new Set(nlb.map((x) => x.b))];
const out = { gen: '', cars, neck: nlb, ev: events, bd: batches };
fs.writeFileSync('data.json', JSON.stringify(out));
console.log('cars pc/zd:', cars.filter((c) => c.sh === 'pc').length, cars.filter((c) => c.sh === 'zd').length,
  '| slots pc/zd:', cars.filter((c) => c.sh === 'pc').reduce((a, c) => a + c.sl.length, 0), cars.filter((c) => c.sh === 'zd').reduce((a, c) => a + c.sl.length, 0));
console.log('neck', nlb.length, 'batches', batches.length, 'events', events.length);
console.log('size', (fs.statSync('data.json').size / 1024).toFixed(0) + 'KB');
console.log('截止日:', '已到货带截止', cars.filter((c) => c.st === '已到货' && c.dl != null).length,
  '已到货无截止', cars.filter((c) => c.st === '已到货' && c.dl == null).length,
  '非已到货带截止', cars.filter((c) => c.st !== '已到货' && c.dl != null).length);
console.log('批次映射:', [...new Set(nlb.map((x) => x.b + ' → ' + x.e + ' → ' + x.st))].join(' | '));
console.log('指定:', cars.filter((c) => c.sh === 'zd').map((c) => c.e + ' ' + (c.n == null ? '-' : c.n + '车') + '[' + c.pp + 'r ' + c.v + ' ' + c.st + ']').join('\n       '));
