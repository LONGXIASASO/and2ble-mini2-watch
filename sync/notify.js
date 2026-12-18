// 钉钉机器人文本推送（支持加签）
// 环境变量：DINGTALK_WEBHOOK / DINGTALK_SECRET
// 未配置 webhook 时只在日志里打印内容，不抛错（不影响同步主流程）
const crypto = require('crypto');

const WEBHOOK = (process.env.DINGTALK_WEBHOOK || '').trim();
const SECRET = (process.env.DINGTALK_SECRET || '').trim();

function pad2(n) { return String(n).padStart(2, '0'); }

// 北京时间格式化：withDate=true → "12-18 10:28"；false → "10:28"
function bjTime(ms, withDate) {
  const d = new Date((ms == null ? Date.now() : ms) + 8 * 3600e3);
  const hm = pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes());
  return withDate === false ? hm : pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate()) + ' ' + hm;
}

// 北京时间小时（0-23）
function bjHour(ms) {
  return new Date((ms == null ? Date.now() : ms) + 8 * 3600e3).getUTCHours();
}

// 更新时段：每日 08:00 ~ 次日 01:00（北京）
function inActiveWindow(ms) {
  const h = bjHour(ms);
  return h >= 8 || h === 0;
}

// 计划触发的分钟表（北京）：每日 0 点、8~23 点 的 :27 / :57
const SLOT_MIN = [];
for (const h of [0].concat([8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23])) {
  for (const m of [27, 57]) SLOT_MIN.push(h * 60 + m);
}
SLOT_MIN.sort((a, b) => a - b);

// ≤ ms 的最近计划时刻（时间戳）
function slotFloor(ms) {
  const bj = new Date(ms + 8 * 3600e3);
  const mod = bj.getUTCHours() * 60 + bj.getUTCMinutes();
  const base = ms - ((mod * 60 + bj.getUTCSeconds()) * 1000 + bj.getUTCMilliseconds());
  let t = null;
  for (const x of SLOT_MIN) if (x <= mod) t = x;
  if (t != null) return base + t * 60000;
  return base - 1440 * 60000 + SLOT_MIN[SLOT_MIN.length - 1] * 60000;
}

// 给定某个计划时刻，返回它的上一个计划时刻
function prevSlotOf(slotMs) {
  const bj = new Date(slotMs + 8 * 3600e3);
  const mod = bj.getUTCHours() * 60 + bj.getUTCMinutes();
  const idx = SLOT_MIN.indexOf(mod);
  if (idx > 0) return slotMs - (SLOT_MIN[idx] - SLOT_MIN[idx - 1]) * 60000;
  return slotMs - (SLOT_MIN[0] + 1440 - SLOT_MIN[SLOT_MIN.length - 1]) * 60000;
}

function signedUrl() {
  if (!SECRET) return WEBHOOK;
  const ts = Date.now();
  const sign = crypto.createHmac('sha256', SECRET).update(ts + '\n' + SECRET).digest('base64');
  return WEBHOOK + (WEBHOOK.includes('?') ? '&' : '?') + 'timestamp=' + ts + '&sign=' + encodeURIComponent(sign);
}

async function sendDingTalk(text) {
  const content = String(text == null ? '' : text);
  if (!WEBHOOK) {
    console.log('⚠️ 未配置 DINGTALK_WEBHOOK，跳过推送，内容如下：\n' + content);
    return { skipped: true };
  }
  const body = JSON.stringify({ msgtype: 'text', text: { content } });
  let lastErr = '';
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(signedUrl(), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.errcode === 0) {
        console.log('✅ 钉钉已推送（' + content.length + ' 字）');
        return { ok: true };
      }
      lastErr = 'HTTP ' + r.status + ' ' + (j.errmsg || JSON.stringify(j).slice(0, 140));
      // token 错 / 加签错：重试也没用
      if (j.errcode === 300001 || j.errcode === 310000) break;
    } catch (e) {
      lastErr = e.message;
    }
    await new Promise((res) => setTimeout(res, 800 * (i + 1)));
  }
  console.error('⚠️ 钉钉推送失败：' + lastErr);
  return { ok: false, err: lastErr };
}

module.exports = { sendDingTalk, bjTime, bjHour, inActiveWindow, slotFloor, prevSlotOf };
