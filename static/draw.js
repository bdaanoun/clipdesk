/* Text drawing. The preview and the exported video both use this, so they always match. */
const FONTS = ['Montserrat', 'Anton', 'Cairo', 'Caveat Brush', 'Ubuntu'];
const WEIGHT = { Montserrat: 800, Cairo: 800, Ubuntu: 700 };
const fontCss = (f, px) => `${WEIGHT[f] || 400} ${px}px "${f}", Cairo, Ubuntu, "Noto Sans", "Noto Color Emoji", sans-serif`;
const isRTL = s => /^[^A-Za-z\u00C0-\u024F\u0400-\u04FF]*[\u0590-\u08FF\uFB1D-\uFEFC]/.test(s);
const lum = c => { const n = parseInt(c.slice(1), 16); return ((n >> 16) * .3 + (n >> 8 & 255) * .59 + (n & 255) * .11) / 255; };

function layoutText(ctx, o, W, H) {
  const px = o.size / 100 * Math.min(W, H), max = W * .88;
  ctx.font = fontCss(o.font, px);
  const space = ctx.measureText(' ').width, lines = [];
  let n = 0;
  for (const para of o.text.split('\n')) {
    let line = { words: [], w: 0, rtl: isRTL(para) };
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const w = ctx.measureText(word).width;
      if (line.words.length && line.w + space + w > max) { lines.push(line); line = { words: [], w: 0, rtl: line.rtl }; }
      line.w += (line.words.length ? space : 0) + w;
      line.words.push({ t: word, w, n: n++ });
    }
    lines.push(line);
  }
  const lh = px * (o.font === 'Cairo' || lines.some(l => l.rtl) ? 1.5 : 1.22);
  const w = Math.max(...lines.map(l => l.w), px * .5), h = lh * lines.length;
  const cx = o.x * W, cy = o.y * H, pad = px * .4;
  return { px, space, lines, lh, cx, cy, w, h, pad, box: { x: cx - w / 2 - pad, y: cy - h / 2 - pad, w: w + pad * 2, h: h + pad * 2 } };
}

function drawText(ctx, o, W, H, { alpha = 1, dy = 0, active = -1 } = {}) {
  const L = layoutText(ctx, o, W, H);
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.translate(0, dy);
  ctx.font = fontCss(o.font, L.px);
  ctx.textBaseline = 'middle'; ctx.textAlign = 'left'; ctx.lineJoin = 'round';
  const contrast = lum(o.color) > .5 ? '#101010' : '#ffffff';
  if (o.style === 'box') {
    ctx.fillStyle = contrast; ctx.globalAlpha *= .85;
    L.lines.forEach((l, i) => {
      if (!l.words.length) return;
      ctx.beginPath();
      ctx.roundRect(L.cx - l.w / 2 - L.pad, L.cy - L.h / 2 + i * L.lh - L.px * .06, l.w + L.pad * 2, L.lh + L.px * .12, L.px * .18);
      ctx.fill();
    });
    ctx.globalAlpha = alpha;
  }
  for (const stroke of o.style === 'outline' ? [true, false] : [false]) L.lines.forEach((l, i) => {
    const y = L.cy - L.h / 2 + (i + .5) * L.lh;
    ctx.direction = l.rtl ? 'rtl' : 'ltr';
    ctx.textAlign = 'left';
    let x = l.rtl ? L.cx + l.w / 2 : L.cx - l.w / 2;
    for (const w of l.words) {
      const at = l.rtl ? x - w.w : x;
      if (stroke) { ctx.strokeStyle = contrast; ctx.lineWidth = L.px * .2; ctx.strokeText(w.t, at, y); }
      else { ctx.fillStyle = w.n === active ? (o.hi || '#f5c542') : o.color; ctx.fillText(w.t, at, y); }
      x += (l.rtl ? -1 : 1) * (w.w + L.space);
    }
  });
  ctx.restore();
  return L;
}
