// Bakım: güncellemeler, başlangıç, eklentiler, sadeleştirme
// ---------- güncellemeler ----------
let upds = [];
$('#updScan').onclick = async () => {
  $('#updScan').disabled = true;
  $('#updMsg').textContent = 'Denetleniyor (yarım dakika sürebilir)…';
  $('#updList').innerHTML = '<div class="spinner"></div>';
  upds = await call('winget:upgrades');
  $('#updScan').disabled = false;
  $('#updAll').disabled = !upds.length;
  $('#updMsg').textContent = upds.length ? `${upds.length} güncelleme var` : '';
  $('#updList').innerHTML = upds.length ? upds.map((u, i) => `
    <div class="item nochk" data-i="${i}" data-id="${esc(u.id)}">
      <div class="ico">${initial(u.name)}</div>
      <div class="info"><div class="name">${esc(u.name)}</div><div class="meta">${esc(u.id)} · ${esc(u.version)} → <b>${esc(u.available)}</b></div><div class="progress"></div></div>
      <div></div>
      <div class="actions"><button class="primary" data-act="up">Güncelle</button></div>
    </div>`).join('') : '<div class="empty">Tüm programlar güncel 🎉</div>';
};
async function upgradeRow(row) {
  const btn = row.querySelector('button');
  btn.disabled = true; btn.textContent = 'Güncelleniyor…';
  const r = await call('winget:upgrade', row.dataset.id);
  btn.textContent = r.ok ? 'Güncellendi ✓' : 'Hata (tekrar dene)';
  btn.disabled = r.ok;
  if (!r.ok) row.querySelector('.progress').textContent += ` (kod ${r.code})`;
  return r.ok;
}
delegate('#updList', (act, row) => { if (act === 'up') upgradeRow(row); });
$('#updAll').onclick = async () => {
  $('#updAll').disabled = true;
  let ok = 0;
  const rows = $$('#updList .item');
  for (const r of rows) if (!r.querySelector('button').disabled && await upgradeRow(r)) ok++;
  toast(`${ok}/${rows.length} program güncellendi.`, ok < rows.length);
};

// ---------- başlangıç ----------
let startup = [];
async function loadStartup() {
  $('#stList').innerHTML = '<div class="spinner"></div>';
  try { startup = await call('st:list'); renderStartup(); }
  catch (e) { $('#stList').innerHTML = `<div class="empty">Okunamadı: ${esc(e.message)}</div>`; }
}
function renderStartup() {
  const q = lc($('#stq').value);
  const rows = startup.filter((s) => !q || lc(s.name + ' ' + s.cmd).includes(q)).sort((a, b) => (b.enabled - a.enabled) || collator.compare(a.name, b.name));
  const on = startup.filter((s) => s.enabled).length;
  $('#stList').innerHTML = `<div class="muted">${startup.length} öğe · ${on} açık</div>` + rows.map((s) => `
    <div class="item nochk" data-i="${startup.indexOf(s)}">
      <label class="switch" title="${s.enabled ? 'Açık' : 'Kapalı'}"><input type="checkbox" data-act="tog" ${s.enabled ? 'checked' : ''}><span></span></label>
      <div class="info"><div class="name">${esc(s.name)}${s.kind === 'task' ? '<span class="tag info">görev</span>' : ''}</div><div class="meta" title="${esc(s.cmd)}">${esc(s.scope)} · ${esc(s.cmd)}</div></div>
      <div></div>
      <div class="actions"><button class="danger" data-act="del" title="Başlangıç girdisini tamamen sil">Sil</button></div>
    </div>`).join('');
}
delegate('#stList', async (act, row, el) => {
  if (!row) return;
  const s = startup[row.dataset.i];
  if (act === 'tog') {
    const want = el.checked;
    row.classList.add('busy');
    try { await call('st:set', s, want); s.enabled = want; toast(`${s.name} başlangıçta ${want ? 'açıldı' : 'kapatıldı'}.`); }
    catch (e) { el.checked = !want; toast('Değiştirilemedi: ' + e.message, true); }
    row.classList.remove('busy');
    renderStartup();
  }
  if (act === 'del') {
    if (!(await confirmBox('Başlangıç girdisini sil', `<p><b>${esc(s.name)}</b> başlangıç listesinden tamamen silinsin mi?</p><p class="muted">Program silinmez. Kayıt defteri girdisi önce yedeklenir. Sadece kapatmak için anahtarı kullanmanız daha güvenlidir.</p>`, 'Sil'))) return;
    try { await call('st:delete', s); toast('Silindi.'); loadStartup(); } catch (e) { toast('Silinemedi: ' + e.message, true); }
  }
});
$('#stq').addEventListener('input', renderStartup);
$('#stRefresh').onclick = loadStartup;
onTab('startup', loadStartup);

// ---------- eklentiler ----------
let exts = [];
async function loadExt() {
  $('#exList').innerHTML = '<div class="spinner"></div>';
  try { exts = await call('ext:list'); renderExt(); }
  catch (e) { $('#exList').innerHTML = `<div class="empty">Okunamadı: ${esc(e.message)}</div>`; }
}
function renderExt() {
  const q = lc($('#exq').value);
  const rows = exts.filter((x) => !q || lc(x.name + ' ' + x.id + ' ' + x.browserName).includes(q));
  if (!rows.length) { $('#exList').innerHTML = '<div class="empty">Eklenti bulunamadı.</div>'; return; }
  const risk = (x) => (x.forced ? 3 : 0) + (!x.store ? 2 : 0) + (x.broad ? 1 : 0);
  rows.sort((a, b) => risk(b) - risk(a) || collator.compare(a.name, b.name));
  $('#exList').innerHTML = rows.map((x) => `
    <div class="item nochk" data-i="${exts.indexOf(x)}">
      <div class="ico">🧩</div>
      <div class="info">
        <div class="name">${esc(x.name)}
          ${x.forced ? '<span class="tag bad" title="Kayıt defteri politikasıyla zorla yükleniyor. Kötü amaçlı yazılımların sık kullandığı yöntem.">Zorla yüklenmiş</span>' : ''}
          ${x.unpacked ? '<span class="tag warn">Paketlenmemiş</span>' : !x.store ? '<span class="tag warn" title="Resmi mağazadan gelmiyor">Mağaza dışı</span>' : ''}
          ${x.broad ? '<span class="tag info" title="Tüm sitelerdeki verilere erişebilir">Tüm sitelere erişim</span>' : ''}
          ${!x.enabled ? '<span class="tag">Kapalı</span>' : ''}</div>
        <div class="meta" title="${esc(x.desc)}">${esc(x.browserName)}${x.profileName ? ' · ' + esc(x.profileName) : ''}${x.version ? ' · v' + esc(x.version) : ''} · ${esc(x.desc || x.id)}</div>
      </div>
      <div></div>
      <div class="actions">
        ${x.browser ? '<button class="ghost" data-act="open" title="Tarayıcının eklenti sayfasında aç">Tarayıcıda aç</button>' : ''}
        ${x.forced ? '<button class="danger" data-act="policy">Zorlamayı kaldır</button>' : ''}
        ${x.browser && !x.unpacked ? '<button class="danger" data-act="files">Kaldır</button>' : ''}
      </div>
    </div>`).join('');
}
delegate('#exList', async (act, row) => {
  if (!row) return;
  const x = exts[row.dataset.i];
  if (act === 'open') { const r = await call('ext:open', x); if (r.error) toast(r.error, true); }
  if (act === 'policy') {
    if (!(await confirmBox('Zorla yüklemeyi kaldır', `<p><b>${esc(x.name)}</b> için kayıt defterindeki zorla yükleme politikası silinsin mi?</p><p class="muted">Sonra eklentiyi tarayıcıdan normal şekilde kaldırabilirsiniz. Politika önce yedeklenir.</p>`, 'Kaldır'))) return;
    try { await call('ext:remove-policy', x); toast('Politika kaldırıldı. Tarayıcıyı yeniden başlatın.'); loadExt(); } catch (e) { toast('Olmadı: ' + e.message, true); }
  }
  if (act === 'files') {
    if (!(await confirmBox('Eklentiyi kaldır', `<p><b>${esc(x.name)}</b> (${esc(x.browserName)}) eklenti dosyaları Geri Dönüşüm Kutusu'na taşınsın mı?</p>
      <p class="muted">Tarayıcı tamamen kapalı olmalı. Tarayıcı senkronizasyonu açıksa eklenti geri gelebilir; en temiz yol "Tarayıcıda aç" deyip oradan kaldırmaktır.</p>`, 'Kaldır'))) return;
    const r = await call('ext:remove-files', x);
    if (r.error) toast(r.error, true); else { toast('Eklenti kaldırıldı.'); loadExt(); }
  }
});
$('#exq').addEventListener('input', renderExt);
$('#exRefresh').onclick = loadExt;
onTab('extensions', loadExt);

// ---------- sadeleştirme ----------
let bloat = [], priv = [];
async function loadDebloat() {
  $('#privList').innerHTML = '<div class="spinner"></div>';
  $('#blList').innerHTML = '<div class="spinner"></div>';
  [priv, bloat] = await Promise.all([call('priv:list'), call('bloat:list')]);
  renderPriv(); renderBloat();
}
function renderPriv() {
  $('#privList').innerHTML = priv.map((p, i) => `
    <div class="item nochk" data-i="${i}">
      <label class="switch"><input type="checkbox" data-act="tog" ${p.on ? 'checked' : ''}><span></span></label>
      <div class="info"><div class="name">${esc(p.name)}${p.admin ? '<span class="tag info">yönetici</span>' : ''}</div><div class="meta" title="${esc(p.desc)}">${esc(p.desc)}</div></div>
      <div></div><div></div>
    </div>`).join('');
}
delegate('#privList', async (act, row, el) => {
  if (act !== 'tog') return;
  const p = priv[row.dataset.i];
  row.classList.add('busy');
  try { await call('priv:set', p.id, el.checked); p.on = el.checked; toast(`${p.name}: ${el.checked ? 'uygulandı' : 'varsayılana döndü'}. Bazı ayarlar oturumu kapatıp açınca etkinleşir.`); }
  catch (e) { el.checked = !el.checked; toast('Uygulanamadı: ' + e.message, true); }
  row.classList.remove('busy');
});
function renderBloat() {
  $('#blList').innerHTML = bloat.length ? bloat.map((b, i) => `
    <label title="${esc(b.id)}"><input type="checkbox" data-bl="${i}"> <span>${esc(b.name)}${b.recommended ? ' <span class="tag ok">önerilir</span>' : ''}</span></label>`).join('')
    : '<div class="muted">Listede tanınan önceden yüklü uygulama kalmamış.</div>';
}
$('#blSelRec').onclick = () => $$('[data-bl]').forEach((c) => (c.checked = bloat[c.dataset.bl].recommended));
$('#blSelNone').onclick = () => $$('[data-bl]').forEach((c) => (c.checked = false));
$('#blGo').onclick = async () => {
  const chosen = $$('[data-bl]').filter((c) => c.checked).map((c) => bloat[c.dataset.bl]);
  if (!chosen.length) return toast('Önce uygulama seçin.', true);
  if (!(await confirmBox('Uygulamaları kaldır', `<p>${chosen.length} uygulama kaldırılacak:</p><p class="muted">${chosen.map((c) => esc(c.name)).join(', ')}</p><p class="muted">İsterseniz hepsi Microsoft Store'dan yeniden kurulabilir.</p>`, 'Kaldır'))) return;
  $('#blGo').disabled = true;
  $('#blMsg').innerHTML = '<span class="spinner inline"></span>Kaldırılıyor…';
  const res = await call('bloat:remove', chosen, $('#blAll').checked);
  const ok = res.filter(Boolean).length;
  $('#blMsg').textContent = `${ok}/${chosen.length} uygulama kaldırıldı.`;
  $('#blGo').disabled = false;
  bloat = await call('bloat:list'); renderBloat();
};
onTab('debloat', loadDebloat);
