/* Echos — community panel.
 *
 * Hidden entry: long-press the "Echos." brand wordmark (2s, mouse / touch / pen).
 * Tabs: 数据统计 (GET/POST /api/community/stats) and 更新日志 (GET/POST/PATCH /api/changelog).
 * Admin controls are only ever unlocked by the server-verified GET /api/community/admin
 * reply (Bearer token in online mode, local server session in local mode). Nothing here
 * compares a client-supplied account id to anything.
 *
 * Public surface: window.EchosCommunity
 *   .open(tab?) .close() .reportVisit() .recordAlbumAdded(albumOrName, albumId?)
 *   .refreshStats() .refreshChangelog() .isAdmin()
 * Requires echos/core.js (window.Echos.recommendApi); styles live in echos/community.css.
 */
(function () {
  'use strict';

  var ECHOS = (window.Echos = window.Echos || {});
  var LONG_PRESS_MS = 2000;
  var MOVE_TOLERANCE = 10;
  var REQUEST_TIMEOUT = 12000;
  var VISITOR_KEY = 'echos.v2.community.visitor';
  var VISIT_SESSION_KEY = 'echos.v2.community.visit-day';
  var BEIJING_OFFSET = 8 * 60 * 60 * 1000;
  var API_ROOT = '/community';
  var CHANGELOG_API = '/changelog';
  var MAX_ALBUM_ID = 160;

  var ICON = {
    close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
    edit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17v3z"/><path d="M14.5 7.5l2 2"/></svg>'
  };

  var state = {
    booted: false,
    open: false,
    tab: 'stats',
    lastFocus: null,
    isAdmin: false,
    adminChecked: false,
    stats: { status: 'idle', data: null },
    log: { status: 'idle', entries: [] },
    editorOpen: false,
    editor: null, // { mode: 'create'|'edit', id: string, busy: boolean }
    editorTrigger: null,
    visitDay: '',
    visitorId: ''
  };

  var els = {};
  var press = null;
  var firedPointerId = null;
  var swallowClickOnRelease = false;
  var suppressBrandClickUntil = 0;
  var suppressBackdropClickUntil = 0;
  var closeTimer = 0;
  var editorTimer = 0;
  var logStatusTimer = 0;
  var heightTimer = 0;
  var heightRaf = 0;
  var heightEndHandler = null;
  var statsSeq = 0;
  var logSeq = 0;
  var adminSeq = 0;
  var visitPromise = null;
  var albumPosts = Object.create(null);

  /* ------------------------------------------------------------------ utils */

  function prefersReducedMotion() {
    try {
      return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) {
      return false;
    }
  }

  function toStr(value) {
    return value == null ? '' : typeof value === 'string' ? value : String(value);
  }

  function beijingDay() {
    return new Date(Date.now() + BEIJING_OFFSET).toISOString().slice(0, 10);
  }

  function randomId() {
    try {
      if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
      if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
        var bytes = new Uint8Array(16);
        window.crypto.getRandomValues(bytes);
        var out = '';
        for (var i = 0; i < bytes.length; i++) out += (bytes[i] + 256).toString(16).slice(1);
        return out;
      }
    } catch (e) {}
    return 'v-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
  }

  function ensureVisitorId() {
    if (state.visitorId) return state.visitorId;
    var id = '';
    try { id = localStorage.getItem(VISITOR_KEY) || ''; } catch (e) {}
    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(id)) {
      id = randomId();
      try { localStorage.setItem(VISITOR_KEY, id); } catch (e) {}
    }
    state.visitorId = id;
    return id;
  }

  function h(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        var value = attrs[key];
        if (value == null || value === false) return;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'html') node.innerHTML = value; // static icon constants only
        else if (key === 'on') {
          Object.keys(value).forEach(function (evt) { node.addEventListener(evt, value[evt]); });
        } else if (value === true) node.setAttribute(key, '');
        else node.setAttribute(key, String(value));
      });
    }
    if (children) {
      children.forEach(function (child) {
        if (child == null) return;
        node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
      });
    }
    return node;
  }

  function setInert(node, on) {
    if (!node) return;
    try { node.inert = !!on; } catch (e) {}
    if (on) node.setAttribute('inert', '');
    else node.removeAttribute('inert');
  }

  function focusSafely(node) {
    if (!node || typeof node.focus !== 'function' || !node.isConnected) return;
    try { node.focus({ preventScroll: true }); } catch (e) { try { node.focus(); } catch (e2) {} }
  }

  /* ---------------------------------------------------------------- network */

  function api(path, opts) {
    if (window.Echos && typeof window.Echos.recommendApi === 'function') {
      return Promise.resolve(window.Echos.recommendApi(path, opts));
    }
    return Promise.reject(new Error('Echos network helper unavailable'));
  }

  function apiErrorMessage(err) {
    var status = err && typeof err.status === 'number' ? err.status : 0;
    if (status === 401) return '登录已失效，请重新登录后再试。';
    if (status === 403) return '当前账号没有管理员权限。';
    if (status === 404) return '服务器暂不支持该操作，请稍后再试。';
    if (status === 413) return '内容过长，请精简后再试。';
    if (status >= 500) return '服务器繁忙，请稍后再试。';
    if (err && err.network) return '网络连接失败，请检查网络后再试。';
    if (err && err.timeout) return '请求超时，请稍后再试。';
    return '保存失败，请稍后再试。';
  }

  /* -------------------------------------------------------------- stats data */

  function parseStats(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    var visits = Number(data.visits);
    var albums = Number(data.albums);
    if (!isFinite(visits) || !isFinite(albums)) return null;
    return { visits: Math.max(0, Math.floor(visits)), albums: Math.max(0, Math.floor(albums)) };
  }

  // Apply counts returned by any stats endpoint (POST responses may include them too).
  function applyStatsPayload(data, opts) {
    var parsed = parseStats(data);
    if (!parsed) return false;
    if (opts && opts.invalidateGet) statsSeq++;
    state.stats = { status: 'ready', data: parsed };
    if (state.open) renderStats();
    return true;
  }

  function loadStats() {
    var seq = ++statsSeq;
    var hadData = !!(state.stats && state.stats.status === 'ready' && state.stats.data);
    if (!hadData) {
      state.stats = { status: 'loading', data: null };
      renderStats();
    } else if (els.stats) {
      els.stats.setAttribute('aria-busy', 'true');
    }
    return api(API_ROOT + '/stats', { timeout: REQUEST_TIMEOUT }).then(function (data) {
      if (seq !== statsSeq) return;
      var parsed = parseStats(data);
      if (!parsed) throw new Error('bad stats reply');
      state.stats = { status: 'ready', data: parsed };
      renderStats();
    }).catch(function () {
      if (seq !== statsSeq) return;
      state.stats = { status: 'error', data: null };
      renderStats();
    });
  }

  /* ------------------------------------------------------------ changelog data */

  function normalizeEntry(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var id = raw.id == null ? '' : String(raw.id);
    if (!id) return null;
    return {
      id: id,
      version: toStr(raw.version),
      title: toStr(raw.title),
      body: toStr(raw.body),
      note: toStr(raw.note),
      updatedAt: toStr(raw.updatedAt),
      createdAt: toStr(raw.createdAt)
    };
  }

  function entryTime(entry) {
    var t = Date.parse(entry.updatedAt || entry.createdAt || '');
    return isFinite(t) ? t : 0;
  }

  function compareEntries(a, b) {
    var tb = entryTime(b);
    var ta = entryTime(a);
    if (tb !== ta) return tb - ta;
    var ca = Date.parse(a.createdAt || '');
    var cb = Date.parse(b.createdAt || '');
    cb = isFinite(cb) ? cb : 0;
    ca = isFinite(ca) ? ca : 0;
    return cb - ca;
  }

  function loadChangelog() {
    var seq = ++logSeq;
    var kept = state.log && Array.isArray(state.log.entries) ? state.log.entries : [];
    state.log = { status: 'loading', entries: kept };
    renderChangelog();
    return api(CHANGELOG_API, { timeout: REQUEST_TIMEOUT }).then(function (data) {
      if (seq !== logSeq) return;
      var raw = data && Array.isArray(data.entries) ? data.entries : null;
      if (!raw) throw new Error('bad changelog reply');
      var entries = [];
      raw.forEach(function (item) {
        var entry = normalizeEntry(item);
        if (entry) entries.push(entry);
      });
      entries.sort(compareEntries);
      state.log = { status: 'ready', entries: entries };
      renderChangelog();
    }).catch(function () {
      if (seq !== logSeq) return;
      state.log = { status: 'error', entries: [] };
      renderChangelog();
    });
  }

  /* ----------------------------------------------------------------- render */

  function renderStats() {
    if (!els.stats) return;
    var host = els.stats;
    while (host.firstChild) host.removeChild(host.firstChild);
    var st = state.stats || { status: 'idle', data: null };
    if (st.status === 'ready' && st.data) {
      host.removeAttribute('aria-busy');
      var line1 = h('p', { class: 'community-stat' }, [
        h('span', { class: 'community-stat-label', text: '共访问次数：' }),
        h('span', { class: 'community-stat-num', 'data-stat': 'visits', text: String(st.data.visits) })
      ]);
      var line2 = h('p', { class: 'community-stat' }, [
        h('span', { class: 'community-stat-label', text: '已有 ' }),
        h('span', { class: 'community-stat-num', 'data-stat': 'albums', text: String(st.data.albums) }),
        h('span', { class: 'community-stat-label', text: ' 张专辑被添加到唱片架中！' })
      ]);
      host.appendChild(line1);
      host.appendChild(line2);
      return;
    }
    if (st.status === 'error') {
      host.removeAttribute('aria-busy');
      var retry = h('button', { type: 'button', class: 'community-retry', text: '重试' });
      retry.addEventListener('click', function () { loadStats(); });
      host.appendChild(h('div', { class: 'community-fallback' }, [
        h('p', { class: 'community-fallback-text', text: '统计暂不可用' }),
        retry
      ]));
      return;
    }
    host.setAttribute('aria-busy', 'true');
    host.appendChild(h('p', { class: 'community-loading' }, [
      h('span', { class: 'community-spinner', 'aria-hidden': 'true' }),
      document.createTextNode('正在读取统计…')
    ]));
  }

  function formatEntryTime(value) {
    var date = new Date(value || '');
    if (isNaN(date.getTime())) return toStr(value);
    function pad(n) { return (n < 10 ? '0' : '') + n; }
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
      ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
  }

  function buildEntry(entry, isAdmin) {
    var head = h('div', { class: 'community-log-head' });
    var heading = h('div', { class: 'community-log-heading' }, [
      h('h3', { class: 'community-log-title', text: entry.title || '未命名更新' })
    ]);
    if (entry.version) heading.insertBefore(h('span', { class: 'community-log-version', text: entry.version }), heading.firstChild);
    head.appendChild(heading);
    if (entry.updatedAt) head.appendChild(h('time', { class: 'community-log-time', datetime: entry.updatedAt, text: formatEntryTime(entry.updatedAt) }));
    if (isAdmin) {
      var edit = h('button', {
        type: 'button', class: 'community-log-edit', 'data-action': 'edit-changelog', 'data-id': entry.id,
        'aria-label': '编辑更新日志：' + (entry.title || '未命名更新'), title: '编辑', html: ICON.edit
      });
      edit.addEventListener('click', function () { openEditor('edit', entry, edit); });
      head.appendChild(edit);
    }
    var row = h('article', { class: 'community-log', 'data-entry-id': entry.id }, [head]);
    if (entry.body) row.appendChild(h('p', { class: 'community-log-body', text: entry.body }));
    if (entry.note) {
      row.appendChild(h('p', { class: 'community-log-note' }, [
        h('span', { class: 'community-log-note-label', text: '备注' }),
        h('span', { class: 'community-log-note-text', text: entry.note })
      ]));
    }
    return row;
  }

  function renderChangelog() {
    if (!els.logList) return;
    var isAdmin = state.isAdmin === true;
    els.addBtn.hidden = !isAdmin;
    var st = state.log || { status: 'idle', entries: [] };
    var entries = Array.isArray(st.entries) ? st.entries : [];
    while (els.logList.firstChild) els.logList.removeChild(els.logList.firstChild);
    els.logCount.textContent = st.status === 'ready' || entries.length ? '共 ' + entries.length + ' 条更新' : '';
    if (st.status === 'ready' && !entries.length) {
      els.logList.removeAttribute('aria-busy');
      els.logList.appendChild(h('p', { class: 'community-log-empty', text: '还没有更新日志。' }));
      return;
    }
    if (entries.length) {
      if (st.status === 'loading') els.logList.setAttribute('aria-busy', 'true');
      else els.logList.removeAttribute('aria-busy');
      entries.forEach(function (entry) { els.logList.appendChild(buildEntry(entry, isAdmin)); });
      return;
    }
    els.logList.removeAttribute('aria-busy');
    if (st.status === 'error') {
      var retry = h('button', { type: 'button', class: 'community-retry', text: '重试' });
      retry.addEventListener('click', function () { loadChangelog(); });
      els.logList.appendChild(h('div', { class: 'community-fallback community-log-error' }, [
        h('p', { class: 'community-fallback-text', text: '更新日志暂时无法读取' }),
        retry
      ]));
      return;
    }
    els.logList.appendChild(h('p', { class: 'community-loading' }, [
      h('span', { class: 'community-spinner', 'aria-hidden': 'true' }),
      document.createTextNode('正在读取更新日志…')
    ]));
  }

  function flashLogStatus(text) {
    if (!els.logStatus) return;
    els.logStatus.textContent = text;
    if (logStatusTimer) window.clearTimeout(logStatusTimer);
    logStatusTimer = window.setTimeout(function () {
      logStatusTimer = 0;
      if (els.logStatus) els.logStatus.textContent = '';
    }, 3600);
  }

  /* ------------------------------------------------------------- admin state */

  // Server-verified admin state ONLY. The endpoint decides using the Bearer token
  // (online) or the local server's own session (same-origin local mode).
  function checkAdmin() {
    var seq = ++adminSeq;
    var wasAdmin = state.isAdmin === true;
    state.isAdmin = false;
    state.adminChecked = false;
    if (wasAdmin && els.logList) renderChangelog();
    return api(API_ROOT + '/admin', { auth: true, timeout: 9000 }).then(function (data) {
      if (seq !== adminSeq) return;
      state.isAdmin = !!(data && data.admin === true);
      state.adminChecked = true;
      renderChangelog();
    }).catch(function () {
      if (seq !== adminSeq) return;
      state.isAdmin = false;
      state.adminChecked = true;
      renderChangelog();
    });
  }

  /* --------------------------------------------------------------- visit/album */

  function reportVisit() {
    try {
      var today = beijingDay();
      if (state.visitDay === today) return Promise.resolve(false);
      if (visitPromise) return visitPromise;
      var stored = '';
      try { stored = sessionStorage.getItem(VISIT_SESSION_KEY) || ''; } catch (e) {}
      if (stored === today) {
        state.visitDay = today;
        return Promise.resolve(false);
      }
      var visitorId = ensureVisitorId();
      visitPromise = api(API_ROOT + '/stats', {
        method: 'POST', timeout: REQUEST_TIMEOUT, body: { event: 'visit', visitorId: visitorId }
      }).then(function (data) {
        state.visitDay = today;
        try { sessionStorage.setItem(VISIT_SESSION_KEY, today); } catch (e) {}
        var applied = applyStatsPayload(data, { invalidateGet: true });
        if (state.open && !applied) loadStats();
        return true;
      }).catch(function () {
        return false;
      }).then(function (result) {
        visitPromise = null;
        return result;
      });
      return visitPromise;
    } catch (err) {
      visitPromise = null;
      return Promise.resolve(false);
    }
  }

  function deriveAlbumInfo(albumOrName, explicitId) {
    var albumId = '';
    var name = '';
    var idValue = '';
    if (albumOrName && typeof albumOrName === 'object') {
      name = toStr(albumOrName.name || albumOrName.title).trim();
      if (albumOrName.neteaseId != null && albumOrName.neteaseId !== '') idValue = albumOrName.neteaseId;
      else if (albumOrName.id != null && albumOrName.id !== '') idValue = albumOrName.id;
    } else {
      name = toStr(albumOrName).trim();
    }
    if (explicitId != null && explicitId !== '') idValue = explicitId;
    if (idValue !== '') albumId = 'id:' + toStr(idValue);
    else if (name) albumId = 'name:' + name;
    albumId = albumId.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
    if (albumId.length > MAX_ALBUM_ID) albumId = albumId.slice(0, MAX_ALBUM_ID);
    return albumId;
  }

  // Called by the library after an album is added to the shelf. Never throws.
  // Accepts an album object ({ id, neteaseId, name, artist, ... }) or a name string,
  // plus an optional explicit albumId as the second argument.
  function recordAlbumAdded(albumOrName, albumIdOpt) {
    var payload = null;
    var key = '';
    try {
      var albumId = deriveAlbumInfo(albumOrName, albumIdOpt);
      key = albumId;
      if (albumPosts[key]) return albumPosts[key];
      payload = { event: 'album-added', visitorId: ensureVisitorId() };
      if (albumId) payload.albumId = albumId;
      var request = api(API_ROOT + '/stats', {
        method: 'POST', timeout: REQUEST_TIMEOUT, body: payload
      }).then(function (data) {
        var applied = applyStatsPayload(data, { invalidateGet: true });
        if (state.open && !applied) loadStats();
        return true;
      }).catch(function () {
        return false;
      }).then(function (result) {
        delete albumPosts[key];
        return result;
      });
      albumPosts[key] = request;
      return request;
    } catch (err) {
      if (key) delete albumPosts[key];
      return Promise.resolve(false);
    }
  }

  /* ------------------------------------------------------------------- shell */

  function buildTabs() {
    var defs = [
      { key: 'stats', label: '数据统计', idx: '01', id: 'communityTabStats', pane: 'communityPaneStats', ref: 'tabStats' },
      { key: 'log', label: '更新日志', idx: '02', id: 'communityTabLog', pane: 'communityPaneLog', ref: 'tabLog' }
    ];
    var tablist = h('div', { class: 'community-tabs', role: 'tablist', 'aria-label': '社区内容' });
    defs.forEach(function (d) {
      var btn = h('button', {
        type: 'button', class: 'community-tab', id: d.id, role: 'tab', 'aria-selected': 'false',
        'aria-controls': d.pane, tabindex: '-1', 'data-community-tab': d.key, 'data-idx': d.idx, text: d.label
      });
      btn.addEventListener('click', function () { setTab(d.key); });
      els[d.ref] = btn;
      tablist.appendChild(btn);
    });
    return tablist;
  }

  function buildStatsPane() {
    els.stats = h('div', { class: 'community-stats', id: 'communityStats', role: 'region', 'aria-label': '社区数据统计' });
    return h('div', { class: 'community-pane community-pane--stats', id: 'communityPaneStats', role: 'tabpanel', 'aria-labelledby': 'communityTabStats', tabindex: '-1' }, [els.stats]);
  }

  function buildLogPane() {
    els.logCount = h('span', { class: 'community-log-meta', id: 'communityLogCount' });
    els.logStatus = h('span', { class: 'community-log-status', id: 'communityLogStatus', role: 'status', 'aria-live': 'polite' });
    els.addBtn = h('button', {
      type: 'button', class: 'community-add', id: 'communityAddBtn', 'aria-label': '新增更新日志', title: '新增更新日志', hidden: true, html: ICON.plus
    });
    els.addBtn.addEventListener('click', function () { openEditor('create', null, els.addBtn); });
    els.logList = h('div', { class: 'community-log-list', id: 'communityLogList', role: 'feed', 'aria-label': '更新日志' });
    var section = h('section', { class: 'community-changelog', 'aria-label': '更新日志' }, [
      h('div', { class: 'community-log-toolbar' }, [els.logCount, els.logStatus, els.addBtn]),
      els.logList
    ]);
    return h('div', { class: 'community-pane community-pane--log', id: 'communityPaneLog', role: 'tabpanel', 'aria-labelledby': 'communityTabLog', tabindex: '-1', hidden: true }, [section]);
  }

  function buildEditorForm() {
    els.fieldVersion = h('input', {
      class: 'community-input', id: 'communityFieldVersion', type: 'text', maxlength: '32', autocomplete: 'off', placeholder: '例如 v1.2.0'
    });
    els.fieldTitle = h('input', {
      class: 'community-input', id: 'communityFieldTitle', type: 'text', maxlength: '160', autocomplete: 'off', placeholder: '一句话概括这次更新'
    });
    els.fieldBody = h('textarea', {
      class: 'community-input community-textarea', id: 'communityFieldBody', rows: '6', maxlength: '8000', placeholder: '这次更新带来了什么？'
    });
    els.fieldNote = h('input', {
      class: 'community-input', id: 'communityFieldNote', type: 'text', maxlength: '500', autocomplete: 'off', placeholder: '给读者的小备注（可选）'
    });
    els.fieldUpdatedAt = h('input', {
      class: 'community-input', id: 'communityFieldUpdatedAt', type: 'datetime-local', step: '1'
    });

    els.formError = h('p', { class: 'community-form-error', id: 'communityFormError', role: 'alert', hidden: true });
    els.saveBtn = h('button', { type: 'submit', class: 'pill-btn pill-btn--solid community-save', id: 'communitySave', text: '保存' });
    els.cancelBtn = h('button', { type: 'button', class: 'pill-btn community-cancel', id: 'communityCancel', text: '取消' });
    els.cancelBtn.addEventListener('click', function () { closeEditor(); });
    /* Edit-only delete control. The confirmation lives inside the editor (not a
       native confirm and not a second dialog layer), so keyboard focus and the
       community focus trap keep working without extra coordination. */
    els.deleteBtn = h('button', { type: 'button', class: 'pill-btn community-delete', id: 'communityDelete', text: '删除日志', hidden: true });
    els.deleteConfirm = h('div', { class: 'community-delete-confirm', id: 'communityDeleteConfirm', hidden: true }, [
      h('span', { class: 'community-delete-text', text: '删除后无法恢复，确认删除这条更新日志？' }),
      h('button', { type: 'button', class: 'pill-btn community-delete-cancel', id: 'communityDeleteCancel', text: '取消' }),
      h('button', { type: 'button', class: 'pill-btn pill-btn--solid community-delete-ok', id: 'communityDeleteOk', text: '确认删除' })
    ]);
    els.deleteBtn.addEventListener('click', function () { showDeleteConfirm(true); });
    els.deleteConfirm.querySelector('#communityDeleteCancel').addEventListener('click', function () { showDeleteConfirm(false); });
    els.deleteConfirm.querySelector('#communityDeleteOk').addEventListener('click', deleteEditorEntry);

    var form = h('form', { class: 'community-editor-form', id: 'communityEditorForm', novalidate: true }, [
      h('div', { class: 'community-row' }, [
        h('label', { class: 'community-field', for: 'communityFieldVersion' }, [
          h('span', { class: 'community-label', text: '版本号' }),
          els.fieldVersion
        ]),
        h('label', { class: 'community-field', for: 'communityFieldUpdatedAt' }, [
          h('span', { class: 'community-label' }, ['更新时间', h('em', { text: '默认当前时间' })]),
          els.fieldUpdatedAt
        ])
      ]),
      h('label', { class: 'community-field', for: 'communityFieldTitle' }, [
        h('span', { class: 'community-label', text: '标题' }),
        els.fieldTitle
      ]),
      h('label', { class: 'community-field', for: 'communityFieldBody' }, [
        h('span', { class: 'community-label' }, ['正文', h('em', { text: '保留换行，可留空' })]),
        els.fieldBody
      ]),
      h('label', { class: 'community-field', for: 'communityFieldNote' }, [
        h('span', { class: 'community-label' }, ['小备注', h('em', { text: '可选' })]),
        els.fieldNote
      ]),
      els.formError,
      h('div', { class: 'community-actions' }, [els.deleteBtn, els.saveBtn, els.cancelBtn]),
      els.deleteConfirm
    ]);
    form.addEventListener('submit', submitEditor);
    return form;
  }

  function buildIfNeeded() {
    if (els.layer) return true;
    if (!document.body) return false;

    /* main panel */
    var closeBtn = h('button', { type: 'button', class: 'community-close', id: 'communityClose', 'aria-label': '关闭社区面板', title: '关闭', html: ICON.close });
    closeBtn.addEventListener('click', close);

    els.paneStats = buildStatsPane();
    els.paneLog = buildLogPane();
    els.viewport = h('div', { class: 'community-viewport', id: 'communityViewport' }, [els.paneStats, els.paneLog]);
    els.panel = h('section', {
      class: 'community-panel', id: 'communityPanel', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'communityTitle', tabindex: '-1'
    }, [
      h('header', { class: 'community-head' }, [
        h('div', { class: 'community-head-copy' }, [
          h('p', { class: 'community-kicker', text: 'ECHOS COMMUNITY' }),
          h('h2', { class: 'community-title', id: 'communityTitle', text: '回声社区' })
        ]),
        closeBtn
      ]),
      buildTabs(),
      els.viewport
    ]);
    els.backdrop = h('div', { class: 'community-backdrop', 'aria-hidden': 'true' });
    els.layer = h('div', { class: 'community-layer', id: 'communityLayer', hidden: true }, [els.backdrop, els.panel]);
    els.backdrop.addEventListener('click', function () {
      if (Date.now() < suppressBackdropClickUntil) return;
      close();
    });
    document.body.appendChild(els.layer);

    /* editor layer */
    var editorClose = h('button', { type: 'button', class: 'community-close', id: 'communityEditorClose', 'aria-label': '关闭编辑器', title: '关闭', html: ICON.close });
    editorClose.addEventListener('click', function () { closeEditor(); });
    var editorForm = buildEditorForm();
    els.editorPanel = h('section', {
      class: 'community-editor', id: 'communityEditor', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'communityEditorTitle', tabindex: '-1'
    }, [
      h('header', { class: 'community-editor-head' }, [
        h('div', { class: 'community-head-copy' }, [
          h('p', { class: 'community-kicker', text: 'ECHOS COMMUNITY · 更新日志' }),
          h('h2', { class: 'community-editor-title', id: 'communityEditorTitle', text: '新增更新日志' })
        ]),
        editorClose
      ]),
      editorForm
    ]);
    els.editorBackdrop = h('div', { class: 'community-editor-backdrop', 'aria-hidden': 'true' });
    els.editorLayer = h('div', { class: 'community-editor-layer', id: 'communityEditorLayer', hidden: true }, [els.editorBackdrop, els.editorPanel]);
    els.editorBackdrop.addEventListener('click', function () {
      if (Date.now() < suppressBackdropClickUntil) return;
      closeEditor();
    });
    document.body.appendChild(els.editorLayer);

    return true;
  }

  /* ---------------------------------------------------------- tab/height anim */

  function clearHeightAnimation() {
    if (heightTimer) { window.clearTimeout(heightTimer); heightTimer = 0; }
    if (heightRaf) { window.cancelAnimationFrame(heightRaf); heightRaf = 0; }
    if (heightEndHandler && els.viewport) {
      els.viewport.removeEventListener('transitionend', heightEndHandler);
      heightEndHandler = null;
    }
  }

  function settleViewportHeight() {
    clearHeightAnimation();
    var v = els.viewport;
    if (!v) return;
    v.classList.add('is-height-lock');
    v.style.height = '';
    void v.offsetHeight;
    v.classList.remove('is-height-lock');
  }

  function updateTabA11y() {
    var stats = state.tab === 'stats';
    if (!els.tabStats || !els.tabLog) return;
    els.tabStats.classList.toggle('is-active', stats);
    els.tabStats.setAttribute('aria-selected', stats ? 'true' : 'false');
    els.tabStats.tabIndex = stats ? 0 : -1;
    els.tabLog.classList.toggle('is-active', !stats);
    els.tabLog.setAttribute('aria-selected', !stats ? 'true' : 'false');
    els.tabLog.tabIndex = !stats ? 0 : -1;
    els.paneStats.hidden = !stats;
    els.paneLog.hidden = stats;
  }

  function applyTabState(tab) {
    clearHeightAnimation();
    state.tab = tab === 'log' ? 'log' : 'stats';
    updateTabA11y();
    if (els.viewport) {
      els.viewport.classList.add('is-height-lock');
      els.viewport.style.height = '';
      void els.viewport.offsetHeight;
      els.viewport.classList.remove('is-height-lock');
    }
    var activePane = state.tab === 'stats' ? els.paneStats : els.paneLog;
    if (activePane) activePane.classList.remove('is-entering');
  }

  function focusActiveTab() {
    if (!state.open || state.editorOpen) return;
    focusSafely(state.tab === 'log' ? els.tabLog : els.tabStats);
  }

  // Switch tabs with a smooth height transition (old height -> new pane's height),
  // then release the viewport back to auto height once settled.
  function setTab(nextTab, opts) {
    opts = opts || {};
    nextTab = nextTab === 'log' ? 'log' : 'stats';
    if (!buildIfNeeded()) return;
    if (state.tab === nextTab) {
      if (opts.focus) focusActiveTab();
      return;
    }
    var v = els.viewport;
    var reduce = prefersReducedMotion();
    var prevPane = state.tab === 'stats' ? els.paneStats : els.paneLog;
    var nextPane = nextTab === 'stats' ? els.paneStats : els.paneLog;
    clearHeightAnimation();
    var oldHeight = v.getBoundingClientRect().height;
    v.classList.add('is-height-lock');
    v.style.height = oldHeight + 'px';
    void v.offsetHeight;
    v.classList.remove('is-height-lock');
    state.tab = nextTab;
    prevPane.hidden = true;
    nextPane.hidden = false;
    nextPane.classList.remove('is-entering');
    void nextPane.offsetWidth;
    if (!reduce) nextPane.classList.add('is-entering');
    updateTabA11y();
    if (nextTab === 'log' && state.log.status !== 'loading' && !state.log.entries.length) loadChangelog();
    var newHeight = nextPane.getBoundingClientRect().height;
    var animate = state.open && !reduce && Math.abs(newHeight - oldHeight) >= 1.5;
    if (!animate) {
      settleViewportHeight();
      if (opts.focus) focusActiveTab();
      return;
    }
    heightEndHandler = function (e) {
      if (e.target !== v || e.propertyName !== 'height') return;
      settleViewportHeight();
    };
    v.addEventListener('transitionend', heightEndHandler);
    heightTimer = window.setTimeout(function () {
      heightTimer = 0;
      if (v.style.height && v.style.height !== 'auto') settleViewportHeight();
    }, 780);
    heightRaf = window.requestAnimationFrame(function () {
      heightRaf = 0;
      v.style.height = newHeight + 'px';
    });
    if (opts.focus) focusActiveTab();
  }

  /* ------------------------------------------------------------- open/close */

  function open(tab) {
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', function () { open(tab); }, { once: true });
      return;
    }
    if (!buildIfNeeded()) return;
    if (state.open) {
      if (!state.editorOpen) setTab(tab === 'log' ? 'log' : 'stats', { focus: true });
      return;
    }
    if (state.editorOpen) forceHideEditor();
    if (closeTimer) { window.clearTimeout(closeTimer); closeTimer = 0; }
    var active = document.activeElement;
    state.lastFocus = active && active !== document.body && active !== document.documentElement ? active : null;
    state.open = true;
    applyTabState(tab === 'log' ? 'log' : 'stats');
    var layer = els.layer;
    layer.hidden = false;
    layer.classList.remove('is-open');
    void layer.offsetWidth;
    layer.classList.add('is-open');
    document.documentElement.classList.add('community-modal-open');
    setInert(els.panel, false);
    // Data (stats GET, visit report, admin check, changelog GET).
    loadStats();
    reportVisit();
    checkAdmin();
    loadChangelog();
    focusActiveTab();
  }

  function finishClosingPanel() {
    if (state.open) return;
    if (els.layer) els.layer.hidden = true;
    settleViewportHeight();
    if (els.panel) setInert(els.panel, false);
    document.documentElement.classList.remove('community-modal-open');
    var back = state.lastFocus;
    state.lastFocus = null;
    if (back && back.isConnected) focusSafely(back);
  }

  function close() {
    if (!state.open) return;
    if (state.editorOpen) closeEditor({ restoreFocus: false, force: true });
    state.open = false;
    clearHeightAnimation();
    if (els.layer) els.layer.classList.remove('is-open');
    document.documentElement.classList.remove('community-modal-open');
    if (closeTimer) { window.clearTimeout(closeTimer); closeTimer = 0; }
    if (prefersReducedMotion()) finishClosingPanel();
    else closeTimer = window.setTimeout(function () { closeTimer = 0; finishClosingPanel(); }, 360);
  }

  /* ------------------------------------------------------------------ editor */

  function toLocalInputValue(date) {
    function pad(n) { return (n < 10 ? '0' : '') + n; }
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
      'T' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
  }

  function setFormError(message) {
    if (!els.formError) return;
    els.formError.textContent = message || '';
    els.formError.hidden = !message;
  }

  function setEditorBusy(busy) {
    if (state.editor) state.editor.busy = !!busy;
    var form = els.editorPanel ? els.editorPanel.querySelector('form') : null;
    if (form) {
      var controls = form.querySelectorAll('input, textarea, button');
      for (var i = 0; i < controls.length; i++) controls[i].disabled = !!busy;
    }
    if (els.saveBtn) els.saveBtn.textContent = busy ? '保存中…' : '保存';
  }

  function showDeleteConfirm(show) {
    if (!els.deleteBtn || !els.deleteConfirm) return;
    var editing = !!(state.editor && state.editor.mode === 'edit' && !state.editor.busy);
    var on = !!show && editing;
    els.deleteBtn.hidden = !editing || on;
    els.saveBtn.hidden = on;
    els.cancelBtn.hidden = on;
    els.deleteConfirm.hidden = !on;
    if (on) {
      var cancel = els.deleteConfirm.querySelector('#communityDeleteCancel');
      if (cancel) focusSafely(cancel);
    } else if (show === false && editing && els.deleteBtn) {
      focusSafely(els.deleteBtn);
    }
  }

  function deleteEditorEntry() {
    if (!state.editor || state.editor.busy || state.editor.mode !== 'edit' || state.isAdmin !== true) return;
    var id = state.editor.id;
    if (!id) return;
    setFormError('');
    setEditorBusy(true);
    api(CHANGELOG_API + '/' + encodeURIComponent(id), {
      method: 'DELETE', auth: true, timeout: REQUEST_TIMEOUT
    }).then(function () {
      var entries = [];
      for (var i = 0; i < state.log.entries.length; i++) {
        if (state.log.entries[i].id !== id) entries.push(state.log.entries[i]);
      }
      state.log = { status: 'ready', entries: entries };
      renderChangelog();
      if (els.deleteConfirm) els.deleteConfirm.hidden = true;
      setEditorBusy(false);
      closeEditor({ restoreFocus: false });
      flashLogStatus('已删除');
      window.setTimeout(function () {
        if (!state.open || state.editorOpen) return;
        var target = state.isAdmin === true && els.addBtn && !els.addBtn.hidden ? els.addBtn : (state.tab === 'log' ? els.tabLog : els.tabStats);
        focusSafely(target);
      }, 0);
      loadChangelog();
    }).catch(function (err) {
      if (!state.editor || !state.editorOpen) return;
      clearEditorTimer();
      if (els.editorLayer) els.editorLayer.hidden = false;
      setEditorBusy(false);
      showDeleteConfirm(false);
      setFormError(apiErrorMessage(err));
      if (err && (err.status === 401 || err.status === 403)) {
        state.isAdmin = false;
        state.adminChecked = true;
        renderChangelog();
      }
    });
  }

  function openEditor(mode, entry, trigger) {
    if (!state.open || state.isAdmin !== true) return;
    if (!buildIfNeeded()) return;
    if (state.editorOpen) return;
    clearEditorTimer();
    state.editorOpen = true;
    state.editor = { mode: mode === 'edit' ? 'edit' : 'create', id: entry ? entry.id : '', busy: false };
    state.editorTrigger = trigger || null;
    var editing = state.editor.mode === 'edit';
    els.editorTitleEl = els.editorTitleEl || document.getElementById('communityEditorTitle');
    if (els.editorTitleEl) els.editorTitleEl.textContent = editing ? '编辑更新日志' : '新增更新日志';
    els.fieldVersion.value = editing ? entry.version || '' : '';
    els.fieldTitle.value = editing ? entry.title || '' : '';
    els.fieldBody.value = editing ? entry.body || '' : '';
    els.fieldNote.value = editing ? entry.note || '' : '';
    els.fieldUpdatedAt.value = editing && entry.updatedAt ? toLocalInputValue(new Date(entry.updatedAt)) : toLocalInputValue(new Date());
    setFormError('');
    if (els.saveBtn) els.saveBtn.hidden = false;
    if (els.cancelBtn) els.cancelBtn.hidden = false;
    if (els.deleteConfirm) els.deleteConfirm.hidden = true;
    if (els.deleteBtn) els.deleteBtn.hidden = !editing;
    setEditorBusy(false);
    setInert(els.panel, true);
    setInert(els.editorPanel, false);
    var el = els.editorLayer;
    el.hidden = false;
    el.classList.remove('is-open');
    void el.offsetWidth;
    el.classList.add('is-open');
    window.setTimeout(function () {
      if (state.editorOpen && !state.editor.busy) focusSafely(els.fieldTitle);
    }, 40);
  }

  function clearEditorTimer() {
    if (editorTimer) { window.clearTimeout(editorTimer); editorTimer = 0; }
  }

  function finishClosingEditor() {
    if (state.editorOpen) return;
    clearEditorTimer();
    if (els.editorLayer) {
      els.editorLayer.hidden = true;
      els.editorLayer.classList.remove('is-open');
    }
    if (els.panel) setInert(els.panel, false);
  }

  function closeEditor(opts) {
    opts = opts || {};
    if (!state.editorOpen) return;
    if (state.editor && state.editor.busy && !opts.force) return;
    var trigger = state.editorTrigger;
    state.editorOpen = false;
    state.editor = null;
    state.editorTrigger = null;
    if (els.panel) setInert(els.panel, false);
    if (els.editorLayer) els.editorLayer.classList.remove('is-open');
    clearEditorTimer();
    if (prefersReducedMotion()) finishClosingEditor();
    else editorTimer = window.setTimeout(function () { editorTimer = 0; finishClosingEditor(); }, 320);
    if (opts.restoreFocus !== false && state.open) {
      window.setTimeout(function () {
        if (state.editorOpen || !state.open) return;
        var target = trigger && trigger.isConnected ? trigger : null;
        if (!target && state.isAdmin === true && els.addBtn && !els.addBtn.hidden) target = els.addBtn;
        if (!target) target = state.tab === 'log' ? els.tabLog : els.tabStats;
        focusSafely(target);
      }, 0);
    }
  }

  function forceHideEditor() {
    clearEditorTimer();
    state.editorOpen = false;
    state.editor = null;
    state.editorTrigger = null;
    if (els.editorLayer) {
      els.editorLayer.hidden = true;
      els.editorLayer.classList.remove('is-open');
    }
    if (els.panel) setInert(els.panel, false);
  }

  function submitEditor(e) {
    if (e && e.preventDefault) e.preventDefault();
    if (!state.editor || state.editor.busy || state.isAdmin !== true) return;
    var mode = state.editor.mode;
    var id = state.editor.id;
    var version = els.fieldVersion.value.replace(/\s+/g, ' ').trim();
    var title = els.fieldTitle.value.replace(/\s+/g, ' ').trim();
    var bodyText = els.fieldBody.value.replace(/\r\n?/g, '\n').replace(/\s+$/, '');
    var note = els.fieldNote.value.replace(/\s+/g, ' ').trim();
    var rawTime = els.fieldUpdatedAt.value || '';
    var updatedAt = '';
    if (rawTime) {
      var parsed = new Date(rawTime);
      if (isNaN(parsed.getTime())) {
        setFormError('更新时间格式不正确，请重新选择。');
        focusSafely(els.fieldUpdatedAt);
        return;
      }
      updatedAt = parsed.toISOString();
    }
    if (!title) {
      setFormError('请填写标题。');
      focusSafely(els.fieldTitle);
      return;
    }
    if (title.length > 160) title = title.slice(0, 160);
    if (version.length > 32) version = version.slice(0, 32);
    if (note.length > 500) note = note.slice(0, 500);
    if (bodyText.length > 8000) {
      setFormError('正文不能超过 8000 个字符。');
      focusSafely(els.fieldBody);
      return;
    }
    var payload = { version: version, title: title, body: bodyText, note: note };
    if (updatedAt) payload.updatedAt = updatedAt;
    setFormError('');
    setEditorBusy(true);
    var request;
    if (mode === 'edit') {
      request = api(CHANGELOG_API + '/' + encodeURIComponent(id), {
        method: 'PATCH', auth: true, timeout: REQUEST_TIMEOUT, body: payload
      });
    } else {
      request = api(CHANGELOG_API, {
        method: 'POST', auth: true, timeout: REQUEST_TIMEOUT, body: payload
      });
    }
    request.then(function (data) {
      var saved = normalizeEntry(data && data.entry ? data.entry : data);
      if (saved) {
        var entries = state.log.entries.slice();
        var replaced = false;
        for (var i = 0; i < entries.length; i++) {
          if (entries[i].id === saved.id) { entries[i] = saved; replaced = true; break; }
        }
        if (!replaced) entries.push(saved);
        entries.sort(compareEntries);
        state.log = { status: 'ready', entries: entries };
        renderChangelog();
      }
      setEditorBusy(false);
      closeEditor({ restoreFocus: false });
      flashLogStatus('已保存');
      window.setTimeout(function () {
        if (!state.open || state.editorOpen) return;
        var target = state.isAdmin === true && els.addBtn && !els.addBtn.hidden ? els.addBtn : (state.tab === 'log' ? els.tabLog : els.tabStats);
        focusSafely(target);
      }, 0);
      loadChangelog();
    }).catch(function (err) {
      if (!state.editor || !state.editorOpen) return;
      clearEditorTimer();
      if (els.editorLayer) els.editorLayer.hidden = false;
      setEditorBusy(false);
      setFormError(apiErrorMessage(err));
      if (err && (err.status === 401 || err.status === 403)) {
        // The server refused the write: re-lock admin controls until the next check.
        state.isAdmin = false;
        state.adminChecked = true;
        renderChangelog();
      }
    });
  }

  /* ---------------------------------------------------------------- keyboard */

  function focusableIn(container) {
    if (!container) return [];
    var selector = 'button:not([hidden]):not(:disabled), input:not([type="hidden"]):not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])';
    var nodes = container.querySelectorAll(selector);
    var out = [];
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (el.tabIndex < 0) continue; // skip roving-tabindex tabs / programmatic-only targets
      if (el.offsetParent === null && el.getClientRects().length === 0) continue;
      if (!el.isConnected) continue;
      out.push(el);
    }
    return out;
  }

  function trapFocus(e, container) {
    var nodes = focusableIn(container);
    if (!nodes.length) {
      e.preventDefault();
      focusSafely(container);
      return;
    }
    var first = nodes[0];
    var last = nodes[nodes.length - 1];
    var active = document.activeElement;
    if (e.shiftKey) {
      if (active === first || !container.contains(active)) {
        e.preventDefault();
        focusSafely(last);
      }
    } else if (active === last || !container.contains(active)) {
      e.preventDefault();
      focusSafely(first);
    }
  }

  function onDocKeyDown(e) {
    var key = e.key;
    if (key === 'Escape' && press) {
      e.preventDefault();
      e.stopPropagation();
      cancelPress();
      return;
    }
    if (!state.open && !state.editorOpen) return;
    if (state.editorOpen) {
      if (key === 'Escape') {
        if (state.editor && state.editor.busy) { e.preventDefault(); e.stopPropagation(); return; }
        e.preventDefault();
        e.stopPropagation();
        closeEditor();
        return;
      }
      if (key === 'Tab') {
        e.stopPropagation();
        trapFocus(e, els.editorPanel);
        return;
      }
      e.stopPropagation();
      return;
    }
    if (key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (key === 'Tab') {
      e.stopPropagation();
      trapFocus(e, els.panel);
      return;
    }
    var tabBtn = e.target && e.target.closest ? e.target.closest('[data-community-tab]') : null;
    if (tabBtn && els.panel && els.panel.contains(tabBtn)) {
      if (key === 'ArrowRight' || key === 'ArrowLeft' || key === 'Home' || key === 'End') {
        e.preventDefault();
        e.stopPropagation();
        if (key === 'Home') setTab('stats', { focus: true });
        else if (key === 'End') setTab('log', { focus: true });
        else setTab(state.tab === 'stats' ? 'log' : 'stats', { focus: true });
        return;
      }
      if (key === ' ' || key === 'Enter') {
        // Native button activation; just keep the app's shortcuts out of the way.
        e.stopPropagation();
        return;
      }
    }
    e.stopPropagation();
  }

  /* ------------------------------------------------------------ long-press */

  function cancelPress() {
    if (!press) return;
    var p = press;
    press = null;
    window.clearTimeout(p.timer);
    if (p.brand) {
      p.brand.classList.remove('is-community-holding');
      p.brand.removeEventListener('pointerleave', cancelPress);
    }
  }

  function fireLongPress() {
    if (!press) return;
    var p = press;
    press = null;
    p.timer = 0;
    if (p.brand) {
      p.brand.classList.remove('is-community-holding');
      p.brand.removeEventListener('pointerleave', cancelPress);
    }
    firedPointerId = p.pointerId;
    swallowClickOnRelease = true;
    suppressBrandClickUntil = Date.now() + 1800;
    open('stats');
  }

  function onDocPointerDown(e) {
    if (state.open || state.editorOpen) return;
    var brand = e.target && e.target.closest ? e.target.closest('#brandHome') : null;
    if (!brand) {
      cancelPress();
      return;
    }
    if (e.button != null && e.button !== 0) return;
    if (e.pointerType === 'touch' && e.isPrimary === false) return;
    if (document.body && document.body.classList.contains('is-login-open')) return;
    cancelPress();
    press = {
      brand: brand,
      pointerId: e.pointerId,
      x: typeof e.clientX === 'number' ? e.clientX : 0,
      y: typeof e.clientY === 'number' ? e.clientY : 0,
      timer: window.setTimeout(fireLongPress, LONG_PRESS_MS)
    };
    brand.classList.add('is-community-holding');
    brand.addEventListener('pointerleave', cancelPress);
  }

  function onWindowPointerMove(e) {
    if (!press) return;
    if (e.pointerId !== press.pointerId) return;
    var dx = (typeof e.clientX === 'number' ? e.clientX : 0) - press.x;
    var dy = (typeof e.clientY === 'number' ? e.clientY : 0) - press.y;
    if (dx * dx + dy * dy > MOVE_TOLERANCE * MOVE_TOLERANCE) cancelPress();
  }

  function onWindowPointerUp(e) {
    if (swallowClickOnRelease && e.pointerId === firedPointerId) {
      swallowClickOnRelease = false;
      firedPointerId = null;
      suppressBackdropClickUntil = Date.now() + 700;
    }
    if (press && e.pointerId === press.pointerId) cancelPress();
  }

  function onWindowPointerCancel(e) {
    if (swallowClickOnRelease && e.pointerId === firedPointerId) {
      swallowClickOnRelease = false;
      firedPointerId = null;
    }
    if (press && e.pointerId === press.pointerId) cancelPress();
  }

  function onDocClick(e) {
    if (Date.now() >= suppressBrandClickUntil) return;
    var brand = e.target && e.target.closest ? e.target.closest('#brandHome') : null;
    if (!brand) return;
    suppressBrandClickUntil = 0;
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
  }

  function onVisibilityChange() {
    if (document.hidden) cancelPress();
  }

  function bindGlobal() {
    document.addEventListener('keydown', onDocKeyDown, true);
    document.addEventListener('pointerdown', onDocPointerDown, true);
    window.addEventListener('pointermove', onWindowPointerMove, true);
    window.addEventListener('pointerup', onWindowPointerUp, true);
    window.addEventListener('pointercancel', onWindowPointerCancel, true);
    document.addEventListener('click', onDocClick, true);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('blur', cancelPress);
    window.addEventListener('scroll', cancelPress, true);
    window.addEventListener('resize', function () {
      cancelPress();
      if (state.open && !state.editorOpen) {
        var activePane = state.tab === 'stats' ? els.paneStats : els.paneLog;
        if (activePane && !prefersReducedMotion()) {
          // Keep the viewport from sticking at an old fixed height across relayouts.
          clearHeightAnimation();
          settleViewportHeight();
        }
      }
    });
  }

  function boot() {
    if (state.booted) return;
    state.booted = true;
    if (!buildIfNeeded()) return;
    bindGlobal();
    ensureVisitorId();
    reportVisit();
  }

  /* ------------------------------------------------------------- public API */

  window.EchosCommunity = {
    version: '1.1.2',
    open: function (tab) { open(tab); },
    close: function () { close(); },
    isOpen: function () { return state.open === true; },
    isAdmin: function () { return state.isAdmin === true; },
    refreshStats: function () { return loadStats(); },
    refreshChangelog: function () { return loadChangelog(); },
    reportVisit: reportVisit,
    recordAlbumAdded: recordAlbumAdded
  };

  if (ECHOS && typeof ECHOS === 'object') {
    ECHOS.community = window.EchosCommunity;
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
