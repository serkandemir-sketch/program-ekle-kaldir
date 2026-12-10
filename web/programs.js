// Yüklü programlar, Mağaza, Program Ekle, kurulum izleme
let programs = [];
const selected = new Set();
const iconCache = new Map();

async function loadPrograms() {
  $('#list').innerHTML = '<div class="spinner"></div>';
  $('#summary').textContent = 'Programlar okunuyor…';
  try { programs = await call('prog:list'); renderPrograms(); }
  catch (e) { $('#list').innerHTML = `<div class="empty">Liste okunamadı: ${esc(e.message)}</div>`; }
}

function visiblePrograms() {
  const q = lc($('#q').value.trim());
  const sort = $('#sort').value;
  const rows = programs.filter((p) => !q || lc(p.name + ' ' + p.publisher).includes(q));
  rows.sort((a, b) => {
    if (sort === 'size') return (b.size || 0) - (a.size || 0);
    if (sort === 'date') return (b.date || '').localeCompare(a.date || '');
    if (sort === 'publisher') return collator.compare(a.publisher || '~', b.publisher || '~') || collator.compare(a.name, b.name);
    return collator.compare(a.name, b.name);
  });
  return rows;
}

function renderPrograms() {
  const rows = visiblePrograms();
  const total = rows.reduce((s, p) => s + (p.size || 0), 0);
  $('#summary').textContent = `${rows.length} program` + (rows.length !== programs.length ? ` (toplam ${programs.length})` : '') + (total ? ` · ${fmtKB(total)}` : '');
  updateBatch();
  if (!rows.length) { $('#list').innerHTML = '<div class="empty">Eşleşen program yok.</div>'; return; }
  $('#list').innerHTML = rows.map((p) => {
    const i = programs.indexOf(p);
    const tags = (p.traced ? '<span class="tag ok" title="Kurulumu izlendi; iz bırakmadan kaldırılabilir">İzlendi</span>' : '') +
      (p.broken ? '<span class="tag bad" title="Kaldırma programı diskte yok">Kaldırıcı eksik</span>' : '');
    return `
    <div class="item ${selected.has(p.key) ? 'sel' : ''}" data-i="${i}">
      <input type="checkbox" data-act="sel" ${selected.has(p.key) ? 'checked' : ''}>
      <div class="ico">${iconCache.get(p.icon) ? `<img src="${iconCache.get(p.icon)}">` : initial(p.name)}</div>
      <div class="info">
        <div class="name" title="${esc(p.name)}">${esc(p.name)}${tags}</div>
        <div class="meta">${[p.publisher, p.version && 'v' + p.version, fmtDate(p.date), p.scope].filter(Boolean).map(esc).join(' · ')}</div>
      </div>
      <div class="size">${fmtKB(p.size)}</div>
      <div class="actions">
        ${p.location ? '<button class="ghost" data-act="folder" title="Kurulum klasörünü aç">📂</button>' : ''}
        <button class="ghost" data-act="force" title="Kaldırıcı çalışmıyorsa: klasör ve kayıtları doğrudan sil">Zorla</button>
        <button class="danger" data-act="remove">Kaldır</button>
      </div>
    </div>`;
  }).join('');
  loadIcons();
}

let iconRun = 0;
async function loadIcons() {
  const run = ++iconRun;
  for (const el of $$('#list .item')) {
    if (run !== iconRun) return;
    const p = programs[el.dataset.i];
    if (!p.icon || iconCache.has(p.icon)) continue;
    const url = await call('prog:icon', p.icon);
    iconCache.set(p.icon, url);
    if (url) el.querySelector('.ico').innerHTML = `<img src="${url}">`;
  }
}

function updateBatch() {
  for (const k of [...selected]) if (!programs.some((p) => p.key === k)) selected.delete(k);
  $('#batchbar').hidden = selected.size === 0;
  $('#batchCount').textContent = `${selected.size} program seçildi`;
}

// ---- artık penceresi ----
const TYPE = { dir: ['📁', 'Klasör'], file: ['📄', 'Dosya'], key: ['🔑', 'Kayıt anahtarı'], value: ['🔹', 'Kayıt değeri'], service: ['⚙', 'Servis'], task: ['⏰', 'Zamanlanmış görev'] };

async function leftoverDialog(title, groups) {
  // groups: [{label, items}]
  const flat = [];
  const html = groups.map((g) => {
    if (!g.items.length) return '';
    return `<div class="group-title">${esc(g.label)}</div>` + g.items.map((it) => {
      const n = flat.push(it) - 1;
      const [ic, tn] = TYPE[it.type] || ['•', it.type];
      const target = it.type === 'value' ? `${it.target} → ${it.value}` : it.target;
      return `<label class="lo"><input type="checkbox" data-lo="${n}" checked><span title="${tn}">${ic}</span>
        <span class="p" title="${esc(target)}">${esc(target)}<br><span class="muted">${tn} · ${esc(it.reason || '')}</span></span>
        <span class="muted">${it.size ? fmtBytes(it.size) : ''}</span></label>`;
    }).join('');
  }).join('');
  if (!flat.length) return null;
  const go = await modal(title,
    `<p class="muted">Aşağıdakiler programdan geriye kalmış görünüyor. Silmek istemediklerinizin işaretini kaldırın. Klasörler Geri Dönüşüm Kutusu'na taşınır, kayıt defteri öğeleri önce yedeklenir.</p>${html}`,
    [{ label: 'Atla', value: false }, { label: 'Seçilenleri sil', cls: 'danger solid', value: true }]);
  if (!go) return null;
  const chosen = flat.filter((_, i) => document.querySelector(`[data-lo="${i}"]`)?.checked);
  return chosen;
}

async function cleanLeftovers(items, label) {
  if (!items || !items.length) return;
  toast('Artıklar siliniyor…');
  const r = await call('prog:remove-leftovers', items, label);
  const ok = r.results.filter(Boolean).length;
  toast(`${ok}/${items.length} artık silindi.` + (r.backup ? ' Kayıt defteri yedeği alındı.' : ''), ok < items.length);
}

async function uninstallOne(p, opts = {}) {
  const r = await call('prog:uninstall', p, opts);
  if (r.cancelled) return { cancelled: true };
  if (r.missing) {
    if (opts.skipConfirm) return { missing: true };
    if (await confirmBox('Kaldırıcı bulunamadı', `<p>"${esc(p.name)}" programının kaldırma dosyası diskte yok. Programın klasörleri ve kayıtları doğrudan silinerek <b>zorla kaldırılsın mı?</b></p>`, 'Zorla kaldır')) {
      await forceRemove(p, true);
    }
    return { forced: true };
  }
  return r;
}

async function forceRemove(p, confirmed = false) {
  if (!confirmed && !(await confirmBox('Zorla kaldır', `<p><b>${esc(p.name)}</b> için kaldırma sihirbazı çalıştırılmadan, programın klasörleri, kayıt defteri girdileri, servisleri ve Program Ekle/Kaldır kaydı aranıp silinecek.</p><p class="muted">Bunu, normal kaldırma çalışmadığında kullanın. Bir sonraki adımda silinecekleri tek tek görebilirsiniz.</p>`, 'Taramaya başla'))) return;
  toast('Programa ait dosya ve kayıtlar taranıyor…');
  const items = await call('prog:leftovers', p, { force: true });
  const chosen = await leftoverDialog(`${p.name}: zorla kaldırma`, [{ label: p.name, items }]);
  if (!chosen) { if (!items.length) toast('Silinecek bir şey bulunamadı.', true); return; }
  await cleanLeftovers(chosen, p.name);
  await loadPrograms();
}

delegate('#list', async (act, row, btn) => {
  if (!row) return;
  const p = programs[row.dataset.i];
  if (act === 'sel') {
    btn.checked ? selected.add(p.key) : selected.delete(p.key);
    row.classList.toggle('sel', btn.checked);
    updateBatch();
    return;
  }
  if (act === 'folder') { if (!(await call('prog:open-folder', p.location))) toast('Klasör bulunamadı.', true); return; }
  if (act === 'force') { await forceRemove(p); return; }
  if (act !== 'remove') return;
  row.classList.add('busy');
  btn.textContent = 'Kaldırılıyor…';
  try {
    const r = await uninstallOne(p);
    if (r.cancelled || r.forced) { row.classList.remove('busy'); btn.textContent = 'Kaldır'; if (r.forced) loadPrograms(); return; }
    toast(r.removed ? `"${p.name}" kaldırıldı. Artıklar taranıyor…` : 'Kaldırma tamamlanmamış olabilir. Artıklar taranıyor…', !r.removed);
    const items = await call('prog:leftovers', p, {});
    const chosen = await leftoverDialog(`${p.name}: kalan dosya ve kayıtlar`, [{ label: p.name, items }]);
    if (chosen) await cleanLeftovers(chosen, p.name);
    else if (!items.length) toast(`"${p.name}" temiz kaldırıldı, artık bulunamadı.`);
  } catch (err) { toast('Kaldırma başlatılamadı: ' + err.message, true); }
  await loadPrograms();
});

$('#batchClear').onclick = () => { selected.clear(); renderPrograms(); };
$('#batchGo').onclick = async () => {
  const list = programs.filter((p) => selected.has(p.key));
  const quiet = $('#batchQuiet').checked;
  if (!(await confirmBox('Toplu kaldırma', `<p>Şu ${list.length} program sırayla kaldırılacak:</p><ul>${list.map((p) => `<li>${esc(p.name)}</li>`).join('')}</ul>
    <p class="muted">${quiet ? 'Destekleyen programlar sessiz (pencere açmadan) kaldırılır; diğerlerinin sihirbazı açılır.' : 'Her programın kendi kaldırma sihirbazı sırayla açılacak.'} Sonunda tüm artıklar tek listede gösterilir.</p>`, 'Kaldırmaya başla'))) return;
  const groups = [];
  let i = 0;
  for (const p of list) {
    i++;
    toast(`(${i}/${list.length}) ${p.name} kaldırılıyor…`);
    const r = await uninstallOne(p, { skipConfirm: true, quiet });
    if (r.missing) { groups.push({ label: `${p.name} (kaldırıcı eksik: zorla)`, items: await call('prog:leftovers', p, { force: true }) }); continue; }
    groups.push({ label: p.name, items: await call('prog:leftovers', p, {}) });
  }
  selected.clear();
  const chosen = await leftoverDialog('Toplu kaldırma: kalan dosya ve kayıtlar', groups);
  if (chosen) await cleanLeftovers(chosen, 'toplu-kaldirma');
  else toast('Toplu kaldırma bitti.');
  loadPrograms();
};

$('#q').addEventListener('input', renderPrograms);
$('#sort').addEventListener('change', renderPrograms);
$('#refresh').addEventListener('click', loadPrograms);
$('#export').addEventListener('click', () => call('prog:export', visiblePrograms()));
document.addEventListener('keydown', (e) => { if (e.key === 'F5') { e.preventDefault(); loadPrograms(); } });

// ---------- Mağaza ----------
let store = [];
async function loadStore() {
  $('#slist').innerHTML = '<div class="spinner"></div>';
  try { store = await call('store:list'); renderStore(); }
  catch (e) { $('#slist').innerHTML = `<div class="empty">Okunamadı: ${esc(e.message)}</div>`; }
}
function renderStore() {
  const q = lc($('#sq').value.trim());
  const rows = store.filter((p) => !q || lc(p.name + ' ' + p.publisher).includes(q)).sort((a, b) => collator.compare(a.name, b.name));
  $('#ssummary').textContent = `${rows.length} uygulama`;
  $('#slist').innerHTML = rows.length ? rows.map((p) => `
    <div class="item nochk" data-i="${store.indexOf(p)}">
      <div class="ico">${initial(p.name.split('.').pop())}</div>
      <div class="info"><div class="name">${esc(p.name)}</div><div class="meta">${esc(p.publisher)} · v${esc(p.version)}</div></div>
      <div></div>
      <div class="actions"><button class="danger" data-act="rm">Kaldır</button></div>
    </div>`).join('') : '<div class="empty">Uygulama yok.</div>';
}
delegate('#slist', async (act, row) => {
  if (act !== 'rm') return;
  const p = store[row.dataset.i];
  row.classList.add('busy');
  try {
    const r = await call('store:uninstall', p);
    if (r.cancelled) { row.classList.remove('busy'); return; }
    toast(`"${p.name}" kaldırıldı.`);
    loadStore();
  } catch (err) { row.classList.remove('busy'); toast('Kaldırılamadı: ' + err.message, true); }
});
$('#sq').addEventListener('input', renderStore);
$('#srefresh').addEventListener('click', loadStore);
onTab('store', loadStore);

// ---------- Ekle ----------
const PH = { files: 'Dosyalar taranıyor', registry: 'Kayıt defteri okunuyor', ready: 'Hazır. Kurulum başlayabilir.', after: 'Kurulum sonrası karşılaştırılıyor', done: 'İzleme tamamlandı.' };
API.on('trace:progress', (m) => {
  $('#traceMsg').textContent = (PH[m.phase] || m.phase) + (m.count ? ` (${m.count.toLocaleString('tr')} öğe)` : '') + (m.phase === 'files' || m.phase === 'registry' || m.phase === 'after' ? '…' : '');
});

function traceResult(t) {
  if (!t) return;
  if (t.empty) { toast('İzleme bitti ama yeni dosya/kayıt bulunamadı.', true); return; }
  toast(`İzleme kaydedildi: ${t.name} (${t.files.length} dosya/klasör, ${t.keys.length} kayıt anahtarı)`);
  loadTraces();
  loadPrograms();
}

$('#pick').addEventListener('click', async () => {
  $('#pick').disabled = true;
  $('#pickmsg').textContent = $('#traceOn').checked ? 'Önce anlık görüntü alınıyor, sonra kurulum açılacak…' : 'Kurulum çalışıyor…';
  try {
    const r = await call('add:file', { trace: $('#traceOn').checked });
    $('#pickmsg').textContent = r.cancelled ? '' : `"${r.file}" kurulumu bitti.`;
    if (!r.cancelled) { traceResult(r.trace); loadPrograms(); }
  } catch (e) { $('#pickmsg').textContent = ''; toast('Kurulum başlatılamadı: ' + e.message, true); }
  $('#pick').disabled = false;
});

$('#wform').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('#wq').value.trim();
  if (!q) return;
  $('#wmsg').textContent = 'Aranıyor…';
  $('#wlist').innerHTML = '<div class="spinner"></div>';
  const r = await call('winget:search', q);
  if (r.error) { $('#wmsg').textContent = 'Arama başarısız: ' + r.error; $('#wlist').innerHTML = ''; return; }
  $('#wmsg').textContent = r.items.length ? `${r.items.length} sonuç` : 'Sonuç bulunamadı.';
  $('#wlist').innerHTML = r.items.map((p, i) => `
    <div class="item nochk" data-i="${i}" data-id="${esc(p.id)}">
      <div class="ico">${initial(p.name)}</div>
      <div class="info"><div class="name">${esc(p.name)}</div><div class="meta">${esc(p.id)} · ${esc(p.version)} · ${esc(p.source)}</div><div class="progress"></div></div>
      <div></div>
      <div class="actions"><button class="primary" data-act="inst">Yükle</button></div>
    </div>`).join('');
});
delegate('#wlist', async (act, row, btn) => {
  if (act !== 'inst') return;
  const id = row.dataset.id;
  btn.disabled = true; btn.textContent = 'Yükleniyor…';
  const r = await call('winget:install', id, { trace: $('#traceOn').checked });
  btn.textContent = r.ok ? 'Yüklendi ✓' : 'Tekrar dene';
  btn.disabled = r.ok;
  toast(r.ok ? `${id} yüklendi.` : `${id} yüklenemedi (kod ${r.code}).`, !r.ok);
  if (r.ok) { traceResult(r.trace); loadPrograms(); }
});
API.on('winget:progress', ({ id, text }) => {
  const row = $$('[data-id]').find((x) => x.dataset.id === id);
  if (row) row.querySelector('.progress').textContent = text;
});

$('#traceStart').onclick = async () => {
  $('#traceStart').disabled = true;
  await call('trace:begin');
  $('#traceStop').disabled = false;
  toast('İzleme hazır. Şimdi kurulumu yapın, bitince "İzlemeyi bitir"e basın.');
};
$('#traceStop').onclick = async () => {
  $('#traceStop').disabled = true;
  const t = await call('trace:finish', 'Elle izlenen kurulum');
  $('#traceStart').disabled = false;
  traceResult(t);
};

async function loadTraces() {
  const ts = await call('trace:list');
  $('#traceList').innerHTML = ts.length ? ts.map((t, i) => `
    <div class="item nochk" data-i="${i}" data-id="${t.id}">
      <div class="ico">👣</div>
      <div class="info"><div class="name">${esc(t.name)}</div>
        <div class="meta">${new Date(t.date).toLocaleString('tr')} · ${t.files} dosya/klasör · ${t.keys} kayıt anahtarı · ${t.services} servis · ${t.tasks} görev · ${t.run} başlangıç</div></div>
      <div></div>
      <div class="actions"><button class="ghost" data-act="show">Ayrıntı</button><button class="danger" data-act="del">Sil</button></div>
    </div>`).join('') : '<div class="muted">Henüz izlenen kurulum yok.</div>';
}
delegate('#traceList', async (act, row) => {
  const id = row.dataset.id;
  if (act === 'del') { if (await confirmBox('İzlemeyi sil', '<p>Bu izleme kaydı silinsin mi? (Programın kendisi silinmez.)</p>', 'Sil')) { await call('trace:delete', id); loadTraces(); loadPrograms(); } }
  if (act === 'show') {
    const t = await call('trace:get', id);
    const li = (a, f = (x) => x) => a.length ? `<ul>${a.slice(0, 200).map((x) => `<li>${esc(f(x))}</li>`).join('')}</ul>` : '<p class="muted">—</p>';
    modal(t.name, `<h3>Dosya ve klasörler</h3>${li(t.files)}<h3>Kayıt anahtarları</h3>${li(t.keys)}<h3>Servisler</h3>${li(t.services)}<h3>Zamanlanmış görevler</h3>${li(t.tasks)}<h3>Başlangıç</h3>${li(t.run, (r) => r.key + ' → ' + r.name)}`, [{ label: 'Kapat', value: 0 }]);
  }
});
onTab('add', loadTraces);

loadPrograms();
