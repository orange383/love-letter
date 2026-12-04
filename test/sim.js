/*
 * 规则引擎测试：随机对局不变式 + 关键牌效场景
 * 运行：node test/sim.js
 */
'use strict';
const assert = require('assert');
const LL = require('../public/engine.js');

let checks = 0;
function ok(cond, msg) { checks++; assert.ok(cond, msg); }
function eq(a, b, msg) { checks++; assert.deepStrictEqual(a, b, msg); }

/* ---------- 工具 ---------- */
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function mkCards(values, prefix) {
  return values.map((v, i) => ({ uid: (prefix || 'z') + '_' + i + '_' + v, value: v }));
}
function mkState(n, hands, deck, currentSeat) {
  const defs = [];
  for (let i = 0; i < n; i++) defs.push({ id: 'p' + i, name: 'P' + i });
  const st = LL.createGame(defs, { rng: mulberry32(7) });
  st.round = 1; st.phase = 'playing'; st.roundResult = null; st.gameWinnerId = null;
  st.deck = mkCards(deck, 'd');
  st.discards = []; st.setAside = []; st.burned = []; st.log = [];
  st.players.forEach(p => { p.hand = []; p.out = false; p.protected = false; p.tokens = 0; });
  hands.forEach((h, i) => { st.players[i].hand = mkCards(h, 'h' + i); });
  st.currentSeat = currentSeat || 0;
  st.starterSeat = st.currentSeat;
  return st;
}
function totalCards(st) {
  let n = st.deck.length + st.discards.length + st.setAside.length + st.burned.length;
  st.players.forEach(p => { n += p.hand.length; });
  return n;
}
function allUids(st) {
  const u = [];
  st.deck.forEach(c => u.push(c.uid));
  st.discards.forEach(d => u.push(d.card.uid));
  st.setAside.forEach(c => u.push(c.uid));
  st.burned.forEach(c => u.push(c.uid));
  st.players.forEach(p => p.hand.forEach(c => u.push(c.uid)));
  return u;
}

/* ---------- 场景测试 ---------- */
console.log('▶ 场景：卫兵猜中 → 对方出局');
{
  const st = mkState(2, [[1, 2], [3]], [4, 5]);
  // 当前玩家 p0 手牌 [卫兵, 神父]，目标 p1 手牌 [男爵]，猜 3
  const r = LL.play(st, 'p0', { cardIndex: 0, targetId: 'p1', guess: 3 });
  ok(r.ok, '卫兵出牌应成功: ' + JSON.stringify(r));
  ok(st.players[1].out === true, 'p1 应出局');
  eq(st.phase, 'roundEnd', '只剩 1 人 → 本局结束');
  eq(st.players[0].tokens, 1, 'p0 得 1 枚爱心');
  // 行动反馈数据：打出者视角应看到「猜中」与出局信息
  const v = LL.getView(st, 'p0');
  ok(v.lastAction && v.lastAction.actorId === 'p0' && v.lastAction.cardValue === 1, '应记录本次行动');
  ok(v.lastActionLog.some(t => t.indexOf('猜中了') !== -1), '行动日志应包含猜中反馈: ' + JSON.stringify(v.lastActionLog));
  ok(v.lastActionLog.some(t => t.indexOf('出局') !== -1), '行动日志应包含出局反馈');
}

console.log('▶ 场景：神父偷看 → 只有打出者能看到牌面');
{
  const st = mkState(2, [[2, 3], [5]], [4, 6, 7]);
  const r = LL.play(st, 'p0', { cardIndex: 0, targetId: 'p1' });
  ok(r.ok, '神父出牌成功: ' + JSON.stringify(r));
  const v0 = LL.getView(st, 'p0');
  const v1 = LL.getView(st, 'p1');
  ok(v0.lastActionPrivate.some(t => t.indexOf('你偷看到') !== -1 && t.indexOf('王子') !== -1),
    '打出者应收到私密偷看结果: ' + JSON.stringify(v0.lastActionPrivate));
  ok(v0.lastActionLog.some(t => t.indexOf('你偷看到') !== -1), '打出者的行动日志包含偷看结果');
  ok(!v1.log.some(t => t.indexOf('你偷看到') !== -1), '对手不能看到偷看结果');
  ok(v1.lastActionLog.some(t => t.indexOf('被') !== -1 && t.indexOf('查看') !== -1), '对手应看到「被查看」提示');
  ok(v0.lastActionPrivate.length === 1, '私密日志只给当事人');
}

console.log('▶ 场景：卫兵猜错 → 无事发生');
{
  const st = mkState(2, [[1, 2], [3]], [4, 5]);
  const r = LL.play(st, 'p0', { cardIndex: 0, targetId: 'p1', guess: 5 });
  ok(r.ok, '出牌成功');
  ok(!st.players[1].out, 'p1 不出局');
  eq(st.phase, 'playing', '继续');
  eq(st.players[1].hand.length, 2, '下家已摸牌');
}

console.log('▶ 场景：伯爵夫人强制');
{
  const st = mkState(2, [[7, 6], [3]], [4, 5, 2]);
  let r = LL.play(st, 'p0', { cardIndex: 1 }); // 想打国王
  ok(!r.ok, '有伯爵夫人时必须打伯爵夫人');
  r = LL.play(st, 'p0', { cardIndex: 0 });
  ok(r.ok, '打伯爵夫人应成功');
}

console.log('▶ 场景：打出公主自杀');
{
  const st = mkState(2, [[8, 4], [3]], [4, 5]);
  const r = LL.play(st, 'p0', { cardIndex: 0 });
  ok(r.ok);
  ok(st.players[0].out, '打公主者出局');
  eq(st.players[1].tokens, 1, '对手得分');
}

console.log('▶ 场景：王子逼弃公主');
{
  const st = mkState(2, [[5, 2], [8]], [4, 5]);
  const r = LL.play(st, 'p0', { cardIndex: 0, targetId: 'p1' });
  ok(r.ok);
  ok(st.players[1].out, '被逼弃公主者出局');
  eq(st.players[0].tokens, 1, 'p0 得分');
}

console.log('▶ 场景：王子对自己（手里剩公主）');
{
  const st = mkState(2, [[5, 8], [3]], [4, 5]);
  const r = LL.play(st, 'p0', { cardIndex: 0, targetId: 'p0' });
  ok(r.ok);
  ok(st.players[0].out, '自己弃到公主出局');
}

console.log('▶ 场景：男爵比牌 / 平局');
{
  // 注意：比的是「打出男爵后剩下的那张手牌」
  const st = mkState(2, [[3, 6], [5]], [4, 2]);
  const r = LL.play(st, 'p0', { cardIndex: 0, targetId: 'p1' });
  ok(r.ok);
  ok(st.players[1].out, '牌小者出局');
}
{
  const st = mkState(2, [[3, 5], [5]], [4, 2]);
  const r = LL.play(st, 'p0', { cardIndex: 0, targetId: 'p1' });
  ok(r.ok);
  ok(!st.players[1].out && !st.players[0].out, '平局都不出局');
}

console.log('▶ 场景：国王交换手牌');
{
  const st = mkState(2, [[6, 1], [8]], [4, 2]);
  const r = LL.play(st, 'p0', { cardIndex: 0, targetId: 'p1' });
  ok(r.ok);
  eq(st.players[0].hand[0].value, 8, 'p0 拿到公主');
  eq(st.players[1].hand[0].value, 1, 'p1 拿到卫兵');
}

console.log('▶ 场景：女仆保护不可被指定');
{
  const st = mkState(3, [[4, 2], [3, 1], [5, 6]], [4, 7, 8, 2, 3, 5]);
  let r = LL.play(st, 'p0', { cardIndex: 0 }); // 打女仆
  ok(r.ok);
  // 轮到 p1，手牌 [3, 1]，尝试对 p0 用男爵
  r = LL.play(st, 'p1', { cardIndex: 0, targetId: 'p0' });
  ok(!r.ok, '不能指定有女仆保护的人');
  // 对 p2 可以
  r = LL.play(st, 'p1', { cardIndex: 0, targetId: 'p2' });
  ok(r.ok, '可以指定无保护的人');
}

/* ---------- 随机对局测试 ---------- */
console.log('▶ 随机对局：2/3/4 人各 120 局');
function randomAction(st, view, rng) {
  const player = st.players[st.currentSeat];
  let idxs = player.hand.map((c, i) => i);
  if (view.countessForced) idxs = idxs.filter(i => player.hand[i].value === 7);
  const idx = idxs[Math.floor(rng() * idxs.length)];
  const card = player.hand[idx];
  const info = LL.CARD_INFO[card.value];
  let targetId;
  if (info.needTarget) {
    const cands = st.players.filter(p => {
      if (p.out) return false;
      if (p.id === player.id) return !!info.allowSelf;
      return !p.protected;
    });
    // 没有可指定目标时，牌效作废（引擎允许不传目标）
    if (cands.length) targetId = cands[Math.floor(rng() * cands.length)].id;
  }
  let guess;
  if (info.guess) guess = 2 + Math.floor(rng() * 7);
  return { cardIndex: idx, targetId, guess };
}

[2, 3, 4].forEach(n => {
  const defs = [];
  for (let i = 0; i < n; i++) defs.push({ id: 'p' + i, name: '玩家' + i });
  const targetTokens = n === 2 ? 7 : n === 3 ? 5 : 4;
  let games = 0, rounds = 0, actions = 0;
  for (let g = 0; g < 120; g++) {
    const rng = mulberry32(g * 977 + n * 31 + 12345);
    const st = LL.createGame(defs, { rng });
    let guard = 0;
    while (st.phase !== 'gameEnd') {
      if (++guard > 5000) throw new Error('对局未收敛');
      if (st.phase === 'roundEnd') {
        // 结算面板校验
        assert.strictEqual(totalCards(st), 16, '第 ' + st.round + ' 局牌数应为 16');
        assert.strictEqual(new Set(allUids(st)).size, 16, '牌 uid 不应重复');
        assert.strictEqual(st.roundResult.hands.length, n, '结算应列出所有玩家手牌');
        if (st.roundResult.reason === 'last') {
          assert.strictEqual(LL.alivePlayers(st).length, 1, 'last 结算应只剩 1 人');
        } else {
          assert.ok(st.roundResult.detail.maxValue >= 0, '牌堆结算应有最大牌值');
        }
        // 每局结束后爱心总数应等于已结束局数 - 平局数
        const r = LL.nextRound(st);
        assert.ok(r.ok, 'nextRound 应成功');
        rounds++;
        continue;
      }
      // playing
      const view = LL.getView(st, st.players[st.currentSeat].id);
      assert.strictEqual(view.canAct, true, '当前玩家应可行动');
      // 私有信息校验
      view.players.forEach(p => {
        if (!p.isViewer) assert.strictEqual(p.cards, null, '对手手牌必须隐藏');
        else assert.deepStrictEqual(p.cards.map(c => c.value), view.yourHand.map(c => c.value));
      });
      assert.strictEqual(totalCards(st), 16, '牌数应恒为 16');
      assert.strictEqual(new Set(allUids(st)).size, 16, '牌 uid 不应重复');
      st.players.forEach(p => assert.ok(p.hand.length <= 2, '手牌不应超过 2 张'));
      const act = randomAction(st, view, rng);
      const res = LL.play(st, st.players[st.currentSeat].id, act);
      assert.ok(res.ok, '随机动作应合法: ' + JSON.stringify(res) + ' / action=' + JSON.stringify(act) + ' / hand=' + JSON.stringify(st.players[st.currentSeat].hand));
      actions++;
    }
    // 整场结束
    const winner = st.players.find(p => p.id === st.gameWinnerId);
    assert.ok(winner, '应有冠军');
    assert.strictEqual(winner.tokens, targetTokens, '冠军爱心数应达标');
    assert.ok(Math.max(...st.players.map(p => p.tokens)) === targetTokens, '不应有人超过目标');
    const v = LL.getView(st, st.players[0].id);
    assert.strictEqual(v.phase, 'gameEnd', '视图阶段应为 gameEnd');
    games++;
  }
  console.log(`  ${n} 人局：${games} 场 / ${rounds} 小局 / ${actions} 次出牌 ✅`);
});

/* ---------- 平局/弃牌裁决测试 ---------- */
console.log('▶ 场景：牌堆空 → 比手牌（含平局比弃牌）');
{
  // 3 人局：p0 [5]、p1 [5]、p2 [3, 王子] 且牌堆为空；p0 本局曾弃过伯爵夫人(7)
  const st = mkState(3, [[5], [5], [3, 5]], [], 2);
  st.deck = [];
  st.discards = [{ playerId: 'p0', card: { uid: 'x7', value: 7 } }];
  // p2 打王子对自己：弃 3，牌堆空抽不到
  const r = LL.play(st, 'p2', { cardIndex: 1, targetId: 'p2' });
  ok(r.ok, '王子出牌成功: ' + JSON.stringify(r));
  eq(st.phase, 'roundEnd', '牌堆空 → 结算');
  eq(st.roundResult.reason, 'deck', '按牌堆结算');
  eq(st.roundResult.detail.maxValue, 5, '最高牌 5');
  eq(st.roundResult.tieBreak, 'discard', '平局应比弃牌');
  eq(st.players[0].tokens, 1, '弃过最大牌的人得分');
}

console.log('▶ 场景：无合法目标时牌效作废（不会卡死）');
{
  // 2 人局，p0 有女仆保护，p1 手上只有卫兵和神父（都需要目标）
  const st = mkState(2, [[4], [1, 2]], [3, 4, 5], 1);
  st.players[0].protected = true;
  const r = LL.play(st, 'p1', { cardIndex: 0, guess: 5 });
  ok(r.ok, '无目标时应允许打出并作废: ' + JSON.stringify(r));
  ok(st.players[0].out !== true, '没有误伤');
}

console.log('▶ 场景：getView 结算时公开所有手牌');
{
  const st = mkState(2, [[8, 4], [3]], [4, 5]);
  LL.play(st, 'p0', { cardIndex: 0 }); // 打公主 → 直接出局，p1 赢
  const v = LL.getView(st, 'p0');
  eq(v.phase, 'roundEnd');
  v.players.forEach(p => ok(Array.isArray(p.cards), '结算时手牌公开'));
  ok(v.gameWinnerId === null, '还没整场结束');
}

console.log('▶ 托管 AI：2/3/4 人各 40 场全自动对局');
[2, 3, 4].forEach(n => {
  const defs = [];
  for (let i = 0; i < n; i++) defs.push({ id: 'p' + i, name: 'AI' + i });
  for (let g = 0; g < 40; g++) {
    const rng = mulberry32(g * 31 + n * 7 + 99);
    const st = LL.createGame(defs, { rng });
    let guard = 0;
    while (st.phase !== 'gameEnd') {
      if (++guard > 5000) throw new Error('AI 对局未收敛');
      if (st.phase === 'roundEnd') { LL.nextRound(st); continue; }
      const current = st.players[st.currentSeat];
      const action = LL.aiDecide(st, current.id);
      ok(action, 'AI 应该给出动作（' + current.name + '）');
      ok(Number.isInteger(action.cardIndex), 'AI 动作应带 cardIndex');
      const res = LL.play(st, current.id, action);
      ok(res.ok, 'AI 动作应合法: ' + JSON.stringify(res) + ' action=' + JSON.stringify(action));
    }
    const champ = st.players.find(p => p.id === st.gameWinnerId);
    ok(champ, 'AI 对局应产生冠军');
  }
  console.log(`  ${n} 人局：40 场 AI 对局全部合法 ✅`);
});

console.log('▶ 场景：AI 不会主动打公主（除非只剩公主）');
{
  // 手里有公主 + 卫兵，AI 应优先打卫兵
  const st = mkState(2, [[8, 1], [3]], [4, 5, 6]);
  const action = LL.aiDecide(st, 'p0');
  ok(action && action.cardIndex === 1, 'AI 应选择卫兵而不是公主: ' + JSON.stringify(action));
  const r = LL.play(st, 'p0', action);
  ok(r.ok, 'AI 动作合法');
}

console.log('▶ 场景：AI 遵守伯爵夫人强制规则');
{
  const st = mkState(2, [[7, 6], [3]], [4, 5]);
  const action = LL.aiDecide(st, 'p0');
  ok(action && st.players[0].hand[action.cardIndex].value === 7, 'AI 应打伯爵夫人: ' + JSON.stringify(action));
  ok(LL.play(st, 'p0', action).ok, 'AI 动作合法');
}

console.log('▶ 场景：addNote 会写进战报');
{
  const st = mkState(2, [[1, 2], [3]], [4, 5]);
  LL.addNote(st, '🤖 测试提示');
  ok(LL.getView(st, 'p0').log.indexOf('🤖 测试提示') !== -1, 'addNote 应出现在日志里');
}

console.log('\n✅ 全部通过：' + checks + ' 项断言');
