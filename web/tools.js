// Araçlar: disk temizleme, disk analizi, sistem bilgisi

// ---------- sürücüler ----------
async function renderDrives(target) {
  const ds = await call('clean:drives');
  target.innerHTML = ds.map((d) => {
    const used = d.total - d.free, pct = d.total ? Math.round((100 * used) / d.total) : 0;
    return `<div class="drive"><b>${d.drive}:</b> <span class="muted">${fmtBytes(d.free)} boş / ${fmtBytes(d.total)}</span>
      <div class="bar ${pct > 90 ? 'hot' : ''}"><div style="width:${pct}%"></div></div><span class="muted">%${pct} dolu</span></div>`;
  }).join('');
  return ds;
}

// ---------- disk temizleme ----------
let cats = [], scans = {};
const open = new Set();

async function initCleaner() {
  renderDrives($('#drives'));
  cats = await call('clean:list');
  renderCats();
}

function renderCats() {
  let html = '', grp = '';
  for (const c of cats) {
    const s = scans[c.id];
    if (s && s.exists === false) continue;
    if (c.group !== grp) { grp = c.group; html += `<div class="group-title">${esc(grp)}</div>`; }
    const size = !s ? '' : s.state === 'scanning' ? '<span class="spinner inline"></span>' : s.size < 0 ? '?' : s.denied && !s.size ? '<span class="muted" title="Bu klasörleri ölçmek için yönetici izni gerekli">Yönetici izni gerekli</span>' : fmtBytes(s.size);
    const status = s && s.result ? `<div class="meta ${s.result.bad ? 'status-bad' : 'status-ok'}">${esc(s.result.text)}</div>` : '';
    const tags = (c.admin && !IS_ADMIN ? '<span class="tag info" title="Temizlemek için yönetici izni istenir">yönetici</span>' : '') +
      (s && s.denied ? '<span class="tag warn" title="Bazı klasörler okunamadı; gerçek boyut daha büyük olabilir">eksik ölçüm</span>' : '') +
      (c.toTrash ? '<span class="tag info">Geri Dönüşüm\'e</span>' : '');
    const det = open.has(c.id) && s && !s.state ? `<div class="details">
        ${s.locations.length ? '<b>Konumlar</b>' + s.locations.slice(0, 15).map((l) => `<div class="file"><span title="${esc(l.path)}">${esc(l.path)}</span><span>${fmtBytes(l.size)}</span></div>`).join('') : ''}
        ${s.top.length ? '<b style="margin-top:6px">En büyük dosyalar</b>' + s.top.slice(0, 15).map((f) => `<div class="file"><span title="${esc(f.path)}">${esc(f.path)}</span><span>${fmtBytes(f.size)}</span></div>`).join('') : ''}
        ${!s.locations.length && !s.top.length ? 'Ayrıntı yok.' : ''}
        ${s.count ? `<span>${s.count.toLocaleString('tr')} dosya</span>` : ''}</div>` : '';
    html += `
      <div class="item expand" data-i="${c.id}" data-act="toggle">
        <input type="checkbox" data-act="chk" data-c="${c.id}" ${c.checked ?? c.def ? 'checked' : ''}>
        <div class="ico">${open.has(c.id) ? '▾' : '▸'}</div>
        <div class="info"><div class="name">${esc(c.name)}${tags}</div><div class="meta" title="${esc(c.desc)}">${esc(c.desc)}</div>${status}</div>
        <div class="size ${s && s.size > 500 * 1048576 ? 'big' : ''}">${size}</div>
        <div></div>
        ${det}
      </div>`;
  }
  $('#clList').innerHTML = html;
  updateTotal();
}

function updateTotal() {
  const tot = cats.filter((c) => (c.checked ?? c.def) && scans[c.id] && scans[c.id].size > 0).reduce((s, c) => s + scans[c.id].size, 0);
  const any = Object.keys(scans).length;
  $('#clTotal').textContent = any ? `Seçilenler: ${fmtBytes(tot)} temizlenebilir` : 'Önce tarayın.';
  $('#clRun').disabled = !any || !cats.some((c) => c.checked ?? c.def);
}

delegate('#clList', (act, row, el, e) => {
  if (act === 'chk') {
    e.stopPropagation();
    const c = cats.find((x) => x.id === el.dataset.c);
    c.checked = el.checked;
    updateTotal();
    return;
  }
  if (act === 'toggle' && !e.target.closest('input')) {
    const id = row.dataset.i;
    open.has(id) ? open.delete(id) : open.add(id);
    renderCats();
  }
});

$('#clScan').onclick = async () => {
  $('#clScan').disabled = true;
  scans = {};
  for (const c of cats) scans[c.id] = { state: 'scanning' };
  renderCats();
  // sırayla değil, 4'erli paralel tara
  const queue = [...cats];
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const c = queue.shift();
      try { scans[c.id] = await call('clean:scan', c.id); } catch { scans[c.id] = { size: 0, locations: [], top: [], exists: true }; }
      renderCats();
    }
  }));
  $('#clScan').disabled = false;
  const tot = Object.values(scans).reduce((s, x) => s + (x.size > 0 ? x.size : 0), 0);
  toast(`Tarama bitti: toplam ${fmtBytes(tot)} gereksiz dosya bulundu.`);
};

API.on('clean:progress', (d) => {
  const s = scans[d.id] || (scans[d.id] = {});
  if (d.state === 'running') s.result = { text: d.note || 'Temizleniyor…' };
  else s.result = { text: (d.freed ? `${fmtBytes(d.freed)} temizlendi. ` : d.note ? '' : 'Bitti. ') + (d.failed ? `${d.failed} dosya kullanımda olduğu için atlandı. ` : '') + (d.note || ''), bad: !d.freed && !!d.failed && !d.note };
  renderCats();
});

$('#clRun').onclick = async () => {
  const ids = cats.filter((c) => c.checked ?? c.def).map((c) => c.id);
  const names = cats.filter((c) => ids.includes(c.id)).map((c) => `<li>${esc(c.name)}${scans[c.id] && scans[c.id].size > 0 ? ' · ' + fmtBytes(scans[c.id].size) : ''}</li>`).join('');
  if (!(await confirmBox('Temizle', `<p>Şu kategoriler temizlenecek:</p><ul>${names}</ul><p class="muted">Silinen geçici dosyalar geri getirilemez (İndirilenler hariç; onlar Geri Dönüşüm Kutusu'na gider).</p>`, 'Temizle'))) return;
  $('#clRun').disabled = true; $('#clScan').disabled = true;
  const before = (await call('clean:drives')).find((d) => d.drive === 'C');
  await call('clean:run', ids);
  const after = await renderDrives($('#drives'));
  const c = after.find((d) => d.drive === 'C');
  const gained = before && c ? c.free - before.free : 0;
  toast(gained > 0 ? `Temizlik bitti. C: sürücüsünde ${fmtBytes(gained)} yer açıldı.` : 'Temizlik bitti.');
  $('#clScan').disabled = false;
  // yeniden ölç
  for (const id of ids) { try { const r = await call('clean:scan', id); scans[id] = { ...r, result: scans[id] && scans[id].result }; } catch {} }
  renderCats();
};
onTab('cleaner', initCleaner);

// ---------- disk analizi ----------
let anPath = null, anRoot = null, bigFiles = [], dupGroups = [];
const bigSel = new Set(), dupSel = new Set();

async function initAnalyzer() {
  const ds = await call('clean:drives');
  $('#anRoot').innerHTML = ds.map((d) => `<option value="${d.drive}:\\">${d.drive}: sürücüsü</option>`).join('') + '<option value="__home">Kullanıcı klasörüm</option>';
}

$('#anScan').onclick = async () => {
  let root = $('#anRoot').value;
  if (root === '__home') root = await call('sys:home');
  anRoot = root; anPath = root;
  $('#anScan').disabled = true; $('#anCancel').hidden = false; $('#anTabs').hidden = true;
  $('#treeList').innerHTML = '<div class="spinner"></div>'; $('#crumbs').innerHTML = '';
  $('#bigList').innerHTML = ''; $('#dupList').innerHTML = ''; bigSel.clear(); dupSel.clear(); dupGroups = [];
  await call('an:scan', root);
};
$('#anCancel').onclick = async () => { await call('an:cancel'); $('#anScan').disabled = false; $('#anCancel').hidden = true; $('#anMsg').textContent = 'Durduruldu.'; $('#treeList').innerHTML = ''; };

API.on('an:event', async (m) => {
  if (m.type === 'progress') $('#anMsg').textContent = `${m.files.toLocaleString('tr')} dosya · ${fmtBytes(m.bytes)} · ${m.current}`;
  if (m.type === 'done') {
    $('#anMsg').textContent = `${m.files.toLocaleString('tr')} dosya, ${fmtBytes(m.bytes)} tarandı.`;
    $('#anScan').disabled = false; $('#anCancel').hidden = true; $('#anTabs').hidden = false;
    await showDir(anRoot);
    bigFiles = (await call('an:big')) || [];
    renderBig();
  }
  if (m.type === 'error') { toast('Tarama hatası: ' + m.message, true); $('#anScan').disabled = false; $('#anCancel').hidden = true; }
  if (m.type === 'dprogress') $('#dupMsg').textContent = `Karşılaştırılıyor ${m.done}/${m.total} · ${m.current}`;
  if (m.type === 'dups') {
    dupGroups = m.groups;
    const waste = dupGroups.reduce((s, g) => s + g.size * (g.files.length - 1), 0);
    $('#dupMsg').textContent = `${dupGroups.length} kopya grubu · ${fmtBytes(waste)} boşa harcanıyor`;
    $('#dupScan').disabled = false; $('#dupAuto').disabled = !dupGroups.length;
    renderDups();
  }
});

$$('.sub').forEach((b) => b.addEventListener('click', () => {
  $$('.sub').forEach((x) => x.classList.toggle('active', x === b));
  $('#anTree').hidden = b.dataset.sub !== 'tree';
  $('#anBig').hidden = b.dataset.sub !== 'big';
  $('#anDups').hidden = b.dataset.sub !== 'dups';
}));

async function showDir(p) {
  const d = await call('an:children', p);
  if (!d) return;
  anPath = p;
  // kırıntı yolu
  const parts = p.replace(/\\$/, '').split('\\');
  const rootParts = anRoot.replace(/\\$/, '').split('\\').length;
  let acc = '';
  $('#crumbs').innerHTML = parts.map((s, i) => {
    acc = i === 0 ? s + '\\' : acc.replace(/\\$/, '') + '\\' + s;
    return i + 1 < rootParts ? '' : `<a data-p="${esc(acc)}">${esc(s)}</a>`;
  }).filter(Boolean).join(' › ') + ` <span class="muted">· ${fmtBytes(d.size)} · ${d.count.toLocaleString('tr')} dosya</span>`;
  const max = d.items[0] ? d.items[0].size : 1;
  $('#treeList').innerHTML = d.items.map((it, i) => `
    <div class="trow ${it.dir ? 'dir' : ''}" data-i="${i}" data-p="${esc(it.path)}" data-dir="${it.dir ? 1 : ''}" ${it.dir ? 'data-act="open"' : ''}>
      <div class="name">${it.dir ? '📁' : '📄'} ${esc(it.name)} ${it.sys ? '<span class="tag info">sistem</span>' : ''}${it.denied ? '<span class="tag warn">erişim yok</span>' : ''}</div>
      <div class="bar"><div style="width:${Math.max(1, (100 * it.size) / max)}%"></div></div>
      <div class="size">${fmtBytes(it.size)}</div>
      <div class="actions"><button class="ghost small" data-act="reveal" title="Gezginde göster">↗</button></div>
    </div>`).join('') || '<div class="empty">Boş klasör.</div>';
}
$('#crumbs').addEventListener('click', (e) => { const a = e.target.closest('a'); if (a) showDir(a.dataset.p); });
delegate('#treeList', (act, row, el) => {
  const p = (el.closest('[data-p]') || {}).dataset.p;
  if (act === 'reveal') call('an:reveal', p);
  else if (act === 'open') showDir(p);
});

function renderBig() {
  const q = lc($('#bigq').value);
  const rows = bigFiles.filter((f) => !q || lc(f.path).includes(q));
  $('#bigList').innerHTML = rows.length ? rows.map((f) => `
    <div class="item ${bigSel.has(f.path) ? 'sel' : ''}" data-i="${bigFiles.indexOf(f)}">
      <input type="checkbox" data-act="sel" ${f.sys ? 'disabled title="Sistem dosyası, silinemez"' : ''} ${bigSel.has(f.path) ? 'checked' : ''}>
      <div class="ico">📄</div>
      <div class="info"><div class="name">${esc(f.path.split('\\').pop())}${f.sys ? '<span class="tag info">sistem</span>' : ''}</div><div class="meta" title="${esc(f.path)}">${esc(f.path)} · ${new Date(f.mtime).toLocaleDateString('tr')}</div></div>
      <div class="size big">${fmtBytes(f.size)}</div>
      <div class="actions"><button class="ghost small" data-act="reveal">↗</button></div>
    </div>`).join('') : '<div class="empty">50 MB üstü dosya yok.</div>';
  $('#bigDel').disabled = !bigSel.size;
  $('#bigDel').textContent = bigSel.size ? `Seçilenleri sil (${bigSel.size} · ${fmtBytes(bigFiles.filter((f) => bigSel.has(f.path)).reduce((s, f) => s + f.size, 0))})` : 'Seçilenleri sil';
}
delegate('#bigList', (act, row, el) => {
  const f = bigFiles[row.dataset.i];
  if (act === 'reveal') call('an:reveal', f.path);
  if (act === 'sel') { el.checked ? bigSel.add(f.path) : bigSel.delete(f.path); renderBig(); }
});
$('#bigq').addEventListener('input', renderBig);

async function trashPaths(paths) {
  if (!(await confirmBox('Dosyaları sil', `<p>${paths.length} dosya Geri Dönüşüm Kutusu'na taşınacak.</p><p class="muted">Yer açılması için sonra Geri Dönüşüm Kutusu'nu boşaltmanız gerekir (Disk Temizleme'den yapabilirsiniz).</p>`, 'Sil'))) return null;
  const r = await call('an:trash', paths);
  toast(`${r.ok.length} dosya silindi.` + (r.fail.length ? ` ${r.fail.length} dosya silinemedi.` : ''), !!r.fail.length);
  return new Set(r.ok);
}
$('#bigDel').onclick = async () => {
  const done = await trashPaths([...bigSel]);
  if (!done) return;
  bigFiles = bigFiles.filter((f) => !done.has(f.path)); bigSel.clear(); renderBig();
};

$('#dupScan').onclick = async () => {
  $('#dupScan').disabled = true; $('#dupList').innerHTML = '<div class="spinner"></div>';
  $('#dupMsg').textContent = 'Kopyalar aranıyor…';
  if (!(await call('an:dups'))) { toast('Önce disk taraması yapın.', true); $('#dupScan').disabled = false; }
};
function renderDups() {
  $('#dupList').innerHTML = dupGroups.length ? dupGroups.map((g, gi) => `
    <div class="dupgroup"><div class="meta"><b>${g.files.length} kopya</b> · her biri ${fmtBytes(g.size)} · boşa: ${fmtBytes(g.size * (g.files.length - 1))}</div>
      ${g.files.map((f, fi) => `
        <div class="item ${dupSel.has(f.path) ? 'sel' : ''}" data-i="${gi}:${fi}">
          <input type="checkbox" data-act="sel" ${dupSel.has(f.path) ? 'checked' : ''}>
          <div class="ico">📄</div>
          <div class="info"><div class="name">${esc(f.path.split('\\').pop())}</div><div class="meta" title="${esc(f.path)}">${esc(f.path)} · ${new Date(f.mtime).toLocaleString('tr')}</div></div>
          <div></div>
          <div class="actions"><button class="ghost small" data-act="reveal">↗</button></div>
        </div>`).join('')}
    </div>`).join('') : '<div class="empty">Kopya dosya bulunamadı (1 MB üstü, kullanıcı dosyaları).</div>';
  $('#dupDel').disabled = !dupSel.size;
  $('#dupDel').textContent = dupSel.size ? `Seçilenleri sil (${dupSel.size})` : 'Seçilenleri sil';
}
delegate('#dupList', (act, row, el) => {
  const [gi, fi] = row.dataset.i.split(':').map(Number);
  const f = dupGroups[gi].files[fi];
  if (act === 'reveal') call('an:reveal', f.path);
  if (act === 'sel') {
    if (el.checked) {
      // bir grubun tümü seçilemez
      const others = dupGroups[gi].files.filter((x) => x !== f && !dupSel.has(x.path));
      if (!others.length) { el.checked = false; return toast('Her gruptan en az bir dosya kalmalı.', true); }
      dupSel.add(f.path);
    } else dupSel.delete(f.path);
    renderDups();
  }
});
$('#dupAuto').onclick = () => {
  dupSel.clear();
  for (const g of dupGroups) g.files.slice(0, -1).forEach((f) => dupSel.add(f.path)); // dosyalar eskiden yeniye sıralı
  renderDups();
};
$('#dupDel').onclick = async () => {
  const done = await trashPaths([...dupSel]);
  if (!done) return;
  dupGroups = dupGroups.map((g) => ({ ...g, files: g.files.filter((f) => !done.has(f.path)) })).filter((g) => g.files.length > 1);
  dupSel.clear(); renderDups();
};
onTab('analyzer', initAnalyzer);

// ---------- sistem bilgisi ----------
let liveTimer = null;
async function initSys() {
  const s = await call('sys:info').catch((e) => ({ error: e.message }));
  if (s.error) { $('#sysBody').innerHTML = `<div class="empty">Okunamadı: ${esc(s.error)}</div>`; return; }
  const kv = (rows) => `<div class="kv">${rows.filter((r) => r[1] !== '' && r[1] != null).map(([k, v]) => `<div>${esc(k)}</div><div>${v}</div>`).join('')}</div>`;
  const card = (t, body) => `<div class="card"><h3>${t}</h3>${body}</div>`;
  const yesno = (v) => (v === true ? '<span class="status-ok">Açık</span>' : v === false ? '<span class="status-bad">Kapalı</span>' : 'Bilinmiyor');
  const health = (h) => (/healthy/i.test(h) ? '<span class="status-ok">Sağlıklı</span>' : h ? `<span class="status-bad">${esc(h)}</span>` : '—');
  $('#sysBody').innerHTML = `<div class="sysgrid">
    ${card('💻 Bilgisayar', kv([['Ad', esc(s.computer)], ['Kullanıcı', esc(s.user)], ['Üretici', esc(s.maker)], ['Model', esc(s.model)], ['Anakart', esc(s.board)], ['BIOS', esc(s.bios)], ['Pil', s.battery != null ? '%' + s.battery : '']]))}
    ${card('🪟 Windows', kv([['Sürüm', esc(s.osName)], ['Güncelleme', esc(s.osVersion)], ['Derleme', esc(s.build)], ['Mimari', esc(s.arch)], ['Kurulum', esc(s.installDate)], ['Son açılış', esc(s.lastBoot)], ['TPM', s.tpm ? esc(s.tpm.split(',')[0]) : 'Yok / okunamadı'], ['Güvenli Önyükleme', yesno(s.secureBoot)]]))}
    ${card('🧠 İşlemci ve bellek', kv([['İşlemci', esc(s.cpu)], ['Çekirdek', `${s.cores} çekirdek / ${s.threads} iş parçacığı`], ['Hız', s.cpuMhz ? (s.cpuMhz / 1000).toFixed(2).replace('.', ',') + ' GHz' : ''], ['RAM', fmtBytes(s.ram)],
      ...(s.mem || []).map((m) => [esc(m.slot || 'Modül'), `${fmtBytes(m.size)}${m.speed ? ' · ' + m.speed + ' MHz' : ''}${m.maker ? ' · ' + esc(m.maker) : ''}`])]))}
    ${card('🎮 Ekran kartı', kv((s.gpu || []).flatMap((g) => [['Ad', esc(g.name)], ['Sürücü', esc(g.driver)], ['Çözünürlük', esc(g.res)]])))}
    ${card('💾 Diskler', kv((s.disks || []).flatMap((d) => [['Disk', esc(d.name)], ['Tür', `${esc(d.media === 'Unspecified' ? '' : d.media)} ${esc(d.bus)} · ${fmtBytes(d.size)}`], ['Sağlık', health(d.health)]])))}
    ${card('📂 Bölümler', (s.volumes || []).map((v) => { const pct = v.size ? Math.round(100 * (v.size - v.free) / v.size) : 0; return `<div><b>${esc(v.letter)}:</b> ${esc(v.label || '')} <span class="muted">${esc(v.fs)} · ${fmtBytes(v.free)} boş / ${fmtBytes(v.size)}</span><div class="bar ${pct > 90 ? 'hot' : ''}"><div style="width:${pct}%"></div></div></div>`; }).join(''))}
    ${card('🌐 Ağ', kv((s.net || []).map((n) => [esc(n.name), esc(n.ip)])))}
  </div>`;
}
async function tickLive() {
  const l = await call('sys:live');
  const used = l.total - l.free;
  const d = Math.floor(l.uptime / 86400), h = Math.floor((l.uptime % 86400) / 3600), m = Math.floor((l.uptime % 3600) / 60);
  $('#live').innerHTML = `
    <div class="gauge"><span class="muted">İşlemci kullanımı</span><br><b>%${l.cpu}</b><div class="bar ${l.cpu > 90 ? 'hot' : ''}"><div style="width:${l.cpu}%"></div></div></div>
    <div class="gauge"><span class="muted">Bellek kullanımı</span><br><b>${fmtBytes(used)}</b> <span class="muted">/ ${fmtBytes(l.total)}</span><div class="bar ${used / l.total > .9 ? 'hot' : ''}"><div style="width:${(100 * used) / l.total}%"></div></div></div>
    <div class="gauge"><span class="muted">Açık kalma süresi</span><br><b>${d ? d + ' gün ' : ''}${h} sa ${m} dk</b></div>`;
}
onTab('sysinfo', () => { initSys(); tickLive(); });
setInterval(() => { if ($('#sysinfo').classList.contains('active')) tickLive(); }, 2000);
