'use strict';
/* Zoom, crop and position. place() decides where a clip's picture goes; framing() in server.py is the same rule
   for the export, so change them together.
   p = { fit, z, x, y, tilt, q, crop, bg }: fit shows the whole picture instead of filling the frame, z is the zoom,
   x and y move it (1 = one frame), tilt is in degrees, q counts quarter turns,
   crop is [top, right, bottom, left] of the original picture, from 0 to 1. Every part may be missing.
   Always replaced, never changed in place: clips made by cutting share it. */
const NOCROP = [0, 0, 0, 0], ZMIN = .2, ZMAX = 5;
const posOn = p => !!p && !!(p.fit || p.q || p.tilt || p.x || p.y || (p.z ?? 1) !== 1 || p.crop?.some(v => v > 0));
const seenSide = (p, i) => (i - (p?.q || 0) + 4) % 4; // place in the crop list of the side seen at the top, right, bottom or left

function place(p, w, h, W, H) {
  p ||= {};
  const crop = p.crop || NOCROP, q = p.q || 0, r = (p.tilt || 0) * Math.PI / 180, cos = Math.cos(r), sin = Math.sin(r), C = Math.abs(cos), S = Math.abs(sin);
  let pw = w * (1 - crop[1] - crop[3]), ph = h * (1 - crop[0] - crop[2]); if (q % 2) [pw, ph] = [ph, pw];
  const fw = W * C + H * S, fh = W * S + H * C; // room the frame takes, measured along the picture's own sides
  const base = p.fit ? Math.min(W / (pw * C + ph * S), H / (pw * S + ph * C)) : Math.max(fw / pw, fh / ph), k = base * (p.z ?? 1);
  // A side longer than the frame always covers it, and a shorter one stays inside. So no gaps by accident.
  const mx = Math.abs(pw * k - fw) / 2, my = Math.abs(ph * k - fh) / 2, X = (p.x || 0) * W, Y = (p.y || 0) * H;
  const u = Math.max(-mx, Math.min(mx, X * cos + Y * sin)), v = Math.max(-my, Math.min(my, Y * cos - X * sin));
  const x = u * cos - v * sin, y = u * sin + v * cos;
  return { k, base, a: q * 90 + (p.tilt || 0), tilt: p.tilt || 0, crop, cx: W / 2 + x, cy: H / 2 + y, x: x / W, y: y / H, bw: pw * k, bh: ph * k, full: pw * k > fw - .5 && ph * k > fh - .5 };
}
function between(a, b, f) { // part of the way from one place to another, turning the short way round
  const mix = (m, n) => m + (n - m) * f, turn = ((b.a - a.a) % 360 + 540) % 360 - 180;
  return { ...b, k: mix(a.k, b.k), cx: mix(a.cx, b.cx), cy: mix(a.cy, b.cy), a: b.a - turn * (1 - f), crop: b.crop.map((v, i) => mix(a.crop[i], v)), full: false };
}
function drawPlaced(g, pic, w, h, G, blur, W, H) {
  const [t, r, b, l] = G.crop, sw = w * (1 - l - r), sh = h * (1 - t - b);
  if (!G.full) { if (blur) backdrop(g, pic, w * l, h * t, sw, sh, Math.round((G.a - G.tilt) / 90), W, H); else { g.fillStyle = '#000'; g.fillRect(0, 0, W, H); } }
  g.save(); g.translate(G.cx, G.cy); g.rotate(G.a * Math.PI / 180);
  g.drawImage(pic, w * l, h * t, sw, sh, -sw * G.k / 2, -sh * G.k / 2, sw * G.k, sh * G.k); g.restore();
}
let soft = null;
function backdrop(g, pic, sx, sy, sw, sh, q, W, H) { // the same picture, filling the frame, blurred and darker. Made small: fast, and already soft
  const s = 108 / Math.min(W, H), w = Math.round(W * s / 2) * 2, h = Math.round(H * s / 2) * 2;
  soft ||= [document.createElement('canvas'), document.createElement('canvas')];
  for (const c of soft) if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  const [a, b] = soft.map(c => c.getContext('2d')), k = q % 2 ? Math.max(w / sh, h / sw) : Math.max(w / sw, h / sh);
  a.save(); a.fillStyle = '#000'; a.fillRect(0, 0, w, h); a.translate(w / 2, h / 2); a.rotate(q * Math.PI / 2); a.drawImage(pic, sx, sy, sw, sh, -sw * k / 2, -sh * k / 2, sw * k, sh * k); a.restore();
  b.filter = 'none'; b.drawImage(soft[0], 0, 0); b.filter = 'blur(4px)'; b.drawImage(soft[0], 0, 0);
  b.filter = 'none'; b.fillStyle = 'rgba(0,0,0,.3)'; b.fillRect(0, 0, w, h);
  g.imageSmoothingQuality = 'high'; g.drawImage(soft[1], 0, 0, W, H);
}
