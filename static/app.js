'use strict';
const $ = s => document.querySelector(s);
const FORMATS = [
  { key: '9:16', w: 1080, h: 1920, name: 'Vertical', use: 'Reels, TikTok, Shorts' },
  { key: '16:9', w: 1920, h: 1080, name: 'Wide', use: 'YouTube' },
  { key: '1:1', w: 1080, h: 1080, name: 'Square', use: 'Instagram and Facebook posts' }];
const TRANS = [['fade', 'Crossfade'], ['fadeblack', 'Through black'], ['fadewhite', 'Flash'], ['slideleft', 'Slide left'],
  ['slideup', 'Slide up'], ['wipeleft', 'Wipe'], ['circleopen', 'Circle']];
const LANGS = [['auto', 'Detect automatically'], ['ar', 'Arabic'], ['fr', 'French'], ['en', 'English'], ['es', 'Spanish'],
  ['de', 'German'], ['it', 'Italian'], ['pt', 'Portuguese'], ['tr', 'Turkish'], ['ru', 'Russian'], ['hi', 'Hindi']];
const uid = () => Math.random().toString(36).slice(2, 10);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const fmt = s => `${Math.floor(s / 60)}:${(s % 60 < 10 ? '0' : '') + (Math.floor(s % 60 * 10 + 1e-6) / 10).toFixed(1)}`;

let pid = null, E = null, media = [], sel = null, t = 0, playing = false;
let undoStack = [], redoStack = [], lastKey = null, lastAt = 0, saveTimer, dirty = false;

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') Object.assign(el.style, v);
    else if (k in el && k !== 'list') el[k] = v; else el.setAttribute(k, v);
  }
  el.append(...kids.flat().filter(x => x != null && x !== false));
  return el;
}
async function api(method, url, body, raw) {
  let r;
  try {
    r = await fetch('/api/' + url, { method, headers: { 'X-Clipdesk': '1' }, body: raw || (body === undefined ? undefined : JSON.stringify(body)) });
  } catch { throw new Error('Clipdesk stopped running. Open it again from your apps.'); }
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || 'Something went wrong');
  return j;
}
let toastTimer;
function toast(msg) { const el = $('#toast'); el.textContent = msg; el.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('on'), 4500); }
const attempt = fn => (...a) => Promise.resolve().then(() => fn(...a)).catch(e => toast(e.message));
const M = id => media.find(m => m.id === id);
const cacheUrl = (m, ext) => `/api/p/${pid}/cache/${m.id}.${ext}`;

/* ---------- home ---------- */
async function goHome() {
  if (pid) { pause(); await saveNow(); }
  pid = null; E = null; dropPlayers();
  $('#editor').hidden = true; $('#home').hidden = false; document.title = 'Clipdesk';
  if (location.hash) history.replaceState(null, '', '/');
  const list = await api('GET', 'projects');
  $('#home').replaceChildren(
    h('h1', {}, 'New project'), h('p', {}, 'Where will you post this video? You can change it later.'),
    h('div', { className: 'formats' }, FORMATS.map(f => {
      const k = 118 / Math.max(f.w, f.h);
      return h('button', { className: 'format', onclick: attempt(() => create(f)) },
        h('div', { className: 'shape' }, h('i', { style: { width: f.w * k + 'px', height: f.h * k + 'px' } })),
        h('b', {}, `${f.name} ${f.key}`), h('span', {}, f.use));
    })),
    list.length ? h('h2', {}, 'Your projects') : null,
    h('div', { className: 'projects' }, list.map(p => h('div', { className: 'project' },
      h('button', { onclick: attempt(() => open(p.id)) },
        h('div', { className: 'pic', style: p.thumb ? { backgroundImage: `url(/api/p/${p.id}/cache/${p.thumb}.jpg)` } : {} }),
        h('div', { className: 't' }, p.name, h('small', {}, `${FORMATS.find(f => f.w === p.w && f.h === p.h)?.key || ''}, ${new Date(p.changed * 1000).toLocaleDateString()}`))),
      h('button', { className: 'x quiet icon', title: 'Delete project', ariaLabel: 'Delete ' + p.name, onclick: () => confirmBox(`Delete “${p.name}”?`, 'The project and its copies of your files are removed. Your original files and exported videos stay.', 'Delete project',
        async () => { await api('DELETE', 'p/' + p.id); goHome(); }) }, icon('trash'))))));
}
function confirmBox(title, text, action, fn) {
  $('#dlg').replaceChildren(h('h2', {}, title), h('p', { className: 'hint' }, text), h('div', { className: 'row' },
    h('button', { onclick: () => $('#dlg').close() }, 'Cancel'),
    h('button', { className: 'primary', onclick: attempt(async () => { $('#dlg').close(); await fn(); }) }, action)));
  $('#dlg').showModal();
}
async function create(f) {
  const e = { name: `${f.name} video ${new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`, w: f.w, h: f.h, fps: 30, clips: [], texts: [], music: [], caps: {},
    capStyle: { font: 'Montserrat', size: f.h > f.w ? 7.5 : 6, color: '#ffffff', hi: '#f5c542', style: 'outline', y: f.h > f.w ? .6 : .86, words: true } };
  open((await api('POST', 'projects', e)).id);
}
async function open(id) {
  const r = await api('GET', 'p/' + id);
  pid = id; E = r.edit; media = r.media; sel = null; t = 0; undoStack = []; redoStack = []; dirty = false;
  location.hash = id;
  $('#home').hidden = true; $('#editor').hidden = false;
  $('#pname').value = E.name; document.title = E.name + ' - Clipdesk';
  $('#format').replaceChildren(...FORMATS.map(f => h('option', { value: f.key, selected: f.w === E.w && f.h === E.h }, `${f.name} ${f.key}`)));
  $('#saved').textContent = '';
  lib = 'media'; renderLib(); sizeView(); fitZoom(); renderBin(); inspect(); refresh(); pollMedia();
}

/* ---------- saving, undo ---------- */
function edit(fn, key) {
  const now = Date.now();
  if (!key || key !== lastKey || now - lastAt > 900) { undoStack.push(JSON.stringify(E)); if (undoStack.length > 100) undoStack.shift(); }
  lastKey = key; lastAt = now; redoStack = [];
  fn(); changed();
}
function changed() {
  dirty = true; $('#saved').textContent = 'Saving';
  clearTimeout(saveTimer); saveTimer = setTimeout(attempt(saveNow), 700);
  refresh();
}
async function saveNow() {
  clearTimeout(saveTimer);
  if (!dirty || !E) return;
  dirty = false;
  try { await api('PUT', 'p/' + pid, E); if (!dirty) $('#saved').textContent = 'Saved'; }
  catch (e) { dirty = true; $('#saved').textContent = 'Not saved'; throw e; }
}
function step(from, to) {
  if (!from.length) return;
  to.push(JSON.stringify(E)); E = JSON.parse(from.pop()); lastKey = null;
  ptSel = null; if (sel && !selected()) sel = null;
  $('#pname').value = E.name; $('#format').value = formatKey(); sizeView(); changed(); inspect(); renderBin();
}
addEventListener('beforeunload', e => { if (dirty) { saveNow().catch(() => { }); e.preventDefault(); } });

/* ---------- timing ---------- */
const spd = c => c.speed || 1; // in, out and caption times are always in the original video's time
const frames = c => Math.max(1, Math.round((c.out - c.in) / spd(c) * E.fps));
const toSrc = (L, x) => L.c.in + (x - L.start) * spd(L.c), toTl = (L, s) => L.start + (s - L.c.in) / spd(L.c);
const snapF = x => Math.round(x * E.fps) / E.fps;
let LAY = [], TOTAL = 0, CAPS = null;
function layout() {
  LAY = []; CAPS = null; let at = 0;
  E.clips.forEach((c, i) => {
    const n = frames(c), next = E.clips[i + 1];
    let tf = 0;
    if (next && c.trans) tf = Math.max(0, Math.min(Math.round(c.trans.dur * E.fps), Math.floor(n / 2), Math.floor(frames(next) / 2)));
    LAY.push({ c, i, start: at / E.fps, end: (at + n) / E.fps, n, tf });
    at += n - tf;
  });
  TOTAL = LAY.length ? LAY[LAY.length - 1].end : 0;
}
function capsNow() {
  if (CAPS) return CAPS;
  const out = [];
  for (const L of LAY) for (const cap of E.caps[L.c.media] || []) {
    const s = Math.max(cap.s, L.c.in), e = Math.min(cap.e, L.c.out);
    if (e - s > .04) out.push({ cap, L, start: toTl(L, s), end: toTl(L, e) });
  }
  out.sort((a, b) => a.start - b.start);
  out.forEach((o, i) => { if (out[i + 1] && out[i + 1].start < o.end) o.end = out[i + 1].start; });
  return CAPS = out.filter(o => o.end - o.start > .03);
}
const capObj = cap => ({ ...E.capStyle, text: cap.text, x: .5 });
function capWords(cap) {
  const ws = cap.text.split(/\s+/).filter(Boolean);
  if (cap.words && cap.words.length === ws.length) return cap.words;
  const all = ws.join('').length || 1; let at = cap.s;
  return ws.map(w => { const d = (cap.e - cap.s) * w.length / all, r = { s: at, e: at + d }; at += d; return r; });
}
const activeWord = (cap, time) => { let n = -1; capWords(cap).forEach((w, i) => { if (time >= w.s - .001) n = i; }); return Math.max(0, n); };

/* ---------- volume points ---------- */
/* o.pts is a list of { t, v }: t in the original file's time, v from 0 to 1, multiplied with the clip's own volume.
   Always replaced, never changed in place: clips made by cutting share it. */
function gain(o, s) {
  const p = o.pts; if (!p?.length) return 1;
  if (s <= p[0].t) return p[0].v;
  for (let i = 1; i < p.length; i++) if (s < p[i].t) { const a = p[i - 1], b = p[i]; return a.v + (b.v - a.v) * (s - a.t) / (b.t - a.t); }
  return p[p.length - 1].v;
}
function envelope(o) { // for the export: [seconds from the start of the clip, volume]
  if (!o.pts?.length) return null;
  return [o.in, ...o.pts.map(p => p.t).filter(s => s > o.in + .002 && s < o.out - .002), o.out].map(s => [+((s - o.in) / spd(o)).toFixed(5), +gain(o, s).toFixed(4)]);
}
const PGAP = .03; let ptSel = null; // the point last touched
const activePt = () => { const o = selected(); return ptSel && o && ptSel.id === o.id && o.pts?.[ptSel.i] || null; };
const hasSound = o => !!o && !!(M(o.media)?.audio || M(o.media)?.kind === 'audio');
function addPoint(o, s, key) { // returns the point's place in the list
  s = clamp(s, o.in, o.out); let i = (o.pts || []).findIndex(p => Math.abs(p.t - s) < PGAP); if (i >= 0) return i;
  edit(() => {
    const n = { t: s, v: gain(o, s) }, p = [...(o.pts || []), n], near = Math.max(.5, 24 / pps) * spd(o);
    // the first point gets one on each side, so dragging it down lowers the sound only there
    if (!o.pts?.length) for (const q of [Math.max(o.in, s - near), Math.min(o.out, s + near)]) if (Math.abs(q - s) >= PGAP) p.push({ t: q, v: 1 });
    o.pts = p.sort((a, b) => a.t - b.t); i = o.pts.indexOf(n);
  }, key);
  return i;
}
function pointHere() {
  let o = sel?.type === 'music' || sel?.type === 'clip' ? selected() : null, L = o && sel.type === 'music' ? { c: o, start: o.start, end: musEnd(o) } : LAY.find(L => L.c === o);
  if (!L || t < L.start || t > L.end) L = activeClips()[0];
  if (!L || !hasSound(L.c)) return toast('Move the yellow line onto a clip with sound, or music, first.');
  if (sel?.id !== L.c.id || sel.type === 'joint') select('clip', L.c.id);
  const i = addPoint(L.c, toSrc(L, t)); ptSel = { id: L.c.id, i }; inspect(); drawTimeline();
}
function dropPoint() {
  const o = selected(), i = ptSel.i; ptSel = null;
  edit(() => { const p = o.pts.filter((_, k) => k !== i); o.pts = p.some(x => x.v < 1) ? p : null; }); inspect();
}
function pointPanel(o) {
  const p = activePt();
  return [p ? Object.assign(range('Volume at this point', () => activePt()?.v ?? 1, v => { const i = ptSel.i; o.pts = o.pts.map((x, k) => k === i ? { ...x, v } : x); }, 0, 1, .01, pct), { id: 'ptvol' }) : h('p', { className: 'hint' }, 'To change the sound at one moment, click the yellow line on the sound and drag the point down.'),
    h('div', { className: 'pair', style: { marginBottom: '18px' } }, h('button', { title: 'Add a volume point at the yellow line (P)', onclick: pointHere }, 'Add point'), h('button', { disabled: !o.pts?.length, onclick: () => { ptSel = null; edit(() => { o.pts = null; }); inspect(); } }, 'Clear points'))];
}

/* ---------- players and preview ---------- */
const players = new Map(), images = new Map();
const view = $('#view'), vx = view.getContext('2d');
function dropPlayers() { for (const p of players.values()) { p.pause(); p.removeAttribute('src'); p.load(); } players.clear(); images.clear(); }
function player(id, m) {
  let p = players.get(id);
  if (!p) {
    p = document.createElement(m.kind === 'video' ? 'video' : 'audio');
    p.src = cacheUrl(m, m.kind === 'video' ? 'mp4' : 'm4a'); p.preload = 'auto'; p.playsInline = true;
    const settle = () => { if (!E) return; draw(); if (!playing) sync(); }; // show this picture first: the line may have moved on already
    p.addEventListener('seeked', () => { if (!playing) settle(); });
    p.addEventListener('loadeddata', settle);
    players.set(id, p);
  }
  return p;
}
function image(m) {
  let im = images.get(m.id);
  if (!im) { im = new Image(); im.onload = () => draw(); im.src = cacheUrl(m, 'png'); images.set(m.id, im); }
  return im;
}
function seekTo(p, at, tol) {
  if (p.readyState < 1 || p.seeking) return;
  at = clamp(at, 0, Math.max(0, (p.duration || 1e9) - .04));
  if (Math.abs(p.currentTime - at) > tol) { hold(p); p.currentTime = at; }
}
/* A video has no picture while it jumps to another time. Keep the last one, to show instead of black. */
function hold(p) {
  if (p.readyState < 2 || !p.videoWidth) return;
  const c = p.held ||= document.createElement('canvas');
  if (c.width !== p.videoWidth || c.height !== p.videoHeight) { c.width = p.videoWidth; c.height = p.videoHeight; }
  c.getContext('2d').drawImage(p, 0, 0); c.at = p.currentTime;
}
const small = document.createElement('canvas');
function standIn(c, m) { // the last picture if it is close enough, otherwise the timeline's thumbnail for this moment
  const L = LAY.find(l => l.c === c), held = players.get(c.id)?.held, s = L ? clamp(toSrc(L, t), c.in, c.out) : c.in;
  if (held && Math.abs(held.at - s) < 1.5) return held;
  const im = strip(m); if (!im.naturalWidth) return held;
  small.width = im.naturalWidth / m.tiles; small.height = im.naturalHeight;
  small.getContext('2d').drawImage(im, -clamp(Math.floor(s / m.step), 0, m.tiles - 1) * small.width, 0); return small;
}
const activeClips = () => LAY.filter(L => t >= L.start - 1e-6 && t < L.end - 1e-6).slice(0, 2);
function trimVol(mu, at) { // same fades as the export
  const d = Math.min(mu.out - mu.in, TOTAL - mu.start), fi = Math.min(mu.fi, d / 2), fo = Math.min(mu.fo, d / 2);
  let v = mu.vol * gain(mu, mu.in + at); if (fi) v *= Math.min(1, at / fi); if (fo) v *= Math.min(1, Math.max(0, d - at) / fo); return clamp(v, 0, 1);
}
/* Keep every player lined up with t. Returns the main player when it is a video. */
function sync() {
  const act = activeClips(), keep = new Set(); let master = null;
  const prog = act.length === 2 ? (t - act[1].start) / (act[0].end - act[1].start) : 0;
  act.forEach((L, k) => {
    const m = M(L.c.media); if (!m || m.kind !== 'video') return;
    const p = player(L.c.id, m); keep.add(L.c.id);
    p.volume = clamp(L.c.vol * gain(L.c, toSrc(L, t)) * (act.length === 2 ? (k ? prog : 1 - prog) : 1), 0, 1);
    if (p.playbackRate !== spd(L.c)) p.playbackRate = spd(L.c); // the browser keeps the voice's pitch
    seekTo(p, toSrc(L, t), (playing ? .22 : .012) * Math.max(1, spd(L.c)));
    if (playing && p.paused && !p.ended) p.play().catch(() => { });
    if (!playing && !p.paused) p.pause();
    if (!k) master = { p, L };
  });
  const last = act.length ? act[act.length - 1].i : -1, next = LAY[last + 1];
  if (next) { const m = M(next.c.media); if (m && m.kind === 'video') { const p = player(next.c.id, m); keep.add(next.c.id); if (!p.paused) p.pause(); seekTo(p, next.c.in, .01); } else if (m) image(m); }
  const prev = !playing && act.length && LAY[act[0].i - 1]; // ready for moving left, too
  if (prev && M(prev.c.media)?.kind === 'video') { const p = player(prev.c.id, M(prev.c.media)); keep.add(prev.c.id); if (!p.paused) p.pause(); seekTo(p, prev.c.out - .05, .1); }
  for (const mu of E.music) {
    const m = M(mu.media), at = t - mu.start; if (!m) continue;
    if (at < -2 || at >= mu.out - mu.in) continue;
    const p = player(mu.id, m); keep.add(mu.id);
    if (playing && at >= 0 && t < TOTAL) { p.volume = trimVol(mu, at); seekTo(p, mu.in + at, .25); if (p.paused && !p.ended) p.play().catch(() => { }); }
    else { if (!p.paused) p.pause(); seekTo(p, mu.in + Math.max(0, at), .05); }
  }
  for (const [id, p] of players) if (!keep.has(id)) { p.pause(); if (players.size > 6) { p.removeAttribute('src'); p.load(); players.delete(id); } }
  return master;
}
let lastTick = 0;
function tick(now) {
  if (!playing) return;
  const dt = Math.min(.1, (now - lastTick) / 1000); lastTick = now;
  const master = sync();
  if (master && !master.p.ended && (master.p.seeking || master.p.readyState < 3)) { /* wait for the video */ }
  else {
    t += dt;
    if (master && !master.p.ended) { const real = toTl(master.L, master.p.currentTime); if (Math.abs(real - t) < .22) t += (real - t) * .12; }
  }
  if (t >= TOTAL) { t = TOTAL; pause(); return; }
  draw(); drawTimeline(true);
  requestAnimationFrame(tick);
}
function play() {
  if (playing || !TOTAL) return;
  if (t >= TOTAL - .05) t = 0;
  playing = true; showPlay(); lastTick = performance.now(); requestAnimationFrame(tick);
}
function showPlay() { $('#play').replaceChildren(icon(playing ? 'pause' : 'play')); $('#play').ariaLabel = playing ? 'Pause' : 'Play'; }
function pause() { playing = false; showPlay(); if (E) { sync(); draw(); drawTimeline(); } }
function seek(x) { t = clamp(snapF(x), 0, TOTAL); if (!playing) sync(); draw(); drawTimeline(); }

let showOriginal = false;
const layer = document.createElement('canvas'), shown = new Map(); // where each clip was last drawn
function drawClip(c, W, H) {
  const m = M(c.media); if (!m) return;
  let src = m.kind === 'image' ? image(m) : players.get(c.id);
  if (m.kind === 'video' && !(src?.readyState >= 2)) src = standIn(c, m);
  const w = src && (src.videoWidth || src.naturalWidth || src.width), hh = src && (src.videoHeight || src.naturalHeight || src.height);
  if (vx.globalAlpha === 1) { vx.fillStyle = '#000'; vx.fillRect(0, 0, W, H); } // black here would darken a fade
  if (!w) return;
  let G = place(c.pos, w, hh, W, H);
  if (glide?.id === c.id) { const f = (performance.now() - glide.at) / glide.ms; if (f < 1) G = between(glide.from, G, 1 - (1 - Math.max(0, f)) ** 3); else glide = null; }
  shown.set(c.id, { G, w, h: hh });
  const pic = gradeOn(c.color) && !showOriginal ? graded(src, w, hh, c.color) : src, blur = c.pos?.bg !== 'black';
  if (G.full || vx.globalAlpha === 1) return drawPlaced(vx, pic, w, hh, G, blur, W, H);
  if (layer.width !== W || layer.height !== H) { layer.width = W; layer.height = H; } // in a fade, picture and background fade as one
  drawPlaced(layer.getContext('2d'), pic, w, hh, G, blur, W, H); vx.drawImage(layer, 0, 0);
}
function drawPicture(W, H) {
  const act = activeClips();
  if (!act.length && LAY.length) act.push(LAY[LAY.length - 1]);
  if (!act.length) { vx.fillStyle = '#000'; vx.fillRect(0, 0, W, H); return; }
  if (act.length < 2) return drawClip(act[0].c, W, H);
  const [a, b] = act, p = clamp((t - b.start) / (a.end - b.start), 0, 1), kind = a.c.trans.type;
  const at = (c, x, y) => { vx.save(); vx.beginPath(); vx.rect(x, y, W, H); vx.clip(); vx.translate(x, y); drawClip(c, W, H); vx.restore(); };
  const cut = path => { drawClip(a.c, W, H); vx.save(); vx.beginPath(); path(); vx.clip(); drawClip(b.c, W, H); vx.restore(); };
  if (kind === 'slideleft') { at(a.c, -W * p, 0); at(b.c, W * (1 - p), 0); }
  else if (kind === 'slideup') { at(a.c, 0, -H * p); at(b.c, 0, H * (1 - p)); }
  else if (kind === 'wipeleft') cut(() => vx.rect(W * (1 - p), 0, W, H));
  else if (kind === 'circleopen') cut(() => vx.arc(W / 2, H / 2, Math.hypot(W, H) / 2 * p, 0, 7));
  else if (kind === 'fadeblack' || kind === 'fadewhite') {
    drawClip(p < .5 ? a.c : b.c, W, H); vx.globalAlpha = 1 - Math.abs(p * 2 - 1); vx.fillStyle = kind === 'fadeblack' ? '#000' : '#fff'; vx.fillRect(0, 0, W, H); vx.globalAlpha = 1;
  } else { drawClip(a.c, W, H); vx.globalAlpha = p; drawClip(b.c, W, H); vx.globalAlpha = 1; }
}
function draw() {
  if (!E) return;
  const W = view.width, H = view.height;
  drawPicture(W, H);
  for (const c of capsNow()) if (t >= c.start && t < c.end) drawText(vx, capObj(c.cap), W, H, { active: E.capStyle.words ? activeWord(c.cap, toSrc(c.L, t)) : -1 });
  for (const x of E.texts) if (t >= x.start && t < x.end) {
    const f = Math.min(.3, (x.end - x.start) / 2), a = x.anim === 'none' ? 1 : clamp(Math.min((t - x.start) / f, (x.end - t) / f), 0, 1);
    const L = drawText(vx, x, W, H, { alpha: a, dy: x.anim === 'slide' ? H * .04 * Math.max(0, 1 - (t - x.start) / f) : 0 });
    if (sel && sel.id === x.id && !playing) { vx.strokeStyle = '#f5c542'; vx.lineWidth = 2; vx.strokeRect(L.box.x, L.box.y, L.box.w, L.box.h); }
  }
  $('#time').textContent = `${fmt(t)} / ${fmt(TOTAL)}`;
  drawBox();
}
function sizeView() {
  const k = 540 / Math.min(E.w, E.h); view.width = Math.round(E.w * k); view.height = Math.round(E.h * k); fitView();
}
let showGuides = false;
function guides() { if (E.h <= E.w) return toast('The safe area is for vertical videos.'); showGuides = !showGuides; $('#guide').ariaPressed = String(showGuides); fitView(); }
function fullScreen() { attempt(() => document.fullscreenElement ? document.exitFullscreen() : $('#stage').requestFullscreen())(); }
const formatKey = () => FORMATS.find(f => f.w === E.w && f.h === E.h)?.key;
function setFormat(key) { const f = FORMATS.find(f => f.key === key); edit(() => { E.w = f.w; E.h = f.h; }); $('#format').value = key; sizeView(); refresh(); inspect(); }
function fitView() {
  if (!E) return;
  const b = $('#screen').getBoundingClientRect(), k = Math.min((b.width - 24) / view.width, (b.height - 24) / view.height);
  view.style.width = view.width * k + 'px'; view.style.height = view.height * k + 'px';
  $('#guide').hidden = E.h <= E.w; $('#guides').hidden = E.h <= E.w || !showGuides; drawBox();
}
/* drag titles on the picture */
let textDrag = null;
const viewPos = e => { const b = view.getBoundingClientRect(); return [(e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height]; };
view.addEventListener('pointerdown', e => {
  const [x, y] = viewPos(e), W = view.width, H = view.height;
  const hit = [...E.texts].reverse().find(o => { if (t < o.start || t >= o.end) return false; const b = layoutText(vx, o, W, H).box; return x * W >= b.x && x * W <= b.x + b.w && y * H >= b.y && y * H <= b.y + b.h; });
  if (hit) { select('text', hit.id); textDrag = { o: hit, dx: hit.x - x, dy: hit.y - y }; view.setPointerCapture(e.pointerId); return; }
  const c = capsNow().find(c => t >= c.start && t < c.end);
  if (c) { const b = layoutText(vx, capObj(c.cap), W, H).box; if (y * H >= b.y && y * H <= b.y + b.h && x * W >= b.x && x * W <= b.x + b.w) { select('cap', c.cap.id); textDrag = { cap: true, dy: E.capStyle.y - y }; view.setPointerCapture(e.pointerId); return; } }
  grabPicture(e);
});
view.addEventListener('pointermove', e => {
  if (!textDrag) return;
  const [x, y] = viewPos(e), mid = v => Math.abs(v - .5) < .015 ? .5 : v;
  edit(() => { if (textDrag.cap) E.capStyle.y = clamp(y + textDrag.dy, .05, .95); else { textDrag.o.x = clamp(mid(x + textDrag.dx), 0, 1); textDrag.o.y = clamp(mid(y + textDrag.dy), 0, 1); } }, 'dragtext');
});
view.addEventListener('pointerup', () => { textDrag = null; lastKey = null; });

/* ---------- zoom, crop and position ---------- */
let glide = null, syncPos = () => { }; // glide: a short, soft move to the new place
const calm = matchMedia('(prefers-reduced-motion: reduce)'), unzero = v => Math.abs(v) < 1e-4 ? 0 : v;
function setPos(c, p, key, ms = 0) {
  const s = shown.get(c.id);
  if (ms && s && !calm.matches) { glide = { id: c.id, from: s.G, at: performance.now(), ms }; requestAnimationFrame(glideOn); } else if (glide?.id === c.id) glide = null;
  if (key && key === lastKey && hand) lastAt = Date.now(); // one undo for one drag, however slow
  edit(() => { c.pos = posOn(p) || p?.bg ? p : null; }, key); syncPos();
}
function glideOn() { if (!glide || !E) return; if (!playing) draw(); if (glide) requestAnimationFrame(glideOn); }
function settled(c, p) { // the same place, with x and y kept where they have an effect
  const s = shown.get(c.id); if (!s) return p;
  const G = place(p, s.w, s.h, view.width, view.height); return { ...p, x: unzero(G.x), y: unzero(G.y) };
}
const frontClip = () => { const a = activeClips(); return (a.find(L => sel?.id === L.c.id) || (a[1] && t > (a[1].start + a[0].end) / 2 ? a[1] : a[0]) || LAY.at(-1))?.c; };
const boxClip = () => { const c = sel?.type === 'clip' && clipTab === 'pos' && !playing ? frontClip() : null; return c && c.id === sel.id ? c : null; };
const inFrame = e => { const [x, y] = viewPos(e); return [x * view.width, y * view.height]; };
let hand = null; // what the mouse is doing to the picture
function zoomAt(c, p, G, ratio, at) { // at: the point that stays still
  const z = clamp((p?.z ?? 1) * ratio, ZMIN, ZMAX), q = z / (p?.z ?? 1), W = view.width, H = view.height;
  return settled(c, { ...p, z, x: (at[0] + (G.cx - at[0]) * q) / W - .5, y: (at[1] + (G.cy - at[1]) * q) / H - .5 });
}
function grabPicture(e, kind = 'move', side = 0) {
  const c = frontClip(); if (e.button || !c || hand) return;
  pause(); glide = null; draw();
  const s = shown.get(c.id); if (!s) { if (sel?.id !== c.id) select('clip', c.id); return; }
  hand = { c, kind, side, p: c.pos, from: inFrame(e), px: [e.clientX, e.clientY], on: kind !== 'move', ...s, G: place(c.pos, s.w, s.h, view.width, view.height) };
  e.currentTarget.setPointerCapture(e.pointerId); e.currentTarget.classList.add('on');
}
function dragPicture(e) {
  if (!hand) return;
  const { c, kind, side, p, G, from, w, h: hh } = hand, W = view.width, H = view.height, [x, y] = inFrame(e), dx = x - from[0], dy = y - from[1];
  if (!hand.on) {
    if (Math.hypot(e.clientX - hand.px[0], e.clientY - hand.px[1]) < 4) return;
    hand.on = true; view.classList.add('moving');
    if (sel?.type !== 'clip' || sel.id !== c.id) select('clip', c.id);
    if (clipTab !== 'pos') openTab('pos');
  }
  if (kind === 'move') {
    const near = v => Math.abs(v) < .012 ? 0 : v; // the middle pulls a little
    const n = settled(c, { ...p, x: near(G.x + dx / W), y: near(G.y + dy / H) }); hand.mid = [!n.x, !n.y]; setPos(c, n, 'pos');
  } else if (kind === 'zoom') {
    let ratio = Math.hypot(x - G.cx, y - G.cy) / Math.max(1, Math.hypot(from[0] - G.cx, from[1] - G.cy));
    if (Math.abs((p?.z ?? 1) * ratio - 1) < .02) ratio = 1 / (p?.z ?? 1);
    setPos(c, zoomAt(c, p, G, ratio, [G.cx, G.cy]), 'pos');
  } else { // crop: the rest of the picture stays where it is
    const r = G.tilt * Math.PI / 180, cos = Math.cos(r), sin = Math.sin(r), flat = side % 2, crop = [...G.crop], i = seenSide(p, side), o = (i + 2) % 4;
    const along = flat ? dx * cos + dy * sin : dy * cos - dx * sin, sign = side === 0 || side === 3 ? 1 : -1, full = (i % 2 ? w : hh) * G.k;
    crop[i] = clamp(crop[i] + sign * along / full, 0, .9 - crop[o]); if (crop[i] < .004) crop[i] = 0;
    const d = (crop[i] - G.crop[i]) * full * sign / 2, n = { ...p, crop, x: (G.cx + (flat ? d * cos : -d * sin)) / W - .5, y: (G.cy + (flat ? d * sin : d * cos)) / H - .5 };
    n.z = G.k / place({ ...n, z: 1 }, w, hh, W, H).base; setPos(c, settled(c, n), 'pos');
  }
}
function letGo(e) {
  if (!hand) return;
  const { on, c } = hand; hand = null; lastKey = null; view.classList.remove('moving'); e.currentTarget.classList.remove('on');
  if (!on && (sel?.type !== 'clip' || sel.id !== c.id)) select('clip', c.id);
  drawBox();
}
view.addEventListener('pointermove', dragPicture); view.addEventListener('lostpointercapture', letGo);
$('#frame').addEventListener('wheel', e => {
  const c = boxClip(), s = c && shown.get(c.id); if (!s || hand) return;
  e.preventDefault();
  const by = e.deltaY * (e.deltaMode ? 33 : 1) * (e.ctrlKey ? .01 : .0016), G = place(c.pos, s.w, s.h, view.width, view.height);
  setPos(c, zoomAt(c, c.pos, G, Math.exp(-clamp(by, -.5, .5)), inFrame(e)), 'poswheel', 160);
}, { passive: false });
const HANDLES = [['zoom', 0, -1, -1], ['zoom', 1, 1, -1], ['zoom', 2, 1, 1], ['zoom', 3, -1, 1], ['crop', 0, 0, -1], ['crop', 1, 1, 0], ['crop', 2, 0, 1], ['crop', 3, -1, 0]].map(([kind, side, x, y]) => {
  const el = h('b', { className: kind === 'crop' ? 'side' : '' });
  el.addEventListener('pointerdown', e => { e.preventDefault(); grabPicture(e, kind, side); }); el.addEventListener('pointermove', dragPicture); el.addEventListener('lostpointercapture', letGo);
  return { el, kind, x, y };
});
const edge = h('div', { className: 'edge' }), midV = h('div', { className: 'mid v' }), midH = h('div', { className: 'mid h' });
$('#box').append(midV, midH, edge, ...HANDLES.map(o => o.el));
function drawBox() { // the outline and handles around the selected picture
  const c = boxClip(), s = c && shown.get(c.id); view.classList.toggle('move', !!s); $('#box').hidden = !s; if (!s) return;
  const k = parseFloat(view.style.width) / view.width, W = view.width * k, H = view.height * k, { G } = s;
  const [ct, cr, cb, cl] = G.crop, bw = s.w * (1 - cl - cr) * G.k * k, bh = s.h * (1 - ct - cb) * G.k * k, cx = G.cx * k, cy = G.cy * k;
  edge.style.width = bw + 'px'; edge.style.height = bh + 'px'; edge.style.transform = `translate(${cx - bw / 2}px,${cy - bh / 2}px) rotate(${G.a}deg)`;
  // handles follow the sides as you see them, also after a quarter turn
  const q = Math.round((G.a - G.tilt) / 90) % 2, vw = q ? bh : bw, vh = q ? bw : bh, r = G.tilt * Math.PI / 180, cos = Math.cos(r), sin = Math.sin(r);
  for (const o of HANDLES) {
    let x = cx + (o.x * vw * cos - o.y * vh * sin) / 2, y = cy + (o.x * vw * sin + o.y * vh * cos) / 2;
    const out = x < -2 || y < -2 || x > W + 2 || y > H + 2; o.el.hidden = o.kind === 'crop' && out && !o.el.classList.contains('on');
    x = clamp(x, 10, W - 10); y = clamp(y, 10, H - 10); // a corner outside the frame waits at the frame's corner
    const turn = o.kind === 'crop' ? G.tilt + (o.x ? 90 : 0) : 0; o.el.style.transform = `translate(${x}px,${y}px) rotate(${turn}deg)`;
    o.el.style.cursor = o.kind === 'crop' ? o.x ? 'ew-resize' : 'ns-resize' : o.x === o.y ? 'nwse-resize' : 'nesw-resize';
  }
  midV.classList.toggle('on', !!hand?.mid?.[0]); midH.classList.toggle('on', !!hand?.mid?.[1]);
}
function posPanel(o) {
  const P = () => o.pos || {}, rows = [], marks = [], to = (p, key, ms = 0) => setPos(o, settled(o, p), key, ms);
  const slide = (name, get, set, min, max, stepv, show, zero) => {
    const out = h('output'), bar = h('input', { type: 'range', min, max, step: stepv, ariaLabel: name, title: 'Double-click to reset', oninput: e => to(set(+e.target.value), 'pos' + name + o.id), ondblclick: () => to(set(zero), null, 200) });
    rows.push(() => { const v = get(); if (document.activeElement !== bar || Math.abs(+bar.value - v) > stepv) bar.value = v; out.textContent = show(v); });
    return F(name, bar, out);
  };
  const pick = (name, opts, get, set) => h('div', { className: 'f' }, h('span', {}, name), h('div', { className: 'seg', role: 'group', ariaLabel: name }, opts.map(([v, n]) => { const b = h('button', { onclick: () => to(set(v), null, 260) }, n); marks.push([b, () => get() === v]); return b; })));
  const side = (name, i) => slide(name, () => P().crop?.[seenSide(P(), i)] || 0, v => { const crop = [...(P().crop || NOCROP)], n = seenSide(P(), i); crop[n] = Math.min(v, .9 - crop[(n + 2) % 4]); return { ...P(), crop }; }, 0, .8, .005, pct, 0);
  const reset = tool('reset', 'Reset zoom, crop and position', () => to(null, null, 260));
  syncPos = () => { if (!reset.isConnected && rows.ready) return; rows.forEach(f => f()); marks.forEach(([b, on]) => b.setAttribute('aria-pressed', String(on()))); reset.disabled = !posOn(o.pos); rows.ready = true; };
  const kids = [pick('Picture', [[false, 'Fill frame'], [true, 'Show all']], () => !!P().fit, fit => ({ ...P(), fit, z: 1, x: 0, y: 0 })),
    slide('Zoom', () => Math.log2(P().z ?? 1), v => ({ ...P(), z: Math.abs(v) < .03 ? 1 : 2 ** v }), Math.log2(ZMIN), Math.log2(ZMAX), .01, v => pct(2 ** v), 0),
    h('p', { className: 'hint' }, 'Drag the picture to move it. Scroll on it to zoom.'),
    h('div', { className: 'tools', style: { marginBottom: '18px' } }, tool('turn', 'Turn a quarter', () => to({ ...P(), q: ((P().q || 0) + 1) % 4, x: 0, y: 0 }, null, 260)), tool('center', 'Move to the middle', () => to({ ...P(), x: 0, y: 0 }, null, 260)), reset),
    slide('Tilt', () => P().tilt || 0, tilt => ({ ...P(), tilt }), -45, 45, .1, v => (+v).toFixed(1) + '°', 0),
    pick('Empty space', [['blur', 'Blurred'], ['black', 'Black']], () => P().bg || 'blur', bg => ({ ...P(), bg })),
    h('h2', {}, 'Crop'), side('Top', 0), side('Bottom', 2), side('Left', 3), side('Right', 1),
    E.clips.length > 1 ? h('div', { className: 'stack' }, h('button', { onclick: () => { edit(() => E.clips.forEach(c => { c.pos = o.pos ? { ...o.pos } : null; })); toast('All clips now use this zoom, crop and position. Undo brings the old ones back.'); } }, 'Use on all clips')) : null].filter(Boolean);
  syncPos(); return kids;
}

/* ---------- media ---------- */
let polling = false;
async function pollMedia() {
  if (polling) return; polling = true;
  try {
    while (pid && media.some(m => m.status === 'working')) {
      await new Promise(r => setTimeout(r, 900));
      const id = pid; if (!id) break;
      const list = await api('GET', `p/${id}/media`); if (pid !== id) break;
      media = list; renderBin(); refresh();
    }
  } catch (e) { toast(e.message); } finally { polling = false; }
}
const byName = list => [...list].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })); // 2 comes before 10
async function importFiles(files) {
  if (files.length) openLib('media');
  for (const f of byName(files)) {
    const row = h('div', { className: 'media' }, h('div', { className: 'pic' }), h('div', { className: 'n' }, h('div', {}, f.name), h('small', {}, 'Copying')));
    $('#medialist .empty')?.remove(); $('#medialist').append(row);
    try { await api('POST', `p/${pid}/media?name=${encodeURIComponent(f.name)}`, undefined, f); } catch (e) { toast(e.message); }
    media = await api('GET', `p/${pid}/media`); renderBin(); pollMedia();
  }
}
const used = id => E.clips.some(c => c.media === id) || E.music.some(c => c.media === id);
function renderBin() {
  $('#start').hidden = !!E.clips.length;
  $('#start').replaceChildren(...(media.length ? [h('p', {}, 'Double-click a file, or drag it to the timeline')] : [h('button', { className: 'primary', onclick: () => $('#picker').click() }, icon('import'), 'Import videos, photos or music'), h('p', {}, 'or drop them anywhere in this window')]));
  const box = $('#medialist'); box.classList.toggle('wide', E.w > E.h);
  const now = JSON.stringify([pid, media.map(m => [m.id, m.status, used(m.id)])]); if (box.dataset.now === now) return; box.dataset.now = now; // no flicker when nothing changed
  box.replaceChildren(...(media.length ? byName(media).map(m => {
    const ok = m.status === 'ready', snd = m.kind === 'audio', bad = m.status === 'error', about = m.kind === 'image' ? 'Photo' : fmt(m.dur);
    return h('div', { className: 'media', tabIndex: ok ? 0 : -1, draggable: ok, title: bad ? `${m.name}: ${m.error}` : m.name, onkeydown: e => { if (ok && e.key === 'Enter' && e.target === e.currentTarget) addMedia(m); }, ondblclick: () => ok && addMedia(m), ondragstart: e => { e.dataTransfer.setData('clipdesk', m.id); e.dataTransfer.effectAllowed = 'copy'; } },
      ok && !snd ? h('img', { src: cacheUrl(m, 'p.jpg'), alt: m.name, loading: 'lazy', draggable: false }) : h('div', { className: 'pic' + (bad ? ' bad' : '') }, snd && ok ? icon('music') : null, h('span', {}, bad ? 'Couldn’t read ' + m.name : ok ? m.name : 'Getting ready')),
      ok ? h('small', {}, about) : null,
      !used(m.id) && m.status !== 'working' ? h('button', { className: 'rm', title: 'Remove from project', ariaLabel: 'Remove ' + m.name, onclick: attempt(async () => { await api('DELETE', `p/${pid}/media/${m.id}`); media = media.filter(x => x.id !== m.id); renderBin(); }) }, '×') : null,
      ok ? h('button', { className: 'add', title: 'Add to timeline', ariaLabel: 'Add ' + m.name + ' to timeline', onclick: () => addMedia(m) }, '+') : null);
  }) : [h('div', { className: 'empty' }, 'Your videos, photos and music will show here.')]));
}
function addMedia(m, index, at) {
  if (m.kind === 'audio') {
    const o = { id: uid(), media: m.id, start: snapF(at ?? 0), in: 0, out: m.dur, vol: .4, fi: 0, fo: 1.5 };
    edit(() => E.music.push(o)); select('music', o.id);
  } else {
    const c = { id: uid(), media: m.id, in: 0, out: m.kind === 'image' ? 4 : snapF(m.dur - .5 / E.fps), vol: 1, trans: null };
    const first = !E.clips.length;
    edit(() => E.clips.splice(index ?? E.clips.length, 0, c)); select('clip', c.id);
    if (first) fitZoom();
  }
  renderBin();
}

/* ---------- actions ---------- */
function selected() {
  if (!sel) return null;
  if (sel.type === 'clip' || sel.type === 'joint') return E.clips.find(c => c.id === sel.id);
  if (sel.type === 'text') return E.texts.find(c => c.id === sel.id);
  if (sel.type === 'music') return E.music.find(c => c.id === sel.id);
  if (sel.type === 'cap') return Object.values(E.caps).flat().find(c => c.id === sel.id);
  return null;
}
function select(type, id) { showOriginal = false; ptSel = null; if (type === 'joint' && lib !== 'trans') openLib('trans'); sel = type ? { type, id } : null; inspect(); draw(); drawTimeline(); }
function split() {
  const o = selected();
  if (o && sel.type === 'music' && t > o.start + .1 && t < o.start + o.out - o.in - .1) {
    return edit(() => { const cut = o.in + t - o.start; E.music.push({ ...o, id: uid(), start: t, in: cut, fi: 0 }); o.out = cut; o.fo = 0; });
  }
  const L = LAY.find(L => t > L.start + .04 && t < L.end - .04);
  if (!L) return toast('Move the yellow line onto a clip first, then cut.');
  edit(() => { const cut = L.c.in + snapF(t - L.start) * spd(L.c), b = { ...L.c, id: uid(), in: cut }; L.c.out = cut; L.c.trans = null; E.clips.splice(L.i + 1, 0, b); sel = { type: 'clip', id: b.id }; });
  inspect();
}
function remove() {
  if (!selected()) return;
  if (activePt()) return dropPoint();
  const id = sel.id, ty = sel.type;
  edit(() => {
    if (ty === 'clip') E.clips = E.clips.filter(c => c.id !== id);
    if (ty === 'joint') selected().trans = null;
    if (ty === 'text') E.texts = E.texts.filter(c => c.id !== id);
    if (ty === 'music') E.music = E.music.filter(c => c.id !== id);
    if (ty === 'cap') for (const k in E.caps) E.caps[k] = E.caps[k].filter(c => c.id !== id);
  });
  select(null); renderBin();
}
function trim(end) { // removes what is before (or after) the yellow line
  const o = selected(), min = .1;
  if (o && sel.type === 'text' && t > o.start + min && t < o.end - min) return edit(() => { if (end) o.end = t; else o.start = t; });
  if (o && sel.type === 'music' && t > o.start + min && t < o.start + o.out - o.in - min) return edit(() => { const cut = o.in + t - o.start; if (end) o.out = cut; else { o.in = cut; o.start = t; } });
  const L = LAY.find(L => t > L.start + .04 && t < L.end - .04);
  if (!L) return toast('Move the yellow line onto a clip first.');
  pause();
  edit(() => { const cut = snapF(t - L.start) * spd(L.c); if (end) L.c.out = L.c.in + cut; else if (M(L.c.media)?.kind === 'image') L.c.out -= cut; else L.c.in += cut; });
  if (!end) seek(LAY[L.i].start);
  inspect();
}
function duplicate() {
  const o = selected(), ty = sel?.type;
  if (!o || !['clip', 'text', 'music'].includes(ty)) return toast('Select a clip, text or music first.');
  const n = { ...JSON.parse(JSON.stringify(o)), id: uid() };
  edit(() => {
    if (ty === 'clip') { o.trans = null; E.clips.splice(E.clips.indexOf(o) + 1, 0, n); }
    if (ty === 'text') { n.y = n.y > .8 ? n.y - .1 : n.y + .1; E.texts.push(n); }
    if (ty === 'music') { n.start = snapF(o.start + o.out - o.in); E.music.push(n); }
  });
  select(ty, n.id);
}
const loud = new Map(); // volumes to go back to after muting
function mute() {
  const o = sel?.type === 'music' || sel?.type === 'clip' ? selected() : clipHere();
  if (!o || !M(o.media)?.audio && M(o.media)?.kind !== 'audio') return toast('Select a clip with sound, or music, first.');
  edit(() => { if (o.vol) { loud.set(o.id, o.vol); o.vol = 0; } else o.vol = loud.get(o.id) || 1; });
  inspect();
}
const clipHere = () => LAY.find(L => t >= L.start && t < L.end)?.c || LAY.at(-1)?.c;
function onClip(fn) { // uses the selected clip, or the one under the yellow line
  const o = sel?.type === 'clip' ? selected() : clipHere(); if (!o) return toast('Add a video or photo first.');
  if (sel?.type !== 'clip') select('clip', o.id);
  fn(o);
}
const times = v => +(+v).toFixed(2) + 'x', SPEEDS = [.25, .5, .75, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.75, 2, 2.5, 3, 4];
function setSpeed(clips, v, key) { // the yellow line stays on the same picture
  const at = activeClips()[0], src = at && toSrc(at, t);
  edit(() => {
    clips.forEach(c => { c.speed = v; }); layout();
    if (at) t = clamp(snapF(toTl(LAY[at.i], src)), 0, TOTAL);
  }, key);
}
function faster(by) {
  onClip(o => {
    if (M(o.media)?.kind !== 'video') return toast('Speed works on videos. For a photo, change its length.');
    const v = by > 0 ? SPEEDS.find(s => s > spd(o) + .001) : SPEEDS.filter(s => s < spd(o) - .001).at(-1);
    if (v) setSpeed([o], v); openTab('clip');
  });
}
function speedPanel(o) {
  const marks = [], show = () => { out.textContent = times(spd(o)); bar.value = spd(o); marks.forEach(([b, v]) => b.setAttribute('aria-pressed', String(spd(o) === v))); };
  const out = h('output'), bar = h('input', { type: 'range', id: 'speed', min: .25, max: 4, step: .05, value: spd(o), oninput: e => { setSpeed([o], +e.target.value, 'speed' + o.id); show(); } });
  const quick = h('div', { className: 'seg', role: 'group', ariaLabel: 'Quick speeds' }, [.5, 1, 1.3, 1.5, 2].map(v => { const b = h('button', { onclick: () => { setSpeed([o], v); show(); } }, times(v)); marks.push([b, v]); return b; }));
  const all = E.clips.filter(c => M(c.media)?.kind === 'video'); show();
  return [F('Speed', bar, out), h('div', { className: 'f' }, quick), all.length > 1 ? h('div', { className: 'stack', style: { marginBottom: '18px' } },
    h('button', { onclick: () => { setSpeed(all, spd(o)); toast('All video clips now play at ' + times(spd(o)) + '.'); } }, 'Use this speed on all clips')) : null].filter(Boolean);
}
function openTab(tab) { onClip(o => {
  if (tab === 'pos') { const L = LAY.find(L => L.c === o); if (t < L.start || t >= L.end) { pause(); seek(L.start + L.n / E.fps / 2); } } // work on a picture you can see
  clipTab = tab; showOriginal = false; inspect(); $('#inspector').scrollTop = 0; draw(); }); }
function transition() { onClip(o => E.clips.at(-1) === o ? toast('A transition goes between two clips. Select an earlier one.') : select('joint', o.id)); }
function jump(by) { // to the previous or next cut
  const pts = [...LAY.map(L => L.start), TOTAL], gap = .5 / E.fps, to = by < 0 ? pts.filter(p => p < t - gap).at(-1) : pts.find(p => p > t + gap);
  if (to == null) return;
  pause(); seek(to); const x = X(t); if (x < 0 || x > tl.clientWidth) { scroll = t * pps - tl.clientWidth / 3; clampScroll(); drawTimeline(); }
}
const KEYS = [
  ['Play and move', [['Space or K', 'Play or pause'], ['F', 'Full screen'], ['← →', 'One frame'], ['Shift + ← →', 'One second'], ['↑ ↓', 'Previous or next cut'], ['Home, End', 'Start or end']]],
  ['Edit', [['S', 'Cut at the yellow line'], ['Q', 'Remove what is before the line'], ['W', 'Remove what is after the line'], ['Delete', 'Delete selected'], ['Ctrl + D', 'Duplicate'], ['Ctrl + ← →', 'Move clip earlier or later'], ['M', 'Mute or unmute'], ['Shift + < >', 'Slower or faster'], ['P', 'Volume point at the line'], ['Ctrl + Z', 'Undo'], ['Ctrl + Shift + Z', 'Redo']]],
  ['Add', [['Ctrl + I', 'Import files'], ['T', 'Text'], ['C', 'Captions'], ['Shift + C', 'One caption by hand'], ['X', 'Transition after clip']]],
  ['Clip', [['1', 'Clip settings'], ['2', 'Colors'], ['3', 'Zoom, crop and position'], ['O', 'Show original'], ['R', 'Reset colors']]],
  ['View and project', [['- +', 'Zoom the timeline'], ['Shift + Z', 'Show the whole video'], ['H', 'Hide or show the left menu'], ['G', 'Safe area for Reels and TikTok'], ['Esc', 'Leave a text box, or deselect'], ['Ctrl + S', 'Save now'], ['Ctrl + E', 'Export'], ['?', 'This list']]]];
function keysBox() {
  pause();
  $('#dlg').replaceChildren(h('h2', {}, 'Keyboard shortcuts'), h('div', { className: 'keys' }, KEYS.map(([name, list]) => h('section', {}, h('h3', {}, name), list.map(([k, what]) => h('div', {}, h('span', {}, what), h('kbd', {}, k)))))),
    h('div', { className: 'row' }, h('button', { className: 'primary', onclick: () => $('#dlg').close() }, 'Close')));
  $('#dlg').classList.add('wide'); $('#dlg').addEventListener('close', () => $('#dlg').classList.remove('wide'), { once: true }); $('#dlg').showModal();
}
function addText(look) {
  if (!TOTAL) return toast('Add a video or photo first.');
  const s = Math.min(t, Math.max(0, TOTAL - .5)), o = { id: uid(), text: 'Your text', start: snapF(s), end: snapF(Math.min(TOTAL, s + 3)), x: .5, y: E.h > E.w ? .25 : .5, size: E.h > E.w ? 10 : 9, font: 'Montserrat', color: '#ffffff', style: 'plain', anim: 'fade' };
  if (look?.set) Object.assign(o, look.set, { size: Math.round(o.size * look.k * 2) / 2 });
  edit(() => E.texts.push(o)); select('text', o.id); seek(o.start + Math.min(.4, (o.end - o.start) / 2)); $('#inspector textarea')?.select();
}
function addCap() {
  const L = LAY.find(L => t >= L.start && t < L.end); if (!L) return toast('Move the yellow line onto a clip first.');
  if (M(L.c.media)?.kind !== 'video') return toast('Captions follow a video. Use Text for photos.');
  const s = toSrc(L, t), list = E.caps[L.c.media] || [];
  const next = list.filter(c => c.s > s).reduce((a, c) => Math.min(a, c.s), L.c.out), e = Math.min(next, s + 2 * spd(L.c));
  if (list.some(c => s >= c.s && s < c.e) || e - s < .15) return toast('There is already a caption here.');
  const cap = { id: uid(), s, e, text: 'Caption' };
  edit(() => { (E.caps[L.c.media] ||= []).push(cap); E.caps[L.c.media].sort((a, b) => a.s - b.s); }); select('cap', cap.id); $('#inspector textarea')?.select();
}

/* ---------- inspector ---------- */
const F = (label, el, out) => h('label', { className: 'f' }, h('span', {}, label, out), el);
function range(label, get, set, min, max, stepv, show) {
  const out = h('output', {}, show(get()));
  return F(label, h('input', { type: 'range', min, max, step: stepv, value: get(), oninput: e => { edit(() => set(+e.target.value), 'r' + label + sel?.id); out.textContent = show(get()); } }), out);
}
function choice(label, cls, opts, get, set) {
  return h('div', { className: 'f' }, h('span', {}, label), h('div', { className: cls, role: 'group', ariaLabel: label }, opts.map(([v, n]) =>
    h('button', { ariaPressed: String(get() === v), onclick: () => { edit(() => set(v)); inspect(); } }, n))));
}
function colors(label, get, set) {
  const cs = ['#ffffff', '#111111', '#f5c542', '#ff5a4f', '#4fd1a5', '#5aa9ff'];
  return h('div', { className: 'f' }, h('span', {}, label), h('div', { className: 'sw' }, cs.map(c => h('button', { style: { background: c }, ariaLabel: 'Color ' + c, ariaPressed: String(get() === c), onclick: () => { edit(() => set(c)); inspect(); } })),
    h('button', { className: 'more', title: 'Another color', ariaLabel: 'Another color', ariaHasPopup: 'dialog', onclick: e => {
      const b = e.currentTarget;
      openPicker(b, get(), v => { edit(() => set(v), 'color' + label); b.firstChild.style.background = v; b.parentElement.querySelectorAll('[aria-pressed]').forEach((x, i) => x.setAttribute('aria-pressed', String(cs[i] === v))); });
    } }, h('i', { style: { background: get() } }))));
}
const pct = v => Math.round(v * 100) + '%', sec = v => (+v).toFixed(1) + ' s';
const fontPick = o => F('Font', h('select', { onchange: attempt(async e => { const v = e.target.value; await loadFont(v); edit(() => o.font = v); }) }, FONTS.map(f => h('option', { value: f, selected: o.font === f, style: { fontFamily: f } }, f))));
const tool = (ic, title, fn, disabled = false) => h('button', { className: 'icon', title, ariaLabel: title.replace(/ \(.*/, ''), disabled, onclick: fn }, icon(ic));
const tools = (...b) => h('div', { className: 'tools' }, ...b);
const looks = [['plain', 'Plain'], ['outline', 'Outline'], ['box', 'Box']];
/* ---------- library, on the left ---------- */
let lib = 'media';
const LIBS = [['media', 'media', 'Media'], ['text', 'text', 'Text'], ['caps', 'caps', 'Captions'], ['trans', 'transition', 'Transitions']];
const TEXTS = [
  { name: 'Simple', k: 1, set: { font: 'Montserrat', style: 'plain' } }, { name: 'Outline', k: 1, set: { font: 'Montserrat', style: 'outline' } },
  { name: 'Label', k: .8, set: { font: 'Montserrat', style: 'box' } }, { name: 'BIG TITLE', k: 1.5, set: { font: 'Anton', style: 'plain', anim: 'slide' } },
  { name: 'Yellow', k: 1.2, set: { font: 'Anton', style: 'outline', color: '#f5c542' } }, { name: 'Handwritten', k: 1.2, set: { font: 'Caveat Brush', style: 'plain' } },
  { name: 'عنوان', k: 1.1, set: { font: 'Cairo', style: 'outline' } }, { name: 'نص مميز', k: .9, set: { font: 'Cairo', style: 'box', color: '#f5c542' } }];
let libOn = !localStorage.libHidden;
function showLib(on) { libOn = on; localStorage.libHidden = on ? '' : '1'; renderLib(); }
function openLib(name) { lib = name; if (!libOn) showLib(true); renderLib(); $('#lib').scrollTop = 0; }
function renderLib() {
  if (!E) return;
  $('#rail').replaceChildren(...LIBS.map(([k, ic, name]) => h('button', { ariaPressed: String(libOn && lib === k), onclick: () => libOn && lib === k ? showLib(false) : openLib(k) }, icon(ic), name)),
    h('span', { className: 'grow' }), h('button', { id: 'libtoggle', title: (libOn ? 'Hide' : 'Show') + ' the menu (H)', ariaLabel: (libOn ? 'Hide' : 'Show') + ' the menu', onclick: () => showLib(!libOn) }, icon(libOn ? 'hide' : 'show')));
  $('#editor').classList.toggle('nolib', !libOn);
  $('#lib-media').hidden = lib !== 'media'; const box = $('#lib-body'); box.hidden = lib === 'media';
  if (lib === 'media') return;
  if (lib === 'caps') return box.replaceChildren(...capPanel());
  if (lib === 'text') return box.replaceChildren(h('h2', {}, 'Text'), h('p', { className: 'hint' }, 'Click a style to add it at the yellow line.'), h('div', { className: 'cards' }, TEXTS.map(p =>
    h('button', { ariaLabel: 'Add text: ' + p.name, onclick: () => addText(p) }, h('span', { className: 'ts ' + p.set.style, dir: 'auto', style: { fontFamily: p.set.font, '--c': 0, color: p.set.color || '#fff' } }, p.name)))));
  const c = joint(), now = c?.trans?.type ?? null;
  box.replaceChildren(h('h2', {}, 'Transitions'), h('p', { className: 'hint' }, c ? 'Goes after the selected clip, or the one at the yellow line.' : 'Add at least two clips to the timeline first.'),
    h('div', { className: 'cards tr' }, [[null, 'None'], ...TRANS].map(([v, n]) => h('button', { disabled: !c, ariaPressed: String(!!c && now === v), onclick: () => { const c = joint(); if (c) { setTrans(c, v); select('joint', c.id); } } }, h('span', { className: 'demo ' + (v || 'none') }, h('i'), h('b')), n))),
    ...(E.clips.length > 2 && now ? [h('div', { className: 'stack' }, h('button', { onclick: () => { const { type, dur } = joint().trans; edit(() => E.clips.slice(0, -1).forEach(c => { c.trans = { type, dur }; })); inspect(); toast('This transition is now between all clips.'); } }, 'Use between all clips'))] : []));
}
function joint() { // the clip whose end a transition would go on
  if (E.clips.length < 2) return null;
  const o = sel?.type === 'clip' || sel?.type === 'joint' ? selected() : clipHere();
  return o === E.clips.at(-1) ? E.clips.at(-2) : o;
}
function setTrans(o, v) {
  edit(() => { o.trans = v ? { type: v, dur: o.trans?.dur || .5 } : null; });
  const L = LAY.find(L => L.c === o); if (v && L) setTimeout(() => { seek(L.end - L.tf / E.fps - .5); play(); }, 0);
}
function inspect() { showSettings(); if (lib === 'caps' || lib === 'trans') renderLib(); }
function showSettings() {
  closePicker();
  if (!E) return;
  const o = selected(), box = $('#inspector'), kids = [];
  const del = n => tool('trash', n + ' (Delete)', remove), dup = () => tool('copy', 'Duplicate (Ctrl+D)', duplicate), muteTool = o => tool(o.vol ? 'sound' : 'muted', o.vol ? 'Mute (M)' : 'Turn sound on (M)', mute);
  if (!o) { sel = null; return box.replaceChildren(...welcome()); }
  if (sel.type === 'clip') {
    const m = M(o.media) || {}, i = E.clips.indexOf(o);
    kids.push(h('h2', {}, m.kind === 'image' ? 'Photo' : 'Video clip'), h('div', { className: 'seg tabs', role: 'group', ariaLabel: 'Settings' }, [['clip', 'Clip'], ['pos', 'Crop'], ['color', 'Colors']].map(([v, n]) =>
      h('button', { ariaPressed: String(clipTab === v), onclick: () => { clipTab = v; showOriginal = false; inspect(); box.scrollTop = 0; draw(); } }, n))));
    if (clipTab === 'color') return box.replaceChildren(...kids, ...colorPanel(o, m));
    if (clipTab === 'pos') return box.replaceChildren(...kids, ...posPanel(o));
    if (m.kind === 'image') kids.push(range('Length', () => o.out - o.in, v => o.out = o.in + v, .5, 20, .1, sec));
    else if (m.audio) kids.push(range('Volume', () => o.vol, v => o.vol = v, 0, 1, .01, pct), ...pointPanel(o));
    if (m.kind === 'video') kids.push(...speedPanel(o));
    kids.push(tools(tool('left', 'Move earlier (Ctrl + left arrow)', () => moveClip(-1), !i), tool('right', 'Move later (Ctrl + right arrow)', () => moveClip(1), i === E.clips.length - 1),
      tool('transition', 'Transition after this clip (X)', () => select('joint', o.id), i === E.clips.length - 1), m.audio ? muteTool(o) : null, dup(), del('Delete clip')));
  }
  if (sel.type === 'joint') {
    kids.push(h('h2', {}, 'Transition'), h('p', { className: 'hint' }, o.trans ? TRANS.find(x => x[0] === o.trans.type)?.[1] : 'Pick a style on the left.'));
      if (o.trans) kids.push(range('Length', () => o.trans.dur, v => o.trans.dur = v, .2, 2, .1, sec), h('p', { className: 'hint' }, 'A transition can use at most half of each clip.'), tools(tool('trash', 'Remove transition (Delete)', remove)));
  }
  if (sel.type === 'text') kids.push(h('h2', {}, 'Text'), F('Words', h('textarea', { value: o.text, dir: 'auto', oninput: e => edit(() => o.text = e.target.value, 'words') })), fontPick(o),
    range('Size', () => o.size, v => o.size = v, 3, 25, .5, v => v), colors('Color', () => o.color, v => o.color = v), choice('Look', 'seg', looks, () => o.style, v => o.style = v),
    choice('Appears with', 'seg', [['none', 'Nothing'], ['fade', 'Fade'], ['slide', 'Slide up']], () => o.anim, v => o.anim = v), h('p', { className: 'hint' }, 'Drag the text on the picture to move it.'), tools(dup(), del('Delete text')));
  if (sel.type === 'music') kids.push(h('h2', {}, 'Music'), h('p', { className: 'hint' }, M(o.media)?.name || ''), range('Volume', () => o.vol, v => o.vol = v, 0, 1, .01, pct), ...pointPanel(o), range('Fade in', () => o.fi, v => o.fi = v, 0, 5, .1, sec), range('Fade out', () => o.fo, v => o.fo = v, 0, 5, .1, sec), tools(muteTool(o), dup(), del('Delete music')));
  if (sel.type === 'cap') kids.push(h('h2', {}, 'Caption'), F('Words', h('textarea', { value: o.text, dir: 'auto', oninput: e => edit(() => { o.text = e.target.value; }, 'capwords') })), h('div', { className: 'stack' }, h('button', { onclick: () => openLib('caps') }, 'Style all captions')), tools(del('Delete caption')));
  box.replaceChildren(...kids);
}
let clipTab = 'clip';
function colorPanel(o, m) {
  // o.color is always replaced, never changed in place: clips made by cutting share it
  const val = k => o.color?.[k] || 0, rows = [], marks = [];
  const mark = () => { marks.forEach(([b, c]) => b.setAttribute('aria-pressed', String((gradeKey(o.color) || gradeKey({})) === gradeKey(c)))); reset.disabled = !gradeOn(o.color); };
  const orig = on => { showOriginal = on; cmp.setAttribute('aria-pressed', String(on)); };
  const put = (c, key) => { orig(false); edit(() => o.color = gradeOn(c) ? c : null, key); rows.forEach(f => f()); mark(); };
  const cmp = h('button', { className: 'toggle icon', title: 'Show original (O)', ariaLabel: 'Show original', id: 'cmp', ariaPressed: String(showOriginal), onclick: () => { orig(!showOriginal); draw(); } }, icon('eye')), reset = h('button', { className: 'icon', title: 'Reset colors (R)', ariaLabel: 'Reset colors', id: 'creset', onclick: () => put(null) }, icon('reset'));
  const sliders = GRADE_SLIDERS.map(([k, name, min]) => {
    const set = v => put({ ...o.color, [k]: clamp(Math.round(v) || 0, min, 100) }, 'grade' + k + o.id);
    const bar = h('input', { type: 'range', min, max: 100, step: 1, value: val(k), title: 'Double-click to reset', ariaLabel: name, oninput: e => set(+e.target.value), ondblclick: () => set(0) });
    const box = h('input', { type: 'number', min, max: 100, value: val(k), ariaLabel: name + ' value', oninput: e => set(+e.target.value), onblur: () => { box.value = val(k); } });
    rows.push(() => { bar.value = val(k); if (document.activeElement !== box) box.value = val(k); });
    return h('div', { className: 'f' }, h('span', {}, name, box), bar);
  });
  const looksRow = h('div', { className: 'looks', role: 'group', ariaLabel: 'Looks' }, GRADES.map(([name, c]) => {
    const b = h('button', { onclick: () => put({ ...c }) }, h('canvas', { width: 96, height: 72 }), name); marks.push([b, c]); return b;
  }));
  const im = m.tiles ? strip(m) : null, paint = () => { // a small sample of this clip in each look
    const tw = im.naturalWidth / m.tiles, th = im.naturalHeight, n = m.kind === 'image' ? 0 : clamp(Math.floor((o.in + o.out) / 2 / m.step), 0, m.tiles - 1), k = Math.max(96 / tw, 72 / th);
    const small = h('canvas', { width: 96, height: 72 }); small.getContext('2d').drawImage(im, n * tw, 0, tw, th, (96 - tw * k) / 2, (72 - th * k) / 2, tw * k, th * k);
    for (const [b, c] of marks) b.firstChild.getContext('2d').drawImage(gradeOn(c) ? graded(small, 96, 72, c) : small, 0, 0, 96, 72);
  };
  if (im) { if (im.naturalWidth) paint(); else im.addEventListener('load', paint, { once: true }); }
  mark();
  return [looksRow, h('div', { className: 'tools', style: { marginBottom: '18px' } }, cmp, reset), ...sliders,
    E.clips.length > 1 ? h('div', { className: 'stack' }, h('button', { onclick: () => { edit(() => E.clips.forEach(c => { c.color = o.color ? { ...o.color } : null; })); toast('All clips now have these colors. Undo brings the old ones back.'); } }, 'Use on all clips')) : null].filter(Boolean);
}
function moveClip(by) {
  const o = selected(); if (!o || sel.type !== 'clip') return;
  const i = E.clips.indexOf(o), to = i + by; if (to < 0 || to >= E.clips.length) return;
  edit(() => { E.clips.splice(i, 1); E.clips.splice(to, 0, o); }); inspect();
  const L = LAY[to]; if (X(L.start) < 0 || X(L.end) > tl.clientWidth) { scroll = L.start * pps - tl.clientWidth / 3; clampScroll(); drawTimeline(); }
}
function welcome() {
  return [h('h2', {}, 'Project'), choice('Format', 'formatpick', FORMATS.map(f => [f.key, f.name + ' ' + f.key]), formatKey, setFormat),
    h('p', { className: 'hint' }, E.clips.length ? 'Click anything in the timeline to change it. Right-click it for more.' : media.length ? 'Double-click a file to add it to the timeline.' : 'Start by importing a video.')];
}
let capJob = null, capOpts = { lang: 'auto', model: 'small' };
function capPanel() {
  const s = E.capStyle, any = Object.values(E.caps).some(c => c.length), set = (k, v) => { s[k] = v; };
  const gen = capJob ? h('div', {}, h('p', { className: 'hint', id: 'capmsg' }, capJob.message), h('div', { className: 'bar' }, h('i', { id: 'capbar', style: { width: capJob.progress * 100 + '%' } })), h('button', { onclick: attempt(() => api('DELETE', 'job/' + capJob.id)) }, 'Stop'))
    : h('div', {}, F('Spoken language', h('select', { onchange: e => capOpts.lang = e.target.value }, LANGS.map(([v, n]) => h('option', { value: v, selected: capOpts.lang === v }, n)))),
      F('Accuracy', h('select', { onchange: e => capOpts.model = e.target.value }, h('option', { value: 'small', selected: capOpts.model === 'small' }, 'Better, slower'), h('option', { value: 'base', selected: capOpts.model === 'base' }, 'Faster, less memory'))),
      h('div', { className: 'stack' }, h('button', { className: any ? '' : 'primary', onclick: attempt(makeCaps) }, any ? 'Make captions again' : 'Make captions'), h('button', { onclick: addCap }, 'Add one by hand'),
        any ? h('button', { onclick: saveSrt }, 'Download captions (.srt)') : null));
  return [h('h2', {}, 'Captions'), gen, h('h2', { style: { marginTop: '22px' } }, 'Style'), fontPick(s), range('Size', () => s.size, v => set('size', v), 3, 16, .5, v => v), range('Height on screen', () => s.y, v => set('y', v), .05, .95, .01, pct),
    colors('Color', () => s.color, v => set('color', v)), choice('Look', 'seg', looks, () => s.style, v => set('style', v)), choice('Highlight each spoken word', 'seg', [[true, 'On'], [false, 'Off']], () => s.words, v => set('words', v)), s.words ? colors('Highlight color', () => s.hi, v => set('hi', v)) : null].filter(Boolean);
}
async function makeCaps() {
  const by = {};
  for (const c of E.clips) { const m = M(c.media); if (m?.kind === 'video' && m.audio) { const r = by[c.media] ||= { media: c.media, in: c.in, out: c.out }; r.in = Math.min(r.in, c.in); r.out = Math.max(r.out, c.out); } }
  const ranges = Object.values(by); if (!ranges.length) throw new Error('Add a video with sound to the timeline first.');
  const id = pid;
  capJob = { id: (await api('POST', `p/${id}/captions`, { ranges, ...capOpts })).job, message: 'Starting', progress: 0 }; inspect();
  try {
    const j = await waitJob(capJob.id, j => { Object.assign(capJob, { message: j.message, progress: j.progress }); if ($('#capmsg')) { $('#capmsg').textContent = j.message; $('#capbar').style.width = j.progress * 100 + '%'; } });
    if (pid !== id || j.status === 'cancelled') return;
    let n = 0;
    edit(() => { for (const [mid, r] of Object.entries(j.result)) { const g = groupWords(r.words); n += g.length; E.caps[mid] = [...(E.caps[mid] || []).filter(c => c.e <= r.in || c.s >= r.out), ...g].sort((a, b) => a.s - b.s); } });
    toast(n ? 'Captions are ready. Click one to fix a word.' : 'No speech was found in these clips.');
  } finally { capJob = null; if (E) inspect(); }
}
function groupWords(words) {
  const tall = E.h > E.w, maxC = tall ? 20 : 42, maxW = tall ? 4 : 9, out = []; let g = [];
  const flush = () => { if (g.length) out.push({ id: uid(), s: g[0].s, e: Math.max(g[g.length - 1].e, g[0].s + .2), text: g.map(w => w.w).join(' '), words: g.map(w => ({ s: w.s, e: w.e })) }); g = []; };
  for (const w0 of words) {
    const w = { ...w0, w: w0.w.replace(/\s+/g, '') }, p = g[g.length - 1];
    if (p && (g.length >= maxW || g.map(x => x.w).join(' ').length + w.w.length + 1 > maxC || w.s - p.e > .6 || /[.!?؟]$/.test(p.w))) flush();
    g.push(w);
  }
  flush();
  for (let i = out.length - 1; i > 0; i--) { // don't leave a single word alone on screen
    const a = out[i - 1], c = out[i];
    if (c.words.length === 1 && a.words.length > 1 && c.s - a.e < .4 && !/[.!?؟]$/.test(a.text)) { a.text += ' ' + c.text; a.words.push(...c.words); a.e = c.e; out.splice(i, 1); }
  }
  out.forEach((c, i) => { const n = out[i + 1]; if (n && n.s - c.e < .35) c.e = n.s; }); // no flicker in short pauses
  return out;
}
async function waitJob(id, on) {
  for (;;) { const j = await api('GET', 'job/' + id); on(j); if (j.status === 'error') throw new Error(j.message); if (j.status !== 'running') return j; await new Promise(r => setTimeout(r, 500)); }
}
function saveSrt() {
  const T = s => { const ms = Math.round(s * 1000), p = (n, l = 2) => String(n).padStart(l, '0'); return `${p(Math.floor(ms / 3.6e6))}:${p(Math.floor(ms / 6e4) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`; };
  const s = capsNow().map((c, i) => `${i + 1}\n${T(c.start)} --> ${T(c.end)}\n${c.cap.text}\n`).join('\n');
  const a = h('a', { href: URL.createObjectURL(new Blob([s], { type: 'text/plain' })), download: E.name.replace(/[^\p{L}\p{N} _-]/gu, '-') + '.srt' }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/* ---------- timeline ---------- */
const tl = $('#tl'), tx = tl.getContext('2d'), RULER = 26;
let CLIPH = clamp(+localStorage.clipHeight || 72, 44, 130);
const MUSH = 50, picH = m => m?.audio ? Math.round(CLIPH * .5) : CLIPH, jointY = () => rows.clip.y + CLIPH * .36;
/* Where the sound of a clip (or music) is drawn. Music works like a clip that starts at o.start. */
function soundBox(L, type) {
  const b = type === 'music' ? { y: rows.music.y + rows.music.p[E.music.indexOf(L.c)] * MUSH + 22, h: MUSH - 32 } : { y: rows.clip.y + picH(M(L.c.media)) + 6, h: CLIPH - picH(M(L.c.media)) - 12 };
  return { ...b, x: X(L.start), w: (L.end - L.start) * pps, at: v => b.y + (1 - v) * b.h };
}
const musL = o => ({ c: o, start: o.start, end: musEnd(o) });
function drawSound(L, type) {
  const o = L.c, on = sel?.id === o.id && sel.type === type; if (!hasSound(o) || (!on && !o.pts?.length)) return;
  const b = soundBox(L, type), pts = (o.pts || []).filter(p => p.t >= o.in - .001 && p.t <= o.out + .001); if (b.x > tl.clientWidth || b.x + b.w < 0 || b.w < 8) return;
  tx.save(); tx.lineJoin = 'round'; tx.beginPath(); tx.moveTo(b.x + 2, b.at(gain(o, o.in))); for (const p of pts) tx.lineTo(X(toTl(L, p.t)), b.at(p.v)); tx.lineTo(b.x + b.w - 3, b.at(gain(o, o.out)));
  tx.strokeStyle = '#000a'; tx.lineWidth = 4; tx.stroke(); tx.strokeStyle = o.vol ? '#f5c542' : '#a5a5ad'; tx.lineWidth = 1.8; tx.stroke();
  if (on) (o.pts || []).forEach((p, i) => {
    if (!pts.includes(p)) return;
    const x = X(toTl(L, p.t)), y = b.at(p.v), act = ptSel?.id === o.id && ptSel.i === i;
    tx.beginPath(); tx.arc(x, y, act ? 5.5 : 4.5, 0, 7); tx.fillStyle = act ? '#fff' : '#f5c542'; tx.fill(); tx.strokeStyle = '#17181a'; tx.lineWidth = 1.5; tx.stroke();
    if (act && drag?.kind === 'pt') { const s = pct(p.v), w = 40, bx = clamp(x - w / 2, 2, tl.clientWidth - w - 2), by = b.y - 28; rr(bx, by, w, 19); tx.fillStyle = '#fff'; tx.fill(); tx.fillStyle = '#111'; tx.font = '600 12px Figtree, sans-serif'; tx.textAlign = 'center'; tx.textBaseline = 'middle'; tx.fillText(s, bx + w / 2, by + 10); tx.textAlign = 'left'; }
  });
  tx.restore();
}
function hitSound(x, y) { // only on the selected clip, so other clips are still easy to pick up
  const o = selected(), type = sel?.type; if (!o || (type !== 'clip' && type !== 'music') || !hasSound(o)) return null;
  const L = type === 'music' ? musL(o) : LAY.find(L => L.c === o); if (!L) return null;
  const b = soundBox(L, type); if (x < b.x - 6 || x > b.x + b.w + 6 || y < b.y - 9 || y > b.y + b.h + 9) return null;
  let i = -1, best = 9; (o.pts || []).forEach((p, k) => { if (p.t < o.in - .001 || p.t > o.out + .001) return; const d = Math.hypot(X(toTl(L, p.t)) - x, b.at(p.v) - y); if (d < best) { best = d; i = k; } });
  if (i >= 0) return { type, o, L, i, kind: 'pt' };
  return x > b.x + 8 && x < b.x + b.w - 8 && Math.abs(b.at(gain(o, toSrc(L, S(x)))) - y) < 6 ? { type, o, L, kind: 'line' } : null;
}
let pps = 60, scroll = 0, minP = 1, rows = {}, drag = null, dropAt = null;
const strips = new Map(), waves = new Map();
const X = s => 10 + s * pps - scroll, S = x => (x - 10 + scroll) / pps;
function strip(m) { let s = strips.get(m.id); if (!s) { s = new Image(); s.onload = () => drawTimeline(); s.src = cacheUrl(m, 'jpg'); strips.set(m.id, s); } return s; }
function wave(m) { let w = waves.get(m.id); if (w === undefined) { waves.set(m.id, null); fetch(cacheUrl(m, 'json')).then(r => r.ok ? r.json() : []).then(j => { waves.set(m.id, j); drawTimeline(); }).catch(() => { }); } return w; }
function pack(list, end) { const ends = []; return list.map(o => { let r = ends.findIndex(e => e <= o.start + .001); if (r < 0) r = ends.length; ends[r] = end(o); return r; }).concat([Math.max(1, ends.length)]); }
const musEnd = o => o.start + o.out - o.in, extent = () => Math.max(TOTAL, 1);
/* The smallest zoom follows the length of the video: the whole video can shrink to a fifth of the timeline. */
const fitP = () => ((tl.clientWidth || 900) - 60) / extent();
function zoomLimits() { minP = Math.min(60, fitP() / 5); $('#zoom').value = Math.log(pps / minP) / Math.log(400 / minP) * 100; }
function setZoom(p, atX) { zoomLimits(); const s = S(atX); pps = clamp(p, minP, 400); scroll = s * pps + 10 - atX; clampScroll(); zoomLimits(); drawTimeline(); }
function clampScroll() { scroll = clamp(scroll, 0, Math.max(0, extent() * pps - tl.clientWidth + 120)); }
function fitZoom() { layout(); scroll = 0; setZoom(Math.min(120, fitP()), 10); }
function placeRows() {
  const tp = pack(E.texts, o => o.end), mp = pack(E.music, musEnd), tn = tp.pop(), mn = mp.pop(); let y = RULER + 4;
  // only rows with something in them take up room, which leaves more for the picture
  const th = E.texts.length ? 26 * tn : 0, ch = capsNow().length ? 26 : 0, mh = E.music.length ? MUSH * mn : 0;
  rows = { text: { y, h: th, p: tp }, cap: { y: y += th && th + 4, h: ch }, clip: { y: y += ch && ch + 4, h: CLIPH }, music: { y: y += CLIPH + 6, h: mh, p: mp } };
  const H = Math.max(y + mh + 8, 132), W = tl.parentElement.clientWidth, d = devicePixelRatio || 1;
  if (tl.width !== Math.round(W * d) || tl.height !== Math.round(H * d)) { tl.width = W * d; tl.height = H * d; tl.style.height = H + 'px'; $('#lanes').style.height = H + 'px'; fitView(); }
  $('#lanes').querySelectorAll('div').forEach(el => { const r = rows[el.dataset.k]; el.style.top = r.y + 'px'; el.style.height = r.h + 'px'; el.hidden = !r.h; });
}
function rr(x, y, w, hh, r = 5) { tx.beginPath(); tx.roundRect(x, y, Math.max(1, w), hh, Math.min(r, Math.max(1, w) / 2)); }
function label(s, x, y, w, color) { if (w < 24) return; tx.save(); tx.beginPath(); tx.rect(x, 0, w - 6, 9999); tx.clip(); tx.fillStyle = color; tx.font = '400 12px Figtree, Cairo, Ubuntu, sans-serif'; tx.textBaseline = 'middle'; tx.fillText(s, Math.max(x + 7, 6), y); tx.restore(); }
function peaks(m, o, x, y, w, hh, color) {
  const d = wave(m); if (!d || !d.length) return; tx.fillStyle = color;
  const from = o.in, sp = spd(o) / pps, a = Math.max(0, Math.floor(-x / 3)) * 3, b = Math.min(w, tl.clientWidth - x);
  for (let i = a; i < b; i += 3) { const i0 = Math.floor((from + i * sp) * 20), i1 = Math.max(i0 + 1, Math.floor((from + (i + 3) * sp) * 20)); let v = 0; for (let k = i0; k < i1 && k < d.length; k++) if (d[k] > v) v = d[k]; const q = Math.max(1, v / 99 * hh * (.2 + .8 * o.vol * gain(o, from + i * sp))); tx.fillRect(x + i, y + hh - q, 2, q); }
}
function drawTimeline(follow) {
  if (!E) return;
  placeRows();
  const d = devicePixelRatio || 1, W = tl.clientWidth, H = tl.height / d;
  if (follow && playing && (X(t) > W - 40 || X(t) < 0)) { scroll = t * pps - 60; clampScroll(); }
  tx.setTransform(d, 0, 0, d, 0, 0); tx.clearRect(0, 0, W, H);
  tx.fillStyle = '#ffffff08'; for (const k in rows) if (rows[k].h) { tx.beginPath(); tx.roundRect(4, rows[k].y, W - 8, rows[k].h, 7); tx.fill(); }
  const unit = [.1, .5, 1, 2, 5, 10, 30, 60, 120, 300, 600, 1200, 1800, 3600].find(u => u * pps >= 64) || 7200;
  tx.font = '400 11px Figtree, sans-serif'; tx.textBaseline = 'middle';
  for (let s = Math.max(0, Math.floor(S(0) / unit)) * unit; X(s) < W; s += unit) { tx.fillStyle = '#4a4d54'; tx.fillRect(X(s), 6, 1, 9); tx.fillStyle = '#a3a6ad'; tx.fillText(unit < 1 ? fmt(s) : fmt(s).slice(0, -2), X(s) + 4, 10); }
  const on = (x, w) => x + w > 0 && x < W, mark = id => sel && sel.id === id && sel.type !== 'joint';
  const chip = (o, x, w, y, hh, bg, text) => { if (!on(x, w)) return; rr(x, y, w - 1, hh); tx.fillStyle = bg; tx.fill(); label(text, x, y + hh / 2 + 1, w, '#fff'); if (mark(o.id)) { rr(x + 1, y + 1, w - 3, hh - 2); tx.strokeStyle = '#fff'; tx.lineWidth = 2; tx.stroke(); } };
  E.texts.forEach((o, i) => chip(o, X(o.start), (o.end - o.start) * pps, rows.text.y + rows.text.p[i] * 26 + 2, 22, '#2f7a72', o.text));
  for (const c of capsNow()) chip(c.cap, X(c.start), (c.end - c.start) * pps, rows.cap.y + 2, 22, '#7d4f6e', c.cap.text);
  for (const L of LAY) {
    const x = X(L.start), w = (L.end - L.start) * pps, y = rows.clip.y, m = M(L.c.media); if (!on(x, w)) continue;
    tx.save(); if (drag?.kind === 'move' && drag.o === L.c) tx.globalAlpha = .4;
    rr(x, y, w - 1, CLIPH); tx.fillStyle = '#33363c'; tx.fill(); tx.save(); tx.clip();
    const im = m && strip(m), ph = picH(m);
    if (im?.naturalWidth) { const tw = im.naturalWidth / m.tiles, dw = tw * ph / im.naturalHeight; for (let q = Math.max(0, Math.floor(-x / dw)) * dw; q < w && x + q < W; q += dw) { const k = m.kind === 'image' ? 0 : clamp(Math.floor((L.c.in + q / pps * spd(L.c)) / m.step), 0, m.tiles - 1); tx.drawImage(im, k * tw, 0, tw, im.naturalHeight, x + q, y, dw + .5, ph); } }
    if (m?.audio) peaks(m, L.c, x, y + ph + 3, w, CLIPH - ph - 6, '#8f939c');
    if (m && (w > 70 || spd(L.c) !== 1)) { const g = tx.createLinearGradient(0, y, 0, y + 24); g.addColorStop(0, '#000b'); g.addColorStop(1, '#0000'); tx.fillStyle = g; tx.fillRect(x, y, w, 24); label((spd(L.c) !== 1 ? times(spd(L.c)) + '  ' : '') + m.name, x, y + 10, w, '#fff'); }
    if (!m) label('Missing file', x, y + 20, w, '#ff8a7a');
    tx.restore(); if (mark(L.c.id)) { rr(x + 1, y + 1, w - 3, CLIPH - 2); tx.strokeStyle = '#fff'; tx.lineWidth = 2.5; tx.stroke(); } tx.restore();
  }
  LAY.slice(0, -1).forEach(L => { const x = X(L.end - L.tf / E.fps / 2), y = jointY(), act = sel?.type === 'joint' && sel.id === L.c.id; if (x < -20 || x > W + 20) return;
    if (L.tf) { tx.fillStyle = '#f5c54255'; tx.fillRect(X(L.end - L.tf / E.fps), rows.clip.y, L.tf / E.fps * pps, CLIPH); }
    if (!jointRoom(L)) return;
    rr(x - 9, y - 9, 18, 18, 5); tx.fillStyle = L.tf || act ? '#f5c542' : '#ededee'; tx.fill(); tx.strokeStyle = '#17181a'; tx.lineWidth = 2; tx.stroke(); tx.beginPath(); if (L.tf) { tx.moveTo(x - 4, y - 4); tx.lineTo(x + 4, y + 4); tx.moveTo(x + 4, y - 4); tx.lineTo(x - 4, y + 4); } else { tx.moveTo(x - 4, y); tx.lineTo(x + 4, y); tx.moveTo(x, y - 4); tx.lineTo(x, y + 4); } tx.stroke(); });
  E.music.forEach((o, i) => { const x = X(o.start), w = (o.out - o.in) * pps, y = rows.music.y + rows.music.p[i] * MUSH + 2; if (!on(x, w)) return; const m = M(o.media); rr(x, y, w - 1, MUSH - 4); tx.fillStyle = '#3c5f9c'; tx.fill(); tx.save(); tx.clip(); if (m) peaks(m, o, x, y + 18, w, MUSH - 25, '#86a6e0'); label(m?.name || 'Missing file', x, y + 9, w, '#fff'); tx.restore(); if (mark(o.id)) { rr(x + 1, y + 1, w - 3, MUSH - 6); tx.strokeStyle = '#fff'; tx.lineWidth = 2; tx.stroke(); } });
  if (E.music.some(o => musEnd(o) > TOTAL + .02) && TOTAL) { tx.fillStyle = '#141517b0'; tx.fillRect(X(TOTAL), rows.music.y, W, rows.music.h); }
  if (!E.clips.length) { tx.fillStyle = '#a3a6ad'; tx.font = '400 13px Figtree, sans-serif'; tx.fillText('Your clips go here', 20, rows.clip.y + CLIPH / 2); }
  LAY.forEach(L => drawSound(L, 'clip')); E.music.forEach(o => drawSound(musL(o), 'music'));
  if (dropAt != null) { tx.fillStyle = '#fff'; const x = dropAt < LAY.length ? X(LAY[dropAt].start) : X(TOTAL); tx.fillRect(x - 2, rows.clip.y - 3, 4, CLIPH + 6); }
  if (drag?.x != null) { // the clip being carried, held above the row so the drop place stays visible
    const m = M(drag.o.media), im = m && strip(m), w = 64, hh = 42, y = rows.clip.y - hh - 6, x = drag.x - w / 2;
    tx.save(); rr(x, y, w, hh, 6); tx.shadowColor = '#000'; tx.shadowBlur = 12; tx.fillStyle = '#33363c'; tx.fill(); tx.shadowBlur = 0; tx.save(); tx.clip();
    if (im?.naturalWidth) { const tw = im.naturalWidth / m.tiles, k = m.kind === 'image' ? 0 : clamp(Math.floor(drag.o.in / m.step), 0, m.tiles - 1), z = Math.max(w / tw, hh / im.naturalHeight); tx.drawImage(im, k * tw, 0, tw, im.naturalHeight, drag.x - tw * z / 2, y, tw * z, im.naturalHeight * z); }
    tx.restore(); tx.strokeStyle = '#f5c542'; tx.lineWidth = 2; tx.stroke(); tx.restore();
  }
  const px = X(t); tx.fillStyle = '#f5c542'; tx.fillRect(px - 1, 8, 2, H); tx.beginPath(); tx.moveTo(px - 7, 2); tx.lineTo(px + 7, 2); tx.lineTo(px, 14); tx.fill();
}
/* + buttons between clips would cover small clips, so they show only when there is room */
const jointRoom = L => Math.min(L.end - L.start, LAY[L.i + 1].end - LAY[L.i + 1].start) * pps >= 44;
function hit(x, y) {
  if (y < RULER) return { kind: 'seek' };
  const snd = hitSound(x, y); if (snd) return snd;
  const s = S(x), near = (a, b) => { const w = (b - a) * pps; if (w < 30) return 'move'; const g = Math.min(8, w / 3); return x - X(a) < g ? 'l' : X(b) - x < g ? 'r' : 'move'; };
  const inRow = k => y >= rows[k].y && y < rows[k].y + rows[k].h;
  if (inRow('text')) { const r = Math.floor((y - rows.text.y) / 26), i = E.texts.findIndex((o, i) => rows.text.p[i] === r && s >= o.start && s < o.end); if (i >= 0) { const o = E.texts[i]; return { type: 'text', o, kind: near(o.start, o.end) }; } }
  if (inRow('cap')) { const c = capsNow().find(c => s >= c.start && s < c.end); if (c) return { type: 'cap', o: c.cap, c, kind: near(c.start, c.end) }; }
  if (inRow('clip')) {
    const j = LAY.slice(0, -1).find(L => jointRoom(L) && Math.abs(x - X(L.end - L.tf / E.fps / 2)) < 10 && Math.abs(y - jointY()) < 11); if (j) return { type: 'joint', o: j.c, kind: 'click' };
    const L = [...LAY].reverse().find(L => s >= L.start && s < L.end); if (L) return { type: 'clip', o: L.c, L, kind: near(L.start, L.end) };
  }
  if (inRow('music')) { const r = Math.floor((y - rows.music.y) / MUSH), i = E.music.findIndex((o, i) => rows.music.p[i] === r && s >= o.start && s < musEnd(o)); if (i >= 0) { const o = E.music[i]; return { type: 'music', o, kind: near(o.start, musEnd(o)) }; } }
  return { kind: 'seek', empty: true };
}
const pos = e => { const b = tl.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
const slotAt = s => { let i = 0; for (const L of LAY) if (s > (L.start + L.end) / 2) i = L.i + 1; return i; };
function snapT(s, len = 0) { let best = s, bd = 8 / pps; const pts = [0, t, TOTAL, ...LAY.map(L => L.start)]; for (const p of pts) for (const o of len ? [0, len] : [0]) if (Math.abs(p - o - s) < bd) { bd = Math.abs(p - o - s); best = p - o; } return best; }
tl.addEventListener('pointerdown', e => {
  if (e.button) return;
  const [x, y] = pos(e), q = hit(x, y); tl.setPointerCapture(e.pointerId);
  if (q.kind === 'seek') { if (q.empty) select(null); pause(); drag = q; seek(S(x)); return; }
  if (q.kind === 'line' || q.kind === 'pt') { // volume points
    const key = 'pt' + uid(), i = q.kind === 'pt' ? q.i : addPoint(q.o, toSrc(q.L, S(x)), key);
    ptSel = { id: q.o.id, i }; drag = { ...q, kind: 'pt', i, key, x0: x, y0: y }; inspect(); return drawTimeline();
  }
  select(q.type, q.o.id);
  drag = { ...q, x0: x, s0: S(x), orig: JSON.parse(JSON.stringify(q.o)), moved: false, start: q.L?.start, key: 'drag' + uid() };
});
tl.addEventListener('pointermove', e => {
  const [x, y] = pos(e);
  if (!drag) { const q = hit(x, y); tl.style.cursor = q.kind === 'pt' ? 'grab' : q.kind === 'line' ? 'copy' : q.kind === 'l' || q.kind === 'r' ? 'ew-resize' : q.kind === 'move' && q.type !== 'cap' ? 'grab' : q.kind === 'click' ? 'pointer' : 'default'; return; }
  if (drag.kind === 'seek') return seek(S(x));
  if (drag.kind === 'pt') {
    if (!drag.moved && Math.hypot(x - drag.x0, y - drag.y0) < 3) return;
    drag.moved = true;
    const { o, L, i } = drag, p = o.pts, b = soundBox(L, drag.type), lo = Math.max(o.in, i ? p[i - 1].t + PGAP : 0), hi = Math.min(o.out, i < p.length - 1 ? p[i + 1].t - PGAP : 1e9);
    let v = clamp(1 - (y - b.y) / b.h, 0, 1); if (v > .96) v = 1; if (v < .04) v = 0;
    const bar = $('#ptvol'); if (bar) { bar.querySelector('input').value = v; bar.querySelector('output').textContent = pct(v); }
    return edit(() => { o.pts = p.map((q, k) => k === i ? { t: Math.abs(x - drag.x0) < 4 ? q.t : clamp(toSrc(L, S(x)), lo, Math.max(lo, hi)), v } : q); }, drag.key);
  }
  if (!drag.moved && Math.abs(x - drag.x0) < 4) return;
  drag.moved = true;
  const { o, orig, kind, type } = drag, ds = S(x) - drag.s0, min = .1, m = o.media && M(o.media);
  if (type === 'clip' && kind === 'move') { drag.x = x; dropAt = slotAt(S(x)); tl.style.cursor = 'grabbing'; if (!drag.auto) { drag.auto = true; requestAnimationFrame(autoScroll); } return drawTimeline(); }
  if (kind === 'click' || (type === 'cap' && kind === 'move')) return;
  edit(() => {
    const cap = m && m.kind !== 'image' ? m.dur : 1e5, sp = type === 'clip' ? spd(o) : 1;
    if (type === 'clip') { if (kind === 'l') { const ni = snapF(orig.in + ds * sp); if (m?.kind === 'image') o.out = Math.max(.3, snapF(orig.out - ds)); else o.in = clamp(ni, 0, orig.out - min * sp); } else o.out = clamp((snapT(drag.start + (orig.out - orig.in) / sp + ds) - drag.start) * sp + orig.in, orig.in + min * sp, snapF(cap)); }
    if (type === 'text') { if (kind === 'move') { const len = orig.end - orig.start; o.start = Math.max(0, snapF(snapT(orig.start + ds, len))); o.end = o.start + len; } else if (kind === 'l') o.start = clamp(snapF(snapT(orig.start + ds)), 0, orig.end - min); else o.end = Math.max(orig.start + min, snapF(snapT(orig.end + ds))); }
    if (type === 'music') { const len = orig.out - orig.in; if (kind === 'move') o.start = Math.max(0, snapF(snapT(orig.start + ds, len))); else if (kind === 'l') { const s = clamp(snapT(orig.start + ds), Math.max(0, orig.start - orig.in), orig.start + len - min); o.start = snapF(s); o.in = Math.max(0, orig.in + o.start - orig.start); } else o.out = clamp(snapT(orig.start + len + ds) - orig.start + orig.in, orig.in + min, cap); }
    if (type === 'cap') { const list = E.caps[drag.c.L.c.media], i = list.indexOf(o), dc = ds * spd(drag.c.L.c); if (kind === 'l') o.s = clamp(orig.s + dc, i ? list[i - 1].e : 0, orig.e - min); else o.e = clamp(orig.e + dc, orig.s + min, list[i + 1]?.s ?? 1e6); }
  }, drag.key);
});
function autoScroll() { // keep going when a clip is held near either end of the timeline
  if (drag?.x == null) return;
  const W = tl.clientWidth, v = drag.x < 50 ? drag.x - 50 : drag.x > W - 50 ? drag.x - W + 50 : 0, was = scroll;
  if (v) { scroll += clamp(v / 3, -18, 18); clampScroll(); if (scroll !== was) { dropAt = slotAt(S(drag.x)); drawTimeline(); } }
  requestAnimationFrame(autoScroll);
}
function endDrag() {
  if (drag?.type === 'clip' && drag.kind === 'move' && drag.moved && dropAt != null) {
    const i = E.clips.indexOf(drag.o), to = dropAt > i ? dropAt - 1 : dropAt;
    if (to !== i) edit(() => { E.clips.splice(i, 1); E.clips.splice(to, 0, drag.o); });
  }
  const moved = drag?.moved; drag = null; dropAt = null; lastKey = null; if (moved) inspect(); drawTimeline();
}
tl.addEventListener('pointerup', endDrag); tl.addEventListener('pointercancel', endDrag);
tl.addEventListener('wheel', e => { if (!E) return; if (!e.ctrlKey && !e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX) && $('#timeline').scrollHeight > $('#timeline').clientHeight) return; e.preventDefault(); if (e.ctrlKey) return setZoom(pps * Math.exp(-e.deltaY / 300), pos(e)[0]); scroll += e.deltaX || e.deltaY; clampScroll(); drawTimeline(); }, { passive: false });
tl.addEventListener('dragover', e => { if (!e.dataTransfer.types.includes('clipdesk')) return; e.preventDefault(); dropAt = slotAt(S(pos(e)[0])); drawTimeline(); });
tl.addEventListener('dragleave', () => { dropAt = null; drawTimeline(); });
tl.addEventListener('drop', e => { const m = M(e.dataTransfer.getData('clipdesk')); if (!m) return; e.preventDefault(); const s = S(pos(e)[0]), i = dropAt; dropAt = null; addMedia(m, i ?? undefined, Math.max(0, snapT(s))); });

function refresh() {
  layout(); t = clamp(t, 0, TOTAL);
  $('#undo').disabled = !undoStack.length; $('#redo').disabled = !redoStack.length; $('#export').disabled = !E.clips.length;
  zoomLimits();
  if (!playing) sync(); draw(); drawTimeline();
}

/* ---------- export ---------- */
async function loadFont(f) { try { for (const s of ['Abc', 'ا', 'é']) await document.fonts.load(fontCss(f, 40), s); } catch { } }
const toBlob = c => new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('Not enough memory to prepare the text'))));
function exportBox() {
  pause(); let quality = 'high';
  const dlg = $('#dlg');
  dlg.replaceChildren(h('h2', {}, 'Export video'), F('File name', h('input', { type: 'text', value: E.name, id: 'exname' })),
    F('Quality', h('select', { onchange: e => quality = e.target.value }, h('option', { value: 'high' }, 'Full HD 1080p, best for posting'), h('option', { value: 'small' }, 'HD 720p, smaller and faster'))),
    h('p', { className: 'hint' }, 'Saved as MP4 in your Videos folder, inside Clipdesk.'),
    h('div', { className: 'row' }, h('button', { onclick: () => dlg.close() }, 'Cancel'), h('button', { className: 'primary', onclick: () => runExport($('#exname').value, quality) }, 'Export')));
  dlg.showModal();
}
let exJob = null;
async function runExport(name, quality) {
  const dlg = $('#dlg'), msg = h('p', { className: 'hint' }, 'Preparing the text'), bar = h('i'); let stop = false;
  dlg.replaceChildren(h('h2', {}, 'Exporting'), msg, h('div', { className: 'bar' }, bar), h('div', { className: 'row' }, h('button', { onclick: () => { stop = true; if (exJob) api('DELETE', 'job/' + exJob).catch(() => { }); } }, 'Stop')));
  dlg.oncancel = e => e.preventDefault();
  try {
    await saveNow();
    const plan = await bake(name, quality, () => stop); if (stop) { dlg.oncancel = null; return dlg.close(); }
    exJob = (await api('POST', `p/${pid}/export`, plan)).job;
    if (stop) api('DELETE', 'job/' + exJob).catch(() => { });
    const j = await waitJob(exJob, j => { msg.textContent = `${j.message}, ${Math.round(j.progress * 100)}%`; bar.style.width = j.progress * 100 + '%'; });
    if (j.status === 'cancelled') { dlg.oncancel = null; return dlg.close(); }
    dlg.replaceChildren(h('h2', {}, 'Your video is ready'), h('p', { className: 'hint' }, `${j.result.file} (${(j.result.size / 1e6).toFixed(1)} MB) is in ${j.result.folder}`),
      h('div', { className: 'row' }, h('button', { onclick: () => dlg.close() }, 'Keep editing'), h('button', { className: 'primary', onclick: attempt(() => api('POST', 'open-folder')) }, 'Open folder')));
  } catch (e) {
    dlg.replaceChildren(h('h2', {}, 'The export didn’t finish'), h('p', { className: 'hint' }, e.message), h('div', { className: 'row' }, h('button', { onclick: () => dlg.close() }, 'Close'), h('button', { className: 'primary', onclick: () => runExport(name, quality) }, 'Try again')));
  } finally { exJob = null; dlg.oncancel = null; }
}
async function bake(name, quality, stopped) {
  layout();
  const k = quality === 'small' ? 2 / 3 : 1, W = Math.round(E.w * k), H = Math.round(E.h * k), c = document.createElement('canvas'), x = c.getContext('2d');
  const sending = new Set(); let failed = null; // several pictures are saved at once; toBlob copies the canvas right away
  const put = async n => {
    const job = toBlob(c).then(b => api('POST', `p/${pid}/bake/${n}`, undefined, b)).catch(e => { failed ||= e; }).finally(() => sending.delete(job)); sending.add(job);
    if (sending.size >= 5) await Promise.race(sending); if (failed) throw failed;
  };
  for (const f of new Set([E.capStyle.font, ...E.texts.map(o => o.font)])) await loadFont(f);
  const texts = [];
  for (const [i, o] of E.texts.entries()) {
    const s = o.start, e = Math.min(o.end, TOTAL); if (s >= TOTAL || !o.text.trim()) continue;
    const L = layoutText(x, o, W, H), g = Math.ceil(L.px * .3), bx = Math.floor(L.box.x - g), by = Math.floor(L.box.y - g);
    c.width = Math.ceil(L.box.w + g * 2); c.height = Math.ceil(L.box.h + g * 2); x.translate(-bx, -by); drawText(x, o, W, H);
    await put(`text_${i}.png`); texts.push({ png: `text_${i}.png`, x: bx, y: by, start: s, end: e, anim: o.anim });
  }
  let caps = null; const list = capsNow().filter(o => o.cap.text.trim() && o.start < TOTAL);
  if (list.length) {
    let hh = 0; for (const o of list) hh = Math.max(hh, layoutText(x, capObj(o.cap), W, H).box.h);
    hh = Math.ceil(hh + E.capStyle.size / 100 * Math.min(W, H) * .5); const y0 = Math.round(E.capStyle.y * H - hh / 2), seq = []; let at = 0, n = 0;
    c.width = W; c.height = hh; await put('blank.png');
    for (const o of list) {
      if (stopped()) return;
      if (o.start > at + .001) { seq.push(['blank.png', o.start - at]); at = o.start; }
      const cuts = E.capStyle.words ? capWords(o.cap).map((w, i) => ({ i, s: i ? clamp(toTl(o.L, w.s), o.start, o.end) : o.start })) : [{ i: -1, s: o.start }];
      for (let q = 0; q < cuts.length; q++) {
        const end = cuts[q + 1]?.s ?? o.end; if (end - at < .001) continue;
        x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, W, hh); x.translate(0, -y0); drawText(x, capObj(o.cap), W, H, { active: cuts[q].i });
        const f = `cap_${n++}.png`; await put(f); seq.push([f, end - at]); at = end;
      }
    }
    seq.push(['blank.png', 1]); caps = { y: y0, seq };
  }
  await Promise.all(sending); if (failed) throw failed;
  const tables = new Map(); // one table for each different set of colors
  for (const { c: { color } } of LAY) if (gradeOn(color) && !tables.has(gradeKey(color))) {
    const f = `color_${tables.size}.cube`; await api('POST', `p/${pid}/bake/${f}`, undefined, new Blob([gradeCube(color)])); tables.set(gradeKey(color), f);
  }
  return { name, quality, w: W, h: H, fps: E.fps, clips: LAY.map(L => ({ lut: tables.get(gradeKey(L.c.color)) || null, media: L.c.media, in: L.c.in, speed: spd(L.c), frames: L.n, tframes: L.tf, ttype: L.c.trans?.type || 'fade', vol: L.c.vol, env: envelope(L.c), pos: posOn(L.c.pos) ? L.c.pos : null })),
    texts, caps, music: E.music.filter(o => o.start < TOTAL).map(o => ({ media: o.media, start: o.start, in: o.in, dur: o.out - o.in, vol: o.vol, env: envelope(o), fi: o.fi, fo: o.fo })) };
}

/* ---------- tooltips, right-click menu, timeline height ---------- */
let tipTimer; const tip = $('#tip'), menu = $('#menu');
const hideTip = () => { clearTimeout(tipTimer); tip.hidden = true; };
function showTip(e) {
  const b = e.target.closest?.('[title],[data-tip]'); if (!b) return hideTip();
  if (b.title) { b.dataset.tip = b.title; b.removeAttribute('title'); }
  hideTip(); if (e.type === 'focusin' && !b.matches(':focus-visible')) return;
  tipTimer = setTimeout(() => {
    if (!b.isConnected) return;
    const [, text, k] = b.dataset.tip.match(/^(.*?)(?: \(([^)]*)\))?$/s); tip.replaceChildren(text, ...(k ? [h('kbd', {}, k)] : [])); tip.hidden = false;
    const r = b.getBoundingClientRect(), w = tip.offsetWidth, hh = tip.offsetHeight;
    tip.style.left = clamp(r.left + r.width / 2 - w / 2, 6, innerWidth - w - 6) + 'px'; tip.style.top = (r.bottom + hh + 14 < innerHeight ? r.bottom + 7 : r.top - hh - 7) + 'px';
  }, b.matches('.media') ? 0 : 350); // file names show at once
}
addEventListener('pointerover', showTip); addEventListener('focusin', showTip); addEventListener('focusout', hideTip); addEventListener('pointerdown', hideTip, true); addEventListener('keydown', hideTip, true);
const closeMenu = () => { menu.hidden = true; };
addEventListener('pointerdown', e => { if (!menu.contains(e.target)) closeMenu(); }, true); addEventListener('blur', closeMenu); addEventListener('resize', closeMenu);
tl.addEventListener('contextmenu', e => {
  e.preventDefault(); if (!E) return;
  const q = hit(...pos(e)); if (!q.o || q.type === 'joint') return;
  select(q.type, q.o.id); if (q.kind === 'pt') { ptSel = { id: q.o.id, i: q.i }; inspect(); drawTimeline(); }
  const clip = q.type === 'clip', i = clip ? E.clips.indexOf(q.o) : -1, last = i === E.clips.length - 1, snd = q.type === 'music' || clip && M(q.o.media)?.audio;
  const items = q.kind === 'pt' ? [['trash', 'Remove this point', 'Delete', remove]] : [q.type !== 'cap' && q.type !== 'text' && ['cut', 'Cut at the yellow line', 'S', split], clip && ['crop', 'Zoom, crop and position', '3', () => openTab('pos')], clip && ['eye', 'Colors', '2', () => openTab('color')], clip && M(q.o.media)?.kind === 'video' && ['speed', 'Speed', '1', () => openTab('clip')], clip && !last && ['transition', 'Transition after', 'X', transition],
    snd && [q.o.vol ? 'sound' : 'muted', q.o.vol ? 'Mute' : 'Turn sound on', 'M', mute], snd && ['point', 'Volume point at the yellow line', 'P', pointHere], q.type !== 'cap' && ['copy', 'Duplicate', 'Ctrl+D', duplicate],
    clip && i > 0 && ['left', 'Move earlier', 'Ctrl+←', () => moveClip(-1)], clip && !last && ['right', 'Move later', 'Ctrl+→', () => moveClip(1)], ['trash', 'Delete', 'Delete', remove]].filter(Boolean);
  menu.replaceChildren(...items.map(([ic, name, k, fn]) => h('button', { role: 'menuitem', onclick: () => { closeMenu(); fn(); } }, icon(ic), h('span', {}, name), h('kbd', {}, k))));
  menu.hidden = false; menu.style.left = Math.min(e.clientX, innerWidth - menu.offsetWidth - 8) + 'px'; menu.style.top = Math.max(8, Math.min(e.clientY, innerHeight - menu.offsetHeight - 8)) + 'px';
});
$('#sizer').addEventListener('pointerdown', e => {
  const y = e.clientY, was = CLIPH, el = e.currentTarget; el.setPointerCapture(e.pointerId);
  const move = e => { CLIPH = clamp(Math.round(was + y - e.clientY), 44, 130); drawTimeline(); };
  el.addEventListener('pointermove', move); el.addEventListener('lostpointercapture', () => { el.removeEventListener('pointermove', move); localStorage.clipHeight = CLIPH; }, { once: true });
});
new ResizeObserver(() => fitView()).observe($('#screen'));

/* ---------- wiring ---------- */
document.querySelectorAll('[data-icon]').forEach(b => b.prepend(icon(b.dataset.icon)));
// After a mouse click, give the keyboard back to the shortcuts (otherwise Space would press the same button again)
let byMouse = false;
addEventListener('pointerdown', () => { byMouse = true; }, true); addEventListener('keydown', () => { byMouse = false; }, true);
$('#editor').addEventListener('click', e => { if (byMouse && e.detail) e.target.closest('button')?.blur(); });
$('#editor').addEventListener('change', e => { if (byMouse && e.target.tagName === 'SELECT') e.target.blur(); });
$('#lanes').append(...[['text', 'text', 'Text'], ['cap', 'caps', 'Captions'], ['clip', 'media', 'Video'], ['music', 'music', 'Music']].map(([k, ic, n]) => { const el = h('div', { title: n }, icon(ic)); el.dataset.k = k; return el; }));
$('#back').onclick = attempt(goHome); $('#undo').onclick = () => step(undoStack, redoStack); $('#redo').onclick = () => step(redoStack, undoStack);
$('#export').onclick = exportBox; $('#play').onclick = () => playing ? pause() : play(); $('#tostart').onclick = () => { pause(); scroll = 0; seek(0); };
$('#trima').onclick = () => trim(false); $('#trimb').onclick = () => trim(true); $('#dup').onclick = duplicate; $('#keys').onclick = keysBox;
$('#split').onclick = split; $('#del').onclick = remove; $('#fit').onclick = fitZoom;
$('#zoom').oninput = e => setZoom(minP * Math.pow(400 / minP, e.target.value / 100), clamp(X(t), 0, tl.clientWidth));
$('#pname').oninput = e => { edit(() => E.name = e.target.value.trim() || 'Untitled', 'name'); document.title = E.name + ' - Clipdesk'; };
$('#format').onchange = e => setFormat(e.target.value); $('#guide').onclick = guides; $('#full').onclick = fullScreen; addEventListener('fullscreenchange', () => requestAnimationFrame(fitView));
$('#import').onclick = () => $('#picker').click();
$('#picker').onchange = attempt(async e => { const f = [...e.target.files]; e.target.value = ''; await importFiles(f); });
addEventListener('dragover', e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); if (E) document.body.classList.add('dropping'); } });
addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
addEventListener('drop', attempt(async e => { if (!e.dataTransfer.files.length) return; e.preventDefault(); document.body.classList.remove('dropping'); if (E) await importFiles([...e.dataTransfer.files]); }));
addEventListener('resize', () => { if (E) { fitView(); drawTimeline(); } });
addEventListener('keydown', e => {
  if (!E || $('#dlg').open) return;
  const typing = /^(TEXTAREA|SELECT)$/.test(e.target.tagName) || (e.target.tagName === 'INPUT' && e.target.type !== 'range'), mod = e.ctrlKey || e.metaKey;
  let k = e.key.toLowerCase();
  if (/^Key[A-Z]$/.test(e.code) && !/^[a-z]$/.test(k)) k = e.code[3].toLowerCase(); // Arabic, Russian and other layouts
  if (e.repeat && !typing && /^([a-x0-9 ]|delete|backspace)$/.test(k)) return e.preventDefault(); // holding a key acts once
  if (mod && !e.altKey && !e.shiftKey && 'sei'.includes(k)) {
    e.preventDefault();
    if (k === 's') attempt(saveNow)(); else if (k === 'i') $('#picker').click(); else if (E.clips.length) exportBox(); else toast('Add a video or photo first.');
    return;
  }
  if (typing) { if (k === 'escape') { e.preventDefault(); e.target.blur(); } return; }
  const go = fn => { e.preventDefault(); fn(); };
  if (mod && k === 'z') return go(() => e.shiftKey ? step(redoStack, undoStack) : step(undoStack, redoStack));
  if (mod && k === 'y') return go(() => step(redoStack, undoStack));
  if (mod && sel?.type === 'clip' && (k === 'arrowleft' || k === 'arrowright')) return go(() => moveClip(k === 'arrowleft' ? -1 : 1));
  if (mod && k === 'd') return go(duplicate);
  if (mod || e.altKey) return;
  if (e.shiftKey && k === 'z') return go(fitZoom);
  if (k === '-' || k === '+' || k === '=') return go(() => setZoom(pps * (k === '-' ? 1 / 1.4 : 1.4), clamp(X(t), 0, tl.clientWidth)));
  if (e.key === ' ' && e.target.tagName !== 'BUTTON' || e.key === ' ' && e.target.id === 'play') return go(() => playing ? pause() : play());
  if (e.key === '?' || e.key === '؟' || k === 'f1') return go(keysBox);
  if (e.shiftKey && k === 'c') return go(addCap);
  if (k === '<' || k === '>' || e.shiftKey && /^(Comma|Period)$/.test(e.code)) return go(() => faster(k === '>' || k !== '<' && e.code === 'Period' ? 1 : -1));
  if (k === '1' || e.code === 'Digit1') return go(() => openTab('clip'));
  if (k === '2' || e.code === 'Digit2') return go(() => openTab('color'));
  if (k === '3' || e.code === 'Digit3') return go(() => openTab('pos'));
  const act = { k: () => playing ? pause() : play(), q: () => trim(false), w: () => trim(true), t: addText, c: () => openLib('caps'), g: guides, f: fullScreen, m: mute, x: transition, p: pointHere, h: () => showLib(!libOn),
    o: () => { if (!$('#cmp')) openTab('color'); $('#cmp')?.click(); }, r: () => { if (!$('#creset')) return toast('Press 2 to open Colors first.'); $('#creset').click(); },
    escape: () => menu.hidden ? select(null) : closeMenu() }[k];
  if (act && !e.shiftKey) return go(act);
  if (e.target.type !== 'range' && (k === 'arrowup' || k === 'arrowdown')) return go(() => jump(k === 'arrowup' ? -1 : 1));
  if (k === 's') return go(split);
  if (k === 'delete' || k === 'backspace') return go(remove);
  if (k === 'home') return go(() => seek(0)); if (k === 'end') return go(() => seek(TOTAL));
  if (e.target.type !== 'range' && (k === 'arrowleft' || k === 'arrowright')) go(() => { pause(); seek(t + (k === 'arrowleft' ? -1 : 1) * (e.shiftKey ? 1 : 1 / E.fps)); });
});
setInterval(() => fetch('/api/ping').catch(() => { }), 60000); // keeps the server awake while this window is open
(async () => {
  await Promise.all([...FONTS.map(loadFont), document.fonts.load('400 12px Figtree'), document.fonts.load('600 12px Figtree')]);
  const id = location.hash.slice(1);
  if (id) try { return await open(id); } catch { }
  await goHome();
})().catch(e => toast(e.message));
