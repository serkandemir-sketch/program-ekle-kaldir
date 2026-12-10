// Tema seçici: seçim localStorage'da saklanır
const THEMES = [
  { id: 'gece', name: 'Gece Mavisi', c: ['#0f1117', '#171a23', '#4f7cff', '#4f7cff', '#1c2030'] },
  { id: 'gun', name: 'Gün Işığı', c: ['#f3f5f9', '#ffffff', '#3b63f5', '#6d4af5', '#e9edf7'] },
  { id: 'neon', name: 'Neon Mor', c: ['#0c0716', '#120a20', '#c026d3', '#7c3aed', '#1b1030'] },
  { id: 'okyanus', name: 'Okyanus', c: ['#061a24', '#072029', '#06b6d4', '#0ea5e9', '#0c2c3a'] },
  { id: 'orman', name: 'Orman', c: ['#0e1510', '#111a13', '#16a34a', '#65a30d', '#18261b'] },
  { id: 'gunbatimi', name: 'Gün Batımı', c: ['#1a0f12', '#1f1015', '#f97316', '#e11d48', '#2a161e'] },
  { id: 'grafit', name: 'Grafit (sade)', c: ['#121212', '#161616', '#e5e5e5', '#e5e5e5', '#1e1e1e'] },
  { id: 'terminal', name: 'Retro Terminal', c: ['#020804', '#030d07', '#22c55e', '#22c55e', '#061a0e'] },
  { id: 'pastel', name: 'Pastel', c: ['#fbf6fb', '#ffffff', '#db2777', '#8b5cf6', '#fdf2f8'] },
];

function applyTheme(id) {
  document.documentElement.dataset.theme = id;
  localStorage.setItem('theme', id);
}
applyTheme(localStorage.getItem('theme') || 'gece');

function themePreview(t) {
  const [bg, side, a1, a2, row] = t.c;
  return `<div class="pv" style="background:${bg}">
    <div class="s" style="background:${side}"><i style="background:${row}"></i><i class="a" style="background:linear-gradient(90deg,${a1},${a2})"></i><i style="background:${row}"></i><i style="background:${row}"></i></div>
    <div class="m"><i style="background:${row};width:70%"></i><i style="background:${row}"></i><i style="background:${row}"></i><i style="background:linear-gradient(90deg,${a1},${a2});width:40%"></i></div>
  </div>`;
}

document.getElementById('themeBtn').onclick = () => {
  const cur = document.documentElement.dataset.theme;
  const html = `<p class="muted">Bir temaya tıklayın; hemen uygulanır.</p><div class="themes">` +
    THEMES.map((t) => `<button class="theme-card ${t.id === cur ? 'on' : ''}" data-theme-id="${t.id}">${themePreview(t)}<div class="nm">${t.name}</div></button>`).join('') + '</div>';
  modal('🎨 Tema seç', html, [{ label: 'Tamam', cls: 'primary', value: 1 }]);
  $('#mBody').onclick = (e) => {
    const b = e.target.closest('[data-theme-id]');
    if (!b) return;
    applyTheme(b.dataset.themeId);
    $$('.theme-card').forEach((x) => x.classList.toggle('on', x === b));
  };
};
