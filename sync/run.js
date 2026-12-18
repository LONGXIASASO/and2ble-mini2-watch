// GitHub Actions 定时同步：金山文档拼车表 → 解析 → data.json 推到 and2ble-data 分支
// 源表只读：只调 mcp-center 的 get_file_info / download_file，不回写源表。
// 通知：有变化 → 钉钉推「变化清单」；失败 → 钉钉告警（首次立即告、持续失败降频）；此前停更后恢复 → 附带提示。
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { sendDingTalk, bjTime, slotFloor, prevSlotOf } = require('./notify');
const { diffData } = require('./diff');

const REPO = 'LONGXIASASO/and2ble-mini2-watch';
const BRANCH = 'and2ble-data';
const FILE_ID = 'e3hG5YDACrMoyJEY8pxvxx4V3CL1DfTzB';
const MCP = 'https://mcp-center.wps.cn/skill_hub/api/v1/tool';
const PAGE_URL = 'https://and2ble-mini2-query.app.workbuddy.host/?sharecode=BBBDZ35MQB';
const RUN_URL = (process.env.RUN_URL || ('https://github.com/' + REPO + '/actions')).trim();
const GRACE_MS = 12 * 60 * 1000;   // 每轮触发后给 12 分钟余量（正常 1 分钟内完成）
const FAIL_REALERT_EVERY = 6;      // 持续失败时每 6 次（约 3 小时）再提醒一次
const MAX_LINES = 30;             // 钉钉最多列出的变化条数

const KDOCS = (process.env.KDOCS_TOKEN || '').trim();
const GH = (process.env.GH_TOKEN || '').trim();
if (!KDOCS) { console.error('❌ 缺 KDOCS_TOKEN'); process.exit(1); }
if (!GH) { console.error('❌ 缺 GH_TOKEN'); process.exit(1); }

function beijing(ms) {
  const d = new Date((ms == null ? Date.now() : ms) + 8 * 3600e3);
  const p = (n) => String(n).padStart(2, '0');
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
}
function durTxt(ms) {
  const m = Math.max(1, Math.round(ms / 60000));
  if (m < 60) return m + ' 分钟';
  const h = Math.floor(m / 60), r = m % 60;
  return h + ' 小时' + (r ? ' ' + r + ' 分钟' : '');
}
function short(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').slice(0, 160); }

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

async function getRemoteText(name) {
  const r = await fetch(API + '/contents/' + name + '?ref=' + BRANCH + '&t=' + Date.now(), { headers: { ...GH_H, Accept: 'application/vnd.github.raw' } });
  if (r.status === 404) return '';
  if (!r.ok) throw new Error('读 ' + name + ' 失败 ' + r.status);
  return await r.text();
}

async function getRemoteState() {
  return (await getRemoteText('state.txt')).trim().replace(/\s+/g, ' ');
}

async function getRemoteJson(name) {
  const t = await getRemoteText(name);
  if (!t) return null;
  try { return JSON.parse(t); } catch (e) { return null; }
}

async function pushFiles(files, msg) {
  const entries = [];
  for (const f of files) {
    const blob = await ghJson(API + '/git/blobs', 'POST', { content: fs.readFileSync(f.path).toString('base64'), encoding: 'base64' });
    entries.push({ path: f.name, mode: '100644', type: 'blob', sha: blob.sha });
  }
  // ⚠️ 必须以分支当前树为基线（base_tree）只覆盖本次文件，否则只推 status.json 会把 data.json / state.txt 从分支上冲掉
  let baseTree = null;
  try {
    const ref0 = await fetch(API + '/git/refs/heads/' + BRANCH, { headers: GH_H });
    if (ref0.ok) {
      const rj = await ref0.json();
      if (rj && rj.object && rj.object.sha) {
        const cm = await ghJson(API + '/git/commits/' + rj.object.sha);
        if (cm && cm.tree && cm.tree.sha) baseTree = cm.tree.sha;
      }
    }
  } catch (e) { console.log('读分支基线树失败（按全量树推）：' + e.message); }
  const tree = await ghJson(API + '/git/trees', 'POST', baseTree ? { base_tree: baseTree, tree: entries } : { tree: entries });
  const commit = await ghJson(API + '/git/commits', 'POST', { message: msg, tree: tree.sha, parents: [] });
  let ref = await fetch(API + '/git/refs/heads/' + BRANCH, { method: 'PATCH', headers: GH_H, body: JSON.stringify({ sha: commit.sha, force: true }) }).then((r) => r.json());
  if (!ref.object) {
    ref = await ghJson(API + '/git/refs', 'POST', { ref: 'refs/heads/' + BRANCH, sha: commit.sha });
  }
  if (!ref.object) throw new Error('更新分支失败 ' + JSON.stringify(ref).slice(0, 160));
  return commit.sha;
}

function saveStatus(dir, status) {
  const p = path.join(dir, 'status.json');
  fs.writeFileSync(p, JSON.stringify(status, null, 1));
  return p;
}

(async () => {
  const dir = __dirname;
  const now = Date.now();
  const status = (await getRemoteJson('status.json')) || {};
  const prevAlive = Number(status.last_alive) || 0;
  const prevFail = Number(status.fail_streak) || 0;

  // 0) 上次成功离现在多久（判断期间是否停更过 / 刚恢复）
  const recoverNotes = [];
  if (prevFail > 0) {
    recoverNotes.push('✅ 已恢复正常（此前连续失败 ' + prevFail + ' 次' + (status.last_err ? '：' + short(status.last_err) : '') + '）');
  }
  // 本次运行对应最近一个计划时刻 curSlot，上一轮「本该成功」的时刻是 expectPrev
  // prevAlive 早于它（再留 12 分钟余量）→ 说明中间漏过至少一轮（停更过），恢复时带一句提示
  const curSlot = slotFloor(now);
  const expectPrev = prevSlotOf(curSlot);
  if (prevAlive && prevAlive < expectPrev - GRACE_MS) {
    recoverNotes.push('⚠️ 此前停更 ' + durTxt(now - prevAlive) + '（上次成功 ' + bjTime(prevAlive) + '），现已恢复');
  }

  // 1) 查源表 mtime + version
  const info = await mcp('get_file_info', { file_id: FILE_ID });
  const mtime = info.mtime, version = info.version;
  if (mtime == null || version == null) throw new Error('源表信息缺 mtime/version');
  const cur = mtime + ' ' + version;
  const old = await getRemoteState();
  console.log('源表:', info.name || '', 'mtime', mtime, 'v' + version, '| 线上记录:', old || '(无)');

  if (!process.env.FORCE && old === cur) {
    console.log('✅ 源表未变化（mtime ' + mtime + ' / v' + version + '），跳过');
    status.last_alive = now; status.last_alive_txt = beijing(now);
    status.mtime = mtime; status.version = version;
    status.fail_streak = 0; status.last_err = '';
    const sp = saveStatus(dir, status);
    await pushFiles([{ name: 'status.json', path: sp }], 'and2ble status alive ' + beijing(now));
    if (recoverNotes.length) {
      await sendDingTalk('【森麦mini2拼车表】' + bjTime(now) + '\n' + recoverNotes.join('\n') + '\n（本轮源表无改动）\n查看：' + PAGE_URL);
    }
    return;
  }
  console.log('检测到更新，开始同步 →', cur);

  // 变更前先取上一版数据（用于对比变化）
  const prevData = await getRemoteJson('data.json');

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

  // 4) 写更新时间（北京时间）+ 对比变化 → 推 GitHub
  const dataPath = path.join(dir, 'data.json');
  const D = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
  D.gen = beijing(now);
  const lines = (prevData && Array.isArray(prevData.cars)) ? diffData(prevData, D) : [];
  fs.writeFileSync(dataPath, JSON.stringify(D));

  status.last_alive = now; status.last_alive_txt = beijing(now);
  status.last_ok = now; status.last_ok_txt = beijing(now);
  status.mtime = mtime; status.version = version;
  status.fail_streak = 0; status.last_err = '';
  const sp = saveStatus(dir, status);
  const statePath = path.join(dir, 'state.txt');
  fs.writeFileSync(statePath, cur + '\n');

  const sha = await pushFiles([
    { name: 'data.json', path: dataPath },
    { name: 'state.txt', path: statePath },
    { name: 'status.json', path: sp },
  ], 'and2ble data ' + D.gen + ' (+08)');
  console.log('✅ 同步完成 v' + version + ' gen ' + D.gen + ' cars ' + D.cars.length + ' neck ' + D.neck.length + ' commit ' + sha.slice(0, 8), '| 变化', lines.length, '项');

  // 5) 钉钉推送变化（无明细变化且无恢复提示时一律不发，避免「源表动了但内容没变」也刷屏）
  if (!lines.length && !recoverNotes.length) {
    console.log('ℹ️ 本次无明细变化，跳过钉钉推送');
  } else {
    const shown = lines.slice(0, MAX_LINES);
    let content = '【森麦mini2拼车表有更新】' + bjTime(now) + '｜源表 v' + version + '\n';
    if (recoverNotes.length) content += recoverNotes.join('\n') + '\n';
    content += '本次变化 ' + lines.length + ' 项：\n' + shown.join('\n');
    if (lines.length > shown.length) content += '\n…另有 ' + (lines.length - shown.length) + ' 项未列出';
    content += '\n\n查看：' + PAGE_URL;
    console.log('--- 钉钉内容 ---\n' + content + '\n----------------');
    await sendDingTalk(content);
  }
})().catch(async (e) => {
  const dir = __dirname;
  console.error('❌', e.message);
  try {
    // 失败：记状态 + 钉钉告警（首次立即告，持续失败降频，原因变化也告）
    const status = (await getRemoteJson('status.json')) || {};
    const now = Date.now();
    status.fail_streak = (Number(status.fail_streak) || 0) + 1;
    status.last_err = short(e.message).slice(0, 300);
    status.last_fail = now; status.last_fail_txt = beijing(now);

    const needAlert = status.fail_streak === 1
      || status.fail_streak % FAIL_REALERT_EVERY === 0
      || status.last_alert_err !== status.last_err;
    if (needAlert) {
      const hint = /401|403|token|鉴权|unauthor|MCP HTTP/i.test(status.last_err)
        ? '💡 疑似 KDOCS_TOKEN 过期/失效，需要更新仓库 Secret。\n' : '';
      const msg = '【森麦mini2拼车表】同步失败 ⚠️\n' +
        '时间：' + bjTime(now) + '（连续第 ' + status.fail_streak + ' 次）\n' +
        '原因：' + status.last_err + '\n' +
        '上次成功：' + (status.last_ok_txt || '（无记录）') + '\n' +
        hint +
        '运行记录：' + RUN_URL;
      console.log('--- 钉钉告警 ---\n' + msg + '\n----------------');
      const r = await sendDingTalk(msg);
      if (r && r.ok) { status.last_fail_alert = now; status.last_alert_err = status.last_err; }
    }
    fs.writeFileSync(path.join(dir, 'sync_alerted.flag'), '1');
    const sp = saveStatus(dir, status);
    await pushFiles([{ name: 'status.json', path: sp }], 'and2ble status fail ' + beijing(now));
  } catch (e2) {
    console.error('告警/状态写入失败：' + e2.message);
  }
  process.exit(1);
});
