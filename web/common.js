// Ortak yardımcılar, gezinme, pencere (modal)
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const API = window.api;
const call = (ch, ...a) => API.invoke(ch, ...a);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const collator = new Intl.Collator('tr', { sensitivity: 'base', numeric: true });
const lc = (s) => String(s || '').toLocaleLowerCase('tr');

function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'show' + (err ? ' err' : '');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.className = ''), 4000);
}

function fmtBytes(b) {
  if (b == null || b < 0) return '—';
  if (b < 1024) return b + ' B';
  const u = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { b /= 1024; i++; } while (b >= 1024 && i < u.length - 1);
  return b.toFixed(b < 10 ? 2 : b < 100 ? 1 : 0).replace('.', ',') + ' ' + u[i];
}
const fmtKB = (kb) => (kb ? fmtBytes(kb * 1024) : '');
const fmtDate = (d) => (/^\d{8}$/.test(d) ? `${d.slice(6, 8)}.${d.slice(4, 6)}.${d.slice(0, 4)}` : '');
const initial = (n) => esc((String(n || '?').trim()[0] || '?').toUpperCase());

// ---------- modal ----------
// buttons: [{label, cls, value}] -> seçilen value ile çözülür
function modal(title, bodyHtml, buttons) {
  return new Promise((resolve) => {
    $('#mTitle').textContent = title;
    $('#mBody').innerHTML = bodyHtml;
    $('#mButtons').innerHTML = '';
    for (const b of buttons) {
      const el = document.createElement('button');
      el.className = b.cls || 'ghost';
      el.textContent = b.label;
      el.onclick = () => { $('#modal').hidden = true; resolve(b.value); };
      $('#mButtons').appendChild(el);
    }
    $('#modal').hidden = false;
  });
}
const confirmBox = (title, html, okLabel = 'Evet', danger = true) =>
  modal(title, html, [{ label: 'Vazgeç', value: false }, { label: okLabel, cls: danger ? 'danger solid' : 'primary', value: true }]);

// ---------- gezinme ----------
const tabHooks = {};
const loaded = new Set();
function onTab(id, fn) { tabHooks[id] = fn; }
function showTab(id) {
  $$('.tab').forEach((x) => x.classList.toggle('active', x.dataset.tab === id));
  $$('.panel').forEach((p) => p.classList.toggle('active', p.id === id));
  if (!loaded.has(id) && tabHooks[id]) { loaded.add(id); tabHooks[id](); }
  window.dispatchEvent(new CustomEvent('tabchange', { detail: id }));
}
$$('.tab').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

call('app:version').then((v) => ($('#ver').textContent = 'Sürüm ' + v));
let IS_ADMIN = false;
call('app:is-admin').then((a) => {
  IS_ADMIN = a;
  $('#adminState').textContent = a ? '🛡 Yönetici olarak çalışıyor' : 'Normal kullanıcı yetkisi. Sistem alanları için izin istenir.';
  $('#relaunchAdmin').hidden = a;
});
$('#relaunchAdmin').onclick = async () => {
  if (!(await call('app:relaunch-admin'))) toast('Yönetici izni verilmedi.', true);
};

// liste içinde tıklanan düğmeyi bulmak için
function delegate(root, handler) {
  $(root).addEventListener('click', (e) => {
    const btn = e.target.closest('button,[data-act]');
    if (!btn || !$(root).contains(btn)) return;
    const row = btn.closest('[data-i]');
    handler(btn.dataset.act, row, btn, e);
  });
}

// ---------- uygulama güncellemesi ----------
let updAsked = false, readyAsked = false;
async function onUpdate(s) {
  const box = $('#updBox');
  if (s.status === 'available') {
    box.hidden = false;
    box.innerHTML = `<b>🎁 Yeni sürüm: ${esc(s.version)}</b><button class="primary small" id="updGo">Güncelle</button>`;
    $('#updGo').onclick = startUpdate;
    if (!updAsked) {
      updAsked = true;
      const notes = s.notes ? `<p class="muted" style="white-space:pre-wrap;max-height:200px;overflow:auto">${esc(s.notes.slice(0, 1500))}</p>` : '';
      const ok = await modal('Güncelleme var', `<p>Program Ekle Kaldır'ın yeni sürümü (<b>${esc(s.version)}</b>) yayınlandı. Şimdi güncellensin mi?</p>${notes}<p class="muted">İndirme arka planda yapılır, programı kullanmaya devam edebilirsiniz.</p>`,
        [{ label: 'Daha sonra', value: false }, { label: 'Güncelle', cls: 'primary', value: true }]);
      if (ok) startUpdate();
    }
  } else if (s.status === 'downloading') {
    box.hidden = false;
    box.innerHTML = `<span>⬇ Güncelleme indiriliyor… %${s.percent || 0}</span><div class="bar"><div style="width:${s.percent || 0}%"></div></div>
      <span class="muted">${s.total ? fmtBytes(s.transferred) + ' / ' + fmtBytes(s.total) : ''}${s.speed ? ' · ' + fmtBytes(s.speed) + '/sn' : ''}</span>`;
  } else if (s.status === 'ready') {
    box.hidden = false;
    box.innerHTML = `<b>✅ Güncelleme hazır (${esc(s.version)})</b><button class="primary small" id="updInstall">Yeniden başlat ve kur</button><span class="muted">Ya da program kapanınca kendiliğinden kurulur.</span>`;
    $('#updInstall').onclick = () => call('app:update-install');
    if (!readyAsked) {
      readyAsked = true;
      const now = await modal('Güncelleme indirildi', `<p>Sürüm <b>${esc(s.version)}</b> kurulmaya hazır. Program kısa süreliğine kapanıp yeni sürümle yeniden açılacak.</p>`,
        [{ label: 'Kapanınca kur', value: false }, { label: 'Şimdi yeniden başlat', cls: 'primary', value: true }]);
      if (now) call('app:update-install');
    }
  } else if (s.status === 'error') {
    box.hidden = false;
    box.innerHTML = `<span class="status-bad">Güncelleme indirilemedi.</span><span class="muted">${esc(s.error || '')}</span><button class="ghost small" id="updRetry">Tekrar dene</button>`;
    $('#updRetry').onclick = async () => { updAsked = true; const r = await call('app:update-check'); if (r.status === 'available') startUpdate(); };
  } else box.hidden = true;
}
async function startUpdate() {
  if (await call('app:update-download')) toast('Güncelleme arka planda indiriliyor. Programı kullanmaya devam edebilirsiniz.');
}
API.on('app:update', onUpdate);
call('app:update-state').then(onUpdate);
