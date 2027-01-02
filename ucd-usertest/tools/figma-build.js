#!/usr/bin/env node
// Builds a clickable HTML copy of a Figma prototype from the links (figma.json, see figma-read.js) and PNG exports.
// Usage: node figma-build.js <figma.json> <folder with the PNG exports> <output folder> [--size 402x874]
// An export is named after its Figma id with "-" for ":", for example 12-34.png. It can be the whole page,
// a section or one screen. --size is the visible part of the screen; longer screens scroll.
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const args = process.argv.slice(2), at = args.indexOf('--size'), size = at < 0 ? null : args.splice(at, 2)[1];
const [jsonFile, imgDir, outDir] = args, fail = m => { console.error(m); process.exit(1); };
if (!outDir || (at >= 0 && !/^\d+x\d+$/.test(size || ''))) fail('Usage: node figma-build.js <figma.json> <folder with the PNG exports> <output folder> [--size 402x874]');

let raw; try { raw = JSON.parse(fs.readFileSync(jsonFile, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { fail(`${jsonFile} cannot be read: ${e.message}`); }
if (raw.error) fail('figma.json holds an error from Figma: ' + raw.error);
const { check, ...data } = raw;
let sum = 0; for (const c of JSON.stringify(data)) sum = (sum * 31 + c.codePointAt(0)) % 1000000007;
if (sum !== check) fail('figma.json is not the same as what figma-read.js returned. Copy the result again, without changes.');
const frames = data.frames.map(([id, name, x, y, w, h, section, overlay, own, drawn, timer, links]) => ({ id, name, x, y, w, h, section, overlay, own, drawn: drawn || [0, 0, w, h], timer, links }));
const areas = data.areas.map(([id, name, x, y, w, h]) => ({ id, name, x, y, w, h }));
const first = frames[data.starts[0]], [W, H] = size ? size.split('x').map(Number) : [first.w, first.h];

// --- PNG, without extra packages. Rows are read one at a time, because a whole page can be very large. ---
const fileOf = id => path.join(imgDir, id.replace(/:/g, '-') + '.png');
function header(file) {
  const fd = fs.openSync(file, 'r'), b = Buffer.alloc(33); fs.readSync(fd, b, 0, 33, 0); fs.closeSync(fd);
  if (b.toString('latin1', 1, 4) !== 'PNG') fail(`${file} is not a PNG.`);
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), depth: b[24], type: b[25], lace: b[28] };
}
// Pixels per Figma unit. Stops when the picture does not have the shape of the area it should show.
function scaleOf(file, w, h, name) {
  const p = header(file), m = (p.w - w) / 2;
  // Figma exports a section with the same margin on every side.
  if (m > 0 && m <= 60 && p.h - h === p.w - w) return { ...p, s: 1, m };
  const s = p.w / w;
  if (Math.abs(p.h - h * s) > 2 + s) fail(`${file} is ${p.w} x ${p.h}, but "${name}" is ${w} x ${h} in Figma. Export it again, and read the links again if the design has changed.`);
  if (s < 0.99) fail(`${file} is smaller than "${name}" in Figma (${p.w} instead of ${w} wide), so text would be blurred. Export it at full size, or export its sections or screens one by one.`);
  return { ...p, s, m: 0 };
}
const table = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const chunk = (type, d) => {
  const b = Buffer.alloc(d.length + 12); b.writeUInt32BE(d.length); b.write(type, 4, 'latin1'); d.copy(b, 8);
  let c = 0xffffffff; for (let i = 4; i < d.length + 8; i++) c = table[(c ^ b[i]) & 255] ^ (c >>> 8);
  b.writeUInt32BE((c ^ 0xffffffff) >>> 0, d.length + 8); return b;
};
function writePng(file, w, h, type, rows) {
  const bpp = type === 6 ? 4 : 3, line = w * bpp, out = Buffer.alloc((line + 1) * h);
  for (let y = 0; y < h; y++) { const o = y * (line + 1); out[o] = y ? 2 : 0; for (let i = 0; i < line; i++) out[o + 1 + i] = rows[y * line + i] - (y ? rows[(y - 1) * line + i] : 0); }
  const head = Buffer.alloc(13); head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = type;
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(out)), chunk('IEND', Buffer.alloc(0))]));
}
async function cutOut(file, p, cuts) {
  if (p.depth !== 8 || ![2, 6].includes(p.type) || p.lace) fail(`${file} is a kind of PNG this tool cannot cut. Export the screens one by one.`);
  const bpp = p.type === 6 ? 4 : 3, line = p.w * bpp, idat = [], buf = fs.readFileSync(file);
  for (let o = 8; o < buf.length;) { const n = buf.readUInt32BE(o), t = buf.toString('latin1', o + 4, o + 8); if (t === 'IDAT') idat.push(buf.subarray(o + 8, o + 8 + n)); o += n + 12; }
  for (const c of cuts) c.rows = Buffer.alloc(c.w * c.h * bpp);
  let prev = Buffer.alloc(line), row = Buffer.alloc(line), rest = Buffer.alloc(0), y = 0;
  const take = src => {
    const f = src[0];
    for (let i = 0; i < line; i++) {
      const a = i >= bpp ? row[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0; let v = 0;
      if (f === 1) v = a; else if (f === 2) v = b; else if (f === 3) v = (a + b) >> 1;
      else if (f === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); v = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      row[i] = src[i + 1] + v;
    }
    for (const c of cuts) if (y >= c.y && y < c.y + c.h) row.copy(c.rows, (y - c.y) * c.w * bpp, c.x * bpp, (c.x + c.w) * bpp);
    [prev, row] = [row, prev]; y++;
  };
  const inflate = zlib.createInflate({ chunkSize: 1 << 20 }); (async () => { for (const d of idat) inflate.write(d); inflate.end(); })();
  for await (const part of inflate) {
    let b = rest.length ? Buffer.concat([rest, part]) : part, o = 0;
    for (; o + line < b.length && y < p.h; o += line + 1) take(b.subarray(o, o + line + 1));
    rest = b.subarray(o);
  }
  if (y < p.h) fail(`${file} is not complete. Download it again.`);
  for (const c of cuts) { writePng(c.out, c.w, c.h, p.type, c.rows); c.rows = null; }
}

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const json = v => JSON.stringify(v).replace(/</g, '\\u003c');

(async () => {
  // Where the picture of each screen comes from: its own export, else its section, else the page.
  const jobs = new Map(), missing = [], copies = [];
  frames.forEach((f, i) => {
    const out = path.join(outDir, 'screens', i + '.png'), own = fileOf(f.id);
    if (fs.existsSync(own)) { const { m } = scaleOf(own, f.drawn[2], f.drawn[3], f.name); if (m) f.drawn = [f.drawn[0] - m, f.drawn[1] - m, f.drawn[2] + 2 * m, f.drawn[3] + 2 * m]; copies.push([own, out]); return; }
    const area = !f.own && [f.section, areas[0].id].map(id => areas.find(a => a.id === id)).find(a => a && fs.existsSync(fileOf(a.id)));
    if (!area) { missing.push(f); return; }
    const file = fileOf(area.id), p = jobs.get(file)?.p || scaleOf(file, area.w, area.h, area.name), q = v => Math.round(v * p.s);
    const c = { x: q(f.x - area.x) + p.m, y: q(f.y - area.y) + p.m, w: q(f.w), h: q(f.h), out };
    if (c.x < 0 || c.y < 0 || c.x + c.w > p.w + 1 || c.y + c.h > p.h + 1) { missing.push(f); return; }
    c.x = Math.min(c.x, p.w - c.w); c.y = Math.min(c.y, p.h - c.h); f.drawn = [0, 0, f.w, f.h];
    if (!jobs.has(file)) jobs.set(file, { p, cuts: [] }); jobs.get(file).cuts.push(c);
  });
  if (missing.length) fail(`${missing.length} screens have no picture yet. Export them to ${imgDir}:\n` + missing.map(f => `  ${f.id.replace(/:/g, '-')}.png  ${f.name}${f.overlay ? ' (overlay)' : f.own ? ' (something lies on top of it on the canvas)' : ''}`).join('\n'));

  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length) fail(`${outDir} is not empty. Use a new folder.`);
  fs.mkdirSync(path.join(outDir, 'screens'), { recursive: true });
  for (const [a, b] of copies) fs.copyFileSync(a, b);
  for (const [file, { p, cuts }] of jobs) await cutOut(file, p, cuts);

  const screens = frames.map(f => ({ n: f.name, w: f.w, h: f.h, p: f.drawn, o: f.overlay, t: f.timer, l: f.links }));
  fs.writeFileSync(path.join(outDir, 'index.html'), `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(first.name)}</title>
<style>html,body{margin:0;height:100%;overflow:hidden}#s,.dim{position:absolute;left:0;top:0;width:${W}px;height:${H}px}#s{overflow:auto;scrollbar-width:none}.v{position:relative;overflow:hidden}.o{position:absolute}.v img,.o img{position:absolute;display:block}a{position:absolute;cursor:pointer;-webkit-tap-highlight-color:transparent}</style>
<div id="s"></div><div id="o"></div><script>
// Made by figma-build.js. ?start=1 opens the second flow.
const S=${json(screens)},B=${json(data.starts)},W=${W},H=${H};
const el=id=>document.getElementById(id);S.forEach((_,i)=>{new Image().src='screens/'+i+'.png'});
let now,timer; // now: screen f, open overlays o, screens before this one p (for links that go back)
const place=(i,x,y)=>{const f=S[i],k=f.o?f.o[0]:'CENTER',w=f.w,h=f.h;return k==='MANUAL'?[x||0,y||0]:[/LEFT/.test(k)?0:/RIGHT/.test(k)?W-w:(W-w)/2,/TOP/.test(k)?0:/BOTTOM/.test(k)?H-h:(H-h)/2]};
function follow(l,from,replace){const [d,kind,x,y]=l;let n;
 if(d==='back'){if(!now.p.length)return;n={f:now.p.at(-1),o:[],p:now.p.slice(0,-1)}}
 else if(d==='url'||d==='none')return;
 else if(d==='close')n={f:now.f,o:now.o.slice(0,-1)};
 else if(kind==='overlay'){const b=from<0?[0,-el('s').scrollTop]:now.o[from].slice(1);n={f:now.f,o:[...now.o,[d,...place(d,b[0]+(x||0),b[1]+(y||0))]]}}
 else if(kind==='swap'&&from>=0)n={f:now.f,o:[...now.o.slice(0,from),[d,...(S[d].o?place(d,now.o[from][1],now.o[from][2]):now.o[from].slice(1))]]};
 else n={f:d,o:[]};
 n.p??=n.f===now.f||replace?now.p:[...now.p,now.f];history[replace?'replaceState':'pushState'](n,'');show(n)}
function draw(box,i,from){const f=S[i],m=document.createElement('img');m.src='screens/'+i+'.png';m.alt='';m.setAttribute('data-not-built','');m.style.cssText='left:'+f.p[0]+'px;top:'+f.p[1]+'px;width:'+f.p[2]+'px;height:'+f.p[3]+'px';box.append(m);
 for(const [x,y,w,h,...l] of f.l){const a=document.createElement('a');a.setAttribute('role','button');a.setAttribute('aria-label',typeof l[0]==='number'?'To '+S[l[0]].n:l[0]);if(l[0]==='url'||l[0]==='none')a.setAttribute('data-not-built','');a.style.cssText='left:'+x+'px;top:'+y+'px;width:'+w+'px;height:'+h+'px';a.onclick=()=>follow(l,from);box.append(a)}}
function show(n){const s=el('s'),o=el('o'),f=S[n.f];clearTimeout(timer);
 if(!now||now.f!==n.f){const v=document.createElement('div');v.className='v';v.style.cssText='width:'+f.w+'px;height:'+f.h+'px';draw(v,n.f,-1);s.replaceChildren(v);s.scrollTop=0}
 now=n;o.replaceChildren();
 n.o.forEach(([i,x,y],k)=>{const q=S[i].o||[],b=document.createElement('div');b.className='dim';if(q[2])b.style.background=q[2];if(q[1]){b.setAttribute('role','button');b.setAttribute('aria-label','Outside the overlay');b.onclick=()=>follow(['close'])}
  const v=document.createElement('div');v.className='o';v.style.cssText='left:'+x+'px;top:'+y+'px;width:'+S[i].w+'px;height:'+S[i].h+'px';draw(v,i,k);o.append(b,v)});
 const top=n.o.length?n.o.at(-1)[0]:n.f,t=S[top].t;document.title=S[top].n;if(t)timer=setTimeout(()=>follow(t.slice(1),n.o.length-1,true),t[0])}
onpopstate=e=>e.state&&show(e.state);
{const n={f:B[+new URLSearchParams(location.search).get('start')||0]??B[0],o:[],p:[]};history.replaceState(n,'');show(n)}
</script></html>`);

  // For the designer: every screen with its links drawn on it, to compare with Figma before the test.
  const label = l => typeof l[0] === 'number' ? l[0] + (l[1] ? ' ' + l[1] : '') : l[0];
  fs.writeFileSync(path.join(outDir, 'overview.html'), `<!doctype html><html lang="en"><meta charset="utf-8"><title>Screens and links</title>
<style>body{font:14px/1.4 system-ui,sans-serif;margin:24px;background:#eee;color:#121110;display:flex;flex-wrap:wrap;gap:24px}figure{margin:0;width:400px}figcaption{margin-bottom:6px}svg{width:100%;background:#fff;display:block}rect{fill:#2f62e01f;stroke:#2f62e0;stroke-width:2}text{fill:#2f62e0;font-weight:700}.none{fill:#1212100d;stroke:#121110;stroke-dasharray:6}</style>
${frames.map((f, i) => `<figure><figcaption><b>${i}</b> ${esc(f.name)}${f.timer ? ` <i>after ${f.timer[0] / 1000} s: ${label(f.timer.slice(1))}</i>` : ''}</figcaption><svg viewBox="0 0 ${f.w} ${f.h}"><image href="screens/${i}.png" x="${f.drawn[0]}" y="${f.drawn[1]}" width="${f.drawn[2]}" height="${f.drawn[3]}"/>${f.links.map(([x, y, w, h, ...l]) => `<rect${l[0] === 'none' ? ' class="none"' : ''} x="${x}" y="${y}" width="${w}" height="${h}"/><text x="${x + 4}" y="${y + f.w / 28}" font-size="${f.w / 30}">${label(l)}</text>`).join('')}</svg></figure>`).join('\n')}</html>`);

  const ends = frames.filter(f => !f.links.some(l => l[4] !== 'none') && !f.timer), links = frames.reduce((n, f) => n + f.links.filter(l => l[4] !== 'none').length + (f.timer ? 1 : 0), 0);
  console.log(`Ready: ${path.join(outDir, 'index.html')}, ${frames.length} screens, ${links} links, shown at ${W} x ${H}.`);
  data.starts.forEach((s, i) => console.log(`  Flow ${i + 1}: "${frames[s].name}"${i ? `, address index.html?start=${i}` : ''}`));
  console.log('Compare the screens and links with Figma: ' + path.join(outDir, 'overview.html'));
  if (ends.length) console.log('Screens without any link: ' + ends.map(f => `"${f.name}"`).join(', '));
  if (frames.some(f => f.h > H && !f.overlay)) console.log(`Screens higher than ${H} scroll.`);
  for (const [what, [n, ...where]] of Object.entries(data.skipped)) console.log(`Not in the copy, ${what}: ${n} (${where.join(', ')}${n > where.length ? ', ...' : ''})`);
})().catch(e => fail(e.message));
