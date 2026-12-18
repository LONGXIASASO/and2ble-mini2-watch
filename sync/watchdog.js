// 停更看门狗：独立 workflow 定时跑，检查「最后一次成功检查/同步」是否太久没动 → 钉钉告警
// 触发：GitHub schedule（每小时 :13）+ 可选的 cron-job.org 第二条定时器手动 dispatch
const fs = require('fs');
const path = require('path');
const { sendDingTalk, bjTime, inActiveWindow, slotFloor, prevSlotOf } = require('./notify');

const REPO = 'LONGXIASASO/and2ble-mini2-watch';
const BRANCH = 'and2ble-data';
const PAGE_URL = 'https://and2ble-mini2-query.app.workbuddy.host/?sharecode=BBBDZ35MQB';
const GRACE_MS = 12 * 60 * 1000;        // 计划触发后 12 分钟内算正常（正常 1 分钟完成）
const ALERT_GAP_MS = 3 * 3600 * 1000;   // 同一次停更最多每 3 小时提醒一次
const GH = (process.env.GH_TOKEN || '').trim();
if (!GH) { console.error('❌ 缺 GH_TOKEN'); process.exit(1); }

const H = { Authorization: 'Bearer ' + GH, Accept: 'application/vnd.github+json', 'User-Agent': 'and2ble-watchdog', 'Content-Type': 'application/json' };
const API = 'https://api.github.com/repos/' + REPO;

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

async function getStatus() {
  const r = await fetch(API + '/contents/status.json?ref=' + BRANCH + '&t=' + Date.now(), { headers: { ...H, Accept: 'application/vnd.github.raw' } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('读 status.json 失败 ' + r.status);
  try { return JSON.parse(await r.text()); } catch (e) { return null; }
}

async function pushStatus(status) {
  const p = path.join(__dirname, 'status.json');
  fs.writeFileSync(p, JSON.stringify(status, null, 1));
  const ghJson = async (url, method, body) => {
    const r = await fetch(url, { method: method || 'GET', headers: H, body: body ? JSON.stringify(body) : undefined });
    const t = await r.text();
    if (!r.ok) throw new Error(method + ' ' + url.replace(API, '') + ' → ' + r.status + ' ' + t.slice(0, 120));
    return JSON.parse(t);
  };
  const blob = await ghJson(API + '/git/blobs', 'POST', { content: fs.readFileSync(p).toString('base64'), encoding: 'base64' });
  // ⚠️ 以分支当前树为基线，只覆盖 status.json（不能用只有 status.json 的全量树，否则会把 data.json / state.txt 冲掉）
  let baseTree = null;
  try {
    const ref0 = await fetch(API + '/git/refs/heads/' + BRANCH, { headers: H });
    if (ref0.ok) {
      const rj = await ref0.json();
      if (rj && rj.object && rj.object.sha) {
        const cm = await ghJson(API + '/git/commits/' + rj.object.sha);
        if (cm && cm.tree && cm.tree.sha) baseTree = cm.tree.sha;
      }
    }
  } catch (e) { console.log('读分支基线树失败：' + e.message); }
  const tree = await ghJson(API + '/git/trees', 'POST', baseTree ? { base_tree: baseTree, tree: [{ path: 'status.json', mode: '100644', type: 'blob', sha: blob.sha }] } : { tree: [{ path: 'status.json', mode: '100644', type: 'blob', sha: blob.sha }] });
  const commit = await ghJson(API + '/git/commits', 'POST', { message: 'and2ble status watchdog ' + beijing(), tree: tree.sha, parents: [] });
  let ref = await fetch(API + '/git/refs/heads/' + BRANCH, { method: 'PATCH', headers: H, body: JSON.stringify({ sha: commit.sha, force: true }) }).then((r) => r.json());
  if (!ref.object) ref = await ghJson(API + '/git/refs', 'POST', { ref: 'refs/heads/' + BRANCH, sha: commit.sha });
  if (!ref.object) throw new Error('更新分支失败 ' + JSON.stringify(ref).slice(0, 140));
}

(async () => {
  const now = Date.now();
  if (!inActiveWindow(now)) { console.log('不在更新时段（每日 08:00–次日 01:00）内，跳过'); return; }
  const st = await getStatus();
  if (!st) { console.log('status.json 不存在（可能还没跑过新同步），跳过'); return; }
  const alive = Number(st.last_alive) || 0;
  if (!alive) { console.log('status.json 里没有 last_alive，跳过'); return; }
  const age = now - alive;
  // 本该已经成功的最新计划时刻：最近 slot 已过 12 分钟余量就用它，否则看上一个 slot
  const curSlot = slotFloor(now);
  const expected = (now - curSlot > GRACE_MS) ? curSlot : prevSlotOf(curSlot);
  if (alive >= expected - 2 * 60 * 1000) {
    console.log('✅ 同步正常：上次成功 ' + (st.last_alive_txt || beijing(alive)) + '（' + durTxt(age) + '前）');
    return;
  }
  if (now - (Number(st.last_stale_alert) || 0) < ALERT_GAP_MS) { console.log('⚠️ 停更中，但 3 小时内已提醒过，本轮不重复发'); return; }

  const msg = '【森麦mini2拼车表】同步已停更 ⚠️\n' +
    '距上次成功已 ' + durTxt(age) + '（上次成功：' + (st.last_alive_txt || beijing(alive)) + '）\n' +
    '正常应每 30 分钟更新一次（每日 08:00–次日 01:00，:27 / :57 触发）。\n' +
    '可能原因：cron-job.org 定时器停了 / GitHub Actions 异常' +
    (st.last_err ? ' / 最近一次失败：' + String(st.last_err).slice(0, 120) : '') + '\n' +
    '可先手动去 GitHub 点一次 Run workflow：\nhttps://github.com/' + REPO + '/actions/workflows/and2ble-sync.yml\n' +
    '页面：' + PAGE_URL;
  console.log('--- 钉钉停更告警 ---\n' + msg + '\n----------------');
  const r = await sendDingTalk(msg);
  if (r && r.ok) {
    st.last_stale_alert = now;
    await pushStatus(st);
    console.log('已记录本次告警时间');
  }
})().catch((e) => { console.error('❌ watchdog:', e.message); process.exit(1); });
