'use strict';
/* Line icons, drawn on a 24 x 24 grid */
const ICONS = {
  back: '<path d="M15 5l-7 7 7 7"/>',
  undo: '<path d="M8 5L4 9l4 4M4 9h10a5.5 5.5 0 0 1 0 11h-4"/>',
  redo: '<path d="M16 5l4 4-4 4M20 9H10a5.5 5.5 0 0 0 0 11h4"/>',
  keys: '<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M8 14h8"/>',
  import: '<path d="M12 4v11M7.5 11l4.5 4.5 4.5-4.5M4 20h16"/>',
  export: '<path d="M12 16V4M7.5 8.5L12 4l4.5 4.5M4 20h16"/>',
  start: '<path d="M6 5v14M19 5.5v13L9.5 12z"/>',
  play: '<path d="M7 4.5v15l12-7.5z" fill="currentColor"/>',
  pause: '<path d="M8 5v14M16 5v14" stroke-width="4"/>',
  cut: '<circle cx="6" cy="6" r="2.8"/><circle cx="6" cy="18" r="2.8"/><path d="M8.3 7.8L20 18M8.3 16.2L20 6"/>',
  trimstart: '<path d="M10 4v16M14 7h6v10h-6M3 12h.01M6.5 12h.01"/>',
  trimend: '<path d="M14 4v16M10 7H4v10h6M17.5 12h.01M21 12h.01"/>',
  copy: '<rect x="8.5" y="8.5" width="12" height="12" rx="2"/><path d="M15.500 5.500v-0a2 2 0 0 0-2-2h-8a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2"/>',
  trash: '<path d="M4 6.500h16M9 6.500V4h6v2.500M6 6.500l1 13.500h10l1-13.500M10 10.500v6M14 10.500v6"/>',
  zoom: '<circle cx="10.500" cy="10.500" r="6.500"/><path d="M15.500 15.500L21 21"/>',
  fit: '<path d="M3 5v14M21 5v14M6.500 12h11M9.500 9l-3 3 3 3M14.500 9l3 3-3 3"/>',
  left: '<path d="M20 12H5M11 6l-6 6 6 6"/>',
  right: '<path d="M4 12h15M13 6l6 6-6 6"/>',
  transition: '<path d="M3 5v14l9-7zM21 5v14l-9-7z"/>',
  sound: '<path d="M4 9.500v5h3.500L13 19V5L7.500 9.500zM16.500 9a4.500 4.500 0 0 1 0 6"/>',
  muted: '<path d="M4 9.500v5h3.500L13 19V5L7.500 9.500zM16.500 9.500l5 5M21.500 9.500l-5 5"/>',
  eye: '<path d="M2 12s3.500-6.500 10-6.500S22 12 22 12s-3.500 6.500-10 6.500S2 12 2 12z"/><circle cx="12" cy="12" r="2.800"/>',
  speed: '<path d="M4.500 18.500a9.500 9.500 0 1 1 15 0M12 14l4-5"/><circle cx="12" cy="14" r="1.500"/>',
  point: '<path d="M3 7h4l5 9 5-9h4"/><circle cx="12" cy="17" r="2.500" fill="currentColor"/>',
  hide: '<rect x="3" y="4.500" width="18" height="15" rx="2.500"/><path d="M9 4.500v15M17 9l-3 3 3 3"/>',
  show: '<rect x="3" y="4.500" width="18" height="15" rx="2.500"/><path d="M9 4.500v15M14 9l3 3-3 3"/>',
  reset: '<path d="M4 4v5.500h5.500M4.500 9.500A8 8 0 1 1 4 13"/>',
  crop: '<path d="M6.500 2.500v15h15M2.500 6.500h15v15"/>',
  turn: '<path d="M20 4v5.500h-5.500M19.500 9.500A8 8 0 1 0 20 13"/>',
  center: '<circle cx="12" cy="12" r="3"/><path d="M12 2.500V6M12 18v3.500M2.500 12H6M18 12h3.500"/>',
  media: '<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="M10 9v6l5-3z"/>',
  music: '<circle cx="7" cy="17.5" r="2.8"/><circle cx="17" cy="15.5" r="2.8"/><path d="M9.800 17.500V6l10-2v11.500"/>',
  guides: '<rect x="5.500" y="2.500" width="13" height="19" rx="2.500"/><path d="M8.500 7h7M8.500 15h5M8.500 7v8M15.500 7v5" stroke-dasharray="1.500 2.600"/>',
  full: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  text: '<path d="M5 7V5h14v2M12 5v14M9 19h6"/>',
  caps: '<rect x="2.500" y="5" width="19" height="14" rx="2"/><path d="M6.500 14.500h5M14.500 14.500h3"/>',
};
function icon(name) {
  const s = document.createElement('span'); s.className = 'ico'; s.setAttribute('aria-hidden', 'true');
  s.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
  return s;
}
