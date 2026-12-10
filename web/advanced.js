// Kayıt defteri temizleyici ve yedekler
let regItems = [], regCats = {};
const regSel = new Set();

async function initReg() { regCats = await call('reg:cats'); }

$('#rgScan').onclick = async () => {
  $('#rgScan').disabled = true;
  $('#rgMsg').textContent = 'Taranıyor…';
  $('#rgList').innerHTML = '<div class="spinner"></div>';
  try { regItems = await call('reg:scan'); } catch (e) { regItems = []; toast('Tarama hatası: ' + e.message, true); }
  regSel.clear();
  regItems.forEach((_, i) => regSel.add(i));
  $('#rgScan').disabled = false;
  $('#rgMsg').textContent = regItems.length ? `${regItems.length} geçersiz kayıt bulundu` : 'Sorun bulunamadı 🎉';
  renderReg();
};

function renderReg() {
  if (!regItems.length) { $('#rgList').innerHTML = '<div class="empty">Geçersiz kayıt yok.</div>'; $('#rgClean').disabled = true; return; }
  let html = '';
  for (const cat of Object.keys(regCats)) {
    const idx = regItems.map((it, i) => (it.cat === cat ? i : -1)).filter((i) => i >= 0);
    if (!idx.length) continue;
    const all = idx.every((i) => regSel.has(i));
    html += `<div class="group-title"><label class="chk"><input type="checkbox" data-cat="${cat}" ${all ? 'checked' : ''}> ${esc(regCats[cat])} (${idx.length})</label></div>`;
    html += idx.map((i) => {
      const it = regItems[i];
      return `<div class="item ${regSel.has(i) ? 'sel' : ''}" data-i="${i}">
        <input type="checkbox" data-act="sel" ${regSel.has(i) ? 'checked' : ''}>
        <div class="ico">${it.value == null ? '🔑' : '🔹'}</div>
        <div class="info"><div class="name">${esc(it.label || it.value || '')}</div>
          <div class="meta" title="${esc(it.key)}${it.value != null ? ' → ' + esc(it.value) : ''}">Eksik: ${esc(it.path)} · ${esc(it.key)}</div></div>
        <div></div><div></div>
      </div>`;
    }).join('');
  }
  $('#rgList').innerHTML = html;
  $('#rgClean').disabled = !regSel.size;
  $('#rgClean').textContent = regSel.size ? `Seçilenleri temizle (${regSel.size})` : 'Seçilenleri temizle';
}

$('#rgList').addEventListener('change', (e) => {
  const c = e.target;
  if (c.dataset.cat) {
    regItems.forEach((it, i) => { if (it.cat === c.dataset.cat) c.checked ? regSel.add(i) : regSel.delete(i); });
  } else if (c.dataset.act === 'sel') {
    const i = Number(c.closest('[data-i]').dataset.i);
    c.checked ? regSel.add(i) : regSel.delete(i);
  }
  renderReg();
});

$('#rgClean').onclick = async () => {
  const items = [...regSel].map((i) => regItems[i]);
  if (!(await confirmBox('Kayıt defterini temizle', `<p>${items.length} geçersiz kayıt silinecek.</p><p class="muted">Silmeden önce ilgili anahtarlar Belgeler › "Program Ekle Kaldır Yedekleri" klasörüne yedeklenir. Bir sorun olursa "Yedekler" düğmesinden geri yükleyebilirsiniz. Tüm kullanıcılar kısmındaki kayıtlar için yönetici izni istenir.</p>`, 'Temizle'))) return;
  $('#rgClean').disabled = true;
  $('#rgMsg').innerHTML = '<span class="spinner inline"></span>Temizleniyor…';
  const r = await call('reg:clean', items);
  $('#rgMsg').textContent = `${r.ok}/${r.total} kayıt temizlendi.`;
  toast(`${r.ok}/${r.total} kayıt temizlendi. Yedek alındı.`, r.ok < r.total);
  $('#rgScan').click();
};

$('#rgBackups').onclick = async () => {
  const bks = await call('bk:list');
  const body = bks.length
    ? `<p class="muted">Kayıt defterinden silinen her şey silinmeden önce buraya yedeklenir. "Geri yükle" yedeği kayıt defterine geri yazar.</p>` +
      bks.map((b, i) => `<div class="lo" style="grid-template-columns:minmax(0,1fr) auto auto"><span class="p">${esc(b.name)}<br><span class="muted">${b.files} anahtar</span></span>
        <span></span><button class="ghost small" data-bk="${i}">Geri yükle</button></div>`).join('')
    : '<p class="muted">Henüz yedek yok.</p>';
  const p = modal('Kayıt defteri yedekleri', body, [{ label: 'Klasörü aç', value: 'open' }, { label: 'Kapat', cls: 'primary', value: 0 }]);
  $('#mBody').onclick = async (e) => {
    const b = e.target.closest('[data-bk]');
    if (!b) return;
    b.disabled = true; b.textContent = 'Yükleniyor…';
    try { const n = await call('bk:restore', bks[b.dataset.bk].dir); b.textContent = `Geri yüklendi (${n}) ✓`; }
    catch (err) { b.textContent = 'Olmadı'; toast('Geri yüklenemedi: ' + err.message, true); }
  };
  if ((await p) === 'open') call('bk:open');
  $('#mBody').onclick = null;
};
onTab('regclean', initReg);
