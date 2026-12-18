// 兜底告警：workflow 失败但它不是 run.js 主动报上来的（例如 checkout / setup-node / 依赖异常，run.js 根本没跑起来）
// run.js 自己 catch 里已经发过告警时，会写 sync_alerted.flag → 这里直接跳过，避免重复推送
const fs = require('fs');
const path = require('path');
const { sendDingTalk, bjTime } = require('./notify');

(async () => {
  if (fs.existsSync(path.join(__dirname, 'sync_alerted.flag'))) {
    console.log('run.js 已处理并发送过失败告警，跳过兜底');
    return;
  }
  const runUrl = (process.env.RUN_URL || '').trim() || 'https://github.com/LONGXIASASO/and2ble-mini2-watch/actions';
  const msg = '【森麦mini2拼车表】同步任务异常 ⚠️\n' +
    '时间：' + bjTime(Date.now()) + '\n' +
    '同步脚本未能正常执行完（环境/依赖/网络异常，或脚本启动就报错），本轮没有推送更新。\n' +
    '运行记录：' + runUrl;
  console.log('--- 钉钉兜底告警 ---\n' + msg + '\n----------------');
  await sendDingTalk(msg);
})().catch((e) => console.error('fail_alert:', e.message));
