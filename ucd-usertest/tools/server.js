#!/usr/bin/env node
// Runs a persona test: one separate browser per persona, a log and a screenshot for every action,
// and a split-screen page to watch all personas at once.
// Usage: node server.js <run.json> <output folder> [port]
const fs = require('fs'), path = require('path'), http = require('http');
const [, , configFile, outDir, portArg] = process.argv;
if (!configFile || !outDir) { console.error('Usage: node server.js <run.json> <output folder> [port]'); process.exit(1); }

let playwright;
for (const name of ['playwright', 'playwright-core']) {
  try { playwright = require(require.resolve(name, { paths: [process.cwd(), __dirname] })); break; } catch {}
}
if (!playwright) { console.error('Playwright is missing. In the folder you run this from: npm install --no-save playwright'); process.exit(1); }

const cfg = JSON.parse(fs.readFileSync(configFile, 'utf8'));
const port = +(portArg || cfg.port || 8421), HOST = '127.0.0.1';
const vp = { width: 402, height: 874, ...cfg.viewport };
// Screenshots must stay small enough that the agent sees them unscaled, or its coordinates would be off.
vp.scale ??= Math.max(vp.width, vp.height) > 1000 ? 1 : 1.5;
const maxSteps = cfg.maxSteps || 30;
const fail = m => { console.error(m); process.exit(1); };
if (!cfg.personas?.length) fail('run.json needs at least one persona.');
for (const p of cfg.personas) {
  if (!/^[a-z0-9-]+$/.test(p.id || '')) fail('Every persona needs an id made of a-z, 0-9 and "-".');
  if (!p.tasks?.length) fail(`Persona "${p.id}" has no tasks.`);
  if (!(p.url || cfg.url)) fail(`No url for persona "${p.id}".`);
}
if (new Set(cfg.personas.map(p => p.id)).size !== cfg.personas.length) fail('Persona ids must be unique.');
if (cfg.personas.some(p => fs.existsSync(path.join(outDir, p.id, 'log.json')))) fail(`${outDir} already holds a run. Use a new folder, so that no result is overwritten.`);

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.woff2': 'font/woff2', '.woff': 'font/woff' };
const sendFile = (res, root, rel) => {
  const base = path.resolve(root), file = path.resolve(base, '.' + path.posix.normalize('/' + rel));
  if (file !== base && !file.startsWith(base + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (e, d) => { res.writeHead(e ? 404 : 200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' }); res.end(e ? '' : d); });
};
const pathOf = req => { try { return decodeURIComponent(req.url.split('?')[0]); } catch { return '/'; } };

// A prototype given as a local HTML file is served from its own folder. Each file gets its own port.
let nextPort = port + 1; const served = {};
async function address(u) {
  if (/^https?:\/\//.test(u)) return u;
  const [, file, tail] = /^([^?#]*)(.*)$/.exec(u), abs = path.resolve(path.dirname(configFile), file), dir = path.dirname(abs);
  if (!fs.existsSync(abs)) fail(`Prototype not found: ${abs}`);
  if (!served[dir]) {
    const p = nextPort++; served[dir] = p;
    await new Promise((ok, no) => http.createServer((q, r) => sendFile(r, dir, pathOf(q))).on('error', no).listen(p, HOST, ok));
  }
  return `http://${HOST}:${served[dir]}/${encodeURIComponent(path.basename(abs))}${tail}`;
}

class Persona {
  constructor(def) { Object.assign(this, { def, T: -1, mode: 'idle', ev: [], steps: 0, shots: 0, queue: Promise.resolve() }); this.dir = path.join(outDir, def.id); fs.mkdirSync(path.join(this.dir, 'shots'), { recursive: true }); }
  async open(browser) {
    this.url = await address(this.def.url || cfg.url);
    this.allowed = new Set([this.url, ...(cfg.allow || [])].map(u => new URL(u).origin));
    this.browser = browser; await this.fresh();
  }
  // A new browser context per task: no cookies or storage left from the last task or from another persona.
  async fresh() {
    await this.ctx?.close();
    this.ctx = await this.browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: vp.scale, hasTouch: !!vp.mobile, isMobile: !!vp.mobile });
    // Stay on the product under test. A link to any other origin does nothing: 204 keeps the current page.
    await this.ctx.route('**/*', r => {
      const q = r.request(); let top = q.isNavigationRequest();
      try { top = top && !q.frame().parentFrame(); } catch {} // A new tab has no frame yet, so it counts as a page load.
      if (!top || this.allowed.has(new URL(q.url()).origin)) return r.continue();
      this.offsite = true; return r.fulfill({ status: 204 });
    });
    this.page = await this.ctx.newPage();
    this.ctx.on('page', p => { this.page = p; p.on('close', () => { this.page = this.ctx.pages().at(-1); }); });
    this.page.on('dialog', d => d.dismiss().catch(() => {}));
    await this.page.goto(this.url); await this.settle();
  }
  async settle() { await this.page.waitForLoadState('load', { timeout: 8000 }).catch(() => {}); await this.page.waitForTimeout(500); }
  async shot() {
    const buf = await this.page.screenshot(), f = `step-${String(++this.shots).padStart(3, '0')}.png`;
    fs.writeFileSync(path.join(this.dir, 'shots', f), buf); this.same = this.last?.equals(buf); this.last = buf; this.seen = f; return f;
  }
  save(e) {
    this.ev.push({ n: this.ev.length + 1, task: this.T, time: new Date().toISOString(), ...e });
    fs.writeFileSync(path.join(this.dir, 'log.json'), JSON.stringify(this.ev, null, 1));
  }
  async record(e) {
    await this.settle();
    if (this.offsite) { this.offsite = false; e.result = 'not_built'; for (const p of this.ctx.pages()) if (['', 'about:blank'].includes(p.url()) && this.ctx.pages().length > 1) await p.close(); this.page = this.ctx.pages().at(-1); }
    const shot = await this.shot(), title = await this.page.title().catch(() => '');
    if (['tap', 'drag', 'type'].includes(e.kind) && e.result !== 'not_built') e.result = this.same ? 'nothing' : 'ok';
    this.save({ ...e, shot, page: title, address: this.page.url() });
    const left = maxSteps - ++this.steps;
    return `Screenshot: ${path.resolve(this.dir, 'shots', shot)}`
      + (e.result === 'not_built' ? '\nThis part is not in the prototype, or it leads outside the test. That is not a problem with the design. Choose something else.' : '')
      + (left <= 0 ? '\nStep limit reached. Finish with done or giveup.' : '');
  }
  async next() {
    if (++this.T >= this.def.tasks.length) { this.mode = 'end'; this.T--; this.save({ kind: 'end' }); return 'That was the last task. You can stop now.'; }
    this.steps = 0; this.last = null; this.mode = 'task'; await this.fresh();
    const t = this.def.tasks[this.T];
    return `TASK ${this.T + 1} of ${this.def.tasks.length}\n${t.text}\n\n` + await this.record({ kind: 'start' });
  }
  under(x, y) {
    return this.page.evaluate(([x, y]) => {
      const e = document.elementFromPoint(x, y); if (!e) return {};
      const c = e.closest('a,button,input,select,textarea,label,summary,[role],[onclick]');
      return { notBuilt: !!e.closest('[data-not-built]'), target: (c ? c.getAttribute('aria-label') || c.innerText || c.id || c.tagName : e.tagName).trim().slice(0, 60) };
    }, [x, y]).catch(() => ({}));
  }
  async run([c, ...a]) {
    const S = vp.scale, W = vp.width, H = vp.height, nums = k => a.slice(0, k).map(v => Number(v) / S);
    const inside = (x, y) => x >= 0 && y >= 0 && x <= W && y <= H;
    if (c === 'start') return this.T < 0 ? this.next() : 'Already started. Use look to see the screen again.';
    if (this.T < 0) return 'Use start first.';
    if (this.mode === 'end') return 'All tasks are finished.';
    if (this.mode === 'ask') { if (c !== 'answer' || !a[0]) return 'First answer the questions: answer "..."'; this.save({ kind: 'answer', text: a[0] }); return this.next(); }
    if (this.steps >= maxSteps && !['problem', 'done', 'giveup'].includes(c)) return 'Step limit reached. Finish with done or giveup.';
    if (c === 'look') return this.record({ kind: 'look' });
    if (c === 'wait') { await this.page.waitForTimeout(Math.max(1, Math.min(10, +a[0] || 3)) * 1000); return this.record({ kind: 'wait' }); }
    // Going back from the first page would leave the prototype, so come forward again.
    if (c === 'back') { await this.page.goBack({ timeout: 5000 }).catch(() => {}); if (this.page.url() === 'about:blank') await this.page.goForward({ timeout: 5000 }).catch(() => {}); return this.record({ kind: 'back', act: 'Go back', why: a[0] }); }
    if (c === 'tap') {
      const [x, y] = nums(2); if (!inside(x, y) || !a[3]) return 'Use: tap X Y "short action, 2 to 5 words" "what you expect and why"';
      const u = await this.under(x, y); await (vp.mobile ? this.page.touchscreen.tap(x, y) : this.page.mouse.click(x, y));
      return this.record({ kind: 'tap', x: x / W, y: y / H, act: a[2], why: a[3], target: u.target, result: u.notBuilt ? 'not_built' : undefined });
    }
    if (c === 'drag') {
      const [x, y, x2, y2] = nums(4); if (!inside(x, y) || !inside(x2, y2) || !a[5]) return 'Use: drag X1 Y1 X2 Y2 "short action, 2 to 5 words" "what you expect and why"';
      const u = await this.under(x, y), m = this.page.mouse; await m.move(x, y); await m.down();
      for (let i = 1; i <= 12; i++) { await m.move(x + (x2 - x) * i / 12, y + (y2 - y) * i / 12); await this.page.waitForTimeout(15); } await m.up();
      return this.record({ kind: 'drag', x: x / W, y: y / H, x2: x2 / W, y2: y2 / H, act: a[4], why: a[5], target: u.target, result: u.notBuilt ? 'not_built' : undefined });
    }
    if (c === 'type') { if (!a[2]) return 'Use: type "text" "short action, 2 to 5 words" "why" (tap the field first)'; await this.page.keyboard.type(a[0]); return this.record({ kind: 'type', typed: a[0], act: a[1], why: a[2] }); }
    if (c === 'key') { if (!/^(Enter|Tab|Shift\+Tab|Escape|Backspace|Space|Arrow(Up|Down|Left|Right))$/.test(a[0] || '')) return 'Use: key Enter|Tab|Shift+Tab|Escape|Backspace|Space|ArrowUp|ArrowDown|ArrowLeft|ArrowRight "why"'; await this.page.keyboard.press(a[0]); return this.record({ kind: 'type', typed: a[0], act: 'Press ' + a[0], why: a[1] }); }
    if (c === 'scroll') { const up = a[0] === 'up'; await this.page.mouse.move(W / 2, H / 2); if (vp.mobile) await this.page.evaluate(([x, y, d]) => { let e = document.elementFromPoint(x, y); while (e && !(e.scrollHeight > e.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement; (e || document.scrollingElement).scrollBy(0, d); }, [W / 2, H / 2, (up ? -.6 : .6) * H]); else await this.page.mouse.wheel(0, (up ? -.6 : .6) * H); return this.record({ kind: 'scroll', dir: up ? 'up' : 'down', why: a[1] }); }
    if (c === 'problem') {
      const [x, y, w, h] = nums(4); if ([x, y, w, h].some(isNaN) || !a[5]) return 'Use: problem X Y WIDTH HEIGHT "what is unclear or wrong" "[card] or [inference] what it does to this person" (X Y is the top left corner)';
      // The screenshot the agent judged. A new one could miss a message that has already disappeared.
      const shot = this.seen; this.save({ kind: 'problem', box: [x / W, y / H, w / W, h / H], what: a[4], effect: a[5], shot, page: await this.page.title().catch(() => ''), address: this.page.url() });
      return 'Problem saved with the last screenshot. Carry on.';
    }
    if (c === 'done' || c === 'giveup') {
      if (!a[0]) return `Use: ${c} "why you think so"`; this.save({ kind: c, text: a[0] });
      const ask = this.def.tasks[this.T].ask || []; if (!ask.length) return this.next();
      this.mode = 'ask'; return 'Now answer these in one go with answer "...":\n' + ask.map((q, i) => `${i + 1}. ${q}`).join('\n');
    }
    return 'Commands: start, look, tap, drag, type, key, scroll, back, wait, problem, done, giveup, answer';
  }
}

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const people = cfg.personas.map(p => new Persona(p)), byId = Object.fromEntries(people.map(p => [p.def.id, p]));
  let browser; const errs = [];
  for (const o of [{ channel: 'chrome' }, {}, { channel: 'msedge' }]) { try { browser = await playwright.chromium.launch(o); break; } catch (e) { errs.push(e.message.split('\n')[0]); } }
  if (!browser) fail('No browser could start. Install Chrome, or run: npx playwright install chromium\n' + errs.join('\n'));
  // Only what the viewer may show. The check questions stay out, because an agent could open this address.
  const meta = { title: cfg.title || 'Persona test', viewport: vp, personas: cfg.personas.map(p => ({ id: p.id, name: p.name || p.id, color: p.color, tasks: p.tasks.map(t => ({ title: t.title, text: t.text })) })) };
  fs.writeFileSync(path.join(outDir, 'meta.json'), JSON.stringify(meta, null, 1));
  for (const p of people) await p.open(browser);

  http.createServer((q, r) => {
    // Local use only: refuse other host names, and let only act.js send commands.
    if (![`localhost:${port}`, `${HOST}:${port}`].includes(q.headers.host)) { r.writeHead(403); return r.end(); }
    const url = pathOf(q);
    if (q.method === 'POST' && url.startsWith('/act/')) {
      const p = byId[url.slice(5)]; if (q.headers['x-ucd-usertest'] !== '1' || !p) { r.writeHead(p ? 403 : 404); return r.end(p ? 'Refused' : 'No such persona'); }
      let d = ''; q.on('data', c => d += c).on('end', () => { p.queue = p.queue.then(async () => { try { r.end(await p.run(JSON.parse(d))); } catch (e) { r.end('Error: ' + e.message.split('\n')[0]); } }); }); return;
    }
    if (url === '/') return sendFile(r, __dirname, 'watch.html');
    if (url === '/player.js') return sendFile(r, __dirname, 'player.js');
    if (url === '/data.json') { r.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); return r.end(JSON.stringify({ meta, events: Object.fromEntries(people.map(p => [p.def.id, p.ev.filter(e => e.kind !== 'answer')])) })); }
    const m = /^\/shots\/([a-z0-9-]+)\/(step-\d+\.png)$/.exec(url); if (m && byId[m[1]]) return sendFile(r, path.join(byId[m[1]].dir, 'shots'), m[2]);
    r.writeHead(404); r.end();
  }).on('error', e => fail(e.code === 'EADDRINUSE' ? `Port ${port} is in use. Pass another one as the last argument.` : e.message))
    .listen(port, HOST, () => console.log(`Ready. Watch all personas at http://localhost:${port}/\nPersonas: ${people.map(p => p.def.id).join(', ')}`));
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, async () => { await browser.close().catch(() => {}); process.exit(0); });
})().catch(e => fail(e.message));
