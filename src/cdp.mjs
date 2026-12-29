import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { findChromeBinary, findFreePort } from './utils.mjs';

export class CDPBrowser {
  constructor(chromePath, port, userDataDir, proc) {
    this.chromePath = chromePath;
    this.port = port;
    this.userDataDir = userDataDir;
    this.proc = proc;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.events = new Map();
    this.consoleLogs = [];
    this.exceptions = [];
    this.networkErrors = [];
  }

  static async launch({ headless = true, width = 1440, height = 900 } = {}) {
    const chromePath = findChromeBinary();
    if (!chromePath) {
      throw new Error('Google Chrome / Chromium not found. Set OPENSIGHT_CHROME or install Chrome.');
    }

    const port = await findFreePort();
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opensight-chrome-'));

    const args = [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-default-apps',
      '--disable-extensions',
      '--disable-sync',
      '--disable-translate',
      '--metrics-recording-only',
      '--mute-audio',
      '--enable-webgl',
      '--ignore-gpu-blocklist',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      `--window-size=${width},${height}`,
      'about:blank',
    ];

    if (headless) {
      args.unshift('--headless=new');
    }

    const proc = spawn(chromePath, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
    });

    // Wait for DevTools JSON endpoint
    const deadline = Date.now() + 15000;
    let wsUrl = null;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/list`);
        if (res.ok) {
          const targets = await res.json();
          const page = targets.find((t) => t.type === 'page') || targets[0];
          if (page?.webSocketDebuggerUrl) {
            wsUrl = page.webSocketDebuggerUrl;
            break;
          }
        }
      } catch {
        // retry
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    if (!wsUrl) {
      proc.kill('SIGKILL');
      throw new Error('Timed out waiting for Chrome DevTools Protocol');
    }

    const browser = new CDPBrowser(chromePath, port, userDataDir, proc);
    await browser.connect(wsUrl);
    await browser.send('Page.enable');
    await browser.send('Runtime.enable');
    await browser.send('Network.enable');
    await browser.setViewport(width, height, 1);
    return browser;
  }

  async connect(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });

    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString());
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) {
          reject(new Error(`CDP error (${msg.error.code}): ${msg.error.message}`));
        } else {
          resolve(msg.result);
        }
      } else if (msg.method) {
        this._handleEvent(msg.method, msg.params);
      }
    });
  }

  _handleEvent(method, params) {
    if (method === 'Runtime.consoleAPICalled') {
      const text = (params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
      this.consoleLogs.push({ type: params.type, text });
    } else if (method === 'Runtime.exceptionThrown') {
      const desc =
        params.exceptionDetails?.exception?.description ||
        params.exceptionDetails?.text ||
        'Uncaught exception';
      this.exceptions.push(desc);
    } else if (method === 'Network.responseReceived') {
      // Chrome requests /favicon.ico by itself; a missing one is not a page bug.
      const isFavicon = /^https?:\/\/[^/]+\/favicon\.ico$/i.test(params.response?.url || '');
      if (params.response?.status >= 400 && !isFavicon) {
        this.networkErrors.push({
          url: params.response.url,
          status: params.response.status,
          statusText: params.response.statusText,
        });
      }
    } else if (method === 'Network.loadingFailed') {
      this.networkErrors.push({
        url: params.requestId,
        errorText: params.errorText,
      });
    }

    const listeners = this.events.get(method);
    if (listeners) {
      for (const fn of listeners) fn(params);
    }
  }

  on(method, fn) {
    if (!this.events.has(method)) this.events.set(method, new Set());
    this.events.get(method).add(fn);
    return () => this.events.get(method)?.delete(fn);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async setViewport(width, height, deviceScaleFactor = 1, mobile = false) {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor,
      mobile,
    });
  }

  async navigate(url, waitMs = 800) {
    const loadPromise = new Promise((resolve) => {
      const off = this.on('Page.loadEventFired', () => {
        off();
        resolve();
      });
      setTimeout(() => {
        off();
        resolve();
      }, 15000);
    });
    await this.send('Page.navigate', { url });
    await loadPromise;
    if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
  }

  async waitForStability({ maxWaitMs = 3500, settleMs = 450 } = {}) {
    const start = Date.now();
    let lastSig = '';
    let stableSince = Date.now();
    while (Date.now() - start < maxWaitMs) {
      const sig = await this.evaluate(`(() => {
        const textLen = (document.body?.innerText || '').trim().length;
        const imgs = Array.from(document.images).filter(i => i.complete).length;
        const h = document.documentElement.scrollHeight;
        return textLen + ':' + imgs + ':' + h;
      })()`).catch(() => '');
      if (sig && sig === lastSig) {
        if (Date.now() - stableSince >= settleMs) return true;
      } else {
        lastSig = sig;
        stableSince = Date.now();
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    return false;
  }

  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    }
    return res.result?.value;
  }

  async screenshot(outPath, { fullPage = false } = {}) {
    let params = { format: 'png' };
    if (fullPage) {
      const metrics = await this.send('Page.getLayoutMetrics');
      const contentSize = metrics.cssContentSize || metrics.contentSize;
      if (contentSize) {
        params.clip = {
          x: 0,
          y: 0,
          width: Math.ceil(contentSize.width),
          height: Math.min(Math.ceil(contentSize.height), 16000),
          scale: 1,
        };
        params.captureBeyondViewport = true;
      }
    }
    const { data } = await this.send('Page.captureScreenshot', params);
    fs.writeFileSync(outPath, Buffer.from(data, 'base64'));
    return outPath;
  }

  async pressKey(key, holdMs = 120) {
    const code = key.length === 1 ? `Key${key.toUpperCase()}` : key;
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key,
      code,
    });
    await new Promise((r) => setTimeout(r, holdMs));
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code,
    });
  }

  async click(x, y) {
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      clickCount: 1,
    });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      clickCount: 1,
    });
  }

  async close() {
    try {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.close();
      }
    } catch {
      // ignore
    }
    try {
      this.proc.kill('SIGTERM');
    } catch {
      // ignore
    }
    try {
      fs.rmSync(this.userDataDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}
