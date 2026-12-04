/*!
 * 情书 Love Letter —— 前端交互
 * 依赖 engine.js（window.LLEngine）
 * 两种模式：
 *   local  —— 本机轮流（引擎跑在浏览器里）
 *   online —— 联网（引擎跑在服务端，SSE 推送私有视图）
 */
(function () {
  'use strict';

  var LL = window.LLEngine;
  if (!LL) { document.body.innerHTML = '<p style="padding:40px;color:#fff">引擎加载失败：请确认 engine.js 与 index.html 同目录。</p>'; return; }

  // 方便线上排障：页面报错会留在这里，控制台输入 __llErrors 就能看到
  window.__llErrors = window.__llErrors || [];
  window.addEventListener('error', function (e) {
    try { window.__llErrors.push(String((e && e.message) || e)); } catch (err) { /* ignore */ }
  });
  window.addEventListener('unhandledrejection', function (e) {
    try { window.__llErrors.push('promise: ' + String((e && e.reason && e.reason.message) || (e && e.reason))); } catch (err) { /* ignore */ }
  });

  /* ---------------- 小工具 ---------------- */

  function $(sel) { return document.querySelector(sel); }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null && text !== '') e.textContent = text;
    return e;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  var toastTimer = null;
  function toast(msg, ms) {
    var t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, ms || 2200);
  }

  function showScreen(name) {
    ['home', 'lobby', 'game'].forEach(function (n) {
      var node = document.getElementById('screen-' + n);
      if (node) node.hidden = (n !== name);
    });
    // 手机端：只在牌桌页锁定页面滚动
    if (document.body) document.body.classList.toggle('game-open', name === 'game');
  }

  function viewerId(v) { return (v.you && v.you.id) || v.yourId; }

  /* ---------------- 全局状态 ---------------- */

  var S = {
    mode: null,        // 'local' | 'online'
    online: null,      // {code, playerId, token, name}
    es: null,          // EventSource
    lobby: null,       // 大厅视图
    view: null,        // 牌桌视图（统一结构）
    local: null,       // { names, game, passFor, lastRound, awaitPass, actorId }
    sel: null,         // { cardIndex, targetId, guess }
    busy: false,
    overlayHidden: false,
    prevVersion: null, // 联网模式：上一次的引擎版本号，用于识别「刚发生的行动」
    netTimer: null,    // 大厅联机自检轮询
    lanUrls: [],       // 服务器报告的当前局域网地址（换网络会变）
    tunnelUrl: null,   // 远程联机地址（由 远程联机.bat 建立的公网隧道）
    pollTimer: null,   // SSE 不通时的轮询兜底
    viewSig: ''
  };

  var SESSION_KEY = 'll-session';

  function readSession() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); }
    catch (e) { return null; }
  }
  function saveSession(s) { try { localStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch (e) {} }
  function clearSession() { try { localStorage.removeItem(SESSION_KEY); } catch (e) {} }

  /* ---------------- 卡牌元素 ---------------- */

  function cardEl(card, size) {
    var info = LL.CARD_INFO[card.value];
    var c = el('div', 'card v' + card.value + (size ? ' ' + size : ''));
    c.title = info.name + '（' + card.value + '）：' + info.desc;
    if (size === 'mini') {
      c.appendChild(el('span', 'mini-val', String(card.value)));
      c.appendChild(el('span', 'mini-icon', info.icon));
    } else {
      var top = el('div', 'card-top');
      top.appendChild(el('span', 'card-num', String(card.value)));
      top.appendChild(el('span', 'card-icon', info.icon));
      c.appendChild(top);
      c.appendChild(el('div', 'card-name', info.name));
      c.appendChild(el('div', 'card-desc', info.desc));
    }
    return c;
  }

  function backCard() {
    var c = el('div', 'card back');
    c.appendChild(el('span', 'back-mark', '💌'));
    return c;
  }

  /* ---------------- 首页 ---------------- */

  function parseNames(str) {
    var raw = String(str || '').replace(/[，、;；\/]+/g, ',').replace(/\s+/g, ' ').trim();
    var arr = raw.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    if (arr.length === 1) {
      var bySpace = raw.split(' ').filter(Boolean);
      if (bySpace.length > 1) arr = bySpace;
    }
    return arr.slice(0, 4);
  }

  function startLocal(names) {
    stopNetStatus();
    names = names.map(function (n) { return String(n).slice(0, 10); });
    if (names.length < 2) return toast('至少需要 2 名玩家');
    clearEs();
    S.mode = 'local';
    S.online = null;
    S.lobby = null;
    S.sel = null;
    S.overlayHidden = false;
    S.local = {
      names: names,
      game: LL.createGame(names.map(function (n, i) { return { id: 'L' + i, name: n }; })),
      passFor: null,
      awaitPass: false,
      actorId: null,
      lastRound: 0
    };
    syncLocalView();
    showScreen('game');
  }

  /* ---------------- 本机模式 ---------------- */

  function syncLocalView() {
    var L = S.local;
    var g = L.game;
    if (L.lastRound !== g.round) {
      L.lastRound = g.round;
      L.passFor = null;
      L.awaitPass = false;
      L.actorId = null;
    }
    if (g.phase !== 'playing') { L.awaitPass = false; }

    var viewer = null;
    if (L.awaitPass && L.actorId) {
      viewer = g.players.find(function (p) { return p.id === L.actorId; }) || null;
    }
    if (!viewer) viewer = g.players[g.currentSeat] || g.players[0];

    var view = LL.getView(g, viewer.id);
    view.mode = 'local';
    view.code = null;
    view.you = { id: viewer.id, name: viewer.name, isHost: false };
    if (g.phase === 'playing') S.overlayHidden = false;
    if (!view.canAct) S.sel = null;
    S.view = view;
    renderGame();
  }

  function localPassPending(v) {
    return S.mode === 'local' && v && v.phase === 'playing' && S.local &&
      !S.local.awaitPass && v.you && v.you.id === v.currentPlayerId &&
      S.local.passFor !== v.currentPlayerId;
  }

  function localAwaitingPass(v) {
    return S.mode === 'local' && v && v.phase === 'playing' && S.local && !!S.local.awaitPass;
  }

  function localPlay(action) {
    var g = S.local.game;
    var seat = g.players[g.currentSeat];
    var res = LL.play(g, seat.id, action);
    if (!res.ok) { toast(res.error || '出牌失败'); return; }
    S.sel = null;
    if (g.phase === 'playing') {
      S.local.awaitPass = true;
      S.local.actorId = seat.id;
    } else {
      S.local.awaitPass = false;
      S.local.actorId = null;
    }
    syncLocalView();
  }

  function localNextRound() {
    var res = LL.nextRound(S.local.game);
    if (!res.ok) { toast(res.error || '无法开始下一局'); return; }
    S.sel = null;
    S.local.awaitPass = false;
    S.local.actorId = null;
    S.local.passFor = null;
    syncLocalView();
  }

  function localRestart() {
    var names = S.local.names;
    S.local.game = LL.createGame(names.map(function (n, i) { return { id: 'L' + i, name: n }; }));
    S.local.passFor = null;
    S.local.awaitPass = false;
    S.local.actorId = null;
    S.local.lastRound = 0;
    S.sel = null;
    S.overlayHidden = false;
    S.view = null;
    syncLocalView();
  }

  /* ---------------- 联网模式 ---------------- */

  var CONN = {
    state: 'idle',   // idle | connecting | live | polling | reconnecting | offline
    lastRecv: 0,
    sseFails: 0,
    pingFails: 0,
    everLive: false
  };

  function clearEs() {
    if (S.es) { try { S.es.close(); } catch (e) {} S.es = null; }
  }
  function clearWatchdog() { if (S.watchdog) { clearTimeout(S.watchdog); S.watchdog = null; } }
  function clearPing() { if (S.pingTimer) { clearInterval(S.pingTimer); S.pingTimer = null; } }
  function clearRecover() { if (S.recoverTimer) { clearInterval(S.recoverTimer); S.recoverTimer = null; } }

  /** 当前房间的鉴权参数 */
  function onlineQs() {
    if (!S.online) return '';
    return 'code=' + encodeURIComponent(S.online.code) +
      '&id=' + encodeURIComponent(S.online.playerId) +
      '&token=' + encodeURIComponent(S.online.token);
  }

  function setConnState(state) {
    CONN.state = state;
    var badge = $('#net-badge');
    if (!badge) return;
    badge.hidden = !S.online;
    badge.textContent = ({
      connecting: '⏳ 连接中…',
      live: '🟢 实时同步',
      polling: '🟡 轮询同步',
      reconnecting: '🟠 重连中…',
      offline: '🔴 网络已断开'
    })[state] || '';
    badge.className = 'net-badge ' + state;
  }

  function showWake(text) {
    var ov = $('#wake-overlay');
    if (!ov) return;
    ov.hidden = false;
    var t = $('#wake-text');
    if (t && text) t.textContent = text;
  }
  function hideWake() {
    var ov = $('#wake-overlay');
    if (ov) ov.hidden = true;
  }

  /** 带超时 & 唤醒提示的请求（云端免费实例休眠后第一次请求要 ~1 分钟） */
  function fetchJson(url, opts, timeoutMs, wakeAfterMs) {
    var o = opts || {};
    var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    if (ctrl && !o.signal) o.signal = ctrl.signal;
    var timer = null, wakeTimer = null, timedOut = false;
    if (ctrl) {
      timer = setTimeout(function () { timedOut = true; try { ctrl.abort(); } catch (e) {} }, timeoutMs || 30000);
    }
    if (wakeAfterMs) {
      wakeTimer = setTimeout(function () {
        if (!timedOut) showWake('服务器正在唤醒（免费实例首次进入约 1 分钟）…');
      }, wakeAfterMs);
    }
    return fetch(url, o).then(function (r) { return r.json(); }).then(function (j) {
      hideWake();
      return j;
    }).catch(function (err) {
      if (timedOut) { var e2 = new Error('timeout'); e2.timeout = true; throw e2; }
      throw err;
    }).finally(function () {
      if (timer) clearTimeout(timer);
      if (wakeTimer) clearTimeout(wakeTimer);
    });
  }

  function postJson(path, body, opts) {
    var o = opts || {};
    return fetchJson(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    }, o.timeoutMs || 20000, o.wakeAfterMs || 0);
  }

  /** 客户端心跳：让服务端知道“我还在”，顺便探测服务器是否休眠 */
  function pingTick() {
    if (!S.online) return;
    fetch('/api/ping?' + onlineQs()).then(function (r) {
      if (r.status === 404) { handleKicked('房间已失效（服务器重启过？）'); return null; }
      return r.json();
    }).then(function (j) {
      if (!j || !j.ok) return;
      CONN.pingFails = 0;
      CONN.lastRecv = Date.now();
      hideWake();
      if (CONN.state === 'offline' || CONN.state === 'reconnecting' || CONN.state === 'connecting') {
        setConnState(S.pollTimer ? 'polling' : 'live');
        toast('已恢复连接', 1800);
      }
    }).catch(function () {
      CONN.pingFails++;
      if (CONN.pingFails === 2) setConnState('reconnecting');
      if (CONN.pingFails >= 3) showWake('网络不稳定，正在重试…（如果服务器休眠了，首次唤醒约 1 分钟）');
      if (CONN.pingFails >= 8) setConnState('offline');
    });
  }
  function startPing() {
    clearPing();
    pingTick();
    S.pingTimer = setInterval(pingTick, 5000);
  }

  /** 长连接的“看门狗”：10 秒内没有收到任何推送就认为连接假死 */
  function armWatchdog() {
    clearWatchdog();
    S.watchdog = setTimeout(function () {
      if (!S.online || S.pollTimer) return;
      if (Date.now() - CONN.lastRecv < 9000) { armWatchdog(); return; }
      CONN.sseFails++;
      if (CONN.sseFails >= 2) { startPolling(); return; }
      setConnState('reconnecting');
      connectSSE();
    }, 10000);
  }

  function connectSSE() {
    clearEs();
    if (!S.online) return;
    var es = new EventSource('/api/stream?' + onlineQs());
    S.es = es;
    es.onmessage = function (ev) {
      var msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      CONN.lastRecv = Date.now();
      CONN.sseFails = 0;
      hideWake();
      if (S.pollTimer) stopPolling();
      if (CONN.state !== 'live') {
        setConnState('live');
        if (CONN.everLive) toast('已恢复实时同步', 1800);
      }
      CONN.everLive = true;
      if (msg.t === 'kicked') return handleKicked('你已被房主移出房间');
      if (msg.t === 'closed') return handleKicked('房间已解散');
      if (msg.t === 'state' && msg.s) applyOnlineState(msg.s);
      armWatchdog();
    };
    es.onerror = function () {
      if (!S.online || S.es !== es) return;
      if (S.pollTimer) { closeEs(); return; } // 轮询模式下只是探活，失败就忽略
      CONN.sseFails++;
      if (CONN.state !== 'reconnecting') setConnState('reconnecting');
      if (CONN.sseFails >= 2 || Date.now() - CONN.lastRecv > 12000) { startPolling(); return; }
      // 第一次断：给浏览器自动重连一点时间，同时看门狗盯着
      armWatchdog();
    };
    armWatchdog();
  }

  /** 移动网络/切后台回来：立即重建连接并拉一次最新状态 */
  function reconnectNow() {
    if (S.mode !== 'online' || !S.online) return;
    CONN.lastRecv = Date.now();
    pingTick();
    if (!S.pollTimer) connectSSE();
    else setConnState('polling');
  }

  function connectOnline(session) {
    clearEs(); clearWatchdog(); clearPing(); stopPolling(); clearRecover();
    S.mode = 'online';
    S.online = session;
    S.local = null;
    S.sel = null;
    S.overlayHidden = false;
    S.prevVersion = null;
    S.viewSig = '';
    S.kickedHandled = false;
    S.pollWarned = false;
    CONN.everLive = false;
    CONN.pingFails = 0;
    CONN.sseFails = 0;
    CONN.lastRecv = Date.now();
    setConnState('connecting');
    saveSession(session);
    startPing();
    connectSSE();
  }

  /* ---------- 轮询兜底（SSE 不通时使用） ---------- */

  function stateSignature(s) {
    if (!s) return '';
    return [
      s.screen, s.phase || '', s.version != null ? s.version : '', s.code || '',
      (s.players || []).map(function (p) {
        return p.id + ':' + p.name + ':' + (p.connected ? 1 : 0) + ':' + (p.tokens || 0) + ':' +
          (p.handCount || 0) + ':' + (p.protected ? 1 : 0) + ':' + (p.out ? 1 : 0);
      }).join(','),
      s.canStart ? 1 : 0, s.currentPlayerId || '', s.deckCount || 0,
      s.discards ? s.discards.length : 0, s.round || 0
    ].join('|');
  }

  function startPolling() {
    if (S.pollTimer || !S.online) return;
    clearEs();
    clearWatchdog();
    setConnState('polling');
    if (!S.pollWarned) {
      S.pollWarned = true;
      toast('网络波动，已自动切换为轮询同步（不影响玩）', 4200);
    }
    var tick = function () {
      if (!S.online) { stopPolling(); return; }
      fetch('/api/state?' + onlineQs()).then(function (r) {
        if (r.status === 404) return { __gone: true };
        return r.json();
      }).then(function (j) {
        if (!j) return;
        if (j.__gone) { handleKicked('房间已失效或你已被移出'); return; }
        if (!j.ok) {
          if (j.error && j.error.indexOf('不存在') !== -1) handleKicked('房间已失效或你已被移出');
          return;
        }
        if (!j.view) return;
        CONN.lastRecv = Date.now();
        hideWake();
        var sig = stateSignature(j.view);
        if (sig === S.viewSig) return;
        S.viewSig = sig;
        applyOnlineState(j.view);
      }).catch(function () {});
    };
    tick();
    S.pollTimer = setInterval(tick, 1500);
    // 轮询期间每 30 秒尝试恢复实时同步（隧道/移动网络恢复后自动回到 SSE）
    clearRecover();
    S.recoverTimer = setInterval(function () {
      if (!S.online || !S.pollTimer) { clearRecover(); return; }
      connectSSE();
    }, 30000);
  }

  function stopPolling() {
    if (S.pollTimer) { clearInterval(S.pollTimer); S.pollTimer = null; }
    clearRecover();
  }

  /** 被房主移出 / 房间失效 */
  function handleKicked(msg) {
    if (S.kickedHandled) return;
    S.kickedHandled = true;
    stopPolling();
    clearEs();
    clearPing();
    clearWatchdog();
    hideWake();
    var badge = $('#net-badge');
    if (badge) badge.hidden = true;
    toast(msg || '你已被移出房间', 4500);
    goHome(false);
  }

  function applyOnlineState(s) {
    if (s.screen === 'lobby') {
      S.lobby = s;
      S.view = null;
      S.sel = null;
      S.prevVersion = null;
      if (s.tunnelUrl !== undefined) S.tunnelUrl = s.tunnelUrl;
      renderLobby();
      showScreen('lobby');
      return;
    }
    S.lobby = null;
    stopNetStatus();
    if (s.lanUrls && s.lanUrls.length) S.lanUrls = s.lanUrls;
    if (s.tunnelUrl !== undefined) S.tunnelUrl = s.tunnelUrl;
    var changed = S.prevVersion != null && s.version !== S.prevVersion;
    S.prevVersion = s.version;
    if (s.phase === 'playing') S.overlayHidden = false;
    if (!s.canAct) S.sel = null;
    S.view = s;
    showScreen('game');
    renderGame();
    if (changed) showActionFeedback(s);
  }

  /** 联网模式：把「刚发生的行动结果」以弹条提示出来（私密结果只发给当事人） */
  function showActionFeedback(s) {
    if (!s.lastAction) return;
    var me = s.you ? s.you.id : null;
    var lines = [];
    if (s.lastActionPrivate && s.lastActionPrivate.length) {
      lines = s.lastActionPrivate;
    } else if (s.lastAction.actorId === me && s.lastActionLog && s.lastActionLog.length) {
      lines = s.lastActionLog;
    } else if (s.lastAction.targetId === me && s.lastActionLog && s.lastActionLog.length) {
      lines = s.lastActionLog;
    }
    if (!lines.length) return;
    var tip = lines.slice(0, 4).join(' / ');
    toast('📣 ' + tip, 5200);
  }

  function onlineSend(action) {
    if (!S.online) return;
    if (S.busy) return;
    S.busy = true;
    var payload = {
      code: S.online.code,
      playerId: S.online.playerId,
      token: S.online.token,
      action: action
    };
    function attempt(n) {
      return postJson('/api/action', payload).then(function (r) {
        if (!r || !r.ok) {
          if (r && r.error) toast(r.error);
          else toast('操作失败');
          return;
        }
        CONN.lastRecv = Date.now();
        S.sel = null;
      }).catch(function (err) {
        if (n === 0) {
          toast('网络波动，正在重试…', 1600);
          return attempt(1);
        }
        toast('网络错误，请检查连接', 3000);
        if (err && err.timeout) showWake('服务器正在唤醒（免费实例首次进入约 1 分钟）…');
        reconnectNow();
      });
    }
    attempt(0).then(function () { S.busy = false; });
  }

  function leaveLobby() {
    if (S.mode === 'online' && S.online) {
      postJson('/api/action', {
        code: S.online.code, playerId: S.online.playerId, token: S.online.token,
        action: { type: 'leave' }
      }).catch(function () {});
    }
    goHome(false);
  }

  function goHome(keepSession) {
    stopNetStatus();
    clearEs();
    clearPing();
    clearWatchdog();
    stopPolling();
    hideWake();
    var badge = $('#net-badge');
    if (badge) badge.hidden = true;
    CONN.state = 'idle';
    S.mode = null;
    S.online = null;
    S.lobby = null;
    S.view = null;
    S.local = null;
    S.sel = null;
    S.overlayHidden = false;
    S.prevVersion = null;
    if (!keepSession) clearSession();
    updateResumeBanner();
    showScreen('home');
  }

  function updateResumeBanner() {
    var banner = $('#resume-banner');
    var s = readSession();
    if (!s || !s.code) { banner.hidden = true; return; }
    $('#resume-text').textContent = '房间 ' + s.code + ' 还在等待你回来';
    banner.hidden = false;
  }

  /* ---------------- 大厅渲染 ---------------- */

  /** 大厅里的「联机自检」：轮询服务器，看看最近有没有外部设备（手机）访问进来 */
  function stopNetStatus() {
    if (S.netTimer) { clearInterval(S.netTimer); S.netTimer = null; }
    var el = $('#lobby-net-status');
    if (el) { el.hidden = true; el.classList.remove('ok'); }
  }

  function startNetStatus() {
    var el = $('#lobby-net-status');
    var loopback = /^127\.|^localhost$|^::1$/.test(location.hostname);
    if (!el || !S.lobby) return;
    el.hidden = !loopback;
    if (S.netTimer) return; // 已经在轮询
    var tick = function () {
      fetch('/api/net').then(function (r) { return r.json(); }).then(function (r) {
        if (!r || !r.ok || !S.lobby) return;
        // 地址可能因为切换 WiFi / 热点而变化：同步刷新大厅里的地址提示
        if (r.lanUrls && r.lanUrls.length) {
          var lanChanged = r.lanUrls.join(' ') !== (S.lanUrls || []).join(' ');
          S.lanUrls = r.lanUrls;
          if (lanChanged) renderLanHint();
        }
        // 远程联机隧道可能在大厅打开后才启动/关闭
        if ((r.tunnelUrl || null) !== (S.tunnelUrl || null)) {
          S.tunnelUrl = r.tunnelUrl || null;
          renderRemoteHint();
        }
        if (location.hostname !== '127.0.0.1' && location.hostname !== 'localhost') return;
        var now = Date.now();
        var recent = (r.recentVisits || []).filter(function (v) { return now - v.t < 120000; });
        if (recent.length) {
          var v = recent[recent.length - 1];
          var t = new Date(v.t).toTimeString().slice(0, 8);
          el.textContent = '✅ 已检测到手机访问：' + v.ip + '（' + t + '）—— 手机和电脑的网络是通的';
          el.classList.add('ok');
        } else {
          el.textContent = '📡 还没有检测到手机访问。手机打开上面地址后，这里会自动更新。';
          el.classList.remove('ok');
        }
      }).catch(function () {});
    };
    tick();
    S.netTimer = setInterval(tick, 3000);
  }

  /** 渲染「手机联机」地址提示（地址变化时会重新渲染） */
  function renderLanHint() {
    var hint = $('#lobby-lan-hint');
    if (!hint) return;
    var loopback = /^127\.|^localhost$|^::1$/.test(location.hostname);
    var urls = (S.lanUrls || []).slice(0, 2);
    var code = S.lobby ? S.lobby.code : '';
    if (loopback && urls.length) {
      hint.hidden = false;
      hint.innerHTML = '📱 手机联机：手机连同一 WiFi 后打开 <b>' + esc(urls[0]) + '</b><br>' +
        '再输入房间号 <b>' + esc(code) + '</b>' +
        (urls[1] ? '　（备用地址 <b>' + esc(urls[1]) + '</b>）' : '') +
        '<br><span class="lobby-lan-check">手机打不开？先打开自检页：' + esc(urls[0] + '/check') +
        '　·　电脑换网络后地址会变，以这里为准</span>';
    } else {
      hint.hidden = true;
    }
  }

  /** 渲染「远程联机 / 邀请链接」地址（云端托管时直接用当前公网网址） */
  function renderRemoteHint() {
    var box = $('#lobby-remote');
    if (!box) return;
    var hosted = isHosted();
    var url = hosted ? (location.origin + '/room/' + encodeURIComponent(roomCode())) : S.tunnelUrl;
    if (!url) { box.hidden = true; return; }
    box.hidden = false;
    var urlEl = $('#lobby-remote-url');
    if (urlEl) urlEl.textContent = url;
    var codeEl = $('#lobby-remote-room');
    if (codeEl) codeEl.textContent = S.lobby ? S.lobby.code : '';
  }

  function renderLobby() {
    var l = S.lobby;
    S.lanUrls = (l.lanUrls && l.lanUrls.length) ? l.lanUrls : S.lanUrls;
    if (l.tunnelUrl !== undefined) S.tunnelUrl = l.tunnelUrl || null;
    $('#lobby-code').textContent = l.code;
    renderLanHint();
    renderRemoteHint();
    startNetStatus();
    var helpBox = $('#lobby-help');
    if (helpBox) helpBox.hidden = isHosted();
    var list = $('#lobby-players');
    list.innerHTML = '';
    var me = l.you;
    var iAmHost = !!(me && me.isHost);
    l.players.forEach(function (p, i) {
      var li = el('li', 'lobby-slot');
      li.appendChild(el('div', 'lobby-avatar', (p.name || '?').slice(0, 1)));
      li.appendChild(el('div', 'lobby-name', p.name + (p.isHost ? '（房主）' : '')));
      var meta = el('div', 'lobby-meta');
      if (!p.connected) meta.appendChild(el('span', 'hint', '连接中…'));
      meta.appendChild(el('span', 'hint', 'P' + (i + 1)));
      if (iAmHost && p.id !== me.id) {
        var kick = el('button', 'btn small danger', '移除');
        kick.addEventListener('click', function () {
          if (!window.confirm('把「' + p.name + '」移出房间？')) return;
          onlineSend({ type: 'kick', targetId: p.id });
        });
        meta.appendChild(kick);
      }
      li.appendChild(meta);
      list.appendChild(li);
    });
    for (var j = l.players.length; j < l.maxPlayers; j++) {
      var slot = el('li', 'lobby-slot empty');
      slot.appendChild(el('span', null, '等待玩家加入…'));
      list.appendChild(slot);
    }
    var startBtn = $('#btn-start');
    if (me && me.isHost) {
      startBtn.hidden = false;
      startBtn.disabled = !l.canStart;
      startBtn.textContent = l.canStart ? '开始游戏' : '至少 2 人才能开始';
    } else {
      startBtn.hidden = true;
    }

    // 观战席
    var specWrap = $('#lobby-spectators-wrap');
    var specList = $('#lobby-spectators');
    if (specWrap && specList) {
      var specs = l.spectators || [];
      specWrap.hidden = specs.length === 0;
      specList.innerHTML = '';
      specs.forEach(function (s) {
        var li = el('li', 'lobby-slot spectator');
        li.appendChild(el('div', 'lobby-avatar', (s.name || '?').slice(0, 1)));
        li.appendChild(el('div', 'lobby-name', s.name));
        var meta = el('div', 'lobby-meta');
        if (!s.connected) meta.appendChild(el('span', 'hint', '连接中…'));
        meta.appendChild(el('span', 'hint', '👀 观战'));
        if (iAmHost) {
          var kickS = el('button', 'btn small danger', '移除');
          kickS.addEventListener('click', function () {
            if (!window.confirm('把观众「' + s.name + '」移出房间？')) return;
            onlineSend({ type: 'kick', targetId: s.id });
          });
          meta.appendChild(kickS);
        }
        li.appendChild(meta);
        specList.appendChild(li);
      });
    }

    var isSpectator = l.spectator === true;
    $('#lobby-hint').textContent = isSpectator
      ? '👀 你在观战席；等这局开始/结束后由房主决定'
      : (me && me.isHost)
        ? '你是房主，人齐了就可以开始（2–4 人）；有陌生人混进来可以点「移除」'
        : '等待房主开始游戏…';
  }

  /* ---------------- 牌桌渲染 ---------------- */

  function renderGame() {
    var v = S.view;
    if (!v) return;
    showScreen('game');

    // 状态清理
    if (!v.canAct) S.sel = null;
    if (S.sel && (!v.yourHand || !v.yourHand[S.sel.cardIndex])) S.sel = null;

    // 顶栏
    var badge = v.mode === 'local' ? '本机轮流' : ('房间 ' + (v.code || ''));
    if (v.spectator) badge += ' · 👀 观战';
    $('#game-mode-badge').textContent = badge;
    $('#game-round').textContent = '第 ' + v.round + ' 局';
    $('#game-target').textContent = '目标 ' + v.targetTokens + ' ❤';
    $('#btn-share').hidden = v.mode !== 'online';

    renderPlayers(v);
    renderSpectators(v);
    renderDeck(v);
    renderDiscards(v);
    renderLog(v);
    renderHand(v);
    renderActionBar(v);
    updateOverlays();
  }

  /** 牌桌上的观战席小条（房主可以点 × 移除观众） */
  function renderSpectators(v) {
    var wrap = $('#game-spectators');
    if (!wrap) return;
    var list = v.spectators || [];
    var iAmHost = !!(v.you && v.you.isHost);
    wrap.innerHTML = '';
    if (v.mode !== 'online' || !list.length) { wrap.hidden = true; return; }
    wrap.hidden = false;
    wrap.appendChild(el('span', 'spec-label', '👀 观战 ' + list.length + ' 人'));
    list.forEach(function (s) {
      var chip = el('span', 'spec-chip', s.name);
      if (!s.connected) chip.classList.add('offline');
      if (iAmHost) {
        var x = el('button', 'spec-kick', '×');
        x.title = '移除观众';
        x.addEventListener('click', function () {
          if (!window.confirm('把观众「' + s.name + '」移出房间？')) return;
          onlineSend({ type: 'kick', targetId: s.id });
        });
        chip.appendChild(x);
      }
      wrap.appendChild(chip);
    });
  }

  function renderPlayers(v) {
    var wrap = $('#players');
    wrap.innerHTML = '';
    var you = viewerId(v);
    v.players.forEach(function (p) {
      var node = el('div', 'player');
      if (p.isCurrent) node.classList.add('is-current');
      if (p.isViewer || p.id === you) node.classList.add('is-me');
      if (p.out) node.classList.add('is-out');
      if (v.mode === 'online' && !p.connected) node.classList.add('is-offline');
      if (canPickTarget(v, p)) node.classList.add('pickable');
      if (S.sel && S.sel.targetId === p.id) node.classList.add('picked');

      var name = el('div', 'p-name');
      name.appendChild(el('span', null, p.name));
      if (p.id === you) name.appendChild(el('span', 'tag you', '你'));
      if (v.mode === 'online' && p.isHost) name.appendChild(el('span', 'tag host', '房主'));
      node.appendChild(name);

      var meta = el('div', 'p-meta');
      meta.appendChild(el('span', 'p-hearts', '❤ ' + p.tokens));
      meta.appendChild(el('span', 'p-hand', p.out ? '已出局' : ('手牌 ' + p.handCount)));
      node.appendChild(meta);

      var badges = el('div', 'p-badges');
      if (p.out) badges.appendChild(el('span', 'badge out', '出局'));
      if (p.protected && !p.out) badges.appendChild(el('span', 'badge shield', '🛡 女仆保护'));
      if (p.isCurrent && v.phase === 'playing') badges.appendChild(el('span', 'badge current', '行动中'));
      if (badges.childNodes.length) node.appendChild(badges);

      if (!p.out && p.handCount > 0) {
        var backs = el('div', 'p-backs');
        for (var i = 0; i < p.handCount; i++) backs.appendChild(el('span', 'mini-back'));
        node.appendChild(backs);
      }

      node.addEventListener('click', function () { onPlayerClick(p.id); });
      wrap.appendChild(node);
    });
  }

  function renderDeck(v) {
    var area = $('#deck-area');
    area.innerHTML = '';
    var stack = el('div', 'deck-stack');
    stack.appendChild(backCard());
    area.appendChild(stack);
    area.appendChild(el('div', 'deck-count', '剩 ' + v.deckCount + ' 张'));

    if (v.setAside && v.setAside.length) {
      var box = el('div', 'set-aside');
      box.appendChild(el('div', 'set-aside-title', '明置移出'));
      var cards = el('div', 'set-aside-cards');
      v.setAside.forEach(function (c) { cards.appendChild(cardEl(c, 'mini')); });
      box.appendChild(cards);
      area.appendChild(box);
    } else if (v.burnedCount > 0 && v.phase === 'playing') {
      var box2 = el('div', 'set-aside');
      box2.title = '牌堆里暗置移出 ' + v.burnedCount + ' 张牌，本局结束时揭晓';
      box2.appendChild(el('div', 'set-aside-title', '暗置 ' + v.burnedCount + ' 张'));
      area.appendChild(box2);
    }
  }

  function renderDiscards(v) {
    var area = $('#discard-area');
    area.innerHTML = '';
    if (!v.discards || !v.discards.length) {
      area.classList.add('is-empty');
      var box = el('div', 'empty-table');
      box.appendChild(el('div', 'empty-icon', '💌'));
      box.appendChild(el('div', 'empty-text', '打出的牌会出现在这里'));
      area.appendChild(box);
      return;
    }
    area.classList.remove('is-empty');
    v.discards.forEach(function (d) {
      var c = cardEl(d.card, 'mini');
      var p = v.players.find(function (x) { return x.id === d.playerId; });
      c.title = (p ? p.name : '') + ' 打出 ' + LL.cardName(d.card.value);
      area.appendChild(c);
    });
    area.scrollTop = area.scrollHeight;
  }

  function renderLog(v) {
    var area = $('#log-area');
    area.innerHTML = '';
    (v.log || []).forEach(function (line) {
      var cls = 'log-line';
      if (line.indexOf('你') === 0 || line.indexOf('你偷看到') === 0 || line.indexOf('比牌：你') === 0) cls += ' private';
      if (line.indexOf('🏆') === 0 || line.indexOf('🎉') === 0 || line.indexOf('💔') === 0) cls += ' strong';
      area.appendChild(el('div', cls, line));
    });
    area.scrollTop = area.scrollHeight;
  }

  function renderHand(v) {
    var wrap = $('#hand-area');
    wrap.innerHTML = '';
    if (v.spectator) {
      wrap.appendChild(el('div', 'hand-label', '👀 观战席'));
      wrap.appendChild(el('div', 'bar-note', '观战中：看不到任何人的手牌'));
      return;
    }
    var youName = v.you ? v.you.name : '你';
    wrap.appendChild(el('div', 'hand-label', youName + ' 的手牌'));

    if (localAwaitingPass(v)) {
      wrap.appendChild(el('div', 'bar-note', '🙈 点下方「交给下一位」后再看牌'));
      return;
    }
    if (localPassPending(v)) {
      wrap.appendChild(el('div', 'bar-note', '🙈 手牌已隐藏'));
      return;
    }
    var hand = v.yourHand || [];
    if (!hand.length) {
      wrap.appendChild(el('div', 'bar-note', v.phase === 'playing' ? '本轮已出局，等待结算' : '本局结束'));
      return;
    }
    var row = el('div', 'hand-row');
    hand.forEach(function (card, idx) {
      var c = cardEl(card, 'hand-card');
      if (v.phase !== 'playing' || !v.canAct) c.classList.add('disabled');
      if (v.countessForced && card.value !== 7) c.classList.add('forbidden');
      if (S.sel && S.sel.cardIndex === idx) c.classList.add('selected');
      c.addEventListener('click', function () { onCardClick(idx); });
      row.appendChild(c);
    });
    wrap.appendChild(row);
  }

  function legalTargetsFromView(v, value) {
    var info = LL.CARD_INFO[value];
    if (!info.needTarget) return [];
    var you = viewerId(v);
    return v.players.filter(function (p) {
      if (p.out) return false;
      if (p.id === you) return !!info.allowSelf;
      return !p.protected;
    }).map(function (p) { return p.id; });
  }

  function canPickTarget(v, p) {
    if (v.phase !== 'playing' || !v.canAct || !S.sel) return false;
    var card = v.yourHand[S.sel.cardIndex];
    if (!card) return false;
    var info = LL.CARD_INFO[card.value];
    if (!info.needTarget) return false;
    if (p.out) return false;
    if (p.id === viewerId(v)) return !!info.allowSelf;
    return !p.protected;
  }

  /** 本机模式：出牌后的结果展示（先看清效果，再把设备交给下一位） */
  function renderTurnResult(bar, v) {
    var box = el('div', 'turn-result');
    box.appendChild(el('div', 'turn-result-title', '✅ 本回合结果'));
    var lines = v.lastActionLog || [];
    var privateLines = {};
    (v.lastActionPrivate || []).forEach(function (t) { privateLines[t] = true; });
    if (!lines.length) {
      box.appendChild(el('div', 'turn-result-line', '本回合结束'));
    } else {
      lines.forEach(function (line) {
        box.appendChild(el('div', 'turn-result-line' + (privateLines[line] ? ' private' : ''), line));
      });
    }
    bar.appendChild(box);

    var nextP = v.players.find(function (p) { return p.id === v.currentPlayerId; });
    var go = el('button', 'btn primary', '交给 ' + (nextP ? nextP.name : '下一位') + ' →');
    go.addEventListener('click', function () {
      if (!S.local) return;
      S.local.awaitPass = false;
      S.local.actorId = null;
      syncLocalView();
    });
    bar.appendChild(go);
  }

  function renderActionBar(v) {
    var bar = $('#action-bar');
    bar.innerHTML = '';

    if (v.phase === 'roundEnd' || v.phase === 'gameEnd') {
      if (S.overlayHidden) {
        var b = el('button', 'btn', '查看结算');
        b.addEventListener('click', function () { S.overlayHidden = false; updateOverlays(); renderActionBar(S.view); });
        bar.appendChild(b);
      } else {
        bar.appendChild(el('div', 'bar-note', '本局已结束，查看结算面板'));
      }
      return;
    }

    if (localAwaitingPass(v)) {
      renderTurnResult(bar, v);
      return;
    }

    if (localPassPending(v)) {
      bar.appendChild(el('div', 'bar-note', '请先把设备交给当前玩家'));
      return;
    }

    if (!v.canAct) {
      var cur = v.players.find(function (p) { return p.id === v.currentPlayerId; });
      var curName = cur ? cur.name : '…';
      if (v.spectator) {
        bar.appendChild(el('div', 'bar-note', '👀 观战中 · 等待 ' + curName + ' 出牌…'));
      } else if (cur && cur.connected === false) {
        bar.appendChild(el('div', 'bar-note', '🤖 ' + curName + ' 掉线了，AI 会自动代打（人回来就立刻恢复）'));
      } else {
        bar.appendChild(el('div', 'bar-note', '⏳ 等待 ' + curName + ' 出牌…'));
      }
      return;
    }

    if (!S.sel) {
      bar.appendChild(el('div', 'bar-note',
        v.countessForced ? '⚠️ 手上有伯爵夫人 + 国王/王子，必须打出伯爵夫人' : '🎴 点击下方一张手牌打出'));
      return;
    }

    var card = v.yourHand[S.sel.cardIndex];
    var info = LL.CARD_INFO[card.value];
    bar.appendChild(el('div', 'bar-prompt', '打出【' + info.name + '】'));

    var legal = [];
    if (info.needTarget) {
      legal = legalTargetsFromView(v, card.value);
      if (!legal.length) {
        bar.appendChild(el('div', 'bar-step', '当前没有可指定的目标，这张牌的效果会落空'));
      } else if (!S.sel.targetId) {
        bar.appendChild(el('div', 'bar-step', '👉 点击上方一名玩家作为目标'));
      } else {
        var tp = v.players.find(function (p) { return p.id === S.sel.targetId; });
        bar.appendChild(el('div', 'bar-step', '目标：' + (tp ? tp.name : '') + (S.sel.targetId === viewerId(v) ? '（自己）' : '')));
      }
    }

    if (info.guess) {
      var gwrap = el('div', 'guess-wrap');
      gwrap.appendChild(el('span', 'guess-label', '猜 TA 的手牌：'));
      LL.GUESSABLE.forEach(function (g) {
        var btn = el('button', 'guess-btn' + (S.sel.guess === g ? ' active' : ''), g + ' ' + LL.cardName(g));
        btn.addEventListener('click', function () { S.sel.guess = g; renderGame(); });
        gwrap.appendChild(btn);
      });
      bar.appendChild(gwrap);
    }

    var needTarget = info.needTarget && legal.length > 0;
    var ready = (!needTarget || !!S.sel.targetId) && (!info.guess || !!S.sel.guess);

    var row = el('div', 'bar-buttons');
    var playBtn = el('button', 'btn primary', '打出');
    playBtn.disabled = !ready;
    playBtn.addEventListener('click', submitPlay);
    var cancelBtn = el('button', 'btn', '取消');
    cancelBtn.addEventListener('click', function () { S.sel = null; renderGame(); });
    row.appendChild(playBtn);
    row.appendChild(cancelBtn);
    bar.appendChild(row);
  }

  function updateOverlays() {
    var v = S.view;
    var passEl = $('#pass-screen');
    var showPass = !!(v && localPassPending(v));
    passEl.hidden = !showPass;
    if (showPass) {
      var p = v.players.find(function (x) { return x.id === v.currentPlayerId; });
      $('#pass-name').textContent = p ? p.name : '';
    }

    var resEl = $('#result-overlay');
    var showResult = !!(v && (v.phase === 'roundEnd' || v.phase === 'gameEnd') && !S.overlayHidden);
    resEl.hidden = !showResult;
    if (showResult) renderResult(v);
  }

  function renderResult(v) {
    var body = $('#result-body');
    body.innerHTML = '';
    var rr = v.roundResult || {};
    var isFinal = v.phase === 'gameEnd';

    body.appendChild(el('div', 'result-title', isFinal ? '整场结束' : '第 ' + v.round + ' 局结束'));

    if (isFinal) {
      var champ = v.players.find(function (p) { return p.id === v.gameWinnerId; });
      var winBox = el('div', 'result-winner');
      winBox.innerHTML = '<span class="big-emoji">🏆</span>' + esc(champ ? champ.name : '') +
        ' 集齐 ' + v.targetTokens + ' 枚爱心，赢下整场！';
      body.appendChild(winBox);
    } else {
      var winners = (rr.winnerIds || []).map(function (id) {
        var p = v.players.find(function (x) { return x.id === id; });
        return p ? p.name : '?';
      });
      var wBox = el('div', 'result-winner');
      if (winners.length === 1) {
        wBox.innerHTML = '<span class="big-emoji">🏆</span>' + esc(winners[0]) + ' 赢下本局！';
      } else if (winners.length > 1) {
        wBox.innerHTML = '<span class="big-emoji">🏆</span>' + esc(winners.join('、')) + ' 并列第一！';
      } else {
        wBox.textContent = '🤝 平局，无人得分';
      }
      body.appendChild(wBox);

      var sub = el('div', 'result-sub');
      if (rr.reason === 'last') {
        sub.textContent = '其他玩家全部出局，最后存活者获胜';
      } else {
        var d = rr.detail || {};
        var s = '牌堆摸完，比拼剩余手牌：最大 ' + (d.maxValue || 0) + ' 点';
        if (d.tie) s += '；手牌相同，再比本局弃牌最大点数（' + (d.discardBest || 0) + '）';
        sub.textContent = s;
      }
      body.appendChild(sub);
    }

    // 最后一手（把猜牌 / 比牌 / 偷看等行动反馈也带进结算面板）
    if (v.lastActionLog && v.lastActionLog.length) {
      var secA = el('div', 'result-section');
      secA.appendChild(el('div', 'result-section-title', '最后一手'));
      var pv = {};
      (v.lastActionPrivate || []).forEach(function (t) { pv[t] = true; });
      v.lastActionLog.forEach(function (line) {
        secA.appendChild(el('div', 'turn-result-line' + (pv[line] ? ' private' : ''), line));
      });
      body.appendChild(secA);
    }

    // 手牌公开
    var sec = el('div', 'result-section');
    sec.appendChild(el('div', 'result-section-title', '本局手牌公开'));
    var hands = (rr.hands && rr.hands.length) ? rr.hands : v.players.map(function (p) {
      return { playerId: p.id, name: p.name, cards: p.cards || [], out: p.out, tokens: p.tokens };
    });
    hands.forEach(function (h) {
      var p = v.players.find(function (x) { return x.id === h.playerId; });
      var row = el('div', 'reveal-row' + (h.out ? ' is-out' : ''));
      row.appendChild(el('div', 'reveal-name', h.name));
      var cw = el('div', 'reveal-cards');
      (h.cards || []).forEach(function (c) { cw.appendChild(cardEl(c, 'mini')); });
      if (!(h.cards || []).length) cw.appendChild(el('span', 'empty-note', '无手牌'));
      row.appendChild(cw);
      if (h.out) row.appendChild(el('span', 'reveal-tag', '出局'));
      row.appendChild(el('div', 'reveal-hearts', '❤ ' + (p ? p.tokens : h.tokens)));
      sec.appendChild(row);
    });
    body.appendChild(sec);

    // 移出的牌
    if ((rr.setAside && rr.setAside.length) || (rr.burned && rr.burned.length)) {
      var sec2 = el('div', 'result-section');
      sec2.appendChild(el('div', 'result-section-title', '本局移出游戏的牌'));
      var cw2 = el('div', 'reveal-cards');
      (rr.setAside || []).forEach(function (c) { cw2.appendChild(cardEl(c, 'mini')); });
      (rr.burned || []).forEach(function (c) { cw2.appendChild(cardEl(c, 'mini')); });
      sec2.appendChild(cw2);
      body.appendChild(sec2);
    }

    body.appendChild(resultButtons(v));
  }

  function resultButtons(v) {
    var row = el('div', 'result-buttons');

    if (v.spectator) {
      // 观众不能推进游戏，只能看
      row.appendChild(el('div', 'result-hint', '👀 观战中：等待玩家继续下一局…'));
    } else if (v.phase === 'roundEnd') {
      var next = el('button', 'btn primary', '下一局');
      next.addEventListener('click', function () {
        if (S.mode === 'local') localNextRound(); else onlineSend({ type: 'next-round' });
      });
      row.appendChild(next);
    } else if (v.phase === 'gameEnd') {
      var isHost = v.mode === 'local' || (v.you && v.you.isHost);
      var again = el('button', 'btn primary', '再来一局');
      if (v.mode === 'online' && !isHost) {
        again.disabled = true;
        row.appendChild(again);
        row.appendChild(el('div', 'result-hint', '等待房主开始新的一局…'));
      } else {
        again.addEventListener('click', function () {
          if (S.mode === 'local') localRestart(); else onlineSend({ type: 'restart' });
        });
        row.appendChild(again);
      }
    }

    var close = el('button', 'btn ghost', '收起看牌桌');
    close.addEventListener('click', function () {
      S.overlayHidden = true;
      updateOverlays();
      renderActionBar(S.view);
    });
    row.appendChild(close);
    return row;
  }

  /* ---------------- 交互 ---------------- */

  function onCardClick(idx) {
    var v = S.view;
    if (!v || v.phase !== 'playing' || !v.canAct) return;
    if (localPassPending(v) || localAwaitingPass(v)) return;
    var card = v.yourHand[idx];
    if (!card) return;
    if (v.countessForced && card.value !== 7) { toast('必须打出伯爵夫人'); return; }
    if (S.sel && S.sel.cardIndex === idx) { S.sel = null; renderGame(); return; }
    S.sel = { cardIndex: idx, targetId: null, guess: null };
    renderGame();
  }

  function onPlayerClick(id) {
    var v = S.view;
    if (!v || !S.sel) return;
    var target = v.players.find(function (p) { return p.id === id; });
    if (!canPickTarget(v, target)) return;
    S.sel.targetId = id;
    var card = v.yourHand[S.sel.cardIndex];
    if (card && LL.CARD_INFO[card.value].guess) S.sel.guess = null;
    renderGame();
  }

  function submitPlay() {
    var v = S.view;
    if (!v || !v.canAct || !S.sel) return;
    var card = v.yourHand[S.sel.cardIndex];
    if (!card) return;
    var info = LL.CARD_INFO[card.value];
    if (info.needTarget) {
      var legal = legalTargetsFromView(v, card.value);
      if (legal.length && !S.sel.targetId) { toast('请选择目标玩家'); return; }
    }
    if (info.guess && !S.sel.guess) { toast('请猜一张牌（2–8）'); return; }
    var action = { cardIndex: S.sel.cardIndex };
    if (info.needTarget && S.sel.targetId) action.targetId = S.sel.targetId;
    if (info.guess) action.guess = S.sel.guess;
    if (S.mode === 'local') localPlay(action);
    else onlineSend(Object.assign({ type: 'play' }, action));
  }

  /* ---------------- 邀请链接 ---------------- */

  function roomCode() {
    return (S.lobby && S.lobby.code) || (S.view && S.view.code) || (S.online && S.online.code) || '';
  }

  /** 是否运行在公网托管环境（Render 等）：是的话所有手机直接用当前网址 */
  function isHosted() {
    var h = location.hostname;
    if (!h) return false;
    if (h === 'localhost' || /^127\./.test(h) || h === '::1' || h === '[::1]') return false;
    if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) return false;
    if (/^169\.254\./.test(h)) return false;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return true; // 公网 IP
    return true; // 域名（onrender.com 等）
  }

  function inviteUrl() {
    var code = roomCode();
    if (!code) return '';
    var base = location.origin + '/';
    // 电脑上通常用 127.0.0.1 打开；直接分享这个地址手机是连不上的，换成最新报告的局域网地址
    var loopback = /^127\.|^localhost$|^::1$/.test(location.hostname);
    var lanUrls = (S.lanUrls && S.lanUrls.length) ? S.lanUrls
      : ((S.lobby && S.lobby.lanUrls) || (S.view && S.view.lanUrls) || []);
    if (loopback && lanUrls.length) base = lanUrls[0] + '/';
    return base + '?room=' + encodeURIComponent(code);
  }

  /** 远程/公网邀请链接（不在同一 WiFi 的朋友用这个） */
  function remoteInviteUrl() {
    var code = roomCode();
    if (!code) return '';
    // 用路径形式 /room/XXXX：隧道警告页跳过后路径会保留，房间号不会丢
    if (S.tunnelUrl) return S.tunnelUrl.replace(/\/+$/, '') + '/room/' + encodeURIComponent(code);
    if (isHosted()) return location.origin + '/room/' + encodeURIComponent(code);
    return '';
  }

  /** 分享时优先用公网链接（托管环境直接用当前网址） */
  function bestInviteUrl() {
    if (isHosted()) {
      var code = roomCode();
      return code ? location.origin + '/room/' + encodeURIComponent(code) : location.origin + '/';
    }
    return remoteInviteUrl() || inviteUrl();
  }

  /** 手机优先调用系统分享（微信/QQ 直接发），不支持则复制 */
  function shareInvite() {
    var url = bestInviteUrl();
    if (!url) { toast('还没有房间号，先创建/加入房间'); return; }
    var code = roomCode();
    var title = '情书 Love Letter';
    var text = '一起来玩情书！房间号 ' + code + '，点链接直接进：' + url;
    if (navigator.share) {
      navigator.share({ title: title, text: text, url: url }).catch(function () { /* 用户取消 */ });
    } else {
      copyText(url);
    }
  }

  /** 二维码弹窗：房主展示，朋友扫码直接进房间 */
  function showQRCode() {
    var url = bestInviteUrl();
    if (!url) { toast('还没有房间号，先创建/加入房间'); return; }
    var box = $('#qr-modal');
    var body = $('#qr-body');
    if (!box || !body) { copyText(url); return; }
    body.innerHTML = '';
    try {
      var qr = qrcode(0, 'M');
      qr.addData(url);
      qr.make();
      body.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 8, scalable: true });
    } catch (e) {
      body.textContent = '二维码生成失败，请直接复制链接：' + url;
    }
    var link = $('#qr-link');
    if (link) link.textContent = url;
    box.hidden = false;
  }

  function copyText(text) {
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) {}
      document.body.removeChild(ta);
      toast(ok ? '已复制邀请链接' : text, ok ? 1800 : 6000);
    }
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(function () { toast('已复制邀请链接', 1800); }, fallback);
    } else {
      fallback();
    }
  }

  /* ---------------- 事件绑定 ---------------- */

  function wireEvents() {
    $('#btn-local-start').addEventListener('click', function () {
      var names = parseNames($('#input-local-names').value);
      if (names.length < 2) { toast('请输入 2–4 个昵称，用逗号分隔'); return; }
      startLocal(names);
    });
    $('#input-local-names').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') $('#btn-local-start').click();
    });

    $('#btn-create-room').addEventListener('click', function () {
      if (location.protocol === 'file:') { toast('本机文件模式不能联网，请先运行 node server.js', 4000); return; }
      var name = ($('#input-name').value || '房主').trim();
      postJson('/api/create-room', { name: name }, { timeoutMs: 95000, wakeAfterMs: 2500 }).then(function (r) {
        if (!r.ok) { toast(r.error || '创建失败'); return; }
        connectOnline({ code: r.code, playerId: r.playerId, token: r.token, name: r.name, role: r.role || 'player' });
      }).catch(function () { toast('连不上服务器：如果是免费云端，首次进入要等它唤醒（约 1 分钟），稍后重试', 6000); });
    });

    function joinRoom(mode) {
      if (location.protocol === 'file:') { toast('本机文件模式不能联网，请先运行 node server.js', 4000); return; }
      var code = ($('#input-code').value || '').trim().toUpperCase();
      if (!code) { toast('请输入房间号'); return; }
      var name = ($('#input-name').value || '玩家').trim();
      postJson('/api/join-room', { code: code, name: name, mode: mode }, { timeoutMs: 95000, wakeAfterMs: 2500 }).then(function (r) {
        if (!r.ok) { toast(r.error || '加入失败'); return; }
        if (r.note) toast(r.note, 4200);
        connectOnline({ code: r.code, playerId: r.playerId, token: r.token, name: r.name, role: r.role || 'player' });
      }).catch(function () { toast('连不上服务器：如果是免费云端，首次进入要等它唤醒（约 1 分钟），稍后重试', 6000); });
    }

    $('#btn-join-room').addEventListener('click', function () { joinRoom('play'); });
    $('#btn-spectate-room').addEventListener('click', function () { joinRoom('spectate'); });
    $('#input-code').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') $('#btn-join-room').click();
    });
    $('#input-name').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') $('#btn-create-room').click();
    });

    $('#btn-start').addEventListener('click', function () { onlineSend({ type: 'start' }); });
    $('#btn-lobby-copy').addEventListener('click', function () { copyText(inviteUrl()); });
    $('#btn-lobby-copy-remote').addEventListener('click', function () { shareInvite(); });
    $('#btn-lobby-qr').addEventListener('click', function () { showQRCode(); });
    $('#btn-lobby-share').addEventListener('click', function () { shareInvite(); });
    $('#btn-share').addEventListener('click', function () { shareInvite(); });
    $('#qr-close').addEventListener('click', function () { $('#qr-modal').hidden = true; });
    $('#qr-modal').addEventListener('click', function (e) {
      if (e.target === $('#qr-modal')) $('#qr-modal').hidden = true;
    });
    $('#btn-lobby-leave').addEventListener('click', function () {
      if (S.mode === 'online' && S.lobby) leaveLobby();
      else goHome(false);
    });

    $('#btn-leave').addEventListener('click', function () {
      if (S.mode === 'local') {
        if (!window.confirm('退出本机游戏？当前进度会丢失。')) return;
        goHome(false);
      } else {
        if (!window.confirm('退出后房间里的座位会保留，可以稍后回来。确定退出吗？')) return;
        goHome(true);
      }
    });

    $('#btn-pass-continue').addEventListener('click', function () {
      if (!S.view || !S.local) return;
      S.local.passFor = S.view.currentPlayerId;
      renderGame();
    });

    $('#btn-resume').addEventListener('click', function () {
      var s = readSession();
      if (!s) { updateResumeBanner(); return; }
      connectOnline(s);
    });
  }

  /* ---------------- 启动 ---------------- */

  /** 页面回到前台 / 网络恢复：立刻重连，不用刷新 */
  function installNetworkWatchers() {
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') reconnectNow();
    });
    window.addEventListener('pageshow', function () { reconnectNow(); });
    window.addEventListener('online', function () {
      if (S.online) setConnState(S.pollTimer ? 'polling' : 'connecting');
      reconnectNow();
    });
    window.addEventListener('offline', function () {
      if (S.online) setConnState('offline');
    });
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    var secure = location.protocol === 'https:' || location.hostname === 'localhost' || /^127\./.test(location.hostname);
    if (!secure) return;
    navigator.serviceWorker.register('/sw.js').catch(function () { /* 忽略：不支持就算了 */ });
  }

  function boot() {
    wireEvents();
    installNetworkWatchers();
    registerServiceWorker();
    if (isHosted()) {
      var remoteHint = $('#home-remote-hint');
      if (remoteHint) remoteHint.innerHTML = '🌍 把邀请链接发到微信群，朋友点开就能玩；手机浏览器「添加到主屏幕」后像 App 一样打开。';
    }
    var params = new URLSearchParams(location.search);
    // 邀请链接两种形式都支持：?room=XXXX，以及 /room/XXXX（隧道警告页会保留路径、但可能吞掉查询参数）
    var pathRoom = '';
    var m = location.pathname.match(/\/room\/([A-Za-z0-9]{2,10})\/?$/);
    if (m) pathRoom = m[1];
    var roomParam = (params.get('room') || pathRoom || '').trim().toUpperCase();
    if (roomParam) $('#input-code').value = roomParam;

    var session = readSession();
    if (roomParam && (!session || session.code !== roomParam)) {
      // 打开邀请链接：优先加入这个房间
      updateResumeBanner();
      showScreen('home');
      $('#input-code').focus();
      toast('输入昵称后点「加入游戏」或「观战」进入房间 ' + roomParam, 3200);
      return;
    }
    if (session && session.code) {
      postJson('/api/rejoin', { code: session.code, playerId: session.playerId, token: session.token }, { timeoutMs: 95000, wakeAfterMs: 2500 })
        .then(function (r) {
          if (r.ok) {
            if (r.role) session.role = r.role;
            connectOnline(session);
          } else { clearSession(); updateResumeBanner(); showScreen('home'); }
        })
        .catch(function () { updateResumeBanner(); showScreen('home'); });
      return;
    }
    updateResumeBanner();
    showScreen('home');
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
