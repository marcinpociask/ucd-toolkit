// Shows personas side by side: their screen, a cursor with a label, the reason for each action and the problems found.
// Used live by watch.html and as a replay by the report. All text from the logs is set as text, never as HTML.
window.UCDPlayer = (root, meta, src) => {
  if (!document.getElementById('ucd-player-css')) {
    const st = document.createElement('style'); st.id = 'ucd-player-css';
    st.textContent = `.up-cols{display:grid;gap:24px clamp(10px,2vw,32px);margin:0 auto}.up{display:flex;flex-direction:column;align-items:center;min-width:0;text-align:center}.up *{box-sizing:border-box}
.up h2{font-size:20px;line-height:1.3;margin:0}.up h2::before{content:"";display:inline-block;width:12px;height:12px;border-radius:50%;background:var(--p);margin-right:8px}
.up-sub{margin:0 0 10px;font-size:14px;line-height:1.4;color:#aab4bd;min-height:40px;overflow-wrap:anywhere}.up-wrap{position:relative;width:100%}
.up-frame{position:relative;overflow:hidden;border-radius:14px;outline:1px solid #30363c;background:#15181b}.up-frame img{display:block;width:100%;height:100%}.up-frame svg{position:absolute;inset:0;width:100%;height:100%}
.up-cur{position:absolute;left:0;top:0;z-index:2;pointer-events:none;transition:transform .9s cubic-bezier(.4,0,.2,1)}.up-cur svg{display:block;width:21px;height:24px;margin:-2px 0 0 -2px;fill:var(--p);stroke:#fff;stroke-width:2;stroke-linejoin:round;filter:drop-shadow(0 2px 4px #0009);transition:transform .15s}.up-cur.down svg{transform:scale(.78)}
.up-pill{position:absolute;left:15px;top:18px;width:max-content;max-width:190px;background:var(--p);color:#fff;border-radius:7px;padding:3px 8px;font-size:12px;line-height:1.35;font-weight:700;box-shadow:0 2px 10px #0008}.up-cur.l .up-pill{left:auto;right:4px}.up-cur.u .up-pill{top:auto;bottom:27px}
.up-ring{position:absolute;left:-15px;top:-15px;width:30px;height:30px;border-radius:50%;border:3px solid var(--p);background:#fff5;opacity:0}.up-ring.on{animation:up-r .6s}@keyframes up-r{0%{transform:scale(.3);opacity:1}100%{transform:scale(1.5);opacity:0}}
.up-cap{width:100%;max-width:460px;min-height:120px;margin-top:14px}.up-cap b{display:block;font-size:17px;line-height:1.3;margin-bottom:4px}.up-cap p{margin:0;color:#ccd4db;font-size:15px;line-height:1.4}.up-cap .bad{color:#f5b041}.up-cap .ok{color:#6ee7a0}
.up details{width:100%;max-width:460px;font-size:14px}.up summary{cursor:pointer;min-height:44px;line-height:44px;font-weight:600}.up ol{text-align:left;margin:0;padding-left:22px}.up li{margin-bottom:6px}.up-replay{display:block;margin:12px auto 0;font:inherit;color:#eef1f4;background:#23282d;border:0;border-radius:22px;min-height:44px;padding:0 18px;cursor:pointer}.up-off{text-align:center;color:#f5b041;margin:0 0 8px}
@media(max-width:560px){.up-pill{max-width:120px}.up-cap b{font-size:15px}.up-cap p{font-size:14px}}@media(prefers-reduced-motion:reduce){.up-cur{transition:none}.up-ring.on{animation:none}}`;
    document.head.append(st);
  }
  const PALETTE = ['#c2502f', '#2f6fe0', '#7a4fd0', '#0f7f6d', '#b03a78', '#8a6410'], NS = 'http://www.w3.org/2000/svg', { width: W, height: H } = meta.viewport, wide = W > H;
  const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const sleep = t => new Promise(r => setTimeout(r, t)), num = v => Math.max(0, Math.min(1, +v || 0)); let stopped = false, latest = {};
  root.textContent = ''; root.style.overflowX = 'clip'; const off = mk('p', 'up-off', 'The test server has stopped. What it recorded is still shown.'); off.hidden = true;
  const cols = mk('div', 'up-cols'); cols.style.cssText = `grid-template-columns:repeat(auto-fit,minmax(min(${wide ? 340 : 165}px,100%),1fr));max-width:${meta.personas.length * (wide ? 900 : 500)}px`;
  const again = mk('button', 'up-replay', 'Play from the start'); root.append(off, cols, again); let views;

  const person = (p, i) => {
    const c = mk('section', 'up'); c.style.setProperty('--p', /^#[0-9a-f]{6}$/i.test(p.color) ? p.color : PALETTE[i % PALETTE.length]); c.setAttribute('aria-label', p.name);
    const sub = mk('p', 'up-sub', 'Waiting for the test to start'), wrap = mk('div', 'up-wrap'), frame = mk('div', 'up-frame'), img = mk('img'), mark = document.createElementNS(NS, 'svg'), cur = mk('div', 'up-cur'), ring = mk('i', 'up-ring'), pill = mk('span', 'up-pill', p.name), cap = mk('div', 'up-cap'), det = mk('details'), sum = mk('summary', '', 'Problems found: 0'), list = mk('ol');
    wrap.style.maxWidth = wide ? '100%' : `max(165px,calc((100vh - 250px)*${W}/${H}))`; frame.style.aspectRatio = `${W}/${H}`; mark.setAttribute('viewBox', `0 0 ${W} ${H}`); img.hidden = true; img.alt = '';
    cur.setAttribute('aria-hidden', 'true'); const arrow = document.createElementNS(NS, 'svg'), d = document.createElementNS(NS, 'path'); arrow.setAttribute('viewBox', '0 0 24 27'); d.setAttribute('d', 'M3 2l18 9.5-8 2.3-4 8z'); arrow.append(d);
    cur.append(ring, arrow, pill); frame.append(img, mark); wrap.append(frame, cur); det.append(sum, list); c.append(mk('h2', '', p.name), sub, wrap, cap, det); cols.append(c);
    const Q = []; let seen = 0, busy = false, ended = false, found = 0, pos = [.5, .5], idle, dead = false;
    const move = (x, y, ms) => { pos = [x, y]; cur.style.transitionDuration = ms + 'ms'; cur.style.transform = `translate(${x * frame.offsetWidth}px,${y * frame.offsetHeight}px)`; cur.className = 'up-cur' + (x > .5 ? ' l' : '') + (y > .86 ? ' u' : ''); };
    const resize = () => move(...pos, 0); addEventListener('resize', resize);
    const label = t => { clearTimeout(idle); pill.textContent = t; }, think = () => { clearTimeout(idle); idle = setTimeout(() => label('Reading the screen…'), 1500); };
    const say = (h, t, cls) => { cap.textContent = ''; cap.append(mk('b', cls, h)); if (t) cap.append(mk('p', '', t)); };
    const show = e => new Promise(ok => { if (!e.shot) return ok(); const n = new Image(); n.onload = () => { img.src = n.src; img.hidden = false; img.alt = `${p.name}, step ${e.n}`; ok(); }; n.onerror = ok; n.src = src(p.id, e.shot); });
    const play = async e => {
      const f = !ended && Q.length > 4 ? .35 : 1, w = t => sleep(t * f), t = p.tasks[e.task] || {};
      sub.textContent = `Task ${e.task + 1} of ${p.tasks.length}${t.title ? ': ' + t.title : ''}${e.page ? '\n' + e.page : ''}`; sub.style.whiteSpace = 'pre-line'; mark.textContent = '';
      if (e.kind === 'start') { await show(e); move(.5, .5, 600); label('Reading the task…'); say('Read the task', t.text); await w(3500); }
      if (e.kind === 'tap' || e.kind === 'drag') {
        label(e.act); say(e.act, e.why); move(num(e.x), num(e.y), 900 * f); await w(1300); cur.classList.add('down'); ring.className = 'up-ring'; void ring.offsetWidth; ring.className = 'up-ring on'; await sleep(220);
        if (e.kind === 'drag') { move(num(e.x2), num(e.y2), 900 * f); await w(950); } cur.classList.remove('down'); await show(e);
      }
      if (['type', 'back', 'scroll', 'wait'].includes(e.kind)) { const h = e.act || { scroll: e.dir === 'up' ? 'Scroll up' : 'Scroll down', wait: 'Wait' }[e.kind]; label(h); say(h, e.why); await w(900); await show(e); }
      if (e.kind === 'look') await show(e);
      if (e.result === 'nothing' || e.result === 'not_built') { const n = e.result === 'nothing'; label(n ? 'Nothing happened' : 'Not in the prototype'); say(n ? 'Nothing happened' : 'Not in the prototype', n ? 'The screen did not change.' : 'This part was not built, so it does not count as a problem.', 'bad'); await w(1500); }
      if (e.kind === 'problem') {
        await show(e); const [x, y, bw, bh] = (e.box || []).map(num), r = document.createElementNS(NS, 'rect'), k = W / 402; for (const [a, v] of Object.entries({ x: x * W - 3, y: y * H - 3, width: bw * W + 6, height: bh * H + 6, rx: 8, fill: 'none', stroke: '#f5b041', 'stroke-width': 4 * k })) r.setAttribute(a, v);
        label('Problem found'); move(Math.min(.97, x + bw * .8), Math.min(.97, y + bh), 700 * f); await w(700); mark.append(r); say('Problem: ' + e.what, String(e.effect || '').replace(/^\[\w+\]\s*/, ''), 'bad'); list.append(mk('li', '', e.what)); sum.textContent = `Problems found: ${++found}`; await w(4500);
      }
      if (e.kind === 'done' || e.kind === 'giveup') { const k = e.kind === 'done'; label(k ? 'Task finished' : 'Gave up'); say(k ? 'Task finished' : 'Gave up', e.text, k ? 'ok' : 'bad'); await w(4000); }
      if (e.kind === 'end') return label('All tasks finished');
      think(); if (!['problem', 'done', 'giveup', 'start'].includes(e.kind)) await w(1000);
    };
    const pump = async () => { if (busy) return; busy = true; while (Q.length && !dead) await play(Q.shift()).catch(console.error); busy = false; };
    requestAnimationFrame(() => move(...pos, 0));
    return { feed: evs => { for (const e of evs.slice(seen)) { if (e.kind === 'end') ended = true; Q.push(e); } seen = evs.length; pump(); }, stop: () => { dead = true; clearTimeout(idle); removeEventListener('resize', resize); } };
  };
  const build = () => { cols.textContent = ''; views = Object.fromEntries(meta.personas.map((p, i) => [p.id, person(p, i)])); };
  const feed = events => { if (stopped) return; latest = events; for (const id in views) views[id].feed(events[id] || []); };
  const halt = () => Object.values(views).forEach(v => v.stop());
  build(); again.onclick = () => { halt(); build(); feed(latest); };
  return { feed, offline: v => { off.hidden = !v; }, stop: () => { stopped = true; halt(); } };
};
