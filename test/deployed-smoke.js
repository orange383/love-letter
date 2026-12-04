#!/usr/bin/env node
/**
 * 部署冒烟测试：对任意一个「情书」服务器地址跑一遍最核心的流程
 *
 *   node test/deployed-smoke.js https://love-letter-xxxx.onrender.com
 *   node test/deployed-smoke.js http://127.0.0.1:8123
 *
 * 覆盖：静态资源 / 健康检查 / 创建房间 / 加入 / 开局 / 出牌 / 观战 / 心跳
 * 免费云端冷启动可能要 1 分钟，脚本会自动重试。
 */
'use strict';

const path = require('path');
const LL = require(path.join(__dirname, '..', 'public', 'engine.js'));

const BASE = String(process.argv[2] || '').replace(/\/+$/, '');
if (!BASE) {
  console.error('用法：node test/deployed-smoke.js <服务器地址，如 https://xxx.onrender.com>');
  process.exit(2);
}

let checks = 0;
function ok(cond, msg) {
  checks++;
  if (!cond) throw new Error('断言失败：' + msg);
  console.log('  ✅ ' + msg);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchJson(url, opts, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || 30000);
  try {
    const r = await fetch(url, Object.assign({ signal: ctrl.signal }, opts || {}));
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) { /* 非 JSON */ }
    return { status: r.status, json, text };
  } finally {
    clearTimeout(timer);
  }
}

function post(p, body, timeoutMs) {
  return fetchJson(BASE + p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {})
  }, timeoutMs || 30000).then((r) => r.json);
}

/** 等服务器唤醒（免费实例冷启动） */
async function waitHealthy(maxMs) {
  const deadline = Date.now() + (maxMs || 120000);
  let lastErr = '';
  while (Date.now() < deadline) {
    try {
      const r = await fetchJson(BASE + '/api/health', {}, 15000);
      if (r.status === 200 && r.json && r.json.ok) return r.json;
      lastErr = 'HTTP ' + r.status;
    } catch (e) {
      lastErr = (e && e.message) || String(e);
    }
    await sleep(1500);
  }
  throw new Error('服务器在限定时间内没有唤醒：' + lastErr);
}

function pickAction(view) {
  const hand = view.yourHand || [];
  ok(hand.length > 0, '当前玩家有手牌');
  for (let i = 0; i < hand.length; i++) {
    const info = LL.CARD_INFO[hand[i].value];
    if (view.countessForced && hand[i].value !== 7) continue;
    const action = { cardIndex: i };
    if (info.needTarget) {
      const legal = view.players.filter((p) => {
        if (p.out) return false;
        if (p.id === view.you.id) return !!info.allowSelf;
        return !p.protected;
      });
      if (legal.length) action.targetId = legal[0].id;
    }
    if (info.guess) action.guess = 4;
    return action;
  }
  return { cardIndex: 0 };
}

async function main() {
  console.log('\n🔎 冒烟测试目标：' + BASE + '\n');

  console.log('▶ 健康检查（冷启动最多等 2 分钟）');
  const health = await waitHealthy(120000);
  ok(health.ok === true, '/api/health 正常');

  console.log('▶ 静态资源');
  const idx = await fetchJson(BASE + '/', {}, 30000);
  ok(idx.status === 200 && idx.text.indexOf('情书') !== -1, '首页可打开');
  for (const f of ['/client.js', '/engine.js', '/qrcode.min.js', '/manifest.webmanifest', '/icon-192.png', '/sw.js']) {
    const r = await fetchJson(BASE + f, {}, 30000);
    ok(r.status === 200, '静态资源 ' + f + ' 可访问');
  }

  console.log('▶ 创建 / 加入 / 开局 / 出牌');
  const c = await post('/api/create-room', { name: '冒烟房主' });
  ok(c.ok && c.code, '创建房间成功：' + (c.code || ''));
  const host = { code: c.code, playerId: c.playerId, token: c.token };
  const j = await post('/api/join-room', { code: c.code, name: '冒烟玩家' });
  ok(j.ok && j.role === 'player', '第二人加入成功');
  const guest = { code: j.code, playerId: j.playerId, token: j.token };

  const st = await post('/api/action', Object.assign({}, host, { action: { type: 'start' } }));
  ok(st.ok, '房主开始游戏');

  const v1r = await fetchJson(BASE + '/api/state?code=' + c.code + '&id=' + c.playerId + '&token=' + c.token, {}, 30000);
  ok(v1r.json && v1r.json.ok && v1r.json.view.screen === 'game', '进入牌桌');
  const v1 = v1r.json.view;

  // 轮询到房主回合（最多 10 秒）
  let view = v1;
  const deadline = Date.now() + 10000;
  while (view.currentPlayerId !== c.playerId && Date.now() < deadline) {
    await sleep(400);
    const rr = await fetchJson(BASE + '/api/state?code=' + c.code + '&id=' + c.playerId + '&token=' + c.token, {}, 30000);
    view = rr.json.view;
  }
  ok(view.canAct === true, '轮到房主，可以出牌');
  const action = pickAction(view);
  const play = await post('/api/action', Object.assign({}, host, { action: Object.assign({ type: 'play' }, action) }));
  ok(play.ok, '出牌成功：' + JSON.stringify(action));

  console.log('▶ 观战席');
  const sp = await post('/api/join-room', { code: c.code, name: '冒烟观众' });
  ok(sp.ok && sp.role === 'spectator', '游戏中加入自动进观战席');
  const spView = await fetchJson(BASE + '/api/state?code=' + sp.code + '&id=' + sp.playerId + '&token=' + sp.token, {}, 30000);
  ok(spView.json && spView.json.ok && spView.json.view.spectator === true, '观众视图标记正确');
  ok((spView.json.view.yourHand || []).length === 0, '观众没有手牌');

  console.log('▶ 心跳');
  const ping = await fetchJson(BASE + '/api/ping?code=' + c.code + '&id=' + c.playerId + '&token=' + c.token, {}, 20000);
  ok(ping.json && ping.json.ok, '/api/ping 正常');

  console.log('\n🎉 部署冒烟测试全部通过：' + checks + ' 项断言\n');
}

main().catch((err) => {
  console.error('\n❌ 冒烟测试失败：' + (err && err.message));
  if (err && err.stack) console.error(err.stack);
  process.exit(1);
});
