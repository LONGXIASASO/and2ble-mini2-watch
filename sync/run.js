// GitHub Actions 定时同步：金山文档拼车表 → 解析 → data.json 推到 and2ble-data 分支
// 源表只读：只调 mcp-center 的 get_file_info / download_file，不回写源表。
const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const REPO = 'LONGXIASASO/and2ble-mini2-watch';
const BRANCH = 'and2ble-data';
const FILE_ID = 'e3hG5YDACrMoyJEY8pxvxx4V3CL1DfTzB';
const MCP = 'https://mcp-center.wps.cn/skill_hub/api/v1/tool';

const KDOCS = (process.env.KDOCS_TOKEN || '').trim();
const GH = (process.env.GH_TOKEN || '').trim();
if (!KDOCS) { console.error('❌ 缺 KDOCS_TOKEN'); process.exit(1); }
if (!GH) { console.error('❌ 缺 GH_TOKEN'); process.exit(1); }

function beijing() {
  const d = new Date(Date.now() + 8 * 3600e3);
  return d.toISOString().slice(0, 16).replace('T', ' ');
}

function parseMcp(text) {
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const s = line.slice(5).trim();
    if (!s) continue;
    try { const j = JSON.parse(s); if (j && j.code === 0 && j.data) return j.data; } catch (e) {}
  }
  throw new Error('MCP 返回无有效数据: ' + String(text).slice(0, 200).replace(/\n/g, ' '));
}

async function mcp(tool, args) {
  const r = await fetch(MCP, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + KDOCS,
      'X-CLI-Version': '2.6.3',
      'X-Request-Source': 'kdocs',
    },
    body: JSON.stringify({ tool, args }),
  });
  const t = await r.text();
  if (!r.ok) throw new Error('MCP HTTP ' + r.status + ' ' + t.slice(0, 160));
  return parseMcp(t);
}

const GH_H = {
  'Authorization': 'Bearer ' + GH,
  'Accept': 'application/vnd.github+json',
  'User-Agent': 'and2ble-sync',
  'Content-Type': 'application/json',
};
const API = 'https://api.github.com/repos/' + REPO;

async function ghJson(url, method, body) {
  const r = await fetch(url, { method: method || 'GET', headers: GH_H, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  let j = null;
  try { j = JSON.parse(t); } catch (e) {}
  if (!r.ok) throw new Error('GitHub ' + (method || 'GET') + ' ' + url.replace(API, '') + ' → ' + r.status + ' ' + t.slice(0, 160));
  return j;
}

async function getRemoteState() {
  const r = await fetch(API + '/contents/state.txt?ref=' + BRANCH, { headers: { ...GH_H, Accept: 'application/vnd.github.raw' } });
  if (r.status === 404) return '';
  if (!r.ok) throw new Error('读 state.txt 失败 ' + r.status);
  return (await r.text()).trim().replace(/\s+/g, ' ');
}

async function pushFiles(files, msg) {
  const entries = [];
  for (const f of files) {
    const blob = await ghJson(API + '/git/blobs', 'POST', { content: fs.readFileSync(f.path).toString('base64'), encoding: 'base64' });
    entries.push({ path: f.name, mode: '100644', type: 'blob', sha: blob.sha });
  }
  const tree = await ghJson(API + '/git/trees', 'POST', { tree: entries });
  const commit = await ghJson(API + '/git/commits', 'POST', { message: msg, tree: tree.sha, parents: [] });
  let ref = await fetch(API + '/git/refs/heads/' + BRANCH, { method: 'PATCH', headers: GH_H, body: JSON.stringify({ sha: commit.sha, force: true }) }).then((r) => r.json());
  if (!ref.object) {
    ref = await ghJson(API + '/git/refs', 'POST', { ref: 'refs/heads/' + BRANCH, sha: commit.sha });
  }
  if (!ref.object) throw new Error('更新分支失败 ' + JSON.stringify(ref).slice(0, 160));
  return commit.sha;
}

(async () => {
  const dir = __dirname;
  // 1) 查源表 mtime + version
  const info = await mcp('get_file_info', { file_id: FILE_ID });
  const mtime = info.mtime, version = info.version;
  if (mtime == null || version == null) throw new Error('源表信息缺 mtime/version');
  const cur = mtime + ' ' + version;
  const old = await getRemoteState();
  console.log('源表:', info.name || '', 'mtime', mtime, 'v' + version, '| 线上记录:', old || '(无)');
  if (!process.env.FORCE && old === cur) { console.log('✅ 源表未变化（mtime ' + mtime + ' / v' + version + '），跳过'); return; }
  console.log('检测到更新，开始同步 →', cur);

  // 2) 取下载链接 → 下载
  const dl = await mcp('download_file', { file_id: FILE_ID });
  const url = dl.url;
  if (!url) throw new Error('没拿到下载链接');
  const raw = path.join(dir, 'sheet_raw.xlsx');
  console.log('下载中（' + (info.size ? (info.size / 1024 / 1024).toFixed(0) + 'MB' : '?') + '）…');
  const t0 = Date.now();
  cp.execFileSync('curl', ['-sS', '-L', '--retry', '3', '--retry-delay', '2', '-m', '900', '-o', raw, url], { stdio: 'inherit' });
  const sz = fs.statSync(raw).size;
  if (sz < 100 * 1024 * 1024) throw new Error('下载文件过小 ' + sz);
  console.log('已下载', (sz / 1024 / 1024).toFixed(0) + 'MB，用时', ((Date.now() - t0) / 1000).toFixed(1) + 's');

  // 3) 解析 → 构数
  cp.execFileSync(process.execPath, [path.join(dir, 'parse_xlsx.js'), raw], { cwd: dir, stdio: 'inherit' });
  cp.execFileSync(process.execPath, [path.join(dir, 'build_data2.js')], { cwd: dir, stdio: 'inherit' });

  // 4) 写更新时间（北京时间）→ 推 GitHub
  const dataPath = path.join(dir, 'data.json');
  const D = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
  D.gen = beijing();
  fs.writeFileSync(dataPath, JSON.stringify(D));
  fs.writeFileSync(path.join(dir, 'state.txt'), cur + '\n');
  const sha = await pushFiles([
    { name: 'data.json', path: dataPath },
    { name: 'state.txt', path: path.join(dir, 'state.txt') },
  ], 'and2ble data ' + D.gen + ' (+08)');
  console.log('✅ 同步完成 v' + version + ' gen ' + D.gen + ' cars ' + D.cars.length + ' neck ' + D.neck.length + ' commit ' + sha.slice(0, 8));
})().catch((e) => { console.error('❌', e.message); process.exit(1); });
