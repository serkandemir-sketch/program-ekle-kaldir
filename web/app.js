const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const collator = new Intl.Collator('tr', { sensitivity: 'base', numeric: true });

function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'show' + (err ? ' err' : '');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.className = ''), 3500);
}

function fmtSize(kb) {
  if (!kb) return '';
  if (kb < 1024) return kb + ' KB';
  if (kb < 1024 * 1024) return (kb / 1024).toFixed(1) + ' MB';
  return (kb / 1024 / 1024).toFixed(2) + ' GB';
}
function fmtDate(d) {
  return /^\d{8}$/.test(d) ? `${d.slice(6, 8)}.${d.slice(4, 6)}.${d.slice(0, 4)}` : '';
}
const initial = (n) => esc((n || '?').trim()[0]?.toUpperCase() || '?');

// ---------- sekmeler ----------
document.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === b));
  document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === b.dataset.tab));
  if (b.dataset.tab === 'store' && !storeLoaded) loadStore();
}));

window.api.version().then((v) => ($('#ver').textContent = 'Sürüm ' + v));

// ---------- yüklü programlar ----------
let programs = [];
const iconCache = new Map();

async function loadPrograms() {
  $('#list').innerHTML = '<div class="spinner"></div>';
  $('#summary').textContent = 'Programlar okunuyor…';
  try {
    programs = await window.api.listPrograms();
    renderPrograms();
  } catch (e) {
    $('#list').innerHTML = `<div class="empty">Liste okunamadı: ${esc(e.message)}</div>`;
  }
}

function renderPrograms() {
  const q = $('#q').value.trim().toLocaleLowerCase('tr');
  const sort = $('#sort').value;
  let rows = programs.filter((p) => !q || (p.name + ' ' + p.publisher).toLocaleLowerCase('tr').includes(q));
  rows.sort((a, b) => {
    if (sort === 'size') return (b.size || 0) - (a.size || 0);
    if (sort === 'date') return (b.date || '').localeCompare(a.date || '');
    if (sort === 'publisher') return collator.compare(a.publisher || '~', b.publisher || '~') || collator.compare(a.name, b.name);
    return collator.compare(a.name, b.name);
  });
  const total = rows.reduce((s, p) => s + (p.size || 0), 0);
  $('#summary').textContent = `${rows.length} program` + (rows.length !== programs.length ? ` (toplam ${programs.length})` : '') + (total ? ` · ${fmtSize(total)}` : '');
  if (!rows.length) { $('#list').innerHTML = '<div class="empty">Eşleşen program yok.</div>'; return; }

  $('#list').innerHTML = rows.map((p, i) => `
    <div class="item" data-i="${programs.indexOf(p)}">
      <div class="ico">${iconCache.get(p.icon) ? `<img src="${iconCache.get(p.icon)}">` : initial(p.name)}</div>
      <div class="info">
        <div class="name" title="${esc(p.name)}">${esc(p.name)}</div>
        <div class="meta">${[p.publisher, p.version && 'v' + p.version, fmtDate(p.date), p.scope].filter(Boolean).map(esc).join(' · ')}</div>
      </div>
      <div class="size">${fmtSize(p.size)}</div>
      <div class="actions">
        ${p.location ? '<button class="ghost" data-act="folder" title="Kurulum klasörünü aç">Klasör</button>' : ''}
      </div>
      <div class="actions"><button class="danger" data-act="remove">Kaldır</button></div>
    </div>`).join('');
  loadIcons();
}

// simgeleri sırayla yükle
let iconRun = 0;
async function loadIcons() {
  const run = ++iconRun;
  for (const el of document.querySelectorAll('#list .item')) {
    if (run !== iconRun) return;
    const p = programs[el.dataset.i];
    if (!p.icon || iconCache.has(p.icon)) continue;
    const url = await window.api.getIcon(p.icon);
    iconCache.set(p.icon, url);
    if (url) el.querySelector('.ico').innerHTML = `<img src="${url}">`;
  }
}

$('#list').addEventListener('click', async (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  const row = btn.closest('.item');
  const p = programs[row.dataset.i];
  if (btn.dataset.act === 'folder') {
    if (!(await window.api.openFolder(p.location))) toast('Klasör bulunamadı.', true);
    return;
  }
  row.classList.add('busy');
  btn.textContent = 'Kaldırılıyor…';
  try {
    const r = await window.api.uninstall(p);
    if (r.cancelled) { row.classList.remove('busy'); btn.textContent = 'Kaldır'; return; }
    await loadPrograms();
    const still = programs.some((x) => x.key === p.key);
    toast(still ? `"${p.name}" hâlâ listede. Kaldırma iptal edilmiş olabilir.` : `"${p.name}" kaldırıldı.`, still);
  } catch (err) {
    row.classList.remove('busy'); btn.textContent = 'Kaldır';
    toast('Kaldırma başlatılamadı: ' + err.message, true);
  }
});

$('#q').addEventListener('input', renderPrograms);
$('#sort').addEventListener('change', renderPrograms);
$('#refresh').addEventListener('click', loadPrograms);
document.addEventListener('keydown', (e) => { if (e.key === 'F5') { e.preventDefault(); loadPrograms(); } });

// ---------- mağaza ----------
let store = [], storeLoaded = false;
async function loadStore() {
  storeLoaded = true;
  $('#slist').innerHTML = '<div class="spinner"></div>';
  try { store = await window.api.listStore(); renderStore(); }
  catch (e) { $('#slist').innerHTML = `<div class="empty">Okunamadı: ${esc(e.message)}</div>`; }
}
function renderStore() {
  const q = $('#sq').value.trim().toLocaleLowerCase('tr');
  const rows = store.filter((p) => !q || (p.name + ' ' + p.publisher).toLocaleLowerCase('tr').includes(q))
    .sort((a, b) => collator.compare(a.name, b.name));
  $('#ssummary').textContent = `${rows.length} uygulama`;
  $('#slist').innerHTML = rows.length ? rows.map((p) => `
    <div class="item" data-i="${store.indexOf(p)}">
      <div class="ico">${initial(p.name.split('.').pop())}</div>
      <div class="info"><div class="name">${esc(p.name)}</div><div class="meta">${esc(p.publisher)} · v${esc(p.version)}</div></div>
      <div></div><div></div>
      <div class="actions"><button class="danger">Kaldır</button></div>
    </div>`).join('') : '<div class="empty">Uygulama yok.</div>';
}
$('#slist').addEventListener('click', async (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  const row = btn.closest('.item');
  const p = store[row.dataset.i];
  row.classList.add('busy');
  try {
    const r = await window.api.uninstallStore(p);
    if (r.cancelled) { row.classList.remove('busy'); return; }
    toast(`"${p.name}" kaldırıldı.`);
    loadStore();
  } catch (err) { row.classList.remove('busy'); toast('Kaldırılamadı: ' + err.message, true); }
});
$('#sq').addEventListener('input', renderStore);
$('#srefresh').addEventListener('click', loadStore);

// ---------- ekle ----------
$('#pick').addEventListener('click', async () => {
  $('#pick').disabled = true;
  $('#pickmsg').textContent = 'Kurulum çalışıyor…';
  try {
    const r = await window.api.installFile();
    $('#pickmsg').textContent = r.cancelled ? '' : `"${r.file}" kurulumu bitti.`;
    if (!r.cancelled) loadPrograms();
  } catch (e) { $('#pickmsg').textContent = ''; toast('Kurulum başlatılamadı: ' + e.message, true); }
  $('#pick').disabled = false;
});

$('#wform').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('#wq').value.trim();
  if (!q) return;
  $('#wmsg').textContent = 'Aranıyor…';
  $('#wlist').innerHTML = '<div class="spinner"></div>';
  const r = await window.api.wingetSearch(q);
  if (r.error) { $('#wmsg').textContent = 'Arama başarısız: ' + r.error; $('#wlist').innerHTML = ''; return; }
  $('#wmsg').textContent = r.items.length ? `${r.items.length} sonuç` : 'Sonuç bulunamadı.';
  $('#wlist').innerHTML = r.items.map((p) => `
    <div class="item w" data-id="${esc(p.id)}">
      <div class="ico">${initial(p.name)}</div>
      <div class="info"><div class="name">${esc(p.name)}</div><div class="meta">${esc(p.id)} · ${esc(p.version)} · ${esc(p.source)}</div><div class="progress"></div></div>
      <div class="actions"><button class="primary">Yükle</button></div>
    </div>`).join('');
});

$('#wlist').addEventListener('click', async (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  const row = btn.closest('.item');
  const id = row.dataset.id;
  btn.disabled = true; btn.textContent = 'Yükleniyor…';
  const r = await window.api.wingetInstall(id);
  btn.textContent = r.ok ? 'Yüklendi ✓' : 'Hata';
  row.querySelector('.progress').textContent = r.ok ? '' : row.querySelector('.progress').textContent;
  toast(r.ok ? `${id} yüklendi.` : `${id} yüklenemedi (kod ${r.code}).`, !r.ok);
  if (!r.ok) btn.disabled = false, btn.textContent = 'Tekrar dene';
  if (r.ok) loadPrograms();
});
window.api.onWingetProgress(({ id, text }) => {
  const row = [...document.querySelectorAll('#wlist .item')].find((x) => x.dataset.id === id);
  if (row) row.querySelector('.progress').textContent = text;
});

loadPrograms();
