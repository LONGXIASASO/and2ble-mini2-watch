// 对比两次 data.json，输出「人话版」变化列表（给钉钉推送用）
const POS = ['', '🐼', '🐦', '🐱', '🐶', '🐰'];

function pad2(n) { return String(n).padStart(2, '0'); }

// Excel 日期序列号 → YYYY-MM-DD
function serialToDate(s) {
  if (s == null || s === '') return '';
  const d = new Date(Date.UTC(1899, 11, 30) + Number(s) * 864e5);
  if (isNaN(d.getTime())) return String(s);
  return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
}

// 页面上实际显示的状态（已到货全部标黄=已补邮；已发货；其余=未到货）
function dispStatus(car) {
  const st = String(car.st == null ? '' : car.st).trim();
  if (st === '已到货') {
    const sl = car.sl || [];
    if (sl.length && sl.every((s) => s.am)) return '已补邮';
    return '已到货';
  }
  if (st === '已发货') return '已发货';
  return '未到货';
}

function carLabel(car) {
  return String(car.e || '') + (car.n != null ? ' ' + car.n + '车' : '');
}
function roleTag(r) { return r === 1 ? '' : r === 2 ? ' 专辑位' : r === 3 ? ' 仅专辑' : ''; }
function who(s) { return s.n || s.w || '（空）'; }
function val(x) { return x == null ? '-' : String(x); }

// 稳定索引：基础键 + 同键第几次出现
function keyed(list, makeKey) {
  const m = new Map();
  const cnt = {};
  (list || []).forEach((it) => {
    const k0 = makeKey(it);
    cnt[k0] = (cnt[k0] || 0) + 1;
    m.set(k0 + '#' + cnt[k0], it);
  });
  return m;
}

function diffData(oldD, newD) {
  const status = [], carsAdd = [], amLines = [], neckLines = [], metaLines = [], slotLines = [];
  oldD = oldD || {}; newD = newD || {};

  const oc = keyed(oldD.cars, (c) => c.sh + '|' + c.e + '|' + c.n);
  const nc = keyed(newD.cars, (c) => c.sh + '|' + c.e + '|' + c.n);

  // ---- 订单状态 ----
  for (const [k, c] of nc) {
    const o = oc.get(k);
    if (!o) continue;
    const a = dispStatus(o), b = dispStatus(c);
    if (a !== b) status.push('🔄 ' + carLabel(c) + '：' + a + ' → ' + b);
  }

  // ---- 新增 / 删除车次 ----
  for (const [k, c] of nc) {
    if (oc.has(k)) continue;
    const sl = c.sl || [];
    carsAdd.push('🆕 新增车次：' + carLabel(c) + '（' + dispStatus(c) + '｜' + sl.length + '格' + (c.a ? '｜带专' : '') + '）');
  }
  for (const [k, c] of oc) {
    if (nc.has(k)) continue;
    carsAdd.push('🗑️ 删除车次：' + carLabel(c) + '（原' + dispStatus(c) + '）');
  }

  // ---- 接龙（仅专辑） ----
  const on = keyed(oldD.neck, (x) => x.b + '|' + x.name + '|' + x.ver);
  const nn = keyed(newD.neck, (x) => x.b + '|' + x.name + '|' + x.ver);
  for (const [k, x] of nn) {
    const o = on.get(k);
    if (!o) neckLines.push('🧾 接龙新增：' + x.b + '｜' + x.name + ' ' + x.cnt + '本×' + x.unit + 'r');
    else if (o.st !== x.st) neckLines.push('🧾 接龙状态：' + x.b + '｜' + x.name + '：' + o.st + ' → ' + x.st);
    else if (o.cnt !== x.cnt || o.unit !== x.unit) neckLines.push('🧾 接龙改动：' + x.b + '｜' + x.name + '：' + o.cnt + '本×' + o.unit + 'r → ' + x.cnt + '本×' + x.unit + 'r');
  }
  for (const [k, x] of on) {
    if (nn.has(k)) continue;
    neckLines.push('🧾 接龙移除：' + x.b + '｜' + x.name + ' ' + x.cnt + '本×' + x.unit + 'r');
  }

  // ---- 车次内部：截止日 / 价格 / 版本 / 人员 / 补邮 ----
  for (const [k, c] of nc) {
    const o = oc.get(k);
    if (!o) continue;
    const lb = carLabel(c);

    if (o.dl !== c.dl) metaLines.push('📅 截止日：' + lb + '：' + (serialToDate(o.dl) || '（无）') + ' → ' + (serialToDate(c.dl) || '（无）'));
    if (o.t !== c.t) metaLines.push('💰 总价：' + lb + '：' + val(o.t) + ' → ' + val(c.t));
    if (o.pp !== c.pp) metaLines.push('💰 每位置价：' + lb + '：' + val(o.pp) + ' → ' + val(c.pp));
    if ((o.v || '') !== (c.v || '')) metaLines.push('💿 版本：' + lb + '：' + (o.v || '（空）') + ' → ' + (c.v || '（空）'));
    if ((o.a ? 1 : 0) !== (c.a ? 1 : 0)) metaLines.push('🎁 是否带专：' + lb + '：' + (o.a ? '带专' : '不带专') + ' → ' + (c.a ? '带专' : '不带专'));

    const osm = keyed(o.sl, (s) => s.r + ':' + s.p);
    const nsm = keyed(c.sl, (s) => s.r + ':' + s.p);
    const stChanged = dispStatus(o) !== dispStatus(c); // 整车轮到「已补邮」时上面已有状态行，不再逐格刷屏
    for (const [sk, s] of nsm) {
      const so = osm.get(sk);
      const slot = POS[s.p] || '';
      const tag = slot + roleTag(s.r);
      if (!so) { slotLines.push('➕ ' + lb + ' ' + tag + '：' + who(s)); continue; }
      if (who(so) !== who(s)) slotLines.push('🔁 ' + lb + ' ' + tag + '：' + who(so) + ' → ' + who(s));
      if (!so.am && s.am && !stChanged) amLines.push('📦 已补邮：' + who(s) + '（' + lb + ' ' + tag + '）');
    }
    for (const [sk, s] of osm) {
      if (nsm.has(sk)) continue;
      slotLines.push('➖ ' + lb + ' ' + (POS[s.p] || '') + roleTag(s.r) + '：' + who(s) + '（移除）');
    }
  }

  return [].concat(status, carsAdd, amLines, neckLines, metaLines, slotLines);
}

module.exports = { diffData, serialToDate, dispStatus, carLabel };
