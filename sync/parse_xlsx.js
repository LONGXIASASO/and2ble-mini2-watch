// 纯从本地 xlsx 副本解析（文字 + 底色 + 合并），不连网、不改原表
const fs = require('fs');
const cp = require('child_process');
const XLSX = process.argv[2] || 'sheet_raw.xlsx';

function readPart(p) {
  return cp.execFileSync('unzip', ['-p', XLSX, p], { maxBuffer: 1 << 28 }).toString('utf8');
}
function colNum(s) { let n = 0; for (const ch of s) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; }
function rowNum(s) { return parseInt(s, 10) - 1; }
function unesc(s) {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(+d))
    .replace(/&amp;/g, '&');
}

// ---- workbook / rels ----
const wb = readPart('xl/workbook.xml');
const relsXml = readPart('xl/_rels/workbook.xml.rels');
const relMap = {};
relsXml.replace(/<Relationship\b[^>]*>/g, (tag) => {
  const id = (tag.match(/Id="([^"]+)"/) || [])[1];
  const tgt = (tag.match(/Target="([^"]+)"/) || [])[1];
  if (id && tgt) relMap[id] = tgt.replace(/^\/?xl\//, '');
  return '';
});
const sheets = [];
wb.replace(/<sheet\b[^>]*\/>/g, (tag) => {
  const name = unesc((tag.match(/name="([^"]*)"/) || [])[1] || '');
  const rid = (tag.match(/r:id="([^"]+)"/) || [])[1];
  const st = (tag.match(/state="([^"]+)"/) || [])[1] || 'visible';
  if (rid) sheets.push({ name, rid, target: relMap[rid], state: st });
  return '';
});

// ---- shared strings ----
const sstPath = 'xl/sharedStrings.xml';
let sst = [];
try {
  const ss = readPart(sstPath);
  const re = /<si\b[^>]*>([\s\S]*?)<\/si>/g; let m;
  while ((m = re.exec(ss))) {
    // 拼接 si 内所有 <t> 文本（含富文本 run）
    let txt = '';
    const tre = /<t\b[^>]*>([\s\S]*?)<\/t>/g; let t;
    while ((t = tre.exec(m[1]))) txt += unesc(t[1]);
    sst.push(txt);
  }
} catch (e) { /* no sst */ }

// ---- styles ----
const stXml = readPart('xl/styles.xml');
const fillsBlock = (stXml.match(/<fills\b[^>]*>([\s\S]*?)<\/fills>/) || [, ''])[1];
const fills = (fillsBlock.match(/<fill\b[^>]*>[\s\S]*?<\/fill>|<fill\b[^>]*\/>/g) || []).map((x) => {
  const pt = (x.match(/patternType="([^"]*)"/) || [])[1] || 'none';
  const fgTag = (x.match(/<fgColor\b[^>]*\/>/) || [])[0] || '';
  const attr = (t) => {
    const o = {};
    t.replace(/(\w+)="([^"]*)"/g, (m, k, v) => { o[k] = v; });
    return o;
  };
  return { pt, fg: fgTag ? attr(fgTag) : null, raw: x };
});
const xfsBlock = (stXml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/) || [, ''])[1];
const xfs = (xfsBlock.match(/<xf\b[\s\S]*?(?:\/>|<\/xf>)/g) || []).map((x) => {
  const f = (x.match(/fillId="(\d+)"/) || [])[1];
  return f ? +f : 0;
});
function fillColor(s) {
  if (s === undefined) return null;
  const fid = xfs[s];
  if (fid === undefined) return null;
  const f = fills[fid];
  if (!f || f.pt !== 'solid' || !f.fg) return null;
  if (f.fg.rgb) return f.fg.rgb.toUpperCase();
  if (f.fg.theme !== undefined) return 'theme' + f.fg.theme + (f.fg.tint ? '@' + f.fg.tint : '');
  if (f.fg.indexed !== undefined) return 'idx' + f.fg.indexed;
  return null;
}

// ---- sheets ----
const out = { meta: { sheets: sheets.map((s) => s.name + (s.state === 'hidden' ? '(hidden)' : '')) }, data: {} };
for (const sh of sheets) {
  if (sh.state === 'hidden') continue;
  if (!['指定', '拼车', '专辑', '接龙'].includes(sh.name) && !/专辑|接龙/.test(sh.name)) continue;
  const xml = readPart('xl/' + sh.target);
  const cells = {};
  const cre = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  let m; let n = 0;
  while ((m = cre.exec(xml))) {
    const at = m[1], inner = m[2] || '';
    const rm = at.match(/r="([A-Z]+)(\d+)"/); if (!rm) continue;
    const r = (+rm[2]) - 1, c = colNum(rm[1]);
    const sM = at.match(/\bs="(\d+)"/); const s = sM ? +sM[1] : 0;
    const tM = at.match(/\bt="([^"]+)"/); const t = tM ? tM[1] : 'n';
    let txt = '';
    if (t === 's') {
      const v = inner.match(/<v>(\d+)<\/v>/); txt = v ? (sst[+v[1]] || '') : '';
    } else if (t === 'inlineStr') {
      const tre = /<t\b[^>]*>([\s\S]*?)<\/t>/g; let tt;
      while ((tt = tre.exec(inner))) txt += unesc(tt[1]);
    } else if (t === 'str') {
      const v = inner.match(/<v>([\s\S]*?)<\/v>/); txt = v ? unesc(v[1]) : '';
    } else if (t === 'b') {
      const v = inner.match(/<v>(.*?)<\/v>/); txt = v ? (v[1] === '1' ? 'TRUE' : 'FALSE') : '';
    } else { // numeric / date
      const v = inner.match(/<v>([\s\S]*?)<\/v>/); txt = v ? v[1] : '';
    }
    if (txt === '' && !fillColor(s)) continue;
    cells[r + ',' + c] = { t: txt, f: fillColor(s) };
    n++;
  }
  const merges = [];
  const mb = (xml.match(/<mergeCells\b[^>]*>([\s\S]*?)<\/mergeCells>/) || [, ''])[1];
  mb.replace(/<mergeCell\b[^>]*ref="([A-Z]+\d+):([A-Z]+\d+)"[^>]*\/>/g, (mm, a, b) => {
    const A = a.match(/([A-Z]+)(\d+)/), B = b.match(/([A-Z]+)(\d+)/);
    merges.push({ r1: (+A[2]) - 1, c1: colNum(A[1]), r2: (+B[2]) - 1, c2: colNum(B[1]) });
    return '';
  });
  let maxR = 0, maxC = 0;
  for (const k in cells) { const [r, c] = k.split(',').map(Number); maxR = Math.max(maxR, r); maxC = Math.max(maxC, c); }
  out.data[sh.name] = { cells, merges, maxR, maxC };
  console.log(sh.name, 'cells', n, 'merges', merges.length, 'max', maxR + 'x' + maxC);
}
fs.writeFileSync('grid_xlsx.json', JSON.stringify(out));
console.log('wrote grid_xlsx.json', (fs.statSync('grid_xlsx.json').size / 1024).toFixed(0) + 'KB');
