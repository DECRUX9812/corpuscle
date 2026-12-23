import fs from 'node:fs';
const targets = await (await fetch('http://127.0.0.1:9222/json')).json();
const page = targets.find(t => t.type === 'page' && t.url.includes('8123'));
if (!page) { console.error('no page'); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
};
await new Promise(r => ws.onopen = r);
function send(method, params = {}) {
  return new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
}
const cmd = process.argv[2] || 'eval';
if (cmd === 'eval' || cmd === 'evalg') {
  const expr = process.argv[3];
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, userGesture: cmd === 'evalg' });
  console.log(JSON.stringify(r.result?.result?.value ?? r.result, null, 2));
} else if (cmd === 'shot') {
  const path = process.argv[3] || '/tmp/shot.png';
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path, Buffer.from(r.result.data, 'base64'));
  console.log('wrote', path);
} else if (cmd === 'viewport') {
  const w = Number(process.argv[3] || 800), h = Number(process.argv[4] || 450);
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  console.log('viewport', w, h);
} else if (cmd === 'navigate') {
  const url = process.argv[3];
  await send('Page.navigate', { url });
  await new Promise(r => setTimeout(r, 1500));
  console.log('navigated');
}
ws.close();
