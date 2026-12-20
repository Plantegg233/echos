// Batch6 audio CDP harness: opens a NEW background window in the ego-lite browser
// (via Target.createTarget newWindow:true) so existing user tabs are untouched.
import fs from 'node:fs';

const BROWSER_JSON = 'C:\\Users\\Plantegg\\AppData\\Local\\ego-lite-linux\\browser.json';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDP {
  constructor(ws, targetId) {
    this.ws = ws;
    this.targetId = targetId;
    this.id = 0;
    this.pending = new Map();
    this.console = [];
    this.exceptions = [];
    ws.onmessage = (ev) => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
      if (msg.id) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message + (msg.error.data ? ' :: ' + msg.error.data : '')));
        else p.resolve(msg.result);
        return;
      }
      if (msg.method === 'Runtime.consoleAPICalled' && (msg.params.type === 'error' || msg.params.type === 'warning')) {
        this.console.push({ type: msg.params.type, text: (msg.params.args || []).map((a) => a.value != null ? String(a.value) : (a.description || a.type)).join(' ').slice(0, 300) });
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails || {};
        this.exceptions.push(((d.exception && (d.exception.description || d.exception.value)) || d.text || 'exception').slice(0, 400));
      } else if (msg.method === 'Log.entryAdded' && msg.params.entry && msg.params.entry.level === 'error') {
        this.console.push({ type: 'log-error', text: (msg.params.entry.text || '').slice(0, 300) });
      }
    };
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try { this.ws.send(JSON.stringify({ id, method, params })); } catch (e) { this.pending.delete(id); reject(e); }
    });
  }
  async evaluate(expression, { awaitPromise = true, userGesture = true, returnByValue = true } = {}) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise, userGesture, returnByValue, timeout: 120000 });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error('Eval exception: ' + ((d.exception && (d.exception.description || d.exception.value)) || d.text));
    }
    return r.result ? r.result.value : undefined;
  }
  async shot(file) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    return file;
  }
  async moveTo(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
  }
  async click(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
    await sleep(30);
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await sleep(40);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  }
  async clickSel(sel, index = 0) {
    const info = await this.evaluate(`(() => { const els = Array.from(document.querySelectorAll(${JSON.stringify(sel)})); const el = els[${index}]; if (!el) return { ok: false, count: els.length }; el.scrollIntoView({ block: 'center', inline: 'center' }); const r = el.getBoundingClientRect(); return { ok: true, count: els.length, x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; })()`);
    if (!info || !info.ok || info.w <= 0 || info.h <= 0) throw new Error('clickSel not visible: ' + sel + ' ' + JSON.stringify(info));
    await this.click(info.x, info.y);
    return info;
  }
  async waitFor(expr, timeout = 15000, label = 'condition', interval = 150) {
    const t0 = Date.now();
    let last;
    while (Date.now() - t0 < timeout) {
      try { const v = await this.evaluate(expr); if (v) return v; last = v; } catch (e) { last = e.message; }
      await sleep(interval);
    }
    throw new Error('waitFor timeout (' + label + '): ' + JSON.stringify(last));
  }
  async close() {
    try { await this.send('Page.close'); } catch (e) { /* ignore */ }
    await sleep(250);
    try { this.ws.close(); } catch (e) { /* ignore */ }
  }
}

export async function openPage(url, { width = 1440, height = 960, mobile = false } = {}) {
  const info = JSON.parse(fs.readFileSync(BROWSER_JSON, 'utf8'));
  const base = 'http://127.0.0.1:' + info.port;
  const version = await (await fetch(base + '/json/version')).json();
  const bws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((res, rej) => { bws.onopen = res; bws.onerror = () => rej(new Error('browser ws error')); });
  let id = 0;
  const pending = new Map();
  bws.onmessage = (ev) => {
    const m = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); }
  };
  const bsend = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); bws.send(JSON.stringify({ id: i, method, params })); });
  const created = await bsend('Target.createTarget', { url: 'about:blank', newWindow: true, background: true });
  const targetId = created.targetId;
  bws.close();
  await sleep(400);
  let page = null;
  for (let i = 0; i < 40; i++) {
    const list = await (await fetch(base + '/json/list')).json();
    page = list.find((t) => t.id === targetId);
    if (page && page.webSocketDebuggerUrl) break;
    await sleep(200);
  }
  if (!page) throw new Error('new window target not found');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('page ws error')); });
  const c = new CDP(ws, targetId);
  c.port = info.port;
  await c.send('Page.enable');
  await c.send('Runtime.enable');
  await c.send('Log.enable');
  await c.send('Network.enable');
  await c.send('DOM.enable');
  await c.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  await c.send('Page.navigate', { url });
  for (let i = 0; i < 100; i++) {
    try { if (await c.evaluate('document.readyState === "complete"')) break; } catch (e) { /* loading */ }
    await sleep(200);
  }
  return c;
}

export { sleep };
