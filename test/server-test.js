/*
 * 联网服务器集成测试：
 *  - 启动真实 server.js 子进程
 *  - 创建/加入房间、开始游戏、完整打完一场（通过 HTTP API 驱动）
 *  - 每步校验「对手手牌不下发」与「16 张牌守恒」
 *  - 校验错误 token 被拒绝、非房主不能开始、SSE 首帧
 * 运行：node test/server-test.js
 */
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const LL = require('../public/engine.js');

const PORT = Number(process.env.TEST_PORT || 8199);
const BASE = 'http://127.0.0.1:' + PORT;
const ROOT = path.join(__dirname, '..');

let child = null;
let checks = 0;
function ok(cond, msg) { checks++; if (!cond) throw new Error('断言失败：' + msg); }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function post(pathname, body) {
  const res = await fetch(BASE + pathname, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  return res.json();
}

async function getView(p) {
  const qs = 'code=' + encodeURIComponent(p.code) +
    '&id=' + encodeURIComponent(p.playerId) +
    '&token=' + encodeURIComponent(p.token);
  const res = await fetch(BASE + '/api/state?' + qs);
  const j = await res.json();
  ok(j.ok, '取状态应成功：' + (j.error || ''));
  return j.view;
}

async function waitHealth(timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(BASE + '/api/health');
      if (res.ok) return true;
    } catch (e) { /* 还没起来 */ }
    await sleep(120);
  }
  return false;
}

/** 不依赖私有信息，从视图里挑一个合法动作（模拟人类玩家） */
function pickAction(view) {
  const hand = view.yourHand;
  let idxs = hand.map((c, i) => i);
  if (view.countessForced) idxs = idxs.filter(i => hand[i].value === 7);
  const idx = idxs[Math.floor(Math.random() * idxs.length)];
  const card = hand[idx];
  const info = LL.CARD_INFO[card.value];
  let targetId;
  if (info.needTarget) {
    const legal = view.players.filter(p => !p.out && (p.id === view.you.id ? info.allowSelf : !p.protected));
    if (legal.length) targetId = legal[Math.floor(Math.random() * legal.length)].id;
  }
  const action = { type: 'play', cardIndex: idx };
  if (targetId) action.targetId = targetId;
  if (info.guess) action.guess = 2 + Math.floor(Math.random() * 7);
  return action;
}

function checkCardsTotal(view) {
  const n = view.deckCount + view.discards.length + view.setAside.length + view.burnedCount +
    view.players.reduce((a, p) => a + p.handCount, 0);
  ok(n === 16, '牌数守恒应为 16，实际 ' + n);
}

async function testSse(host) {
  const controller = new AbortController();
  const qs = 'code=' + encodeURIComponent(host.code) +
    '&id=' + encodeURIComponent(host.playerId) +
    '&token=' + encodeURIComponent(host.token);
  const res = await fetch(BASE + '/api/stream?' + qs, { signal: controller.signal });
  ok(res.ok, 'SSE 应建立连接');
  ok((res.headers.get('content-type') || '').indexOf('text/event-stream') === 0, 'SSE content-type 正确');
  const reader = res.body.getReader();
  let buf = '';
  let msg = null;
  for (let i = 0; i < 20 && !msg; i++) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += Buffer.from(value).toString('utf8');
    const idx = buf.indexOf('data: ');
    const end = buf.indexOf('\n\n', idx);
    if (idx >= 0 && end > idx) {
      msg = JSON.parse(buf.slice(idx + 6, end));
    }
  }
  ok(msg && msg.t === 'state' && msg.s, 'SSE 首帧为 state');
  controller.abort();
  try { await reader.cancel(); } catch (e) { /* ignore */ }
}

/** 用 HTTP API 打完一整场，返回最终视图 */
async function playFullGame(players, label) {
  const targetTokens = players.length === 2 ? 7 : players.length === 3 ? 5 : 4;
  let steps = 0;
  let rounds = 0;
  let lastView = null;
  while (steps++ < 4000) {
    const baseView = await getView(players[0]);
    lastView = baseView;
    if (baseView.phase === 'gameEnd') break;

    if (baseView.phase === 'roundEnd') {
      checkCardsTotal(baseView);
      // 结算时公开所有手牌
      baseView.players.forEach(p => {
        ok(Array.isArray(p.cards), '结算时应公开手牌');
      });
      const r = await post('/api/action', { ...players[0], action: { type: 'next-round' } });
      ok(r.ok, '下一局应成功：' + (r.error || ''));
      rounds++;
      continue;
    }
    if (baseView.phase !== 'playing') throw new Error('意外阶段：' + baseView.phase);

    checkCardsTotal(baseView);

    const isHostTurn = baseView.currentPlayerId === players[0].playerId;
    const actor = isHostTurn ? players[0] : players[players.findIndex(p => p.playerId === baseView.currentPlayerId)];
    ok(actor, '应能找到当前玩家');

    const view = await getView(actor);
    ok(view.phase === 'playing', '当前阶段应为 playing');
    ok(view.canAct === true, '当前玩家应能行动');
    ok(Array.isArray(view.yourHand) && view.yourHand.length >= 1, '自己的手牌可见');

    // 私有信息：其他玩家手牌必须为空
    view.players.forEach(p => {
      if (p.id !== view.you.id) ok(p.cards === null, '对手手牌必须隐藏');
    });

    const action = pickAction(view);
    const r = await post('/api/action', { ...actor, action });
    ok(r.ok, '出牌应成功：' + (r.error || '') + ' / ' + JSON.stringify(action));
    steps++;
  }
  const finalView = await getView(players[0]);
  ok(finalView.phase === 'gameEnd', '最终应结束');
  const champ = finalView.players.find(p => p.id === finalView.gameWinnerId);
  ok(champ, '应有冠军');
  ok(champ.tokens === targetTokens, '冠军爱心数应为 ' + targetTokens + '，实际 ' + champ.tokens);
  console.log(`  ${label}：${rounds} 局结束，${steps} 次操作 ✅`);
  return finalView;
}

async function main() {
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    // AI 托管在集成测试里关掉（拉长离线判定 + 托管宽限期），避免 AI 抢走测试玩家的回合
    env: Object.assign({}, process.env, {
      PORT: String(PORT),
      PRESENCE_MS: '6000',
      AI_GRACE_MS: '20000',
      AI_TICK_MS: '1000'
    }),
    stdio: 'ignore'
  });
  try {
    ok(await waitHealth(10000), '服务器应在 10 秒内启动');

    /* ---------- 房间与权限 ---------- */
    const c1 = await post('/api/create-room', { name: '房主' });
    ok(c1.ok && c1.code, '创建房间应成功');
    ok(c1.role === 'player', '创建者角色是玩家');
    const host = { code: c1.code, playerId: c1.playerId, token: c1.token };

    const j1 = await post('/api/join-room', { code: c1.code, name: '玩家B' });
    ok(j1.ok && j1.role === 'player', '玩家B 加入应成功（玩家）');
    const p2 = { code: j1.code, playerId: j1.playerId, token: j1.token };

    // 房主 / 普通玩家的大厅视图
    const lobbyHost = await getView(host);
    ok(lobbyHost.screen === 'lobby', '应处于大厅');
    ok(lobbyHost.players.length === 2, '大厅有 2 人');
    ok(lobbyHost.canStart === true, '房主可以开始');
    ok(lobbyHost.you.role === 'player', '房主角色是玩家');
    const lobbyGuest = await getView(p2);
    ok(lobbyGuest.canStart === false, '非房主不能开始');
    ok(lobbyGuest.spectator === false, '普通玩家不是观众');
    ok(Array.isArray(lobbyGuest.spectators) && lobbyGuest.spectators.length === 0, '大厅应带观战席列表');

    // 大厅阶段主动选「观战」
    const s1 = await post('/api/join-room', { code: c1.code, name: '观众A', mode: 'spectate' });
    ok(s1.ok && s1.role === 'spectator', '可以选择观战进入观战席');
    const spec1 = { code: s1.code, playerId: s1.playerId, token: s1.token };
    const lobbySpec = await getView(spec1);
    ok(lobbySpec.screen === 'lobby' && lobbySpec.spectator === true, '观众大厅视图 spectator=true');
    ok(lobbySpec.you.role === 'spectator', '观众角色正确');
    ok(lobbySpec.canStart === false, '观众不能开始游戏');
    const lobbyHost2 = await getView(host);
    ok(lobbyHost2.spectators.length === 1, '大厅应显示 1 名观众');

    const badState = await fetch(BASE + '/api/state?code=' + host.code + '&id=' + host.playerId + '&token=wrong');
    ok(badState.status === 404, '错误 token 应被拒绝');

    // 非房主开始 → 失败
    let r = await post('/api/action', { ...p2, action: { type: 'start' } });
    ok(r.ok === false, '非房主不能开始游戏');

    // 错误 token 操作 → 失败
    r = await post('/api/action', { ...host, token: 'wrong', action: { type: 'start' } });
    ok(r.ok === false, '错误 token 不能操作');

    // 房主开始
    r = await post('/api/action', { ...host, action: { type: 'start' } });
    ok(r.ok, '房主开始游戏');

    const v2 = await getView(host);
    ok(v2.screen === 'game', '进入牌桌');
    ok(v2.players.length === 2, '2 名玩家');
    ok(v2.targetTokens === 7, '2 人局目标 7 枚爱心');

    /* ---------- 观战席：游戏开始后加入 / 观战权限 ---------- */
    // 游戏开始后再加入：自动进观战席
    const s2 = await post('/api/join-room', { code: c1.code, name: '迟到的人' });
    ok(s2.ok && s2.role === 'spectator', '游戏开始后加入自动进观战席');
    ok(typeof s2.note === 'string' && s2.note.indexOf('观战') !== -1, '应提示已进入观战席: ' + s2.note);
    const spec2 = { code: s2.code, playerId: s2.playerId, token: s2.token };

    // 观众的游戏视图：看不到任何手牌，也不能操作
    const specView = await getView(spec1);
    ok(specView.screen === 'game' && specView.spectator === true, '观众进入牌桌视图（观战）');
    ok(Array.isArray(specView.yourHand) && specView.yourHand.length === 0, '观众没有手牌');
    ok(specView.players.every(p => p.cards === null), '观众看不到任何玩家手牌');
    ok(specView.canAct === false, '观众不能行动');
    const specAct = await post('/api/action', { ...spec1, action: { type: 'play', cardIndex: 0 } });
    ok(specAct.ok === false, '观众出牌会被拒绝');

    // 观众可以重连
    const specRe = await post('/api/rejoin', { code: c1.code, playerId: spec1.playerId, token: spec1.token });
    ok(specRe.ok && specRe.role === 'spectator', '观众可以重连');

    // 房主可以移除观众（游戏中也可以，因为不影响对局）
    let kickSpec = await post('/api/action', { ...host, action: { type: 'kick', targetId: spec2.playerId } });
    ok(kickSpec.ok, '房主可以移除观众');
    const kickedSpec = await fetch(BASE + '/api/state?code=' + c1.code + '&id=' + spec2.playerId + '&token=' + spec2.token);
    ok(kickedSpec.status === 404, '被移除的观众身份立即失效');

    /* ---------- 客户端心跳 /api/ping ---------- */
    {
      const ping = await fetch(BASE + '/api/ping?code=' + c1.code + '&id=' + host.playerId + '&token=' + host.token).then(x => x.json());
      ok(ping.ok === true, '/api/ping 正常玩家应返回 ok');
      ok(ping.screen === 'game', '/api/ping 应带当前界面');
      const pingBad = await fetch(BASE + '/api/ping?code=' + c1.code + '&id=' + host.playerId + '&token=wrong');
      ok(pingBad.status === 404, '/api/ping 错误 token 应返回 404');
      const pingKicked = await fetch(BASE + '/api/ping?code=' + c1.code + '&id=' + spec2.playerId + '&token=' + spec2.token);
      ok(pingKicked.status === 404, '/api/ping 已被移除的观众应返回 404');
      const pingSpec = await fetch(BASE + '/api/ping?code=' + c1.code + '&id=' + spec1.playerId + '&token=' + spec1.token).then(x => x.json());
      ok(pingSpec.ok === true && pingSpec.role === 'spectator', '/api/ping 观众也能用');
    }

    await testSse(host);

    /* ---------- 联机自检接口 & 本机访问过滤 ---------- */
    const net1 = await fetch(BASE + '/api/net').then(x => x.json());
    ok(net1.ok === true, '/api/net 应返回 ok');
    ok(net1.port === PORT, '/api/net 端口正确');
    ok(Array.isArray(net1.lanUrls), '/api/net 应返回 lanUrls 数组');
    ok(Array.isArray(net1.recentVisits), '/api/net 应返回 recentVisits 数组');
    ok(typeof net1.uptime === 'number', '/api/net 应返回 uptime');
    ok(net1.recentVisits.length === 0, '回环访问不应记为外部访问');

    const checkRes = await fetch(BASE + '/check');
    const checkHtml = await checkRes.text();
    ok(checkRes.status === 200, '/check 自检页应返回 200');
    ok(checkHtml.indexOf('网络已连通') !== -1, '/check 应显示网络已连通');

    // 排障接口：本机可访问，能看到房间/连接快照
    {
      const dbg = await fetch(BASE + '/api/debug/rooms').then(x => x.json());
      ok(dbg.ok === true && Array.isArray(dbg.rooms), '/api/debug/rooms 应返回房间列表');
      const roomInfo = dbg.rooms.find(r => r.code === c1.code);
      ok(roomInfo, '排障接口应包含当前房间');
      ok(roomInfo.players.length === 2, '排障接口应列出玩家');
      ok(typeof roomInfo.players[0].lastSeenAgeMs === 'number', '排障接口应给出 lastSeen 年龄');
      ok(Array.isArray(roomInfo.spectators) && roomInfo.spectators.length === 1, '排障接口应列出观众');
    }

    // 用本机局域网 IP 访问（模拟"电脑自己用局域网地址自测"）不应被当成外部设备
    const lanIps = Object.values(os.networkInterfaces()).flat()
      .filter(i => i && i.family === 'IPv4' && !i.internal)
      .map(i => i.address);
    if (lanIps.length) {
      let reachedLan = false;
      try {
        await fetch('http://' + lanIps[0] + ':' + PORT + '/check', { signal: AbortSignal.timeout(3000) });
        reachedLan = true;
      } catch (e) { /* 有些网络策略下本机访问自己的 LAN IP 会失败，跳过 */ }
      if (reachedLan) {
        const net2 = await fetch(BASE + '/api/net').then(x => x.json());
        ok(!net2.recentVisits.some(v => lanIps.indexOf(v.ip) !== -1),
          '本机用局域网 IP 访问不应被记为外部设备: ' + JSON.stringify(net2.recentVisits));
      }
    }

    /* ---------- 远程联机地址（.tunnel-url） ---------- */
    {
      const tunnelFile = path.join(ROOT, '.tunnel-url');
      let saved = null;
      try { saved = fs.readFileSync(tunnelFile, 'utf8'); } catch (e) { /* 没有旧文件 */ }
      try {
        const before = await fetch(BASE + '/api/net').then(x => x.json());
        ok(before.tunnelUrl === null || typeof before.tunnelUrl === 'string', '/api/net 应返回 tunnelUrl 字段');
        fs.writeFileSync(tunnelFile, 'https://demo-tunnel.serveousercontent.com\n', 'utf8');
        const netT = await fetch(BASE + '/api/net').then(x => x.json());
        ok(netT.tunnelUrl === 'https://demo-tunnel.serveousercontent.com', '.tunnel-url 应被 /api/net 读出: ' + netT.tunnelUrl);
        const gv = await getView(host);
        ok(gv.tunnelUrl === 'https://demo-tunnel.serveousercontent.com', '游戏视图应带远程地址');
        fs.writeFileSync(tunnelFile, 'not a url\n', 'utf8');
        const netBad = await fetch(BASE + '/api/net').then(x => x.json());
        ok(netBad.tunnelUrl === null, '非法 .tunnel-url 应被忽略');
        fs.writeFileSync(tunnelFile, 'https://stale-tunnel.serveousercontent.com\n', 'utf8');
        const old = new Date(Date.now() - 10 * 60 * 1000);
        fs.utimesSync(tunnelFile, old, old);
        const netStale = await fetch(BASE + '/api/net').then(x => x.json());
        ok(netStale.tunnelUrl === null, '过期 .tunnel-url（>3 分钟未刷新）应被忽略');
      } finally {
        try {
          if (saved !== null) fs.writeFileSync(tunnelFile, saved, 'utf8');
          else fs.unlinkSync(tunnelFile);
        } catch (e) { /* ignore */ }
      }
    }

    /* ---------- 完整对局 ---------- */
    const final2 = await playFullGame([host, p2], '2 人局');

    // 房主重开
    r = await post('/api/action', { ...host, action: { type: 'restart' } });
    ok(r.ok, '房主可以再来一局');
    const restarted = await getView(host);
    ok(restarted.phase === 'playing' && restarted.round === 1, '应开始新的一局');
    ok(restarted.players.every(p => p.tokens === 0), '重开应清零爱心');

    /* ---------- 房主移除陌生人 ---------- */
    {
      const ck = await post('/api/create-room', { name: '踢人房主' });
      const hk = { code: ck.code, playerId: ck.playerId, token: ck.token };
      const gk = await post('/api/join-room', { code: ck.code, name: '蹭房的人' });
      ok(gk.ok, '蹭房的人带密码可以加入');
      // 非房主不能踢人
      let kickTry = await post('/api/action', { ...gk, action: { type: 'kick', targetId: hk.playerId } });
      ok(kickTry.ok === false, '非房主不能移除玩家');
      // 房主移除
      kickTry = await post('/api/action', { ...hk, action: { type: 'kick', targetId: gk.playerId } });
      ok(kickTry.ok, '房主可以移除玩家');
      const afterKick = await getView(hk);
      ok(afterKick.players.length === 1, '移除后大厅只剩房主');
      const kicked = await fetch(BASE + '/api/state?code=' + ck.code + '&id=' + gk.playerId + '&token=' + gk.token);
      ok(kicked.status === 404, '被移除的玩家身份立即失效');
    }

    /* ---------- 3 人局 + 房间人数上限 ---------- */
    const c2 = await post('/api/create-room', { name: '房主2' });
    const h2 = { code: c2.code, playerId: c2.playerId, token: c2.token };
    const extra = [];
    for (let i = 0; i < 3; i++) {
      const j = await post('/api/join-room', { code: c2.code, name: '路人' + (i + 1) });
      ok(j.ok, '第 ' + (i + 2) + ' 人加入');
      extra.push({ code: j.code, playerId: j.playerId, token: j.token });
    }
    const over = await post('/api/join-room', { code: c2.code, name: '多余的人' });
    ok(over.ok === true && over.role === 'spectator', '玩家满（4 人）后加入自动进观战席');

    r = await post('/api/action', { ...h2, action: { type: 'start' } });
    ok(r.ok, '4 人局开始');
    const v3 = await getView(h2);
    ok(v3.targetTokens === 4, '4 人局目标 4 枚爱心');

    await playFullGame([h2].concat(extra), '4 人局');

    /* ---------- 离线 AI 托管 ---------- */
    {
      const aiPort = PORT + 1;
      const aiBase = 'http://127.0.0.1:' + aiPort;
      const aiChild = spawn(process.execPath, ['server.js'], {
        cwd: ROOT,
        env: Object.assign({}, process.env, {
          PORT: String(aiPort),
          PRESENCE_MS: '300',
          AI_GRACE_MS: '200',
          AI_TICK_MS: '100',
          RATE_LIMIT_MAX: '1000'
        }),
        stdio: 'ignore'
      });
      try {
        let ready = false;
        for (let i = 0; i < 80; i++) {
          await sleep(100);
          try {
            const h = await fetch(aiBase + '/api/health');
            if (h.ok) { ready = true; break; }
          } catch (e) { /* 等启动 */ }
        }
        ok(ready, 'AI 测试服务器应启动');

        const aiPost = (p, b) => fetch(aiBase + p, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(b)
        }).then(x => x.json());
        const aiState = (p) => fetch(aiBase + '/api/state?code=' + p.code + '&id=' + p.playerId + '&token=' + p.token)
          .then(x => x.json()).then(j => j.view);

        const ca = await aiPost('/api/create-room', { name: 'AI房主' });
        ok(ca.ok, 'AI 测试房间创建');
        const ha = { code: ca.code, playerId: ca.playerId, token: ca.token };
        const ja = await aiPost('/api/join-room', { code: ca.code, name: 'AI玩家2' });
        ok(ja.ok, 'AI 测试第二人加入');
        const pa = { code: ja.code, playerId: ja.playerId, token: ja.token };

        const st = await aiPost('/api/action', { ...ha, action: { type: 'start' } });
        ok(st.ok, 'AI 测试局开始');

        const aiPing = (p) => fetch(aiBase + '/api/ping?code=' + p.code + '&id=' + p.playerId + '&token=' + p.token).then(x => x.json());

        // 1) 客户端心跳能让“没连 SSE 的玩家”保持在线：持续 ping 超过离线阈值+托管阈值，AI 不应出手
        const v0 = await aiState(ha);
        const beforeVersion = v0.version;
        for (let i = 0; i < 8; i++) {
          await aiPing(ha);
          await aiPing(pa);
          await sleep(120);
        }
        const vMid = await aiState(ha);
        ok(vMid.version === beforeVersion, '持续心跳期间 AI 不应代打: ' + beforeVersion + ' -> ' + vMid.version);

        // 2) 停止心跳 → 超过阈值后应由 AI 代打
        await sleep(1600);
        const v1 = await aiState(ha);
        ok(v1.version > beforeVersion, '掉线后应由 AI 出牌（版本前进）: ' + beforeVersion + ' -> ' + v1.version + '，当前玩家=' + v1.currentPlayerId);

        // AI 提示可能落在上一局战报里（新一局会清空日志），多轮询几次确认能抓到
        let noteSeen = (v1.log || []).some(l => l.indexOf('AI 代为出牌') !== -1);
        for (let i = 0; i < 10 && !noteSeen; i++) {
          await sleep(300);
          const vv = await aiState(ha);
          noteSeen = (vv.log || []).some(l => l.indexOf('AI 代为出牌') !== -1);
        }
        ok(noteSeen, '战报里应有 AI 代打提示');
      } finally {
        try { aiChild.kill(); } catch (e) { /* ignore */ }
      }
    }

    console.log('\n✅ 服务器集成测试全部通过：' + checks + ' 项断言');
  } finally {
    if (child) { try { child.kill(); } catch (e) { /* ignore */ } }
  }
}

process.on('exit', () => { if (child) { try { child.kill(); } catch (e) {} } });
process.on('SIGINT', () => { if (child) child.kill(); process.exit(1); });

main().catch(err => {
  console.error('\n❌ 测试失败：', err.message);
  console.error(err.stack);
  if (child) child.kill();
  process.exit(1);
});
