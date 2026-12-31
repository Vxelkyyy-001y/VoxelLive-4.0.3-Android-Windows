(() => {
  'use strict';

  const DEVICE_KEY = 'voxellive_kiospanel_device_id';
  const LOG_KEY = 'voxellive_kiospanel_activity';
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
    overlayRuleCount: 0
  };

  function snapshot() {
    return {...state};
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
    recordActivity
  });
})();
  window.addEventListener("kiospanel:update", renderPanelUi);
  initPanelUi();
