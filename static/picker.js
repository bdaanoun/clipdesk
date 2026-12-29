'use strict';
/* Color picker drawn inside the page. Chrome's own one can open partly outside the screen on Linux. */
let closePicker = () => { };
function hexToHsv(hex) {
  const n = parseInt(hex.slice(1), 16), r = (n >> 16) / 255, g = (n >> 8 & 255) / 255, b = (n & 255) / 255, v = Math.max(r, g, b), d = v - Math.min(r, g, b);
  const h = !d ? 0 : v === r ? ((g - b) / d + 6) % 6 : v === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, v ? d / v : 0, v];
}
function hsvToHex(h, s, v) {
  const f = n => { const k = (n + h / 60) % 6; return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255).toString(16).padStart(2, '0'); };
  return '#' + f(5) + f(3) + f(1);
}
function openPicker(anchor, value, set) {
  closePicker();
  let [hue, s, v] = hexToHsv(value);
  const box = document.createElement('div'); box.id = 'picker-box'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', 'Choose a color');
  box.innerHTML = `<div class="sv" tabindex="0" role="group" aria-label="Color strength and brightness. Use the arrow keys."><i></i></div>
    <input class="hue" type="range" min="0" max="359" aria-label="Color"><div class="hex"><i></i><input type="text" maxlength="7" spellcheck="false" aria-label="Color code"><button>Done</button></div>`;
  const sv = box.querySelector('.sv'), dot = sv.firstChild, hueIn = box.querySelector('.hue'), code = box.querySelector('.hex input'), chip = box.querySelector('.hex i');
  const paint = () => {
    const hex = hsvToHex(hue, s, v);
    sv.style.backgroundColor = hsvToHex(hue, 1, 1); dot.style.left = s * 100 + '%'; dot.style.top = (1 - v) * 100 + '%'; dot.style.background = chip.style.background = hex;
    hueIn.value = hue; if (document.activeElement !== code) code.value = hex;
    return hex;
  };
  const use = () => set(paint()), unit = x => Math.max(0, Math.min(1, x));
  const move = e => { const b = sv.getBoundingClientRect(); s = unit((e.clientX - b.left) / b.width); v = unit(1 - (e.clientY - b.top) / b.height); use(); };
  sv.onpointerdown = e => { sv.setPointerCapture(e.pointerId); move(e); };
  sv.onpointermove = e => { if (sv.hasPointerCapture(e.pointerId)) move(e); };
  sv.onkeydown = e => {
    const k = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key]; if (!k) return;
    e.preventDefault(); const n = e.shiftKey ? .1 : .02; s = unit(s + k[0] * n); v = unit(v + k[1] * n); use();
  };
  hueIn.oninput = () => { hue = +hueIn.value; if (s < .05) s = 1; if (v < .05) v = 1; use(); };
  code.oninput = () => { let x = code.value.trim().replace(/^#?/, '#'); if (/^#[0-9a-f]{3}$/i.test(x)) x = '#' + [...x.slice(1)].map(q => q + q).join(''); if (/^#[0-9a-f]{6}$/i.test(x)) { [hue, s, v] = hexToHsv(x); use(); } };
  code.onblur = paint; code.onkeydown = e => { if (e.key === 'Enter') closePicker(true); };
  box.querySelector('button').onclick = () => closePicker(true);
  box.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') closePicker(true); });
  document.body.append(box); paint();
  // always completely inside the window
  const a = anchor.getBoundingClientRect(), w = box.offsetWidth, h = box.offsetHeight, below = a.bottom + 8;
  box.style.left = Math.max(8, Math.min(a.left + a.width / 2 - w / 2, innerWidth - w - 8)) + 'px';
  box.style.top = Math.max(8, Math.min(below + h + 8 <= innerHeight ? below : a.top - h - 8, innerHeight - h - 8)) + 'px';
  const outside = e => { if (!box.contains(e.target) && !anchor.contains(e.target)) closePicker(); }, gone = () => closePicker();
  addEventListener('pointerdown', outside, true); addEventListener('resize', gone); anchor.setAttribute('aria-expanded', 'true');
  closePicker = back => {
    closePicker = () => { }; box.remove(); removeEventListener('pointerdown', outside, true); removeEventListener('resize', gone);
    anchor.setAttribute('aria-expanded', 'false'); if (back) anchor.focus();
  };
  sv.focus({ focusVisible: false });
}
