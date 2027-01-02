// Reads the links of a Figma prototype. This is not a Node script: run it inside the Figma file with the tool
// of your Figma connection that runs plugin code (use_figma, figma_execute). It only reads, it changes nothing.
// Save what it returns, unchanged, as figma.json. figma-build.js turns it into a clickable copy.
const PAGE = '';   // id of the page with the prototype, for example '12:34'. Empty: the page that is open.
const START = [];  // ids of the first screens. Empty: the flow starting points of the page.

const page = PAGE ? await figma.getNodeByIdAsync(PAGE) : figma.currentPage;
if (page?.type !== 'PAGE') return { error: 'No page with this id: ' + PAGE };
await figma.setCurrentPageAsync(page);
const starts = START.length ? START : page.flowStartingPoints.map(s => s.nodeId);
if (!starts.length) return { error: 'This page has no flow starting point. Put the id of the first screen in START.' };

const R = Math.round, skipped = {}, skip = (what, where) => { (skipped[what] ??= new Set()).add(where); };
const box = b => [R(b.x), R(b.y), R(b.width), R(b.height)];
const cut = (a, b) => { const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y); return { x, y, width: Math.min(a.x + a.width, b.x + b.width) - x, height: Math.min(a.y + a.height, b.y + b.height) - y }; };
const shade = b => b?.type === 'SOLID_COLOR' ? `rgba(${R(b.color.r * 255)},${R(b.color.g * 255)},${R(b.color.b * 255)},${R((b.color.a ?? 1) * 100) / 100})` : 0;
// Figma's documentation says milliseconds, but files hold seconds (20 at most). Accept both.
const delay = t => R(t >= 50 ? t : (t || 0) * 1000);
// The area an export of a page covers: everything that is drawn on it.
const drawn = nodes => {
  const b = nodes.filter(n => n.visible).map(n => n.absoluteRenderBounds || n.absoluteBoundingBox).filter(Boolean);
  const x = Math.min(...b.map(n => n.x)), y = Math.min(...b.map(n => n.y));
  return { x, y, width: Math.max(...b.map(n => n.x + n.width)) - x, height: Math.max(...b.map(n => n.y + n.height)) - y };
};
// True when something else on the canvas lies on top of a screen, so that it cannot be cut out of a larger export.
const covered = n => {
  for (let k = n; k.parent && k.type !== 'PAGE'; k = k.parent) {
    const all = k.parent.children, above = all.slice(all.findIndex(c => c.id === k.id) + 1);
    const over = c => { const o = cut(c.absoluteRenderBounds, n.absoluteBoundingBox); return o.width >= 1 && o.height >= 1; };
    if (above.some(c => c.visible && c.absoluteRenderBounds && over(c))) return true;
  }
  return false;
};
const scrolls = n => n.overflowDirection && n.overflowDirection !== 'NONE' && n.children.some(c => {
  const a = c.visible && c.absoluteBoundingBox, b = n.absoluteBoundingBox;
  return a && b && (a.x + a.width > b.x + b.width + 1 || a.y + a.height > b.y + b.height + 1);
});
// A filled box that lies on top of a link stops taps on that part of it, for example a side panel over a dimmed page.
const filled = n => ['FRAME', 'INSTANCE', 'COMPONENT', 'RECTANGLE'].includes(n.type) && n.opacity > 0 && Array.isArray(n.fills) && n.fills.some(p => p.visible !== false && (p.opacity ?? 1) > 0);
const meet = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
const sections = new Map(), frames = [], index = new Map();
const add = async id => {
  if (index.has(id)) return index.get(id);
  const n = await figma.getNodeByIdAsync(id);
  if (!n || !n.absoluteBoundingBox) return -1;
  let p = n.parent; while (p && p.type !== 'SECTION' && p.type !== 'PAGE') p = p.parent;
  if (p?.type === 'SECTION') sections.set(p.id, p);
  index.set(id, frames.length); frames.push({ node: n, section: p?.type === 'SECTION' ? p.id : 0, links: [], timer: 0 });
  return frames.length - 1;
};
for (const id of starts) if (await add(id) < 0) return { error: 'No screen with this id: ' + id };

// Every screen that can be reached from the first ones. The list grows while it is read.
for (let i = 0; i < frames.length; i++) {
  const f = frames[i], top = f.node, o = top.absoluteBoundingBox;
  const visit = async (n, clip, since) => {
    if (!n.visible && n !== top) return;
    const b = n.absoluteBoundingBox, before = f.links.length;
    for (const r of n.reactions || []) {
      const t = r.trigger?.type;
      for (const a of r.actions || (r.action ? [r.action] : [])) {
        const where = top.name + ' / ' + n.name;
        const isTimer = t === 'AFTER_TIMEOUT' && n === top;
        if (!isTimer && !['ON_CLICK', 'ON_PRESS', 'MOUSE_DOWN', 'MOUSE_UP'].includes(t)) { skip('trigger ' + t, where); continue; }
        let link;
        if (a.type === 'BACK') link = ['back'];
        else if (a.type === 'CLOSE') link = ['close'];
        else if (a.type === 'URL') link = ['url'];
        else if (a.type === 'NODE' && !a.destinationId) { skip('link without a destination', where); continue; }
        else if (a.type === 'NODE' && ['NAVIGATE', 'SWAP', 'OVERLAY'].includes(a.navigation)) {
          const d = await add(a.destinationId); if (d < 0) { skip('link to a deleted screen', where); continue; }
          link = a.navigation === 'NAVIGATE' ? [d] : [d, a.navigation.toLowerCase()];
          if (a.navigation === 'OVERLAY') {
            const q = frames[d], w = q.node;
            q.overlay ??= [w.overlayPositionType || 'CENTER', w.overlayBackgroundInteraction === 'CLOSE_ON_CLICK_OUTSIDE' ? 1 : 0, shade(w.overlayBackground)];
            const p = a.overlayRelativePosition; if (q.overlay[0] === 'MANUAL' && p && b) link.push(R(b.x - o.x + p.x), R(b.y - o.y + p.y));
          }
        } else { skip(a.type === 'NODE' ? 'action ' + a.navigation : 'action ' + a.type, where); continue; }
        if (isTimer) { if (!f.timer) f.timer = [delay(r.trigger.timeout), ...link]; continue; }
        const c = b && cut(b, clip);
        if (!c || c.width < 1 || c.height < 1) { skip('link outside the visible area', where); continue; }
        f.links.push([...box({ ...c, x: c.x - o.x, y: c.y - o.y }), ...link]);
      }
    }
    if (f.links.length === before && n !== top && b && filled(n)) {
      const c = cut(b, clip), q = box({ ...c, x: c.x - o.x, y: c.y - o.y });
      if (c.width >= 1 && c.height >= 1 && f.links.slice(since).some(l => l[4] !== 'none' && meet(l, q))) f.links.push([...q, 'none']);
    }
    if (f.links.length > before) since = f.links.length;
    if (n !== top && scrolls(n)) skip('content that scrolls inside a screen', top.name + ' / ' + n.name);
    if (n === top && n.numberOfFixedChildren) skip('part that stays in place while the screen scrolls', top.name);
    if ('children' in n) for (const c of n.children) await visit(c, n.clipsContent && b ? cut(b, clip) : clip, since);
  };
  await visit(top, o, 0);
}

const data = {
  areas: [[page.id, page.name, ...box(drawn(page.children))], ...[...sections.values()].map(s => [s.id, s.name, ...box(s.absoluteBoundingBox)])],
  starts: starts.map(id => index.get(id)),
  // id, name, x, y, width, height, section, overlay, 1 if it needs its own export, drawn area if larger or smaller, timer, links
  frames: frames.map(f => {
    const n = f.node, b = box(n.absoluteBoundingBox), d = box(n.absoluteRenderBounds || n.absoluteBoundingBox);
    return [n.id, n.name, ...b, f.section, f.overlay || 0, f.overlay || covered(n) ? 1 : 0, d.join() === b.join() ? 0 : [d[0] - b[0], d[1] - b[1], d[2], d[3]], f.timer, f.links];
  }),
  skipped: Object.fromEntries(Object.entries(skipped).map(([k, v]) => [k, [v.size, ...[...v].slice(0, 5)]])),
};
// figma-build.js compares this number, so that a copying mistake is found.
let check = 0; for (const c of JSON.stringify(data)) check = (check * 31 + c.codePointAt(0)) % 1000000007;
return { check, ...data };
