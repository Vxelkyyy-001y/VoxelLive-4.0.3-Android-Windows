(() => {
  'use strict';

  const DEVICE_KEY = 'voxellive_kiospanel_device_id';
  const LOG_KEY = 'voxellive_kiospanel_activity';
  const REMOTE_URL_KEY = 'voxellive_kiospanel_remote_url';
  const REMOTE_TOKEN_KEY = 'voxellive_kiospanel_remote_token';
  const TIKTOK_PROFILE_KEY = 'voxellive_tiktok_profile_username';
  const POLL_MS = 5000;
  const listeners = new Set();
  let timer = null;
  let inFlight = false;
  let lastSignature = '';

  function getDeviceId() {
    let id = '';
    try { id = localStorage.getItem(DEVICE_KEY) || ''; } catch (_) {}
    if (id) return id;
    const randomId = window.crypto && typeof window.crypto.randomUUID === 'function'
      ? window.crypto.randomUUID()
      : 'vxl-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
    try { localStorage.setItem(DEVICE_KEY, randomId); } catch (_) {}
    return randomId;
  }

  const state = {
    connected: false,
    partial: false,
    running: false,
    deviceId: getDeviceId(),
    lastSyncAt: 0,
    lastError: '',
    summary: 'Menyiapkan KiosPanel lokal…',
    minecraftConnected: false,
    tiktokStatus: 'disconnected',
    activePreset: '',
    presetCount: 0,
    giftCount: 0,
    activeGiftCount: 0,
    overlayRuleCount: 0,
    remoteConfigured: false,
    remoteConnected: false,
    remoteLastSyncAt: 0,
    remoteError: ''
  };

  function snapshot() {
    return {...state};
  }

  function initTikTokProfileField() {
    const input = document.getElementById('tiktok-profile-username');
    const saveButton = document.getElementById('tiktok-profile-save');
    const note = document.getElementById('tiktok-profile-note');
    if (!input || !saveButton) return;

    try {
      const saved = localStorage.getItem(TIKTOK_PROFILE_KEY) || '';
      input.value = saved ? '@' + saved : '';
    } catch (_) {}

    const save = () => {
      const username = String(input.value || '').trim().replace(/^@+/, '');
      if (username && !/^[A-Za-z0-9._]{2,24}$/.test(username)) {
        if (note) note.textContent = 'Gunakan 2–24 karakter: huruf, angka, titik, atau garis bawah.';
        input.focus();
        return;
      }
      try {
        if (username) localStorage.setItem(TIKTOK_PROFILE_KEY, username);
        else localStorage.removeItem(TIKTOK_PROFILE_KEY);
      } catch (_) {
        if (note) note.textContent = 'Tidak bisa menyimpan di perangkat ini. Periksa penyimpanan aplikasi.';
        return;
      }
      input.value = username ? '@' + username : '';
      if (note) note.textContent = username
        ? 'Username tersimpan di perangkat ini. Ini hanya label profil, bukan status login.'
        : 'Username dihapus dari perangkat ini.';
      recordActivity(username ? 'Label username TikTok diperbarui.' : 'Label username TikTok dihapus.');
    };

    saveButton.addEventListener('click', save);
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        save();
      }
    });
  }

  function getActivityLog() {
    try {
      const value = JSON.parse(localStorage.getItem(LOG_KEY) || '[]');
      return Array.isArray(value) ? value.slice(0, 30) : [];
    } catch (_) {
      return [];
    }
  }

  function recordActivity(message, level = 'info') {
    const log = getActivityLog();
    log.unshift({time: Date.now(), level, message: String(message).slice(0, 180)});
    try { localStorage.setItem(LOG_KEY, JSON.stringify(log.slice(0, 30))); } catch (_) {}
  }

  function emit() {
    const detail = snapshot();
    window.dispatchEvent(new CustomEvent('kiospanel:update', {detail}));
    listeners.forEach(callback => {
      try { callback(detail); } catch (error) { console.warn('KiosPanel listener:', error); }
    });
  }

  async function readLocalApi(path) {
    const headers = {'Accept': 'application/json'};
    let token = '';
    try { token = localStorage.getItem('voxellive_access_token') || ''; } catch (_) {}
    if (token) headers.Authorization = 'Bearer ' + token;
    const response = await fetch(path, {
      method: 'GET',
      headers,
      cache: 'no-store',
      credentials: 'same-origin'
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.message || path + ': HTTP ' + response.status);
    return data;
  }

  function getRemoteConfig() {
    try {
      return {
        url: localStorage.getItem(REMOTE_URL_KEY) || '',
        token: localStorage.getItem(REMOTE_TOKEN_KEY) || ''
      };
    } catch (_) {
      return {url:'', token:''};
    }
  }

  function configureRemote(urlValue, tokenValue) {
    const url = String(urlValue || '').trim().replace(/\/+$/, '');
    const token = String(tokenValue || '').trim();
    let parsed;
    try { parsed = new URL(url); }
    catch (_) { throw new Error('Masukkan HTTPS public host KiosPanel yang valid.'); }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password ||
        (parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash) {
      throw new Error('Gunakan HTTPS host saja, tanpa path, query, atau password di URL.');
    }
    if (token.length < 32) throw new Error('Bridge token minimal 32 karakter.');
    try {
      localStorage.setItem(REMOTE_URL_KEY, parsed.origin);
      localStorage.setItem(REMOTE_TOKEN_KEY, token);
    } catch (_) {
      throw new Error('Tidak dapat menyimpan konfigurasi lokal. Periksa ruang penyimpanan aplikasi.');
    }
    state.remoteConfigured = true;
    state.remoteConnected = false;
    state.remoteError = '';
    recordActivity('Konfigurasi hosted KiosPanel disimpan di perangkat ini.');
    emit();
  }

  function clearRemote() {
    try {
      localStorage.removeItem(REMOTE_URL_KEY);
      localStorage.removeItem(REMOTE_TOKEN_KEY);
    } catch (_) {}
    state.remoteConfigured = false;
    state.remoteConnected = false;
    state.remoteLastSyncAt = 0;
    state.remoteError = '';
    recordActivity('Koneksi hosted KiosPanel dihapus dari perangkat ini.');
    emit();
    renderPanelUi();
  }

  let remoteInFlight = false;
  async function syncRemote(localSnapshot) {
    if (remoteInFlight) return;
    const config = getRemoteConfig();
    state.remoteConfigured = Boolean(config.url && config.token);
    if (!state.remoteConfigured) {
      state.remoteConnected = false;
      state.remoteError = '';
      return;
    }
    remoteInFlight = true;
    try {
      const response = await fetch(config.url + '/api/sync', {
        method: 'POST',
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
        headers: {
          'Authorization': 'Bearer ' + config.token,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          device_id: state.deviceId,
          device_name: 'VoxelLive device',
          app_version: '4.0.3',
          minecraft_connected: Boolean(localSnapshot.minecraftConnected),
          active_preset: String(localSnapshot.activePreset || ''),
          preset_count: Number(localSnapshot.presetCount || 0),
          gift_count: Number(localSnapshot.giftCount || 0),
          active_gift_count: Number(localSnapshot.activeGiftCount || 0),
          overlay_rule_count: Number(localSnapshot.overlayRuleCount || 0)
        })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) {
        throw new Error(data.message || 'Hosted KiosPanel menolak sinkronisasi (HTTP ' + response.status + ').');
      }
      if (!state.remoteConnected) recordActivity('Terhubung ke hosted KiosPanel.');
      state.remoteConnected = true;
      state.remoteLastSyncAt = Date.now();
      state.remoteError = '';
    } catch (error) {
      const message = error && error.message ? error.message : 'Gagal menghubungi hosted KiosPanel.';
      if (state.remoteError !== message) recordActivity('Hosted KiosPanel: ' + message, 'warning');
      state.remoteConnected = false;
      state.remoteError = message;
    } finally {
      remoteInFlight = false;
      emit();
      renderPanelUi();
    }
  }

  async function sync() {
    if (inFlight) return snapshot();
    inFlight = true;
    try {
      const endpoints = [
        '/api/status',
        '/api/config',
        '/api/gifts',
        '/api/gift-overlay/rules'
      ];
      const results = await Promise.allSettled(endpoints.map(readLocalApi));
      const statusResult = results[0];
      const configResult = results[1];
      const giftsResult = results[2];
      const overlayResult = results[3];
      const status = statusResult.status === 'fulfilled' ? statusResult.value : null;
      const config = configResult.status === 'fulfilled' ? configResult.value : null;
      const giftsValue = giftsResult.status === 'fulfilled' ? giftsResult.value : null;
      const overlay = overlayResult.status === 'fulfilled' ? overlayResult.value : null;
      const successes = results.filter(item => item.status === 'fulfilled').length;

      if (!status) {
        const reason = statusResult.reason;
        throw new Error(reason && reason.message ? reason.message : 'API status VoxelLive tidak dapat dijangkau.');
      }

      const gifts = Array.isArray(giftsValue) ? giftsValue : [];
      const rules = overlay && overlay.rules && typeof overlay.rules === 'object' ? overlay.rules : {};
      const activePreset = config && config.active && config.active.name ? String(config.active.name) : '';
      const presetCount = config && Array.isArray(config.presets) ? config.presets.length : 0;
      const activeGiftCount = gifts.filter(item => Boolean(item && item.enabled)).length;
      const next = {
        minecraftConnected: Boolean(status.minecraft_connected),
        tiktokStatus: String(status.tiktok_status || 'disconnected'),
        activePreset,
        presetCount,
        giftCount: gifts.length,
        activeGiftCount,
        overlayRuleCount: Object.keys(rules).length
      };
      const signature = JSON.stringify(next);
      if (lastSignature && signature !== lastSignature) {
        recordActivity('Data Home/Gift berhasil disinkronkan dari runtime VoxelLive.');
      } else if (!lastSignature) {
        recordActivity('KiosPanel lokal terhubung ke runtime VoxelLive.');
      }
      lastSignature = signature;

      Object.assign(state, next, {
        connected: successes === endpoints.length,
        partial: successes !== endpoints.length,
        running: true,
        lastSyncAt: Date.now(),
        lastError: successes === endpoints.length ? '' : 'Sebagian data panel belum dapat dibaca.',
        summary: [
          activePreset ? 'Preset: ' + activePreset : 'Preset: —',
          'Gift: ' + activeGiftCount + '/' + gifts.length,
          'Overlay: ' + Object.keys(rules).length
        ].join(' · ')
      });
      emit();
      void syncRemote(next);
      return snapshot();
    } catch (error) {
      const message = error && error.message ? error.message : 'Sinkronisasi KiosPanel gagal.';
      if (state.lastError !== message) recordActivity('Sinkronisasi gagal: ' + message, 'warning');
      state.connected = false;
      state.partial = false;
      state.running = true;
      state.lastError = message;
      state.summary = 'KiosPanel tidak dapat membaca runtime VoxelLive.';
      emit();
      return snapshot();
    } finally {
      inFlight = false;
    }
  }

  function start() {
    if (timer) return;
    state.running = true;
    sync();
    timer = window.setInterval(sync, POLL_MS);
  }

  function stop() {
    if (timer) window.clearInterval(timer);
    timer = null;
    state.running = false;
    state.connected = false;
    state.partial = false;
    state.summary = 'KiosPanel dijeda sampai login kembali.';
    emit();
  }

  function renderPanelUi() {
    const modal = document.getElementById('kiospanel-modal');
    if (!modal) return;
    const setText = (id, value) => {
      const element = document.getElementById(id);
      if (element) element.textContent = value;
    };
    setText('kiospanel-device-id', state.deviceId);
    setText('kiospanel-mc-status', state.minecraftConnected ? 'Connected' : 'Disconnected');
    setText('kiospanel-mc-detail', state.lastError || 'Minecraft Bedrock WebSocket · Port 6464');
    setText('kiospanel-preset-value', state.activePreset || 'No active preset');
    setText('kiospanel-preset-count', state.presetCount + ' preset(s)');
    setText('kiospanel-gift-value', state.activeGiftCount + ' / ' + state.giftCount);
    setText('kiospanel-overlay-value', String(state.overlayRuleCount));
    const remoteUrl = document.getElementById('kiospanel-remote-url');
    if (remoteUrl && document.activeElement !== remoteUrl) remoteUrl.value = getRemoteConfig().url;
    const remoteStatus = document.getElementById('kiospanel-remote-status');
    if (remoteStatus) {
      remoteStatus.textContent = state.remoteConnected
        ? 'Connected · last sync ' + new Date(state.remoteLastSyncAt).toLocaleTimeString('id-ID', {hour12:false})
        : state.remoteConfigured
          ? (state.remoteError || 'Configured · waiting for sync')
          : 'Not configured. Set the host and same private token used by the KiosPanel container.';
    }
    const list = document.getElementById('kiospanel-log-list');
    if (list) {
      list.replaceChildren();
      const entries = getActivityLog();
      if (!entries.length) {
        const empty = document.createElement('p');
        empty.className = 'kiospanel-empty-log';
        empty.textContent = 'Belum ada aktivitas.';
        list.appendChild(empty);
      } else {
        entries.slice(0, 30).forEach(entry => {
          const row = document.createElement('div');
          row.className = 'kiospanel-log-item' + (entry.level === 'warning' ? ' warning' : '');
          const time = document.createElement('span');
          time.className = 'kiospanel-log-time';
          time.textContent = new Date(entry.time).toLocaleTimeString('id-ID', {hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false});
          const message = document.createElement('span');
          message.className = 'kiospanel-log-message';
          message.textContent = String(entry.message || '');
          row.append(time, message);
          list.appendChild(row);
        });
      }
    }
  }

  function openPanel() {
    const modal = document.getElementById('kiospanel-modal');
    if (!modal) return;
    modal.classList.add('open');
    modal.setAttribute('aria-hidden', 'false');
    recordActivity('KiosPanel Control Center dibuka.');
    renderPanelUi();
    const closeButton = document.getElementById('kiospanel-close');
    if (closeButton) closeButton.focus();
  }

  function closePanel() {
    const modal = document.getElementById('kiospanel-modal');
    if (!modal) return;
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden', 'true');
    const opener = document.getElementById('kiospanel-open');
    if (opener) opener.focus();
  }

  async function copyDeviceId() {
    const button = document.getElementById('kiospanel-copy-device');
    try {
      await navigator.clipboard.writeText(state.deviceId);
      if (button) button.textContent = 'Copied';
      recordActivity('Device ID disalin.');
    } catch (_) {
      window.prompt('Copy Device ID:', state.deviceId);
    }
    if (button) window.setTimeout(() => { button.textContent = 'Copy Device ID'; }, 1600);
  }

  function initPanelUi() {
    const opener = document.getElementById('kiospanel-open');
    const closer = document.getElementById('kiospanel-close');
    const modal = document.getElementById('kiospanel-modal');
    if (!modal) return;
    if (opener) opener.addEventListener('click', openPanel);
    if (closer) closer.addEventListener('click', closePanel);
    modal.addEventListener('click', event => {
      if (event.target === modal) closePanel();
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && modal.classList.contains('open')) closePanel();
    });
    initTikTokProfileField();
    const copyButton = document.getElementById('kiospanel-copy-device');
    if (copyButton) copyButton.addEventListener('click', copyDeviceId);
    const refreshButton = document.getElementById('kiospanel-refresh');
    if (refreshButton) refreshButton.addEventListener('click', async () => {
      refreshButton.disabled = true;
      refreshButton.textContent = 'Refreshing…';
      recordActivity('Penyegaran status dimulai.');
      await sync();
      renderPanelUi();
      refreshButton.disabled = false;
      refreshButton.textContent = 'Refresh status';
    });
    const presetButton = document.getElementById('kiospanel-open-presets');
    if (presetButton) presetButton.addEventListener('click', () => {
      closePanel();
      const target = document.getElementById('active-preset-select');
      if (target) {
        target.scrollIntoView({behavior:'smooth', block:'center'});
        target.focus({preventScroll:true});
      }
      recordActivity('Preset Manager dibuka dari KiosPanel.');
    });
    const giftsButton = document.getElementById('kiospanel-open-gifts');
    if (giftsButton) giftsButton.addEventListener('click', () => {
      closePanel();
      const nav = document.querySelector('.side-nav [data-page="gifts"]') ||
        document.querySelector('.mobile-nav [data-page="gifts"]');
      if (nav) nav.click();
      recordActivity('Gift Manager dibuka dari KiosPanel.');
    });
    const remoteSaveButton = document.getElementById('kiospanel-remote-save');
    if (remoteSaveButton) remoteSaveButton.addEventListener('click', async () => {
      const url = document.getElementById('kiospanel-remote-url');
      const token = document.getElementById('kiospanel-remote-token');
      remoteSaveButton.disabled = true;
      try {
        configureRemote(url && url.value, token && token.value);
        if (token) token.value = '';
        remoteSaveButton.textContent = 'Saved';
        recordActivity('Tes koneksi hosted KiosPanel dimulai.');
        await sync();
      } catch (error) {
        const status = document.getElementById('kiospanel-remote-status');
        if (status) status.textContent = error.message;
      } finally {
        remoteSaveButton.disabled = false;
        window.setTimeout(() => { remoteSaveButton.textContent = 'Save & Connect'; }, 1800);
        renderPanelUi();
      }
    });
    const remoteClearButton = document.getElementById('kiospanel-remote-clear');
    if (remoteClearButton) remoteClearButton.addEventListener('click', () => {
      const token = document.getElementById('kiospanel-remote-token');
      if (token) token.value = '';
      clearRemote();
    });
    const clearButton = document.getElementById('kiospanel-clear-log');
    if (clearButton) clearButton.addEventListener('click', () => {
      try { localStorage.removeItem(LOG_KEY); } catch (_) {}
      renderPanelUi();
    });
    renderPanelUi();
  }

  function subscribe(callback) {
    if (typeof callback !== 'function') return () => {};
    listeners.add(callback);
    callback(snapshot());
    return () => listeners.delete(callback);
  }

  window.KiosPanel = Object.freeze({
    start,
    stop,
    sync,
    snapshot,
    subscribe,
    getActivityLog,
    openPanel,
    closePanel,
    recordActivity,
    configureRemote,
    clearRemote
  });
  window.addEventListener("kiospanel:update", renderPanelUi);
  initPanelUi();
})();
