// Minimal Chrome DevTools Protocol client (Node >= 22: global WebSocket + fetch).
// No dependencies, so the plugin repo stays build-free.

export async function connect(port, { match = (t) => t.type === 'page' && t.url.startsWith('app://obsidian.md'), timeoutMs = 30000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let target;
  while (!target) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      target = list.find(match);
    } catch { /* not up yet */ }
    if (!target) {
      if (Date.now() > deadline) throw new Error(`no CDP page target on :${port}`);
      await sleep(250);
    }
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pending = new Map();
  const listeners = [];
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
    } else if (msg.method) {
      for (const fn of listeners) fn(msg);
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const n = ++id;
    pending.set(n, { res, rej });
    ws.send(JSON.stringify({ id: n, method, params }));
  });

  /** Evaluate an expression in the page (awaiting promises); returns its JSON value. */
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error('page threw: ' + ((d.exception && d.exception.description) || d.text));
    }
    return r.result.value;
  };

  /** A real pointer click at viewport coordinates: press, release — the browser synthesises `click`. */
  const click = async (x, y) => {
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
    }
    await sleep(150);
  };

  /** A real tap (touch start/end) — mobile's path, where the synthesized click lands after touchend. */
  const tap = async (x, y) => {
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(250);
  };

  const key = async (keyName, code = keyName, keyCode = 0) => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: keyName, code, windowsVirtualKeyCode: keyCode });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: keyName, code, windowsVirtualKeyCode: keyCode });
    await sleep(100);
  };

  const type = async (text) => { await send('Input.insertText', { text }); await sleep(150); };

  const on = (fn) => listeners.push(fn);
  const close = () => ws.close();
  return { send, evaluate, click, tap, key, type, on, close };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
