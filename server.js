/*!
 * 情书 Love Letter —— 联网服务器（零依赖，Node.js 18+）
 *  - 静态托管 public/
 *  - 房间制：创建/加入/重连
 *  - SSE 实时推送「每个玩家各自的私有视图」（他人手牌不会下发）
 *  - 所有规则判定都在服务端跑 engine.js，客户端只负责展示
 *
 * 启动：node server.js    （或 npm start）
 * 端口：默认 8123，可用环境变量 PORT 覆盖
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const LL = require('./public/engine.js');

const PORT = Number(process.env.PORT || 8123);
const PUBLIC_DIR = path.resolve(__dirname, 'public');
const MAX_PLAYERS = 4;
const MAX_SPECTATORS = 10;
const ROOM_IDLE_MS = 3 * 60 * 60 * 1000; // 无人连接 3 小时后清理

// 安全 & 托管相关（可用环境变量覆盖，方便测试）
const PRESENCE_MS = Number(process.env.PRESENCE_MS || 20000);  // 多久没有心跳/请求视为离线（手机上短暂锁屏不该判掉线）
const AI_GRACE_MS = Number(process.env.AI_GRACE_MS || 20000);  // 离线多久后由 AI 代打
const AI_TICK_MS = Number(process.env.AI_TICK_MS || 1000);     // AI 巡检间隔
const RATE_LIMIT_MAX = Number(process.env.RATE_LIMIT_MAX || 40); // 每个 IP 每分钟建房/加入次数上限
const DEBUG_TOKEN = String(process.env.DEBUG_TOKEN || '');      // 设置后 /api/debug/rooms 需要 token

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json'
};

const rooms = new Map();
const recentVisits = []; // 最近的外部设备访问（用于大厅里的联机自检提示）

/* ---------------- 局域网地址（给手机联机用） ---------------- */

function getLanUrls(port) {
  const nets = os.networkInterfaces();
  const candidates = [];
  Object.keys(nets).forEach(name => {
    (nets[name] || []).forEach(info => {
      if (!info || info.family !== 'IPv4' || info.internal) return;
      if (/^169\.254\./.test(info.address)) return; // 链路本地地址
      // 跳过虚拟网卡 / VPN（手机一般连不上这些）
      if (/vEthernet|Virtual|VMware|VirtualBox|Hyper-V|Loopback|Radmin|VPN|Tailscale|ZeroTier|Bluetooth|WSL|Docker|vSwitch/i.test(name)) return;
      let score = 0;
      if (/^192\.168\.137\./.test(info.address)) score += 6; // Windows 移动热点默认网段，手机最可能连这个
      if (/^192\.168\./.test(info.address)) score += 3;
      else if (/^10\./.test(info.address)) score += 2;
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(info.address)) score += 1;
      if (/wlan|wi-?fi|无线|ethernet|以太网|本地连接|local area connection/i.test(name)) score += 2;
      candidates.push({ url: 'http://' + info.address + ':' + port, score, name });
    });
  });
  candidates.sort((a, b) => b.score - a.score);
  const seen = new Set();
  return candidates.filter(c => {
    if (seen.has(c.url)) return false;
    seen.add(c.url);
    return true;
  }).map(c => c.url);
}

function lanUrls() { return getLanUrls(PORT); }

/** 本机所有网卡的 IPv4 地址集合（用于区分「本机自测」和「外部设备」） */
function localIPv4Set() {
  const set = new Set(['127.0.0.1', '::1']);
  const nets = os.networkInterfaces();
  Object.keys(nets).forEach(name => {
    (nets[name] || []).forEach(info => {
      if (info && info.family === 'IPv4') set.add(info.address);
    });
  });
  return set;
}

/** 这个来源地址是不是本机自己（回环地址，或本机任一网卡的地址） */
function isSelfAddress(ip) {
  const clean = String(ip || '').replace(/^::ffff:/, '');
  if (!clean) return true;
  if (clean === '127.0.0.1' || clean === '::1' || clean === 'localhost') return true;
  return localIPv4Set().has(clean);
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ---------------- 小工具 ---------------- */

function randomId(bytes) { return crypto.randomBytes(bytes).toString('hex'); }

function makeRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 500; attempt++) {
    let code = '';
    for (let i = 0; i < 4; i++) code += chars[crypto.randomInt(chars.length)];
    if (!rooms.has(code)) return code;
  }
  throw new Error('房间号已用尽');
}

/* 简易 IP 限流：每个 IP 每分钟最多建房/加入 RATE_LIMIT_MAX 次 */
const rateBuckets = new Map(); // ip -> { start, count }
function rateAllow(ip) {
  const key = ip || 'unknown';
  const now = Date.now();
  let b = rateBuckets.get(key);
  if (!b || now - b.start > 60000) { b = { start: now, count: 0 }; rateBuckets.set(key, b); }
  b.count++;
  if (rateBuckets.size > 5000) {
    for (const [k, v] of rateBuckets) { if (now - v.start > 120000) rateBuckets.delete(k); }
  }
  return b.count <= RATE_LIMIT_MAX;
}

function cleanName(raw) {
  let s = String(raw == null ? '' : raw).replace(/[\r\n\t]/g, ' ').trim();
  s = Array.from(s).slice(0, 10).join('');
  return s || '玩家';
}

function uniqueName(room, name) {
  const used = new Set(room.players.concat(room.spectators || []).map(p => p.name));
  if (!used.has(name)) return name;
  const base = Array.from(name).slice(0, 8).join('');
  for (let i = 2; i < 100; i++) {
    const candidate = base + i;
    if (!used.has(candidate)) return candidate;
  }
  return base + randomId(2);
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 64 * 1024) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (e) { reject(new Error('JSON 解析失败')); }
    });
    req.on('error', reject);
  });
}

function sendEvent(res, payload) {
  try { res.write('data: ' + JSON.stringify(payload) + '\n\n'); } catch (e) { /* 连接已断 */ }
}

/* ---------------- 房间与视图 ---------------- */

function createRoom(name) {
  const code = makeRoomCode();
  const playerId = randomId(6);
  const room = {
    code,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    hostId: playerId,
    phase: 'lobby', // lobby | playing
    players: [{ id: playerId, name: cleanName(name), token: randomId(16), connected: false, lastSeen: Date.now() }],
    spectators: [],
    game: null,
    aiTimer: 0,
    streams: new Map() // 参与者 id -> Set<res>
  };
  rooms.set(code, room);
  return { room, playerId, token: room.players[0].token };
}

function findMember(list, id, token) {
  if (!id || !Array.isArray(list)) return null;
  const m = list.find(x => x.id === id);
  if (!m) return null;
  if (token && m.token !== token) return null;
  return m;
}

/** 找到参与者（玩家或观众），返回 { role, member } */
function findParticipant(room, id, token) {
  if (!room) return null;
  const p = findMember(room.players, id, token);
  if (p) return { role: 'player', member: p };
  const s = findMember(room.spectators || [], id, token);
  if (s) return { role: 'spectator', member: s };
  return null;
}

/**
 * 在线判定（以客户端心跳 /api/ping 的 lastSeen 为准）：
 * - 最近 PRESENCE_MS 内有请求 → 在线；
 * - 兼容还没升级的旧客户端：SSE 连着且 60 秒内有过请求也算在线，避免旧页面被误判掉线。
 * 这样 TCP 半开（手机断网没发 FIN）时，超过阈值就会被判离线，轮到他的回合会由 AI 接手，不会卡死。
 */
function playerOnline(p) {
  if (!p) return false;
  const age = Date.now() - (p.lastSeen || 0);
  if (age < PRESENCE_MS) return true;
  return !!p.connected && age < 60000;
}

/** 读取远程联机地址：由 远程联机.bat / remote.ps1 写入 .tunnel-url（每 20 秒刷新一次） */
function readTunnelUrl() {
  try {
    const file = path.join(__dirname, '.tunnel-url');
    const st = fs.statSync(file);
    if (Date.now() - st.mtimeMs > 90 * 1000) return null; // 隧道进程已停止（文件每 20 秒刷新，90 秒没刷新就算失效）
    const txt = fs.readFileSync(file, 'utf8').trim();
    if (!/^https?:\/\/[^\s]+$/.test(txt)) return null;
    return txt;
  } catch (e) {
    return null;
  }
}

/** 大厅视图（玩家和观众都能看，区别在 canStart / you.role） */
function lobbyView(room, participant) {
  const me = participant.member;
  const isPlayer = participant.role === 'player';
  const host = findMember(room.players, room.hostId);
  return {
    mode: 'online',
    screen: 'lobby',
    code: room.code,
    maxPlayers: MAX_PLAYERS,
    maxSpectators: MAX_SPECTATORS,
    lanUrls: lanUrls(),
    tunnelUrl: readTunnelUrl(),
    aiEnabled: true,
    spectator: !isPlayer,
    you: { id: me.id, name: me.name, isHost: room.hostId === me.id, role: participant.role },
    hostName: host ? host.name : '',
    players: room.players.map(p => ({
      id: p.id,
      name: p.name,
      isHost: p.id === room.hostId,
      connected: playerOnline(p)
    })),
    spectators: room.spectators.map(s => ({
      id: s.id,
      name: s.name,
      connected: playerOnline(s)
    })),
    canStart: isPlayer && room.hostId === me.id && room.players.length >= 2 && room.players.length <= MAX_PLAYERS,
    game: null
  };
}

/** 把引擎状态包装成某个玩家/观众的在线视图 */
function gameView(room, participant) {
  const game = room.game;
  // 同步连接状态 / 房主标记到引擎玩家对象上（getView 会带出去）
  game.players.forEach((gp) => {
    const rp = findMember(room.players, gp.id);
    gp.connected = playerOnline(rp);
    gp.isHost = gp.id === room.hostId;
  });
  // 观众传 null 作为视角：拿不到任何人的手牌，也没有行动权
  const viewerId = participant.role === 'player' ? participant.member.id : null;
  const view = LL.getView(game, viewerId);
  view.mode = 'online';
  view.screen = 'game';
  view.code = room.code;
  view.lanUrls = lanUrls();
  view.tunnelUrl = readTunnelUrl();
  view.spectator = participant.role === 'spectator';
  view.you = {
    id: participant.member.id,
    name: participant.member.name,
    isHost: room.hostId === participant.member.id,
    role: participant.role
  };
  view.spectators = room.spectators.map(s => ({ id: s.id, name: s.name, connected: playerOnline(s) }));
  return view;
}

function pushRoom(room) {
  room.updatedAt = Date.now();
  for (const [pid, set] of room.streams) {
    const participant = findParticipant(room, pid);
    if (!participant) continue; // 已被移除
    const view = room.phase === 'lobby' ? lobbyView(room, participant) : gameView(room, participant);
    for (const res of set) sendEvent(res, { t: 'state', s: view });
  }
}

/** 通知某个参与者被移除，并断开其连接 */
function kickStreams(room, id) {
  const set = room.streams.get(id);
  if (!set) return;
  for (const res of set) {
    try { sendEvent(res, { t: 'kicked' }); res.end(); } catch (e) { /* ignore */ }
  }
  room.streams.delete(id);
}

/** 房间解散（没有玩家了）：通知所有还在的人 */
function closeRoom(room) {
  rooms.delete(room.code);
  for (const [, set] of room.streams) {
    for (const res of set) {
      try { sendEvent(res, { t: 'closed' }); res.end(); } catch (e) { /* ignore */ }
    }
  }
  room.streams.clear();
}

function removeSpectator(room, target) {
  room.spectators = room.spectators.filter(s => s.id !== target.id);
  kickStreams(room, target.id);
}

/* ---------------- 游戏操作 ---------------- */

function startGame(room) {
  const defs = room.players.map(p => ({ id: p.id, name: p.name }));
  room.game = LL.createGame(defs);
  room.game.players.forEach((gp) => { gp.isHost = gp.id === room.hostId; });
  room.phase = 'playing';
  room.aiTimer = 0;
}

function applyAction(room, participant, action) {
  const type = action && action.type;
  const role = participant.role;
  const me = participant.member;

  if (type === 'leave') {
    if (role === 'spectator') {
      removeSpectator(room, me);
      if (room.players.length === 0) closeRoom(room);
      return { ok: true };
    }
    if (room.phase !== 'lobby') return { ok: false, error: '游戏进行中不能退出（可以先关掉页面，回来还能继续）' };
    room.players = room.players.filter(p => p.id !== me.id);
    if (room.hostId === me.id) {
      room.hostId = room.players.length ? room.players[0].id : '';
    }
    if (room.players.length === 0) {
      closeRoom(room);
    }
    return { ok: true };
  }

  // 只有玩家能操作游戏
  if (role === 'spectator') return { ok: false, error: '观战中不能操作' };

  // 房主可以移除玩家（开始前）或观众（任何阶段）
  if (type === 'kick') {
    if (room.hostId !== me.id) return { ok: false, error: '只有房主能移除玩家' };
    const targetPlayer = findMember(room.players, action.targetId);
    if (targetPlayer) {
      if (room.phase !== 'lobby') return { ok: false, error: '游戏开始后不能移除玩家' };
      if (targetPlayer.id === room.hostId) return { ok: false, error: '不能移除房主' };
      room.players = room.players.filter(p => p.id !== targetPlayer.id);
      kickStreams(room, targetPlayer.id);
      return { ok: true };
    }
    const targetSpectator = findMember(room.spectators, action.targetId);
    if (targetSpectator) {
      removeSpectator(room, targetSpectator);
      return { ok: true };
    }
    return { ok: false, error: '玩家不存在' };
  }

  if (type === 'start') {
    if (room.hostId !== me.id) return { ok: false, error: '只有房主能开始游戏' };
    if (room.phase === 'playing') return { ok: false, error: '游戏已经开始了' };
    if (room.players.length < 2) return { ok: false, error: '至少需要 2 名玩家' };
    if (room.players.length > MAX_PLAYERS) return { ok: false, error: '最多 4 名玩家' };
    startGame(room);
    return { ok: true };
  }

  if (room.phase !== 'playing' || !room.game) return { ok: false, error: '游戏还没开始' };

  if (type === 'play') {
    const result = LL.play(room.game, me.id, action);
    if (result.ok) room.aiTimer = 0; // 有人类在操作，AI 计时重新开始
    return result;
  }

  if (type === 'next-round') {
    const result = LL.nextRound(room.game);
    if (result.ok) room.aiTimer = 0;
    return result;
  }

  if (type === 'restart') {
    if (room.hostId !== me.id) return { ok: false, error: '只有房主能重新开始' };
    if (room.players.length < 2) return { ok: false, error: '至少需要 2 名玩家' };
    startGame(room);
    return { ok: true };
  }

  return { ok: false, error: '未知操作' };
}

/* ---------------- HTTP ---------------- */

function handleApi(req, res, url) {
  const p = url.pathname;
  if (p === '/api/health') {
    return sendJson(res, 200, { ok: true, rooms: rooms.size, uptime: Math.round(process.uptime()) });
  }
  // 手机联机自检页：能打开这个页面，说明手机到电脑的网络是通的
  if (p === '/check') {
    const urls = lanUrls();
    const host = escapeHtml(req.headers.host || '');
    const html = [
      '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width, initial-scale=1">',
      '<title>联机自检 · 情书</title>',
      '<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;',
      'background:linear-gradient(160deg,#0c1d18,#132a24);color:#f4efe3;font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;padding:24px}',
      '.box{max-width:520px;background:rgba(255,255,255,.05);border:1px solid rgba(236,205,140,.3);border-radius:16px;padding:26px;line-height:1.8}',
      'h1{font-size:22px;margin:0 0 12px;color:#f6e2a8}p{margin:8px 0;font-size:15px}',
      'code{background:rgba(0,0,0,.35);padding:2px 6px;border-radius:5px;font-size:14px}',
      'a{color:#f6e2a8}.meta{font-size:12px;color:#9fb0a8;margin-top:16px}',
      '</style></head><body><div class="box">',
      '<h1>✅ 网络已连通</h1>',
      '<p>你正在通过 <code>', host, '</code> 访问服务器，说明这台设备已经能连上电脑了。</p>',
      '<p>现在回到游戏页，输入房间号就能加入：<a href="/">打开游戏</a></p>',
      '<p>如果这样还是进不了游戏，多半是房间号不对，或者游戏已经开始了。</p>',
      '<p class="meta">服务器时间：', escapeHtml(new Date().toLocaleString('zh-CN')), ' ｜ 可用地址：', escapeHtml(urls.join('  ')), '</p>',
      '</div></body></html>'
    ].join('');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(html);
    return;
  }
  if (p === '/api/net') {
    const now = Date.now();
    // 局域网地址 / 访问记录只给本机看，避免公网隧道上的人看到内网信息
    const fromLocal = isSelfAddress(String((req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, ''));
    return sendJson(res, 200, {
      ok: true, port: PORT,
      lanUrls: fromLocal ? lanUrls() : [],
      tunnelUrl: readTunnelUrl(),
      uptime: Math.round(process.uptime()),
      now: new Date().toISOString(),
      recentVisits: fromLocal ? recentVisits
        .filter(v => now - v.t < 5 * 60 * 1000)
        .map(v => ({ t: v.t, ip: v.ip, path: v.path })) : []
    });
  }
  // 客户端心跳：刷新 lastSeen（服务端据此判断在线/该不该 AI 托管）
  if (p === '/api/ping') {
    const code = String(url.searchParams.get('code') || '').trim().toUpperCase();
    const room = rooms.get(code);
    const participant = findParticipant(room, String(url.searchParams.get('id') || ''), String(url.searchParams.get('token') || ''));
    if (!room || !participant) return sendJson(res, 404, { ok: false, error: '房间或玩家不存在' });
    const wasOnline = playerOnline(participant.member);
    participant.member.lastSeen = Date.now();
    if (!wasOnline) pushRoom(room); // 从离线恢复：让其他人立刻看到“在线”
    return sendJson(res, 200, {
      ok: true,
      now: Date.now(),
      role: participant.role,
      screen: room.phase === 'lobby' ? 'lobby' : 'game'
    });
  }
  // 排障用：房间/连接状态快照（只给本机或带 DEBUG_TOKEN 的人看）
  if (p === '/api/debug/rooms') {
    const fromLocal = isSelfAddress(String((req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, ''));
    const token = String(url.searchParams.get('token') || '');
    if (!fromLocal && !(DEBUG_TOKEN && token === DEBUG_TOKEN)) {
      return sendJson(res, 403, { ok: false, error: '仅本机可访问' });
    }
    const now = Date.now();
    const list = Array.from(rooms.values()).map(room => ({
      code: room.code,
      phase: room.phase,
      players: room.players.map(x => ({
        name: x.name,
        isHost: x.id === room.hostId,
        connected: !!x.connected,
        online: playerOnline(x),
        lastSeenAgeMs: now - (x.lastSeen || 0)
      })),
      spectators: room.spectators.map(x => ({
        name: x.name,
        connected: !!x.connected,
        online: playerOnline(x),
        lastSeenAgeMs: now - (x.lastSeen || 0)
      })),
      game: room.game ? {
        phase: room.game.phase,
        round: room.game.round,
        currentSeat: room.game.currentSeat,
        version: room.game.version,
        deckCount: room.game.deck.length,
        logLength: room.game.log.length
      } : null,
      streams: room.streams.size,
      aiTimerAgeMs: room.aiTimer ? now - room.aiTimer : null
    }));
    return sendJson(res, 200, { ok: true, now, rooms: list });
  }
  if (p === '/api/stream') return handleStream(req, res, url);
  if (p === '/api/state') {
    // 供调试/轮询兜底：返回某个玩家（或观众）的私有视图
    const code = String(url.searchParams.get('code') || '').toUpperCase();
    const room = rooms.get(code);
    const participant = findParticipant(room, String(url.searchParams.get('id') || ''), String(url.searchParams.get('token') || ''));
    if (!room || !participant) return sendJson(res, 404, { ok: false, error: '房间或玩家不存在' });
    participant.member.lastSeen = Date.now(); // 轮询客户端也算在线
    const view = room.phase === 'lobby' ? lobbyView(room, participant) : gameView(room, participant);
    return sendJson(res, 200, { ok: true, view });
  }
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: '需要 POST 请求' });

  return readBody(req).then(body => {
    const remoteIp = String((req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, '');
    switch (p) {
      case '/api/create-room': {
        if (!rateAllow(remoteIp)) return sendJson(res, 429, { ok: false, error: '操作太频繁，请稍后再试' });
        const created = createRoom(body.name);
        return sendJson(res, 200, {
          ok: true, code: created.room.code, playerId: created.playerId,
          token: created.token, name: created.room.players[0].name, role: 'player'
        });
      }
      case '/api/join-room': {
        if (!rateAllow(remoteIp)) return sendJson(res, 429, { ok: false, error: '操作太频繁，请稍后再试' });
        const code = String(body.code || '').trim().toUpperCase();
        const room = rooms.get(code);
        if (!room) return sendJson(res, 200, { ok: false, error: '房间不存在，检查一下房间号' });
        const wantSpectate = String(body.mode || '') === 'spectate';
        let role = 'player';
        let note = '';
        if (wantSpectate) {
          role = 'spectator';
        } else if (room.phase !== 'lobby') {
          role = 'spectator';
          note = '游戏已经开始了，你已进入观战席';
        } else if (room.players.length >= MAX_PLAYERS) {
          role = 'spectator';
          note = '玩家已满（最多 4 人），你已进入观战席';
        }
        if (role === 'spectator' && room.spectators.length >= MAX_SPECTATORS) {
          return sendJson(res, 200, { ok: false, error: '观战席也满了（最多 ' + MAX_SPECTATORS + ' 人）' });
        }
        const name = uniqueName(room, cleanName(body.name));
        const id = randomId(6);
        const token = randomId(16);
        const member = { id, name, token, connected: false, lastSeen: Date.now() };
        if (role === 'player') room.players.push(member);
        else room.spectators.push(member);
        pushRoom(room); // 让房间里的人立刻看到新成员
        return sendJson(res, 200, { ok: true, code, playerId: id, token, name, role, note });
      }
      case '/api/rejoin': {
        const code = String(body.code || '').trim().toUpperCase();
        const room = rooms.get(code);
        if (!room) return sendJson(res, 200, { ok: false, error: '房间已失效' });
        const participant = findParticipant(room, String(body.playerId || ''), String(body.token || ''));
        if (!participant) return sendJson(res, 200, { ok: false, error: '身份校验失败' });
        participant.member.connected = true;
        participant.member.lastSeen = Date.now();
        pushRoom(room);
        return sendJson(res, 200, {
          ok: true, code, role: participant.role,
          screen: room.phase === 'lobby' ? 'lobby' : 'game'
        });
      }
      case '/api/action': {
        const code = String(body.code || '').trim().toUpperCase();
        const room = rooms.get(code);
        if (!room) return sendJson(res, 200, { ok: false, error: '房间不存在' });
        const participant = findParticipant(room, String(body.playerId || ''), String(body.token || ''));
        if (!participant) return sendJson(res, 200, { ok: false, error: '身份校验失败，请重新加入房间' });
        participant.member.lastSeen = Date.now();
        const result = applyAction(room, participant, body.action || {});
        if (result.ok) pushRoom(room);
        return sendJson(res, 200, result);
      }
      default:
        return sendJson(res, 404, { ok: false, error: '接口不存在' });
    }
  }).catch(err => sendJson(res, 400, { ok: false, error: err.message || '请求错误' }));
}

function handleStream(req, res, url) {
  const code = String(url.searchParams.get('code') || '').toUpperCase();
  const participantId = String(url.searchParams.get('id') || '');
  const token = String(url.searchParams.get('token') || '');
  const room = rooms.get(code);
  const participant = findParticipant(room, participantId, token);
  if (!room || !participant) {
    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: '身份校验失败' }));
    return;
  }
  const member = participant.member;
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.write('retry: 2000\n\n');
  // 长连接：禁止 Nagle 缓冲、关闭 socket 空闲超时（云端反向代理/隧道后面更稳）
  try {
    if (res.socket) {
      res.socket.setNoDelay(true);
      res.socket.setTimeout(0);
    }
  } catch (e) { /* ignore */ }

  const set = room.streams.get(member.id) || new Set();
  set.add(res);
  room.streams.set(member.id, set);
  const wasConnected = member.connected;
  member.connected = true;
  member.lastSeen = Date.now();
  room.updatedAt = Date.now();

  // 先给本人推一份当前视图
  const view = room.phase === 'lobby' ? lobbyView(room, participant) : gameView(room, participant);
  sendEvent(res, { t: 'state', s: view });
  if (!wasConnected) pushRoom(room);

  let heartbeat = null;
  let closed = false;
  function cleanup() {
    if (closed) return;
    closed = true;
    if (heartbeat) clearInterval(heartbeat);
    set.delete(res);
    if (set.size === 0) {
      room.streams.delete(member.id);
      // 可能已经被移除了
      const still = findMember(room.players, member.id) || findMember(room.spectators, member.id);
      if (still) still.connected = false;
      room.updatedAt = Date.now();
      pushRoom(room);
    }
  }

  // 心跳别太长：云端/隧道代理通常十几秒没数据就断开，3 秒一次最稳；
  // 写失败说明连接已经死了，立即清理，避免“显示在线却卡住”
  heartbeat = setInterval(() => {
    try {
      res.write(': hb\n\n');
    } catch (e) {
      cleanup();
    }
  }, 3000);

  res.on('error', cleanup);
  req.on('close', cleanup);
}

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }
  let rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  if (!rel) rel = 'index.html';
  if (rel.split(/[\\/]/).indexOf('..') !== -1) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }
  const filePath = path.join(PUBLIC_DIR, rel);
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
}

const server = http.createServer((req, res) => {
  let url;
  try {
    url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  } catch (e) {
    res.writeHead(400); res.end('Bad Request'); return;
  }

  // 访问日志：手机连上来时窗口里会打印「📱 外部设备」，方便排查联机问题
  const remote = String((req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, '');
  // 注意：本机用局域网 IP 访问（比如电脑自己打开 http://192.168.x.x:8123 自测）也算「本机」，
  // 否则会在大厅里误报「已检测到手机访问」
  const fromLocal = isSelfAddress(remote);
  // 心跳 / 轮询每次都会打日志，默认不刷屏（需要时用 LOG_VERBOSE=1 打开）
  const quiet = url.pathname === '/api/ping' || url.pathname === '/api/state';
  if (!/\.(css|js|ico|png|jpg|svg)$/i.test(url.pathname) && (!quiet || process.env.LOG_VERBOSE === '1')) {
    const time = new Date().toTimeString().slice(0, 8);
    const who = fromLocal ? '本机' : '📱 外部设备 ' + remote;
    console.log('[' + time + '] ' + who + '  ' + req.method + ' ' + url.pathname + (url.search || ''));
    if (!fromLocal && !quiet) {
      recentVisits.push({ t: Date.now(), ip: remote, path: url.pathname });
      if (recentVisits.length > 40) recentVisits.shift();
    }
  }
  // 只把出错的请求额外记一条（带状态码），正常请求不重复刷屏
  res.on('finish', () => {
    if (res.statusCode < 400) return;
    const time = new Date().toTimeString().slice(0, 8);
    console.log('[' + time + '] ⚠️ ' + req.method + ' ' + url.pathname + ' -> ' + res.statusCode);
  });

  if (url.pathname === '/check') {
    try { handleApi(req, res, url); }
    catch (e) { res.writeHead(500); res.end('error'); }
    return;
  }
  // 邀请链接路径形式：/room/XXXX → 跳到 /?room=XXXX（保留 k=密码）
  // （用跳转而不是直接返回首页：否则页面在子路径下，engine.js/style.css 等相对路径会 404）
  const roomPathMatch = url.pathname.match(/^\/room\/([A-Za-z0-9]{2,10})\/?$/);
  if (roomPathMatch) {
    const pass = String(url.searchParams.get('k') || '').trim().toUpperCase();
    let location = '/?room=' + encodeURIComponent(roomPathMatch[1].toUpperCase());
    if (pass) location += '&k=' + encodeURIComponent(pass);
    res.writeHead(302, { Location: location });
    res.end();
    return;
  }
  if (url.pathname.startsWith('/api/')) {
    try { handleApi(req, res, url); }
    catch (e) { sendJson(res, 500, { ok: false, error: '服务器内部错误' }); }
    return;
  }
  serveStatic(req, res, url.pathname);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error('\n❌ 端口 ' + PORT + ' 已被占用。换一个端口启动，例如：');
    console.error('   Windows PowerShell:  $env:PORT=8124; node server.js');
    console.error('   macOS / Linux:      PORT=8124 node server.js\n');
  } else {
    console.error('服务器错误：', err);
  }
  process.exit(1);
});

// 长连接（SSE）场景：放宽 HTTP 层超时，避免代理/Node 默认值提前断开连接
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;
server.requestTimeout = 0;

server.listen(PORT, '0.0.0.0', () => {
  const lines = [];
  const externalUrl = String(process.env.RENDER_EXTERNAL_URL || '').trim();
  lines.push('');
  lines.push('  🎴  情书 Love Letter —— 服务器已启动');
  lines.push('  ─────────────────────────────────────');
  if (externalUrl) {
    lines.push('  公网地址（发给朋友）： ' + externalUrl);
    lines.push('  手机/电脑直接打开这个地址就能玩，不需要同一个 WiFi。');
    lines.push('  房间大厅里也会显示邀请链接和二维码。');
  } else {
    lines.push('  本机打开：   http://127.0.0.1:' + PORT);
    const urls = lanUrls();
    if (urls.length) {
      urls.forEach((u, i) => {
        lines.push((i === 0 ? '  手机/朋友访问（同一 WiFi）： ' : '  备用地址： ') + u);
      });
    } else {
      lines.push('  ⚠️ 没找到局域网地址：电脑可能没连 WiFi/网线，手机联机需要先联网。');
    }
    lines.push('  ─────────────────────────────────────');
    lines.push('  手机连同一个 WiFi，浏览器打开上面的地址，再在大厅里输入房间号。');
    lines.push('  手机打不开？双击「放行防火墙.bat」（右键 → 以管理员身份运行）。');
    lines.push('  想要"不用开电脑"：见 DEPLOY.md（免费部署到云端，手机打开网址就能玩）。');
  }
  lines.push('  按 Ctrl+C 停止服务器。');
  lines.push('');
  console.log(lines.join('\n'));
});

// 电脑切换网络（WiFi / 热点）后局域网地址会变：定时检测，变了就提醒并把新地址推给在线房间
let lastLanSignature = lanUrls().join(' ');
setInterval(() => {
  const urls = lanUrls();
  const signature = urls.join(' ');
  if (signature === lastLanSignature) return;
  const oldSig = lastLanSignature || '（无）';
  lastLanSignature = signature;
  console.log('\n⚠️  电脑的局域网地址已变化：' + oldSig + '  →  ' + (signature || '（无）'));
  console.log('   手机请刷新页面，用大厅里显示的「新地址」重试（旧地址会一直打不开）。\n');
  rooms.forEach(room => { try { pushRoom(room); } catch (e) { /* ignore */ } });
}, 30000).unref();

// 离线托管：当前玩家掉线超过 AI_GRACE_MS 后，由 AI 代打（人类一回来就立刻停手）
setInterval(() => {
  const now = Date.now();
  rooms.forEach((room) => {
    if (room.phase !== 'playing' || !room.game) { room.aiTimer = 0; return; }
    const game = room.game;

    // 本局结束、所有人都不在线：自动开下一局，避免卡死
    if (game.phase === 'roundEnd') {
      const anyOnline = room.players.some(p => playerOnline(p));
      if (anyOnline) { room.aiTimer = 0; return; }
      if (!room.aiTimer) { room.aiTimer = now; return; }
      if (now - room.aiTimer < AI_GRACE_MS) return;
      const r = LL.nextRound(game);
      if (r.ok) {
        LL.addNote(game, '🤖 所有人离线，自动开始下一局');
        room.aiTimer = 0;
        pushRoom(room);
      }
      return;
    }
    if (game.phase !== 'playing') return;

    const current = game.players[game.currentSeat];
    if (!current) return;
    const rp = room.players.find(p => p.id === current.id);
    if (!rp) return;
    if (playerOnline(rp)) { room.aiTimer = 0; return; } // 人在线，不托管
    if (!room.aiTimer) { room.aiTimer = now; return; }
    if (now - room.aiTimer < AI_GRACE_MS) return;

    const action = LL.aiDecide(game, current.id);
    if (!action) { room.aiTimer = 0; return; }
    const name = current.name;
    const res = LL.play(game, current.id, action);
    if (!res.ok) { room.aiTimer = 0; return; }
    LL.addNote(game, '🤖 ' + name + ' 掉线，AI 代为出牌');
    room.aiTimer = 0;
    pushRoom(room);
    console.log('[AI] 房间 ' + room.code + '：' + name + ' 离线，AI 已代打');
  });
}, AI_TICK_MS).unref();

// 空闲房间清理
setInterval(() => {
  const now = Date.now();
  rooms.forEach((room, code) => {
    const anyConnected = room.players.some(p => p.connected);
    if (!anyConnected && now - room.updatedAt > ROOM_IDLE_MS) {
      rooms.delete(code);
    }
  });
}, 10 * 60 * 1000).unref();

// 优雅关闭（Render / 云端重启、Ctrl+C 时）：先通知所有在线客户端，再关服务器
let shuttingDown = false;
function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('\n收到 ' + signal + '，正在关闭服务器…');
  rooms.forEach((room) => {
    for (const set of room.streams.values()) {
      for (const res of set) {
        try { sendEvent(res, { t: 'closed' }); res.end(); } catch (e) { /* ignore */ }
      }
    }
    room.streams.clear();
  });
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
