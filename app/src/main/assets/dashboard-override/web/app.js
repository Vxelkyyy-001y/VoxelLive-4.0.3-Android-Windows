const $ = (q) => document.querySelector(q);
const $$ = (q) => [...document.querySelectorAll(q)];
let gifts = [];
let giftCatalog = [];
let giftOverlayRules = {};
let giftIconData = '';
let appConfig = null;
let toastTimer;
let giftAutoSaveTimer = null;
let giftSaveQueue = Promise.resolve();
let CONNECT_COMMAND = '/connect ws://127.0.0.1:6464';
let WEBSOCKET_URL = 'ws://127.0.0.1:6464';
// The backend's original VoxelLive version validates Follow command as one line.
// Encode line breaks as a reserved token for storage; the local runtime expands
// this token into separate sequential Minecraft commands before sending.
const FOLLOW_COMMAND_SEPARATOR = '__VOXELLIVE_FOLLOW_BREAK_311__';
function decodeFollowCommand(value) {
  return String(value || '').split(FOLLOW_COMMAND_SEPARATOR).join('\n');
}
function encodeFollowCommand(value) {
  const lines = String(value || '').replace(/\r/g, '').split('\n').map(line => line.trim()).filter(Boolean);
  if (lines.length > 10) throw new Error('Maksimal 10 Follow command, masing-masing satu baris.');
  const commands = lines.map(line => line.startsWith('/') ? line : `/${line}`);
  return commands.join(FOLLOW_COMMAND_SEPARATOR);
}

function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3000);
}
function safeText(s) {
  return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
async function api(url, options = {}) {
  const headers = {'Content-Type':'application/json', ...(options.headers || {})};
  const token = localStorage.getItem('voxellive_access_token');
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(url, {...options, headers});
  const data = await response.json().catch(() => ({}));
  return {response, data};
}
function post(url, body) {
  return api(url, {method:'POST', body:JSON.stringify(body)});
}
function navigate(page) {
  $$('.page').forEach(el => el.classList.toggle('active', el.id === `page-${page}`));
  $$('[data-page]').forEach(el => el.classList.toggle('active', el.dataset.page === page));
  const title = {home:'Home', gifts:'Gift'}[page] || 'Home';
  $('#crumb-title').textContent = title;
  window.scrollTo({top:0,behavior:'smooth'});
}
$$('[data-page]').forEach(btn => btn.addEventListener('click', () => navigate(btn.dataset.page)));
$$('[data-goto]').forEach(btn => btn.addEventListener('click', () => navigate(btn.dataset.goto)));

function applyConfig(data) {
  if (!data || !data.active) return;
  appConfig = data;
  const select = $('#active-preset-select');
  select.innerHTML = (data.presets || []).map(p => `<option value="${safeText(p.id)}">${safeText(p.name)}</option>`).join('');
  select.value = data.active_preset_id;
  $('#preset-state-note').textContent = `Preset aktif: ${data.active.name}. Maksimal ${data.max_presets || 50} preset; pengaturan tiap preset tersimpan terpisah.`;
  $('#follow-enabled').checked = Boolean(data.active.follow?.enabled);
  $('#follow-command').value = decodeFollowCommand(data.active.follow?.command || '');
  $('#cooldown-ms').value = Number(data.active.cooldown_ms || 500);
  updateFollowNote();
}
async function loadConfig() {
  const {response, data} = await api('/api/config');
  if (!response.ok) throw new Error(data.message || 'Gagal memuat preset.');
  applyConfig(data);
}
async function refreshActiveConfig() {
  try { await loadConfig(); }
  catch (err) { toast(err.message); }
}

async function switchPreset(id) {
  if (!id || id === appConfig?.active_preset_id) return;
  const select = $('#active-preset-select');
  select.disabled = true;
  try {
    const {response, data} = await post('/api/presets', {action:'switch', id});
    if (!response.ok || !data.ok) throw new Error(data.message || 'Gagal mengganti preset.');
    applyConfig(data.config);
    await loadGifts();
    toast(`Preset "${appConfig.active.name}" aktif.`);
  } catch (err) {
    toast(err.message);
    await refreshActiveConfig();
  } finally { select.disabled = false; }
}
$('#active-preset-select').addEventListener('change', e => switchPreset(e.target.value));
$('#create-preset-btn').addEventListener('click', async () => {
  const name = prompt('Nama preset baru:', 'TNT Challenge');
  if (name === null) return;
  try {
    const {response, data} = await post('/api/presets', {action:'create', name});
    if (!response.ok || !data.ok) throw new Error(data.message || 'Gagal membuat preset.');
    applyConfig(data.config);
    await loadGifts();
    toast(`Preset "${appConfig.active.name}" dibuat dari salinan pengaturan saat ini.`);
  } catch (err) { toast(err.message); }
});
$('#rename-preset-btn').addEventListener('click', async () => {
  if (!appConfig?.active) return;
  const name = prompt('Nama baru untuk preset ini:', appConfig.active.name);
  if (name === null) return;
  try {
    const {response, data} = await post('/api/presets', {action:'rename', id:appConfig.active_preset_id, name});
    if (!response.ok || !data.ok) throw new Error(data.message || 'Gagal mengganti nama preset.');
    applyConfig(data.config);
    toast('Nama preset berhasil diperbarui.');
  } catch (err) { toast(err.message); }
});
$('#delete-preset-btn').addEventListener('click', async () => {
  if (!appConfig?.active) return;
  if (!confirm(`Hapus preset "${appConfig.active.name}"? Pengaturan preset ini akan dihapus.`)) return;
  try {
    const {response, data} = await post('/api/presets', {action:'delete', id:appConfig.active_preset_id});
    if (!response.ok || !data.ok) throw new Error(data.message || 'Gagal menghapus preset.');
    applyConfig(data.config);
    await loadGifts();
    toast('Preset dihapus. Preset lain sekarang aktif.');
  } catch (err) { toast(err.message); }
});


$('#share-preset-btn').addEventListener('click', async () => {
  if (!appConfig?.active) return;
  const button = $('#share-preset-btn');
  button.disabled = true;
  try {
    const {response, data} = await post('/api/presets/share', {});
    if (!response.ok || !data.ok) throw new Error(data.message || 'Gagal membuat kode preset.');
    const copied = await copyText(data.code);
    if (copied) toast(`Kode preset ${data.code} berhasil dibuat. Bagikan ke temanmu.`);
    else alert(`Kode preset kamu:\n\n${data.code}\n\nSalin kode ini dan kirim ke teman.`);
  } catch (err) { toast(err.message); }
  finally { button.disabled = false; }
});
$('#import-preset-btn').addEventListener('click', async () => {
  const code = prompt('Masukkan kode preset dari teman:');
  if (code === null || !code.trim()) return;
  if (!confirm('Pastikan kode berasal dari orang yang kamu percaya. Preset dapat berisi Minecraft command yang berjalan otomatis saat gift/follow diterima. Import sekarang?')) return;
  const button = $('#import-preset-btn');
  button.disabled = true;
  try {
    const {response, data} = await post('/api/presets/import', {code:code.trim().toUpperCase()});
    if (!response.ok || !data.ok) throw new Error(data.message || 'Gagal mengimpor preset.');
    applyConfig(data.config);
    await loadGifts();
    toast(data.message || 'Preset berhasil diimpor.');
  } catch (err) { toast(err.message); }
  finally { button.disabled = false; }
});

function renderSimulator() {
  const select = $('#simulate-gift');
  if (!select) return;
  const previous = select.value;
  const active = gifts.filter(g => g.enabled);
  select.innerHTML = active.length ? active.map(g => `<option value="${safeText(g.id)}">${safeText(g.emoji)} ${safeText(g.name)}</option>`).join('') : '<option value="">Tidak ada gift aktif</option>';
  if (active.some(g => g.id === previous)) select.value = previous;
  $('#simulate-btn').disabled = active.length === 0;
}
function renderQuickRules() {
  const active = gifts.filter(g => g.enabled).slice(0,2);
  $('#quick-rule-list').innerHTML = active.length ? active.map(g => `<div class="quick-chip"><span class="emoji">${safeText(g.emoji)}</span><div><b>${safeText(g.name)}</b><small>${safeText(g.command)}</small></div></div>`).join('') : '<div class="form-note">Belum ada gift aktif.</div>';
}
function renderGifts() {
  renderSimulator();
  $('#gift-count').textContent = `${String(gifts.filter(g=>g.enabled).length).padStart(2,'0')} active rules`;
  $('#rules-title').textContent = `${gifts.length} configured rule${gifts.length===1?'':'s'}`;
  const list = $('#gift-list');
  if (!gifts.length) {
    list.innerHTML = '<div class="panel"><p class="panel-copy">Belum ada mapping gift. Tekan Add gift untuk membuat yang pertama.</p></div>';
    renderQuickRules();
    return;
  }
  list.innerHTML = gifts.map(g => { const commands = String(g.command || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean); return `<article class="gift-row"><div class="gift-identity"><span class="gift-emoji">${safeText(g.emoji)}</span><div><b>${safeText(g.name)}</b><small>${g.enabled?'ACTIVE':'DISABLED'} · ${commands.length} command</small></div></div><div class="gift-command"><span>MINECRAFT COMMANDS</span><code>${commands.map(safeText).join('<br>')}</code></div><div class="gift-actions"><button class="test-btn" data-test="${safeText(g.id)}" ${g.enabled?'':'disabled'}>Test ↗</button><button class="edit-btn" data-edit="${safeText(g.id)}">Edit</button><button class="delete-btn" data-delete="${safeText(g.id)}">×</button></div></article>`; }).join('');
  $$('[data-test]').forEach(btn => btn.addEventListener('click', () => testGift(btn.dataset.test)));
  $$('[data-edit]').forEach(btn => btn.addEventListener('click', () => openGiftModal(btn.dataset.edit)));
  $$('[data-delete]').forEach(btn => btn.addEventListener('click', () => deleteGift(btn.dataset.delete)));
  renderQuickRules();
}
function giftOverlayKey(giftId, giftName) {
  const id = String(giftId || '').trim();
  const name = String(giftName || '').trim();
  return id || (name ? `name:${name.toLowerCase()}` : '');
}
async function loadGiftOverlayRules() {
  const {response, data} = await api('/api/gift-overlay/rules');
  if (!response.ok || !data.ok) throw new Error(data.message || 'Gagal memuat pengaturan Gift Icon.');
  giftOverlayRules = data.rules && typeof data.rules === 'object' ? data.rules : {};
}
async function saveGiftOverlayRule(gift) {
  const payload = {
    action:'save', gift_id:gift.gift_id || '', gift_name:gift.name,
    enabled:$('#gift-icon-enabled').checked,
    custom_text:$('#gift-custom-text').value.trim(),
    icon_url:$('#gift-icon-url').value.trim(), icon_data:giftIconData,
    show_gift_information:$('#gift-show-information').checked,
    sender_field:$('#gift-sender-field').value,
    animation:$('#gift-animation').value,
    duration_ms:$('#gift-duration').value || 4500,
  };
  const {response, data} = await post('/api/gift-overlay/rules', payload);
  if (!response.ok || !data.ok) throw new Error(data.message || 'Pengaturan Gift Icon gagal disimpan.');
  giftOverlayRules = data.rules && typeof data.rules === 'object' ? data.rules : giftOverlayRules;
}
async function removeGiftOverlayRule(gift) {
  const {response, data} = await post('/api/gift-overlay/rules', {
    action:'delete', gift_id:gift.gift_id || '', gift_name:gift.name || ''
  });
  if (!response.ok || !data.ok) throw new Error(data.message || 'Pengaturan Gift Icon gagal dihapus.');
  giftOverlayRules = data.rules && typeof data.rules === 'object' ? data.rules : giftOverlayRules;
}
async function loadGifts() {
  const {response, data} = await api('/api/gifts');
  if (!response.ok) throw new Error(data.message || 'Tidak bisa memuat gift.');
  gifts = Array.isArray(data) ? data : [];
  try { await loadGiftOverlayRules(); }
  catch (err) { toast(err.message); }
  renderGifts();
}
async function saveGifts(snapshot = gifts) {
  const payload = JSON.parse(JSON.stringify(snapshot));
  const request = giftSaveQueue.then(() => post('/api/gifts', {gifts:payload}));
  giftSaveQueue = request.then(() => undefined, () => undefined);
  const {response, data} = await request;
  if (!response.ok || !data.ok) throw new Error(data.message || 'Gagal menyimpan mapping.');
  // Do not replace edits made while an earlier autosave was in flight.
  if (JSON.stringify(gifts) === JSON.stringify(payload)) {
    gifts = data.gifts;
    renderGifts();
  }
  return data.gifts;
}
async function simulateGift(id) {
  const result = $('#simulation-result');
  const gift = gifts.find(g => g.id === id && g.enabled);
  if (!gift) { result.textContent = 'Pilih gift yang aktif terlebih dahulu.'; return; }
  result.textContent = `Simulasi ${gift.emoji} ${gift.name} sedang dikirim…`;
  try {
    const {response, data} = await post('/api/test', {gift_id:id});
    result.textContent = data.ok ? `Berhasil dikirim: ${gift.name} → ${Array.isArray(data.commands) ? data.commands.length : 1} command. Periksa Minecraft.` : `Belum terkirim: ${data.message || `HTTP ${response.status}`}`;
    toast(data.message || (data.ok ? 'Simulasi dikirim.' : 'Simulasi gagal.'));
  } catch (err) { result.textContent = `Error: ${err.message}`; toast(err.message); }
}
$('#simulate-btn').addEventListener('click', () => simulateGift($('#simulate-gift').value));
async function testGift(id) {
  const gift = gifts.find(g => g.id === id);
  if (!gift) return;
  toast(`Mengirim test ${gift.name}…`);
  try {
    const {data} = await post('/api/test', {gift_id:id});
    toast(data.message || (data.ok ? 'Command terkirim.' : 'Command gagal.'));
  } catch (err) { toast(err.message); }
}
async function deleteGift(id) {
  const gift = gifts.find(g => g.id === id);
  if (!gift || !confirm(`Hapus mapping ${gift.name}?`)) return;
  const previous = gifts;
  try {
    await removeGiftOverlayRule(gift);
    gifts = gifts.filter(g => g.id !== id);
    await saveGifts();
    toast('Gift rule dihapus.');
  } catch (err) { gifts = previous; renderGifts(); toast(err.message); }
}
function renderGiftCatalog(filter = '') {
  const select = $('#gift-catalog-select');
  if (!select) return;
  const query = String(filter || '').trim().toLocaleLowerCase('id-ID');
  const filtered = giftCatalog.filter(item => item.name.toLocaleLowerCase('id-ID').includes(query));
  const existingNames = new Set(gifts.map(g => g.name.toLocaleLowerCase('id-ID')));
  if (!giftCatalog.length) {
    select.innerHTML = '<option value="">Katalog belum tersedia</option>';
    return;
  }
  select.innerHTML = filtered.length ? filtered.map(item => {
    const label = `${item.name}${item.diamond_count ? ` · ${item.diamond_count} diamond` : ''}${existingNames.has(item.name.toLocaleLowerCase('id-ID')) ? ' · sudah dimapping' : ''}`;
    return `<option value="${safeText(item.id || item.name)}">${safeText(label)}</option>`;
  }).join('') : '<option value="">Gift tidak ditemukan</option>';
}
async function loadGiftCatalog({refresh = false} = {}) {
  const note = $('#gift-catalog-note');
  if (note) note.textContent = refresh ? 'Memuat ulang katalog gift…' : 'Memuat katalog gift…';
  try {
    const {response, data} = await api('/api/gift-catalog');
    if (!response.ok) throw new Error(data.message || 'Gagal membaca katalog.');
    giftCatalog = Array.isArray(data.gifts) ? data.gifts : [];
    renderGiftCatalog($('#gift-catalog-search')?.value || '');
    if (note) note.textContent = data.message || (giftCatalog.length ? `${giftCatalog.length} gift tersedia.` : 'Hubungkan TikTok LIVE untuk memuat katalog.');
    return giftCatalog;
  } catch (err) {
    if (note) note.textContent = err.message;
    return [];
  }
}
$('#gift-catalog-search').addEventListener('input', e => renderGiftCatalog(e.target.value));
$('#gift-catalog-select').addEventListener('change', e => {
  const selected = giftCatalog.find(item => String(item.id || item.name) === e.target.value);
  if (!selected) return;
  $('#gift-name').value = selected.name;
  $('#gift-catalog-id').value = selected.id || '';
  $('#gift-emoji').value = '🎁';
  applyGiftOverlayEditorRule(giftOverlayRules[giftOverlayKey(selected.id, selected.name)] || null);
  scheduleGiftAutoSave();
});
$('#refresh-catalog-btn').addEventListener('click', async () => {
  const button = $('#refresh-catalog-btn');
  button.disabled = true;
  try {
    const {response, data} = await post('/api/gift-catalog/refresh', {});
    if (!response.ok || !data.ok) throw new Error(data.message || 'Tidak bisa refresh katalog.');
    $('#gift-catalog-note').textContent = 'Sedang memperbarui katalog dari TikTok…';
    for (let attempt = 0; attempt < 12; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      await loadGiftCatalog({refresh:true});
      const {data: statusData} = await api('/api/gift-catalog');
      if (statusData.status !== 'loading') break;
    }
    toast(giftCatalog.length ? `Gift Catalog diperbarui: ${giftCatalog.length} gift.` : 'Katalog belum tersedia. Pastikan TikTok LIVE sudah terhubung.');
  } catch (err) {
    $('#gift-catalog-note').textContent = err.message;
    toast(err.message);
  } finally { button.disabled = false; }
});

function applyGiftOverlayEditorRule(rule) {
  const value = rule || {};
  $('#gift-icon-enabled').checked = Boolean(value.enabled);
  $('#gift-custom-text').value = value.custom_text || '';
  $('#gift-icon-url').value = value.icon_url || '';
  giftIconData = value.icon_data || '';
  $('#gift-show-information').checked = value.show_gift_information !== false;
  $('#gift-sender-field').value = value.sender_field === 'display_name' ? 'display_name' : 'handle';
  $('#gift-animation').value = ['glow_rotate_pulse','glow','pulse','rotate','none'].includes(value.animation) ? value.animation : 'glow_rotate_pulse';
  $('#gift-duration').value = Math.max(1500, Math.min(12000, Number(value.duration_ms) || 4500));
  $('#gift-icon-file').value = '';
  updateGiftIconPreview();
  updateGiftIconFieldsState();
}
function updateGiftIconPreview() {
  const preview = $('#gift-icon-preview');
  const source = giftIconData || ($('#gift-icon-url').value.trim().startsWith('https://') ? $('#gift-icon-url').value.trim() : '');
  preview.innerHTML = source ? `<img alt="Gift Icon preview">` : '<span>🎁</span>';
  const image = preview.querySelector('img');
  if (image) image.src = source;
}
function updateGiftIconFieldsState() {
  $('#gift-icon-fields').classList.toggle('is-disabled', !$('#gift-icon-enabled').checked);
}
function openGiftModal(id = '') {
  const gift = gifts.find(g => g.id === id);
  $('#gift-id').value = gift?.id || '';
  $('#gift-name').value = gift?.name || '';
  $('#gift-catalog-id').value = gift?.gift_id || '';
  $('#gift-emoji').value = gift?.emoji || '🎁';
  $('#gift-command').value = gift?.command || '';
  $('#gift-catalog-search').value = '';
  $('#modal-title').textContent = gift ? 'Edit gift rule' : 'Add a gift rule';
  const ruleKey = giftOverlayKey(gift?.gift_id, gift?.name);
  applyGiftOverlayEditorRule(ruleKey ? giftOverlayRules[ruleKey] : null);
  renderGiftCatalog();
  loadGiftCatalog();
  $('#gift-modal').classList.add('open');
  $('#gift-modal').setAttribute('aria-hidden','false');
  setTimeout(() => $('#gift-name').focus(), 50);
}
function closeGiftModal() { $('#gift-modal').classList.remove('open'); $('#gift-modal').setAttribute('aria-hidden','true'); }
$('#add-gift-btn').addEventListener('click', () => openGiftModal());
$('#close-modal').addEventListener('click', closeGiftModal);
$('#cancel-modal').addEventListener('click', closeGiftModal);
$('#gift-modal').addEventListener('click', e => { if (e.target === $('#gift-modal')) closeGiftModal(); });
async function compressGiftIconFile(file) {
  if (!file || !/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error('Pilih gambar PNG, JPG, atau WebP.');
  if (file.size > 8 * 1024 * 1024) throw new Error('Ukuran gambar maksimal 8 MB sebelum dikompres.');
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = () => reject(new Error('Gambar tidak dapat dibaca.')); image.src = objectUrl; });
    for (const [maxSide, quality] of [[512,.82],[384,.72],[256,.64]]) {
      const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Browser tidak dapat memproses gambar.');
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', quality));
      if (!blob) continue;
      if (blob.size <= 72 * 1024) {
        const dataUrl = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error('Gagal membaca gambar hasil kompresi.')); reader.readAsDataURL(blob); });
        return dataUrl;
      }
    }
    throw new Error('Gambar masih terlalu besar setelah dikompres. Pilih gambar yang lebih sederhana.');
  } finally { URL.revokeObjectURL(objectUrl); }
}
$('#gift-icon-enabled').addEventListener('change', updateGiftIconFieldsState);
$('#gift-icon-file').addEventListener('change', async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    giftIconData = await compressGiftIconFile(file);
    updateGiftIconPreview();
    scheduleGiftAutoSave();
    toast('Gift Icon berhasil dimuat.');
  } catch (err) { event.target.value = ''; toast(err.message); }
});
$('#gift-icon-url').addEventListener('input', updateGiftIconPreview);
$('#gift-icon-clear').addEventListener('click', () => {
  giftIconData = '';
  $('#gift-icon-file').value = '';
  updateGiftIconPreview();
  scheduleGiftAutoSave();
});
function getGiftEditorItem() {
  const name = $('#gift-name').value.trim();
  const commandLines = $('#gift-command').value.replace(/\r/g, '').split('\n').map(line => line.trim()).filter(Boolean);
  if (!name || !commandLines.length) return null;
  if (commandLines.length > 10) throw new Error('Maksimal 10 command, masing-masing satu baris.');
  const id = $('#gift-id').value || `gift-${Date.now()}`;
  $('#gift-id').value = id;
  const existing = gifts.find(g => g.id === id);
  return {
    id,
    gift_id:$('#gift-catalog-id').value.trim(),
    name,
    emoji:$('#gift-emoji').value.trim() || '🎁',
    command:commandLines.map(line => line.startsWith('/') ? line : `/${line}`).join('\n'),
    enabled: existing ? existing.enabled !== false : true,
  };
}
async function persistGiftEditor(closeAfter = false) {
  let item;
  try { item = getGiftEditorItem(); }
  catch (err) { $('#gift-autosave-note').textContent = err.message; throw err; }
  if (!item) {
    $('#gift-autosave-note').textContent = 'Isi nama gift dan minimal satu command agar bisa disimpan otomatis.';
    return false;
  }
  const previous = gifts;
  const index = gifts.findIndex(g => g.id === item.id);
  const next = index >= 0 ? gifts.map(g => g.id === item.id ? item : g) : [...gifts, item];
  if (JSON.stringify(previous) === JSON.stringify(next)) {
    $('#gift-autosave-note').textContent = 'Sudah tersimpan otomatis.';
    if (closeAfter) closeGiftModal();
    return true;
  }
  gifts = next;
  renderGifts();
  $('#gift-autosave-note').textContent = 'Menyimpan perubahan…';
  try {
    await saveGifts(next);
    const previousItem = previous.find(g => g.id === item.id);
    if (previousItem && giftOverlayKey(previousItem.gift_id, previousItem.name) !== giftOverlayKey(item.gift_id, item.name)) {
      await removeGiftOverlayRule(previousItem);
    }
    await saveGiftOverlayRule(item);
    $('#gift-autosave-note').textContent = '✓ Mapping dan pengaturan Gift Icon tersimpan otomatis.';
    if (closeAfter) closeGiftModal();
    return true;
  } catch (err) {
    // Restore only if no newer editor changes have superseded this snapshot.
    if (JSON.stringify(gifts) === JSON.stringify(next)) { gifts = previous; renderGifts(); }
    $('#gift-autosave-note').textContent = `Belum tersimpan: ${err.message}`;
    throw err;
  }
}
function scheduleGiftAutoSave() {
  if (!$('#gift-modal')?.classList.contains('open')) return;
  clearTimeout(giftAutoSaveTimer);
  $('#gift-autosave-note').textContent = 'Perubahan akan disimpan otomatis…';
  giftAutoSaveTimer = setTimeout(() => {
    persistGiftEditor(false).catch(err => toast(err.message));
  }, 850);
}
$('#gift-form').addEventListener('input', scheduleGiftAutoSave);
$('#gift-form').addEventListener('change', scheduleGiftAutoSave);
$('#gift-form').addEventListener('submit', async e => {
  e.preventDefault();
  clearTimeout(giftAutoSaveTimer);
  try {
    const saved = await persistGiftEditor(true);
    if (saved) toast('Gift rule tersimpan di preset aktif.');
  } catch (err) { toast(err.message); }
});

function updateFollowNote() {
  const enabled = $('#follow-enabled').checked;
  $('#follow-note').textContent = enabled
    ? 'Follow Mapping aktif. Pengaturan akan disimpan bersama Like dan Share.'
    : 'Follow Mapping nonaktif sampai kamu mengaktifkannya.';
}
$('#follow-enabled').addEventListener('change', updateFollowNote);
$('#test-follow-btn').addEventListener('click', async () => {
  toast('Mengirim test Follow command…');
  try {
    const {data} = await post('/api/test-follow', {});
    toast(data.message || (data.ok ? 'Follow test terkirim.' : 'Test gagal.'));
  } catch (err) { toast(err.message); }
});

$('#tiktok-form').addEventListener('submit', async e => {
  e.preventDefault();
  const username = $('#tiktok-username').value.trim().replace(/^@/,'');
  if (!username) { $('#tiktok-note').textContent = 'Masukkan username TikTok dulu.'; return; }
  $('#tiktok-connect-btn').disabled = true;
  $('#tiktok-note').textContent = `Menghubungkan ke @${username}…`;
  try {
    const {data} = await post('/api/tiktok/connect', {username});
    $('#tiktok-note').textContent = data.message || (data.ok ? 'Koneksi dimulai.' : 'Koneksi gagal.');
    toast(data.message || (data.ok ? 'Mencoba koneksi TikTok…' : 'Koneksi TikTok gagal.'));
    refreshStatus();
  } catch (err) { $('#tiktok-note').textContent = err.message; toast(err.message); }
  finally { $('#tiktok-connect-btn').disabled = false; }
});
$('#tiktok-disconnect-btn').addEventListener('click', async () => {
  $('#tiktok-note').textContent = 'Memutuskan koneksi…';
  try {
    if ($('#auto-connect-enabled').checked) {
      const {response, data} = await post('/api/tiktok/auto-connect', {enabled:false, username:$('#tiktok-username').value.trim()});
      if (!response.ok || !data.ok) throw new Error(data.message || 'Auto Connect tidak dapat dihentikan.');
      renderAutoConnect(data.auto_connect || {enabled:false, status:'off', detail:data.message});
      $('#tiktok-note').textContent = data.message || 'Auto Connect dinonaktifkan.';
      toast(data.message || 'Auto Connect dinonaktifkan.');
    } else {
      const {data} = await post('/api/tiktok/disconnect', {});
      $('#tiktok-note').textContent = data.message || 'Koneksi dihentikan.';
      toast(data.message || 'Koneksi TikTok dihentikan.');
    }
    refreshStatus();
  } catch (err) { $('#tiktok-note').textContent = err.message; toast(err.message); }
});
const AUTO_CONNECT_LABELS = {
  off: 'OFF', waiting_live: 'WAITING LIVE', checking_live: 'CHECKING LIVE',
  live_detected: 'LIVE DETECTED', connecting: 'CONNECTING', connected: 'CONNECTED',
  reconnecting: 'RECONNECTING', error: 'CHECK REQUIRED'
};
function renderAutoConnect(data) {
  if (!data) return;
  const toggle = $('#auto-connect-enabled');
  const status = $('#auto-connect-status');
  const detail = $('#auto-connect-detail');
  if (toggle) toggle.checked = Boolean(data.enabled);
  if (status) {
    const value = data.enabled ? (data.status || 'waiting_live') : 'off';
    status.textContent = AUTO_CONNECT_LABELS[value] || String(value).toUpperCase();
    status.className = `auto-connect-status ${value}`;
  }
  if (detail) detail.textContent = data.detail || (data.enabled ? 'Auto Connect aktif.' : 'Auto Connect nonaktif.');
  if (data.username && $('#tiktok-username') && !$('#tiktok-username').matches(':focus')) {
    $('#tiktok-username').value = data.username;
  }
  if ($('#tiktok-username')) $('#tiktok-username').readOnly = Boolean(data.enabled);
  if ($('#tiktok-connect-btn')) $('#tiktok-connect-btn').disabled = Boolean(data.enabled);
}
async function refreshAutoConnectStatus() {
  try {
    const {response, data} = await api('/api/tiktok/auto-connect/status');
    if (response.ok && data.ok) renderAutoConnect(data);
  } catch (err) {
    console.warn('Auto Connect status:', err);
  }
}
$('#auto-connect-enabled').addEventListener('change', async (event) => {
  const toggle = event.currentTarget;
  const enabled = Boolean(toggle.checked);
  const username = $('#tiktok-username').value.trim().replace(/^@/, '');
  if (enabled && !username) {
    toggle.checked = false;
    $('#auto-connect-detail').textContent = 'Masukkan username TikTok terlebih dahulu.';
    toast('Isi username TikTok sebelum mengaktifkan Auto Connect.');
    return;
  }
  toggle.disabled = true;
  try {
    const {response, data} = await post('/api/tiktok/auto-connect', {enabled, username});
    if (!response.ok || !data.ok) throw new Error(data.message || 'Tidak dapat mengubah Auto Connect.');
    renderAutoConnect(data.auto_connect || {enabled, username, status: enabled ? 'waiting_live' : 'off', detail: data.message});
    $('#tiktok-note').textContent = data.message || 'Pengaturan Auto Connect diperbarui.';
    toast(data.message || (enabled ? 'Auto Connect aktif.' : 'Auto Connect dinonaktifkan.'));
    await refreshStatus();
  } catch (err) {
    toggle.checked = !enabled;
    $('#auto-connect-detail').textContent = err.message;
    toast(err.message);
  } finally { toggle.disabled = false; }
});

const REAL_CHAT_LABELS = {
  off: 'OFF', enabled: 'ENABLED', waiting_tiktok: 'WAITING TIKTOK',
  waiting_minecraft: 'WAITING MINECRAFT', ready: 'READY', error: 'ERROR'
};
function renderRealChat(data) {
  if (!data) return;
  const toggle = $('#real-chat-enabled');
  const status = $('#real-chat-status');
  const detail = $('#real-chat-detail');
  if (toggle) toggle.checked = Boolean(data.enabled);
  const value = data.enabled ? (data.status || 'enabled') : 'off';
  if (status) {
    status.textContent = REAL_CHAT_LABELS[value] || String(value).toUpperCase();
    status.className = `auto-connect-status ${value}`;
  }
  if (detail) detail.textContent = data.detail || (data.enabled ? 'Real Chat aktif.' : 'Real Chat nonaktif.');
}
async function refreshRealChatStatus() {
  try {
    const {response, data} = await api('/api/tiktok/real-chat/status');
    if (response.ok && data.ok) renderRealChat(data);
  } catch (err) {
    console.warn('Real Chat status:', err);
  }
}
$('#real-chat-enabled').addEventListener('change', async (event) => {
  const toggle = event.currentTarget;
  const enabled = Boolean(toggle.checked);
  toggle.disabled = true;
  try {
    const {response, data} = await post('/api/tiktok/real-chat', {enabled});
    if (!response.ok || !data.ok) throw new Error(data.message || 'Pengaturan Real Chat gagal disimpan.');
    renderRealChat(data.real_chat || {enabled, status: enabled ? 'enabled' : 'off', detail: data.message});
    toast(data.message || (enabled ? 'Real Chat aktif.' : 'Real Chat nonaktif.'));
  } catch (err) {
    toggle.checked = !enabled;
    if ($('#real-chat-detail')) $('#real-chat-detail').textContent = err.message;
    toast(err.message);
  } finally {
    toggle.disabled = false;
  }
});

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('Berhasil disalin.'); return true; }
  catch { toast(`Salin manual: ${text}`); return false; }
}
$('#copy-address').addEventListener('click', () => copyText(WEBSOCKET_URL));
$('#copy-connect').addEventListener('click', () => copyText(CONNECT_COMMAND));

let eventSettings = null;
let eventHistory = {};

function renderEventSystem(config, history = {}, account = '', ready = true) {
  eventSettings = config;
  eventSettings.account = account || eventSettings.account || 'default';
  eventHistory = history || {};
  $('#follow-storage-mode').value = config.follow?.storage_mode || 'per_live';
  $('#like-enabled').checked = Boolean(config.like?.enabled);
  $('#like-target').value = Number(config.like?.target || 18);
  $('#like-command').value = String(config.like?.command || '');
  $('#share-enabled').checked = Boolean(config.share?.enabled);
  $('#share-storage-mode').value = config.share?.storage_mode || 'per_live';
  $('#share-command').value = String(config.share?.command || '');
  const followCount = eventHistory.follow_permanent ?? 0;
  const shareCount = eventHistory.share_permanent ?? 0;
  $('#event-history-note').textContent = `Akun TikTok: ${eventSettings.account || 'aktif'} · Follow permanen: ${followCount} · Share permanen: ${shareCount}. Riwayat Per LIVE mengikuti sesi LIVE aktif.`;
  $('#event-system-status').textContent = ready ? 'Ready' : 'Listener unavailable';
  $('#event-system-detail').textContent = ready
    ? 'Gift, Follow, Like, dan Share event processor aktif.'
    : 'TikTokLive listener belum berhasil dipasang. Periksa runtime/dependency sebelum LIVE.';
  $('#event-system-dot').classList.toggle('connected', Boolean(ready));
  $('#event-system-dot').classList.toggle('muted', !ready);
}

async function loadEventSettings() {
  const {response, data} = await api('/api/event-system/config');
  if (!response.ok || !data.ok) throw new Error(data.message || 'Event System API belum siap.');
  renderEventSystem(data.config || {}, data.history || {}, data.account || 'default', data.ready !== false);
}

async function saveEventSettings(showToast = true) {
  const followCommand = $('#follow-command').value.replace(/\r/g, '').trim();
  const followEnabled = $('#follow-enabled').checked;
  const encodedFollowCommand = encodeFollowCommand(followCommand);
  const cooldownMs = Math.max(100, Math.min(10000, Number($('#cooldown-ms').value || 500)));
  const config = {
    like: {
      enabled: $('#like-enabled').checked,
      target: Math.max(1, Math.min(1000000, Number($('#like-target').value || 18))),
      command: $('#like-command').value.replace(/\r/g, '').trim()
    },
    follow: { storage_mode: $('#follow-storage-mode').value === 'per_live' ? 'per_live' : 'permanent' },
    share: {
      enabled: $('#share-enabled').checked,
      storage_mode: $('#share-storage-mode').value === 'permanent' ? 'permanent' : 'per_live',
      command: $('#share-command').value.replace(/\r/g, '').trim()
    }
  };
  if (followEnabled && !followCommand) throw new Error('Isi command Follow atau nonaktifkan Follow Mapping.');
  if (config.like.enabled && !config.like.command) throw new Error('Isi command Like atau nonaktifkan Like Mapping.');
  if (config.share.enabled && !config.share.command) throw new Error('Isi command Share atau nonaktifkan Share Mapping.');

  // Follow command/enabled and cooldown belong to the legacy preset API;
  // Follow storage mode plus Like/Share rules belong to the Event System API.
  const followResult = await post('/api/config', {
    follow: { enabled: followEnabled, command: encodedFollowCommand },
    cooldown_ms: cooldownMs
  });
  if (!followResult.response.ok || !followResult.data.ok) {
    throw new Error(followResult.data.message || 'Pengaturan Follow tidak tersimpan.');
  }
  if (followResult.data.config) appConfig = followResult.data.config;

  const {response, data} = await post('/api/event-system/config', {config});
  if (!response.ok || !data.ok) {
    throw new Error('Follow tersimpan, tetapi Like/Share belum tersimpan: ' + (data.message || 'Event System API gagal.'));
  }
  renderEventSystem(data.config || config, data.history || eventHistory, data.account || eventSettings?.account || 'default', data.ready !== false);
  updateFollowNote();
  if (showToast) toast('Pengaturan Follow, Like, dan Share berhasil disimpan.');
  return data;
}

$('#save-event-settings').addEventListener('click', async () => {
  const button = $('#save-event-settings');
  button.disabled = true;
  const originalText = button.innerHTML;
  button.textContent = 'Saving…';
  try { await saveEventSettings(true); }
  catch (err) { toast(err.message); }
  finally { button.disabled = false; button.innerHTML = originalText; }
});

async function clearEventHistory(kind) {
  const label = kind === 'follow' ? 'Follow' : 'Share';
  if (!confirm(`Hapus seluruh riwayat ${label} untuk akun TikTok yang sedang aktif?`)) return;
  const {response, data} = await post('/api/event-system/history/clear', {type:kind});
  if (!response.ok || !data.ok) throw new Error(data.message || `Gagal menghapus riwayat ${label}.`);
  eventHistory = data.history || {};
  const followCount = eventHistory.follow_permanent ?? 0;
  const shareCount = eventHistory.share_permanent ?? 0;
  $('#event-history-note').textContent = `Riwayat ${label} telah dihapus. Follow permanen: ${followCount} · Share permanen: ${shareCount}.`;
  toast(`Riwayat ${label} berhasil dihapus.`);
}
$('#clear-follow-history').addEventListener('click', async () => { try { await clearEventHistory('follow'); } catch (err) { toast(err.message); } });
$('#clear-share-history').addEventListener('click', async () => { try { await clearEventHistory('share'); } catch (err) { toast(err.message); } });

function setConnection(connected, detail = '') {
  $('#mc-status').textContent = connected ? 'Connected' : 'Waiting for link';
  $('#mc-detail').textContent = connected ? 'WebSocket aktif · Port 6464' : (detail || 'WebSocket · Port 6464');
  $('#mc-dot').classList.toggle('connected', connected); $('#mc-dot').classList.toggle('muted', !connected);
  $('#mc-dot-large').classList.toggle('connected', connected); $('#mc-dot-large').classList.toggle('muted', !connected);
  $('#mc-badge').classList.toggle('connected', connected);
  $('#mc-badge').innerHTML = `<i></i> ${connected?'CONNECTED':'DISCONNECTED'}`;
  $('#mc-foot-text').textContent = connected ? 'Minecraft sudah terhubung ke VoxelLive.' : 'Menunggu Minecraft terhubung…';
}
function renderTikTokEvents(events) {
  const target = $('#tiktok-events-list');
  if (!target) return;
  if (!Array.isArray(events) || !events.length) {
    target.innerHTML = '<div class="empty-events">Belum ada gift atau follow masuk. Hubungkan akun yang sedang LIVE untuk mulai menerima event.</div>';
    return;
  }
  const labels = {sent:'SENT TO MC', unmapped:'NO MAPPING', minecraft_offline:'MC OFFLINE', failed:'FAILED', received:'PROCESSING'};
  target.innerHTML = events.slice(0, 8).map(event => {
    const time = new Date((event.time || 0) * 1000).toLocaleTimeString('id-ID',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
    const sender = event.sender || event.username || 'Viewer';
    const isFollow = event.type === 'follow';
    const eventType = String(event.type || 'gift').toLowerCase();
    const quantity = Number(event.quantity || 1);
    const icon = eventType === 'follow' ? '♥' : eventType === 'like' ? '♥' : eventType === 'share' ? '↗' : (gifts.find(g => g.name.toLowerCase() === String(event.gift || '').toLowerCase()) || {}).emoji || '🎁';
    const label = eventType === 'follow' ? 'FOLLOW' : eventType === 'like' ? `${quantity}× LIKE` : eventType === 'share' ? 'SHARE' : `${quantity}× ${event.gift || 'Gift'}`;
    const status = event.status || 'received';
    return `<article class="event-item"><span class="event-gift-icon ${isFollow?'follow-event-icon':''}">${safeText(icon)}</span><div class="event-main"><b>${safeText(sender)} · ${safeText(label)}</b><small>${safeText(time)} · ${safeText(event.message || '')}</small></div><span class="event-status ${safeText(status)}">${safeText(labels[status] || status.toUpperCase())}</span></article>`;
  }).join('');
}
async function refreshStatus() {
  try {
    const {data} = await api('/api/status');
    setConnection(Boolean(data.minecraft_connected));
    if (data.websocket_url) {
      WEBSOCKET_URL = data.websocket_url;
      CONNECT_COMMAND = data.minecraft_connect_command || `/connect ${WEBSOCKET_URL}`;
      $('#server-address').textContent = WEBSOCKET_URL;
      const preview = document.querySelector('.command-preview code');
      if (preview) preview.textContent = CONNECT_COMMAND;
    }
    const status = data.tiktok_status || 'disconnected';
    const statusLabels = {connected:'Connected', connecting:'Connecting…', reconnecting:'Reconnecting…', stopping:'Disconnecting…', disconnected:'Not connected', error:'Connection error'};
    $('#tiktok-status').textContent = statusLabels[status] || status;
    $('#tiktok-detail').textContent = data.tiktok_detail || (data.tiktok_username ? `@${data.tiktok_username}` : 'Akun belum dihubungkan');
    $('#tiktok-dot').classList.toggle('connected', status === 'connected');
    $('#tiktok-dot').classList.toggle('muted', status !== 'connected');
    $('#tiktok-chip').textContent = status === 'connected' ? 'LIVE CONNECTED' : status === 'connecting' ? 'CONNECTING' : status === 'reconnecting' ? 'RECONNECTING' : status === 'error' ? 'CHECK CONNECTION' : 'LIVE LISTENER';
    if (data.tiktok_username && !$('#tiktok-username').value) $('#tiktok-username').value = data.tiktok_username;
    if (data.tiktok_last_error) $('#tiktok-note').textContent = `Error: ${data.tiktok_last_error}`;
    else if (data.tiktok_detail && status !== 'disconnected') $('#tiktok-note').textContent = data.tiktok_detail;
    $('#gift-count').textContent = `${String(data.gift_count ?? gifts.length).padStart(2,'0')} active rules`;
    renderTikTokEvents(data.tiktok_recent_gifts);
    await refreshAutoConnectStatus();
    await refreshRealChatStatus();
  } catch { setConnection(false, 'Server dashboard tidak terjangkau'); }
}
function renderKiosPanel(detail = {}) {
  const pill = $('#kiospanel-pill');
  const label = $('#kiospanel-label');
  const summary = $('#kiospanel-summary');
  if (!pill || !label || !summary) return;
  const state = detail.connected ? 'connected' : detail.partial ? 'partial' : detail.running ? 'offline' : 'syncing';
  pill.dataset.state = state;
  pill.classList.toggle('connected', state === 'connected');
  pill.classList.toggle('partial', state === 'partial');
  pill.classList.toggle('offline', state === 'offline');
  label.textContent = state === 'connected' ? 'KIOSPANEL LINKED' : state === 'partial' ? 'KIOSPANEL PARTIAL' : state === 'offline' ? 'KIOSPANEL OFFLINE' : 'KIOSPANEL SYNCING';
  summary.textContent = detail.lastError
    ? 'KiosPanel · ' + detail.lastError
    : detail.summary || 'KiosPanel lokal sedang menyiapkan sinkronisasi.';
  pill.title = detail.lastSyncAt ? 'Sinkron terakhir: ' + new Date(detail.lastSyncAt).toLocaleTimeString('id-ID',{hour12:false}) : 'Sinkronisasi lokal VoxelLive';
}
window.addEventListener('kiospanel:update', event => renderKiosPanel(event.detail || {}));
function updateClock() { $('#clock').textContent = new Date().toLocaleTimeString('id-ID',{hour12:false}); }

async function initialize() {
  try {
    await loadConfig();
    await loadGifts();
    await loadGiftCatalog();
  } catch (err) { toast(err.message); }
  try { await loadEventSettings(); } catch (err) { $('#event-system-status').textContent = 'Unavailable'; $('#event-system-detail').textContent = err.message; }
  await refreshStatus();
  if (window.KiosPanel) {
    renderKiosPanel(window.KiosPanel.snapshot());
    window.KiosPanel.start();
  }
  updateClock();
  if (!window.voxelPollingStarted) {
    window.voxelPollingStarted = true;
    setInterval(refreshStatus, 2000);
    setInterval(updateClock, 1000);
  }
}

function showAuthMessage(message, isError = false) {
  const el = $('#auth-message');
  el.textContent = message || '';
  el.classList.toggle('show', Boolean(message));
  el.classList.toggle('error', Boolean(isError));
}
function setAuthMode(mode, clearMessage = true) {
  const login = mode !== 'redeem';
  $('#login-form').hidden = !login;
  $('#access-form').hidden = login;
  $('#auth-login-tab').classList.toggle('active', login);
  $('#auth-redeem-tab').classList.toggle('active', !login);
  $('#auth-login-tab').setAttribute('aria-selected', String(login));
  $('#auth-redeem-tab').setAttribute('aria-selected', String(!login));
  $('#auth-eyebrow').textContent = login ? 'WELCOME BACK' : 'CREATE YOUR ACCOUNT';
  $('#auth-title').innerHTML = login ? 'Welcome <em>back.</em>' : 'Unlock <em>access.</em>';
  $('#auth-description').textContent = login
    ? 'Masuk menggunakan nama dan password VoxelLive kamu.'
    : 'Buat akun dengan nama, password, dan Redeem Code. Admin akan meninjau permintaanmu.';
  $('#auth-footnote').textContent = login
    ? 'Belum punya akun? Pilih REDEEM untuk membuat akun baru. Subscription yang sudah kedaluwarsa tidak dapat digunakan untuk login.'
    : 'Redeem Code baru digunakan setelah admin menekan TERIMA di VoxelCloud. Setelah disetujui, buka LOGIN dan gunakan nama serta password yang kamu buat.';
  if (clearMessage) showAuthMessage('');
}
function showAccessForm() { setAuthMode('redeem'); }
function setAuthenticated(user) {
  document.body.classList.add('authenticated');
  $('#account-email').textContent = user?.name || user?.username || 'VoxelLive account';
  $('#account-email').title = user?.name || user?.username || '';
}
let accessPollTimer = null;
async function pollAccessStatus(token, showPending = true) {
  try {
    const {response, data} = await post('/api/access/status', {request_token:token});
    if (!response.ok || !data.ok) throw new Error(data.message || 'Tidak bisa memeriksa status permintaan.');
    if (data.status === 'approved') {
      clearInterval(accessPollTimer); accessPollTimer = null;
      localStorage.removeItem('voxellive_pending_request_token');
      const username = data.user?.username || data.username || localStorage.getItem('voxellive_saved_username') || '';
      if (username) {
        localStorage.setItem('voxellive_saved_username', username);
        $('#login-name').value = username;
      }
      setAuthMode('login', false);
      showAuthMessage(data.message || 'Redeem disetujui! Silakan Login menggunakan nama dan password.');
      return 'approved';
    }
    if (data.status === 'rejected' || data.status === 'expired') {
      clearInterval(accessPollTimer); accessPollTimer = null;
      localStorage.removeItem('voxellive_pending_request_token');
      setAuthMode('redeem', false);
      showAuthMessage(data.message || 'Permintaan akses tidak disetujui.', true);
      return data.status;
    }
    if (showPending) showAuthMessage(`${data.message || 'Permintaan menunggu persetujuan admin.'}\nStatus diperiksa otomatis setiap 4 detik.`);
    return 'pending';
  } catch (err) {
    if (showPending) showAuthMessage(`${err.message}\nVoxelLive akan mencoba kembali otomatis.`, true);
    return 'error';
  }
}
function startAccessPolling(token) {
  if (accessPollTimer) clearInterval(accessPollTimer);
  pollAccessStatus(token);
  accessPollTimer = setInterval(() => pollAccessStatus(token), 4000);
}
$$('[data-auth-mode]').forEach(button => button.addEventListener('click', () => {
  setAuthMode(button.dataset.authMode);
}));
$('#login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('#login-submit');
  const username = $('#login-name').value.trim();
  button.disabled = true;
  showAuthMessage('Memeriksa akun ke VoxelCloud…');
  try {
    const {response, data} = await post('/api/auth/login', {
      username, name: username, password: $('#login-password').value
    });
    if (!response.ok || !data.ok || !data.token || !data.user) throw new Error(data.message || 'Login gagal.');
    localStorage.setItem('voxellive_access_token', data.token);
    localStorage.setItem('voxellive_saved_username', data.user.username || username);
    localStorage.removeItem('voxellive_pending_request_token');
    $('#login-password').value = '';
    setAuthenticated(data.user);
    showAuthMessage('');
    await initialize();
  } catch (err) { showAuthMessage(err.message, true); }
  finally { button.disabled = false; }
});
$('#access-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('#access-submit');
  const username = $('#access-name').value.trim();
  button.disabled = true;
  showAuthMessage('Mengirim permintaan Redeem ke VoxelCloud…');
  try {
    const {response, data} = await post('/api/access/request', {
      username, name: username,
      password: $('#access-password').value,
      code: $('#access-code').value.trim().toUpperCase()
    });
    if (!response.ok || !data.ok || !data.request_token) throw new Error(data.message || 'Permintaan Redeem gagal.');
    localStorage.setItem('voxellive_pending_request_token', data.request_token);
    localStorage.setItem('voxellive_saved_username', username);
    $('#login-name').value = username;
    $('#access-password').value = '';
    $('#access-code').value = '';
    showAuthMessage(`${data.message || 'Permintaan dikirim.'}\nNama: ${username}\nStatus akan diperiksa otomatis.`);
    startAccessPolling(data.request_token);
  } catch (err) { showAuthMessage(err.message, true); }
  finally { button.disabled = false; }
});
$('#logout-button').addEventListener('click', async () => {
  clearInterval(accessPollTimer); accessPollTimer = null;
  try { await post('/api/auth/logout', {}); } catch (err) { console.warn('Logout API:', err); }
  if (window.KiosPanel) window.KiosPanel.stop();
  localStorage.removeItem('voxellive_access_token');
  localStorage.removeItem('voxellive_pending_request_token');
  document.body.classList.remove('authenticated');
  $('#login-password').value = '';
  setAuthMode('login', false);
  $('#login-name').value = localStorage.getItem('voxellive_saved_username') || '';
  showAuthMessage('Kamu sudah logout. Masukkan nama dan password untuk login kembali.');
});

async function bootstrapAuth() {
  setAuthMode('login', false);
  $('#login-name').value = localStorage.getItem('voxellive_saved_username') || '';
  const token = localStorage.getItem('voxellive_access_token');
  if (token) {
    try {
      const {response, data} = await api('/api/auth/me');
      if (response.ok && data.ok && data.user) {
        setAuthenticated(data.user);
        await initialize();
        return;
      }
      localStorage.removeItem('voxellive_access_token');
      showAuthMessage(data.message || 'Sesi login berakhir. Silakan login kembali.', true);
    } catch (err) {
      showAuthMessage(`Tidak bisa memeriksa sesi: ${err.message}`, true);
      return;
    }
  }
  const pendingToken = localStorage.getItem('voxellive_pending_request_token');
  if (pendingToken) {
    setAuthMode('redeem', false);
    startAccessPolling(pendingToken);
  }
}
bootstrapAuth();
