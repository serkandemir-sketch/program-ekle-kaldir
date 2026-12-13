// Program boyutları ve sanal makineler
const FP_CATS = { program: 'Program dosyaları', data: 'Kullanıcı verileri', cache: 'Önbellek ve geçici', vm: 'Sanal makineler' };
const VM_PARTS = { disk: 'Sanal disk', snap: 'Anlık görüntüler', mem: 'Bellek dosyaları', other: 'Diğer' };
const VM_KINDS = { vmware: 'VMware', virtualbox: 'VirtualBox', hyperv: 'Hyper-V / VHD', wsl: 'WSL', docker: 'Docker', android: 'Android emülatörü', bluestacks: 'BlueStacks', other: 'Sanal disk' };
const FP_ICON = { store: '🛍', folder: '📁', vmgroup: '🖥' };
let fp = null, fpView = 'apps', fpBusy = false;
const fpOpen = new Set();

const stack = (vals, total, max) => `<div class="stack"><div style="width:${max ? Math.max(1, (100 * total) / max) : 0}%">${Object.entries(vals).filter(([, v]) => v > 0).map(([k, v]) => `<i class="c-${k}" style="width:${(100 * v) / total}%"></i>`).join('')}</div></div>`;
const fpFile = (label, p, size) => `<div class="file"><span title="${esc(p)}">${label} <span class="muted">${esc(p)}</span></span><span>${fmtBytes(size)} <button class="ghost" data-act="open" data-p="${esc(p)}" title="Klasörü aç">📂</button></span></div>`;
const legend = (names) => ($('#fpLegend').innerHTML = Object.entries(names).map(([k, n]) => `<span><i class="c-${k}"></i>${n}</span>`).join(''));
const vmVals = (v) => ({ disk: v.parts.disk, snap: v.parts.snap, mem: v.parts.mem, other: v.parts.log + v.parts.iso + v.parts.other });
const deniedTag = '<span class="tag warn" title="Bazı klasörler okunamadı. Tam ölçüm için programı yönetici olarak açın.">eksik ölçüm</span>';

function appDetails(e) {
  const rows = [];
  if (e.sharedWith) rows.push(`<span>Aynı kurulum klasörünü kullanıyor: <b>${esc(e.sharedWith)}</b>. Boyut orada sayıldı.</span>`);
  if (e.vms.length) rows.push(`<b>Sanal makineler · ${fmtBytes(e.cats.vm)}</b>`, ...e.vms.map((v) => fpFile('🖥 ' + esc(v.name), v.path, v.size)));
  for (const c of ['program', 'data', 'cache']) {
    const ps = e.paths.filter((p) => p.cat === c);
    if (ps.length) rows.push(`<b>${FP_CATS[c]}</b>`, ...ps.map((p) => fpFile(p.cache ? `(${fmtBytes(p.cache)} önbellek)` : '', p.path, p.size + p.cache)));
  }
  if (e.registered) rows.push(`<span>Windows'ta kayıtlı boyut: ${fmtBytes(e.registered)}</span>`);
  return rows.join('') || 'Bu programa ait klasör bulunamadı.';
}
function vmDetails(v) {
  const p = v.parts;
  const line = (n, s) => (s ? `<div class="file"><span>${n}</span><span>${fmtBytes(s)}</span></div>` : '');
  return line('Sanal disk', p.disk) + line('Anlık görüntüler (snapshot)', p.snap) + line('Bellek / askıya alma dosyaları', p.mem) + line('ISO dosyaları', p.iso) + line('Günlükler', p.log) + line('Diğer', p.other) +
    fpFile('<b>Konum</b>', v.path, v.size) +
    (p.snap > 1073741824 ? '<span>💡 Anlık görüntüleri elle silmeyin, makine bozulur. Yer açmak için sanal makine programının anlık görüntü (Snapshot) yöneticisinden kaldırın.</span>' : '');
}

function renderFp() {
  if (!fp) return;
  const q = lc($('#fpq').value.trim());
  const vms = fp.entries.flatMap((e) => e.vms).sort((a, b) => b.size - a.size);
  $('#fpVmCount').textContent = `(${vms.length})`;
  const isVm = fpView === 'vms';
  legend(isVm ? VM_PARTS : FP_CATS);
  const rows = isVm
    ? vms.filter((v) => !q || lc(`${v.name} ${VM_KINDS[v.kind]} ${v.os}`).includes(q))
    : fp.entries.filter((e) => !q || lc(`${e.name} ${e.publisher || ''} ${e.vms.map((v) => v.name).join(' ')}`).includes(q));
  const sizeOf = (r) => (isVm ? r.size : r.total);
  if (!fpBusy) $('#fpMsg').textContent = `${rows.length} ${isVm ? 'sanal makine' : 'kayıt'} · toplam ${fmtBytes(rows.reduce((s, r) => s + sizeOf(r), 0))} · ölçüm: ${new Date(fp.at).toLocaleString('tr')}`;
  if (!rows.length) { $('#fpList').innerHTML = `<div class="empty">${isVm && !vms.length ? `Bu bilgisayarın disklerinde (${fp.drives.map((d) => esc(d.slice(0, 2))).join(', ')}) sanal makine bulunamadı.` : 'Eşleşen kayıt yok.'}</div>`; return; }
  const max = Math.max(...rows.map(sizeOf));
  $('#fpList').innerHTML = rows.map((r) => {
    const id = isVm ? 'v|' + r.path : `a|${r.kind}|${r.key || r.name}`;
    const open = fpOpen.has(id);
    const ico = isVm ? '🖥' : iconCache.get(r.icon) ? `<img src="${iconCache.get(r.icon)}">` : FP_ICON[r.kind] || initial(r.name);
    const meta = isVm ? [VM_KINDS[r.kind], r.os, r.mtime && 'son kullanım ' + new Date(r.mtime).toLocaleDateString('tr')]
      : [{ store: 'Mağaza uygulaması', folder: 'Yüklü bir programla eşleşmeyen klasör', vmgroup: 'Programı kurulu değil' }[r.kind] || r.publisher, r.vms.length && `${r.vms.length} sanal makine: ${fmtBytes(r.cats.vm)}`];
    return `<div class="item fp" data-i="${esc(id)}" data-act="toggle" ${r.icon ? `data-icon="${esc(r.icon)}"` : ''}>
      <div class="ico">${ico}</div>
      <div class="info"><div class="name" title="${esc(r.name)}">${esc(r.name)}${r.denied ? deniedTag : ''}</div><div class="meta">${meta.filter(Boolean).map(esc).join(' · ')}</div></div>
      ${stack(isVm ? vmVals(r) : r.cats, sizeOf(r), max)}
      <div class="size ${sizeOf(r) > 1073741824 ? 'big' : ''}">${r.sharedWith && !r.total ? 'ortak' : !isVm && !r.total && r.registered ? `<span title="Klasörü bulunamadı; Windows'ta kayıtlı boyut">≈ ${fmtBytes(r.registered)}</span>` : fmtBytes(sizeOf(r))}</div><div class="muted">${open ? '▾' : '▸'}</div>
      ${open ? `<div class="details" data-act="none">${isVm ? vmDetails(r) : appDetails(r)}</div>` : ''}</div>`;
  }).join('');
  fpIcons();
}

let fpIconRun = 0;
async function fpIcons() {
  const run = ++fpIconRun;
  for (const el of $$('#fpList [data-icon]')) {
    if (run !== fpIconRun) return;
    const ic = el.dataset.icon;
    if (!iconCache.has(ic)) iconCache.set(ic, await call('prog:icon', ic));
    if (iconCache.get(ic)) el.querySelector('.ico').innerHTML = `<img src="${iconCache.get(ic)}">`;
  }
}

async function fpScan() {
  fpBusy = true;
  $('#fpScan').disabled = true; $('#fpCancel').hidden = false;
  try {
    const r = await call('size:scan');
    if (r.error) toast('Ölçülemedi: ' + r.error, true);
    else if (!r.cancelled) fp = r;
  } catch (e) { toast('Ölçülemedi: ' + e.message, true); }
  fpBusy = false;
  $('#fpScan').disabled = false; $('#fpCancel').hidden = true; $('#fpMsg').textContent = '';
  $('#fpScan').textContent = fp ? '⟳ Yeniden ölç' : '📏 Boyutları ölç';
  renderFp();
}
API.on('size:progress', (m) => { if (fpBusy) $('#fpMsg').innerHTML = `<span class="spinner inline"></span>${esc(m.phase)}${m.current ? ' · ' + esc(m.current) : ''}`; });
$('#fpScan').onclick = fpScan;
$('#fpCancel').onclick = () => call('size:cancel');
$('#fpq').oninput = renderFp;
$$('[data-fp]').forEach((b) => (b.onclick = () => { fpView = b.dataset.fp; $$('[data-fp]').forEach((x) => x.classList.toggle('active', x === b)); renderFp(); }));
delegate('#fpList', async (act, row, btn) => {
  if (act === 'open') { if (!(await call('size:open', btn.dataset.p))) toast('Bu konum artık yok.', true); }
  else if (act === 'toggle') { const id = row.dataset.i; fpOpen.has(id) ? fpOpen.delete(id) : fpOpen.add(id); renderFp(); }
});
onTab('footprint', async () => { fp = await call('size:last'); if (fp) { $('#fpScan').textContent = '⟳ Yeniden ölç'; renderFp(); } });
