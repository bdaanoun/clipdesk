'use strict';
/* Video colors. One function, grade(), decides every color. The preview and the export both use a table made
   from it (the preview on the graphics card, the export as a .cube file for FFmpeg), so they match. */
const GRADE_SLIDERS = [['light', 'Brightness', -100], ['contrast', 'Contrast', -100], ['high', 'Bright areas', -100], ['shadow', 'Dark areas', -100],
  ['sat', 'Color strength', -100], ['warm', 'Cool to warm', -100], ['tint', 'Green to pink', -100], ['fade', 'Faded film', 0]];
const GRADES = [['Original', {}], ['Vivid', { contrast: 22, sat: 32, shadow: 8 }], ['Bright', { light: 28, shadow: 22, high: -12, sat: 8 }],
  ['Warm', { warm: 38, light: 6, sat: 8 }], ['Cool', { warm: -36, contrast: 8 }], ['Cinema', { contrast: 26, high: -22, sat: -14, warm: 12, fade: 14 }],
  ['Soft', { contrast: -24, light: 12, sat: -12, fade: 26 }], ['Vintage', { warm: 30, tint: 10, sat: -30, fade: 42, contrast: 10 }], ['Black and white', { sat: -100, contrast: 18 }]];
const LUT_N = 33;
const gradeKey = c => c ? GRADE_SLIDERS.map(([k]) => +c[k] || 0).join(',') : '';
const gradeOn = c => !!c && GRADE_SLIDERS.some(([k]) => c[k]);

function grade(r, g, b, c) { // 0..1 in, 0..1 out
  const p = k => (c[k] || 0) / 100, luma = (r, g, b) => .2126 * r + .7152 * g + .0722 * b;
  let v = [r, g, b];
  const y0 = luma(r, g, b), warm = p('warm') * .22, tint = p('tint') * .14;
  if (warm || tint) {
    v = [r * (1 + warm), g * (1 - tint), b * (1 - warm)];
    const y = luma(...v); if (y > 0) v = v.map(x => x * y0 / y); // change the color, not the brightness
  }
  const gamma = 2 ** -p('light'), con = p('contrast');
  v = v.map(x => {
    x = Math.min(1, Math.max(0, x)) ** gamma;
    return con > 0 ? x + (x * x * (3 - 2 * x) - x) * con : .5 + (x - .5) * (1 + con * .6);
  });
  let y = luma(...v);
  const hi = p('high'), sh = p('shadow'), d = sh * .9 * y * (1 - y) ** 2 + hi * (hi > 0 ? .75 * y * y * (1 - y) : .25 * y * y);
  v = v.map(x => x + d); y += d;
  const sat = 1 + p('sat'), fade = p('fade');
  return v.map(x => { x = Math.min(1, Math.max(0, y + (x - y) * sat)); return x * (1 - fade * .22) + fade * .13; });
}
function gradeTable(c) { // red changes fastest, as in .cube files
  const out = new Float32Array(LUT_N ** 3 * 3), m = LUT_N - 1; let i = 0;
  for (let b = 0; b <= m; b++) for (let g = 0; g <= m; g++) for (let r = 0; r <= m; r++) { out.set(grade(r / m, g / m, b / m, c), i); i += 3; }
  return out;
}
function gradeCube(c) {
  const t = gradeTable(c), rows = [`LUT_3D_SIZE ${LUT_N}`];
  for (let i = 0; i < t.length; i += 3) rows.push(`${t[i].toFixed(5)} ${t[i + 1].toFixed(5)} ${t[i + 2].toFixed(5)}`);
  return rows.join('\n') + '\n';
}

let GL = null, gradeSlow = null;
function gradeStart() {
  const canvas = document.createElement('canvas'), gl = canvas.getContext('webgl2', { antialias: false, depth: false });
  if (!gl) return { gl: null };
  const prog = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, `#version 300 es
    out vec2 p; void main(){ vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.; p = vec2(q.x, 1. - q.y); gl_Position = vec4(q * 2. - 1., 0, 1); }`],
  [gl.FRAGMENT_SHADER, `#version 300 es
    precision highp float; precision highp sampler3D; in vec2 p; out vec4 o; uniform sampler2D pic; uniform sampler3D lut;
    void main(){ vec4 c = texture(pic, p); o = vec4(texture(lut, c.rgb * ${(LUT_N - 1) / LUT_N} + ${.5 / LUT_N}).rgb * c.a, c.a); }`]]) {
    const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(prog, s);
  }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return { gl: null };
  gl.useProgram(prog); gl.uniform1i(gl.getUniformLocation(prog, 'lut'), 1);
  const smooth = (kind, ...axes) => { for (const a of axes) gl.texParameteri(kind, a, gl.CLAMP_TO_EDGE); gl.texParameteri(kind, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(kind, gl.TEXTURE_MAG_FILTER, gl.LINEAR); };
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture()); smooth(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  return { gl, canvas, smooth, tables: new Map() };
}
function gradeTexture(c) {
  const { gl, tables, smooth } = GL, key = gradeKey(c); let tex = tables.get(key);
  gl.activeTexture(gl.TEXTURE1);
  if (tex) gl.bindTexture(gl.TEXTURE_3D, tex);
  else {
    if (tables.size >= 12) { const [old, oldTex] = tables.entries().next().value; gl.deleteTexture(oldTex); tables.delete(old); }
    tables.set(key, tex = gl.createTexture()); gl.bindTexture(gl.TEXTURE_3D, tex);
    smooth(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB8, LUT_N, LUT_N, LUT_N, 0, gl.RGB, gl.UNSIGNED_BYTE, Uint8Array.from(gradeTable(c), x => Math.round(x * 255)));
  }
  gl.activeTexture(gl.TEXTURE0);
}
/* Returns a canvas holding the picture with its new colors. Use it straight away: the next call reuses it. */
function graded(src, w, h, c) {
  if (GL?.gl?.isContextLost()) GL = null;
  GL ||= gradeStart();
  const { gl, canvas } = GL;
  if (!gl) return gradedSlow(src, w, h, c);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  gl.viewport(0, 0, w, h); gradeTexture(c);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  return canvas;
}
function gradedSlow(src, w, h, c) { // for computers without WebGL
  gradeSlow ||= { canvas: document.createElement('canvas') };
  const s = gradeSlow, key = gradeKey(c), k = Math.min(1, 480 / Math.max(w, h)), m = LUT_N - 1;
  if (s.key !== key) { s.key = key; s.table = gradeTable(c); }
  s.canvas.width = Math.round(w * k); s.canvas.height = Math.round(h * k);
  const x = s.canvas.getContext('2d', { willReadFrequently: true }); x.drawImage(src, 0, 0, s.canvas.width, s.canvas.height);
  const im = x.getImageData(0, 0, s.canvas.width, s.canvas.height), d = im.data, near = v => Math.round(v * m / 255);
  for (let i = 0; i < d.length; i += 4) {
    const q = [near(d[i]), near(d[i + 1]), near(d[i + 2])], at = (q[0] + LUT_N * (q[1] + LUT_N * q[2])) * 3;
    for (let n = 0; n < 3; n++) d[i + n] += (s.table[at + n] - q[n] / m) * 255;
  }
  x.putImageData(im, 0, 0);
  return s.canvas;
}
