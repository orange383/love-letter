/*!
 * 情书 Love Letter —— 规则引擎（零依赖）
 * 同时支持：Node.js require('./public/engine.js') 与 浏览器 window.LLEngine
 *
 * 规则版本：2–4 人基础版
 *  - 16 张牌：卫兵x5、神父x2、男爵x2、女仆x2、王子x2、国王x1、伯爵夫人x1、公主x1
 *  - 2 人局：开局明置 3 张移出游戏，各摸 1 张
 *  - 3/4 人局：开局暗置 1 张移出游戏，各摸 1 张
 *  - 每回合摸 1 张、打 1 张；牌堆摸完时比手牌大小
 *  - 2 人 7 枚爱心 / 3 人 5 枚 / 4 人 4 枚 获胜
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LLEngine = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var CARD_INFO = {
    1: { name: '卫兵', icon: '🗡️', count: 5, needTarget: true, allowSelf: false, guess: true,
         desc: '指定一名玩家并猜他的牌（2–8），猜中则他出局。' },
    2: { name: '神父', icon: '🔮', count: 2, needTarget: true, allowSelf: false, guess: false,
         desc: '秘密查看一名玩家的手牌。' },
    3: { name: '男爵', icon: '⚖️', count: 2, needTarget: true, allowSelf: false, guess: false,
         desc: '与一名玩家秘密比手牌，牌面小者出局。' },
    4: { name: '女仆', icon: '🛡️', count: 2, needTarget: false, allowSelf: false, guess: false,
         desc: '到你下个回合开始前，其他玩家不能指定你。' },
    5: { name: '王子', icon: '🤴', count: 2, needTarget: true, allowSelf: true, guess: false,
         desc: '指定一名玩家（可自己）弃掉手牌重抽一张；弃到公主则出局。' },
    6: { name: '国王', icon: '👑', count: 1, needTarget: true, allowSelf: false, guess: false,
         desc: '与一名玩家交换手牌。' },
    7: { name: '伯爵夫人', icon: '💃', count: 1, needTarget: false, allowSelf: false, guess: false,
         desc: '手上有国王或王子时，必须打出此牌。' },
    8: { name: '公主', icon: '👸', count: 1, needTarget: false, allowSelf: false, guess: false,
         desc: '弃掉公主（主动或被迫）立即出局。' }
  };

  var CARD_ORDER = [1, 2, 3, 4, 5, 6, 7, 8];
  var GUESSABLE = [2, 3, 4, 5, 6, 7, 8]; // 卫兵不能猜卫兵

  function cardName(v) { return CARD_INFO[v] ? CARD_INFO[v].name : '无手牌'; }

  function shuffle(list, rng) {
    var a = list.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  function buildDeck() {
    var deck = [];
    for (var i = 0; i < CARD_ORDER.length; i++) {
      var v = CARD_ORDER[i];
      for (var k = 0; k < CARD_INFO[v].count; k++) {
        deck.push({ uid: 'c' + v + '_' + k, value: v });
      }
    }
    return deck; // 16 张
  }

  function handValue(p) { return p.hand.length ? p.hand[0].value : 0; }

  function findPlayer(state, id) {
    if (!id) return null;
    for (var i = 0; i < state.players.length; i++) if (state.players[i].id === id) return state.players[i];
    return null;
  }

  function alivePlayers(state) {
    return state.players.filter(function (p) { return !p.out; });
  }

  /** 某张牌当前可指定的合法目标 id 列表（无目标牌返回空） */
  function legalTargets(state, actor, value) {
    var info = CARD_INFO[value];
    if (!info || !info.needTarget) return [];
    return state.players.filter(function (p) {
      if (p.out) return false;
      if (p.id === actor.id) return !!info.allowSelf;
      return !p.protected;
    }).map(function (p) { return p.id; });
  }

  function addLog(state, text, to) {
    state.log.push(to ? { text: text, to: to } : { text: text });
    if (state.log.length > 400) state.log.splice(0, state.log.length - 400);
  }

  /** 开始一局新牌局（所有玩家保留爱心数） */
  function startRound(state, starterSeat) {
    state.round += 1;
    state.phase = 'playing';
    state.roundResult = null;
    state.lastAction = null;
    state.deck = shuffle(buildDeck(), state.rng);
    state.discards = [];
    state.setAside = [];
    state.burned = [];
    state.log = [];
    state.players.forEach(function (p) { p.hand = []; p.out = false; p.protected = false; });

    var n = state.players.length;
    if (n === 2) {
      // 2 人局：明置 3 张移出游戏
      state.setAside = state.deck.splice(0, 3);
    } else {
      // 3/4 人局：暗置 1 张移出游戏
      state.burned = [state.deck.shift()];
    }
    state.players.forEach(function (p) { p.hand.push(state.deck.shift()); });

    state.currentSeat = ((starterSeat % n) + n) % n;
    state.starterSeat = state.currentSeat;
    addLog(state, '—— 第 ' + state.round + ' 局开始 ——');
    addLog(state, state.players[state.currentSeat].name + ' 先手');
    beginTurn(state);
  }

  /** 当前玩家开始回合：解除自身女仆保护、摸一张牌；牌堆空则本局结束 */
  function beginTurn(state) {
    var p = state.players[state.currentSeat];
    p.protected = false;
    if (state.deck.length === 0) { endRoundByDeck(state); return; }
    p.hand.push(state.deck.shift());
    state.version += 1;
  }

  function nextAliveSeat(state, from) {
    var n = state.players.length;
    for (var k = 1; k <= n; k++) {
      var s = (from + k) % n;
      if (!state.players[s].out) return s;
    }
    return from;
  }

  function eliminate(state, p, reason) {
    if (!p || p.out) return;
    p.out = true;
    p.protected = false;
    if (p.hand.length) {
      p.hand.forEach(function (c) { state.discards.push({ playerId: p.id, card: c }); });
      p.hand = [];
    }
    addLog(state, '💔 ' + p.name + ' 出局（' + reason + '）');
  }

  /** 某玩家本局弃掉的最高牌（平局判定用） */
  function highestDiscard(state, playerId) {
    var m = 0;
    for (var i = 0; i < state.discards.length; i++) {
      var d = state.discards[i];
      if (d.playerId === playerId && d.card.value > m) m = d.card.value;
    }
    return m;
  }

  function endRoundByDeck(state) {
    endRound(state, { reason: 'deck' });
  }

  /** 结算本局：加分、判定整场胜负、生成结算面板数据 */
  function endRound(state, info) {
    state.phase = 'roundEnd';
    var alive = alivePlayers(state);
    var winnerIds = [];
    var tieBreak = null;
    var detail = { kind: info.reason === 'last' ? 'last' : 'deck' };

    if (info.reason === 'last') {
      winnerIds = alive.length === 1 ? [alive[0].id] : [];
      detail.winnerByLast = winnerIds.length === 1;
      if (alive.length === 1) addLog(state, '只剩下 ' + alive[0].name + ' 一人');
    } else {
      var maxV = 0;
      alive.forEach(function (p) { if (handValue(p) > maxV) maxV = handValue(p); });
      var top = alive.filter(function (p) { return handValue(p) === maxV; });
      detail.maxValue = maxV;
      if (top.length > 1) {
        detail.tie = true;
        var best = 0;
        top.forEach(function (p) { var h = highestDiscard(state, p.id); if (h > best) best = h; });
        detail.discardBest = best;
        var top2 = top.filter(function (p) { return highestDiscard(state, p.id) === best; });
        if (top2.length === 1) {
          tieBreak = 'discard';
          top = top2;
          addLog(state, '牌面相同，比弃牌：' + top[0].name + ' 弃过的牌最大');
        } else {
          tieBreak = 'draw';
          top = [];
        }
      }
      winnerIds = top.map(function (p) { return p.id; });
    }

    var winner = winnerIds.length === 1 ? findPlayer(state, winnerIds[0]) : null;
    if (winner) {
      winner.tokens += 1;
      state.starterSeat = winner.seat;
      addLog(state, '🏆 ' + winner.name + ' 赢得本局（' + winner.tokens + '/' + state.targetTokens + '）');
      if (winner.tokens >= state.targetTokens) {
        state.phase = 'gameEnd';
        state.gameWinnerId = winner.id;
        addLog(state, '🎉 ' + winner.name + ' 集齐 ' + state.targetTokens + ' 枚爱心，赢得整场游戏！');
      }
    } else {
      addLog(state, '本局平局，无人得分');
      state.starterSeat = (state.starterSeat + 1) % state.players.length;
    }

    state.roundResult = {
      reason: info.reason === 'last' ? 'last' : 'deck',
      winnerIds: winnerIds.slice(),
      tieBreak: tieBreak,
      detail: detail,
      hands: state.players.map(function (p) {
        return { playerId: p.id, name: p.name, cards: p.hand.slice(), out: p.out, tokens: p.tokens };
      }),
      setAside: state.setAside.slice(),
      burned: state.burned.slice()
    };
    state.version += 1;
  }

  /** 出牌。action = { cardIndex, targetId?, guess? } */
  function play(state, playerId, action) {
    if (!state || state.phase !== 'playing') return { ok: false, error: '现在不能出牌' };
    var actor = state.players[state.currentSeat];
    if (!actor) return { ok: false, error: '状态异常' };
    if (actor.id !== playerId) return { ok: false, error: '还没轮到你' };
    if (!action || !Number.isInteger(action.cardIndex)) return { ok: false, error: '操作无效' };
    if (action.cardIndex < 0 || action.cardIndex >= actor.hand.length) return { ok: false, error: '这张牌不在手里' };

    var card = actor.hand[action.cardIndex];
    var info = CARD_INFO[card.value];

    // 伯爵夫人强制规则
    var hasCountess = actor.hand.some(function (c) { return c.value === 7; });
    var hasKingOrPrince = actor.hand.some(function (c) { return c.value === 5 || c.value === 6; });
    if (hasCountess && hasKingOrPrince && card.value !== 7) {
      return { ok: false, error: '手上有伯爵夫人和国王/王子时，必须打出伯爵夫人' };
    }

    // 目标校验
    var target = null;
    if (info.needTarget) {
      var legal = legalTargets(state, actor, card.value);
      if (action.targetId) {
        target = findPlayer(state, action.targetId);
        if (!target || legal.indexOf(target.id) === -1) {
          if (!target) return { ok: false, error: '请选择目标玩家' };
          if (target.out) return { ok: false, error: '该玩家已出局' };
          if (target.id === actor.id) return { ok: false, error: '这张牌不能对自己使用' };
          return { ok: false, error: '该玩家有女仆保护，不能被指定' };
        }
      } else if (legal.length > 0) {
        return { ok: false, error: '请选择目标玩家' };
      }
      // legal.length === 0 且没给目标：没有可指定的人，牌效作废
    }

    var guess = 0;
    if (info.guess) {
      guess = Number(action.guess);
      if (!Number.isInteger(guess) || GUESSABLE.indexOf(guess) === -1) {
        return { ok: false, error: '卫兵只能猜 2–8 的牌' };
      }
    }

    // 打出
    var logStart = state.log.length;
    actor.hand.splice(action.cardIndex, 1);
    state.discards.push({ playerId: actor.id, card: card });
    addLog(state, actor.name + ' 打出【' + info.name + '】' + (target ? ' → ' + target.name : ''));

    if (info.needTarget && !target) {
      addLog(state, '没有可以指定的目标，【' + info.name + '】效果无效');
    } else {
    switch (card.value) {
      case 1: {
        var g = guess;
        if (target.hand.length === 0) {
          addLog(state, '猜牌落空（' + target.name + ' 已无手牌）');
        } else if (handValue(target) === g) {
          addLog(state, '猜中了！' + target.name + ' 是【' + cardName(g) + '】');
          eliminate(state, target, '被卫兵猜中');
        } else {
          addLog(state, '猜错了，' + target.name + ' 不是【' + cardName(g) + '】');
        }
        break;
      }
      case 2: {
        addLog(state, target.name + ' 的手牌被 ' + actor.name + ' 查看');
        if (target.hand.length) {
          addLog(state, '你偷看到 ' + target.name + ' 的手牌：【' + cardName(handValue(target)) + '】', actor.id);
        }
        break;
      }
      case 3: {
        var av = handValue(actor), bv = handValue(target);
        addLog(state, '比牌：你的【' + cardName(av) + '】(' + av + ') vs ' + target.name + ' 的【' + cardName(bv) + '】(' + bv + ')', actor.id);
        addLog(state, '比牌：你的【' + cardName(bv) + '】(' + bv + ') vs ' + actor.name + ' 的【' + cardName(av) + '】(' + av + ')', target.id);
        if (av > bv) eliminate(state, target, '男爵比牌较小');
        else if (bv > av) eliminate(state, actor, '男爵比牌较小');
        else addLog(state, '双方牌面相同，无人出局');
        break;
      }
      case 4: {
        actor.protected = true;
        addLog(state, actor.name + ' 受到女仆保护，直到下个回合开始');
        break;
      }
      case 5: {
        var thrown = target.hand.slice();
        target.hand = [];
        thrown.forEach(function (c) { state.discards.push({ playerId: target.id, card: c }); });
        addLog(state, target.name + ' 被迫弃掉【' + thrown.map(function (c) { return c.value; }).join('、') + '】');
        if (thrown.some(function (c) { return c.value === 8; })) {
          addLog(state, target.name + ' 弃到了公主');
          eliminate(state, target, '被迫弃掉公主');
        } else {
          if (state.deck.length > 0) {
            target.hand.push(state.deck.shift());
            addLog(state, target.name + ' 重新抽了一张牌');
          } else {
            addLog(state, '牌堆已空，' + target.name + ' 没有牌可抽');
          }
        }
        break;
      }
      case 6: {
        var tmp = actor.hand;
        actor.hand = target.hand;
        target.hand = tmp;
        addLog(state, actor.name + ' 与 ' + target.name + ' 交换了手牌');
        break;
      }
      case 7: break;
      case 8: {
        eliminate(state, actor, '打出了公主');
        break;
      }
      default: break;
    }
    }

    // 记录本次行动的结果（供 UI 展示反馈）
    state.lastAction = {
      actorId: playerId,
      cardValue: card.value,
      logStart: logStart,
      logEnd: state.log.length,
      targetId: target ? target.id : null,
      guess: guess || 0
    };

    // 本局是否结束？
    var remaining = alivePlayers(state);
    if (remaining.length <= 1) {
      endRound(state, { reason: 'last' });
      return { ok: true };
    }

    state.currentSeat = nextAliveSeat(state, state.currentSeat);
    beginTurn(state);
    state.version += 1;
    return { ok: true };
  }

  /** 结算面板点「下一局」 */
  function nextRound(state) {
    if (!state || state.phase !== 'roundEnd') return { ok: false, error: '现在不能开始下一局' };
    startRound(state, state.starterSeat);
    return { ok: true };
  }

  /** 往战报里追加一条提示（服务器用于 AI 托管提示） */
  function addNote(state, text) { addLog(state, text); }

  /**
   * 离线托管 AI：只根据「自己手牌 + 公开信息」做决策，返回一个合法动作
   * （不含对手手牌，避免作弊；返回 null 表示当前不能决策）
   */
  function aiDecide(state, playerId) {
    if (!state || state.phase !== 'playing') return null;
    var actor = state.players[state.currentSeat];
    if (!actor || actor.id !== playerId || !actor.hand.length) return null;

    var hand = actor.hand;
    var countessIdx = -1, hasPrincess = false;
    hand.forEach(function (c, i) { if (c.value === 7) countessIdx = i; if (c.value === 8) hasPrincess = true; });
    var hasKingPrince = hand.some(function (c) { return c.value === 5 || c.value === 6; });

    // 伯爵夫人强制
    if (countessIdx !== -1 && hasKingPrince) return { cardIndex: countessIdx };

    var opponents = state.players.filter(function (p) { return !p.out && p.id !== actor.id; });
    var oppCount = opponents.length;

    function otherValue(i) {
      for (var k = 0; k < hand.length; k++) { if (k !== i) return hand[k].value; }
      return 0;
    }

    function legalFor(v) {
      var info = CARD_INFO[v];
      if (!info.needTarget) return [];
      return legalTargets(state, actor, v);
    }

    var scored = hand.map(function (c, i) {
      var v = c.value;
      var info = CARD_INFO[v];
      var other = otherValue(i);
      var legal = legalFor(v);
      var canTarget = !info.needTarget || legal.length > 0 || (info.allowSelf);
      var score = 0;
      switch (v) {
        case 1: score = oppCount > 0 ? 6 : 1; break;                    // 卫兵：拿信息/博出局
        case 2: score = oppCount > 0 ? 5 : 1; break;                    // 神父：看牌
        case 3: score = other >= 5 ? 8 : 2; break;                      // 男爵：留大牌才比
        case 4: score = other >= 6 ? 9 : 4; break;                      // 女仆：保大牌
        case 5:                                                          // 王子：让对手弃牌
          if (oppCount === 0) { score = other === 8 ? 0.5 : 2; }
          else score = 6;
          break;
        case 6: score = other <= 3 ? 6 : 1; break;                      // 国王：换掉小牌
        case 7: score = 1; break;                                       // 伯爵夫人：不被迫就留着
        case 8: score = 0; break;                                       // 公主：尽量不打
        default: score = 1;
      }
      if (!canTarget) score -= 4;                                       // 没有合法目标：效果作废
      return { i: i, v: v, score: score, legal: legal };
    });

    // 尽量不打公主（除非没得选）
    var pool = scored.filter(function (x) { return x.v !== 8; });
    if (!pool.length) pool = scored;

    var maxScore = -Infinity;
    pool.forEach(function (x) { if (x.score > maxScore) maxScore = x.score; });
    var top = pool.filter(function (x) { return x.score === maxScore; });
    var pick = top[Math.floor(Math.random() * top.length)];

    var action = { cardIndex: pick.i };
    var info = CARD_INFO[pick.v];

    if (info.needTarget) {
      var legalIds = legalTargets(state, actor, pick.v);
      if (legalIds.length) {
        var prefersOther = legalIds.filter(function (id) { return id !== actor.id; });
        var targetPool = prefersOther.length ? prefersOther : legalIds;
        action.targetId = targetPool[Math.floor(Math.random() * targetPool.length)];
      }
    }

    if (info.guess) action.guess = aiGuess(state, actor);
    return action;
  }

  /** AI 猜牌：按「还没见过的牌」里剩余数量最多的点数猜 */
  function aiGuess(state, actor) {
    var seen = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0 };
    actor.hand.forEach(function (c) { seen[c.value] = (seen[c.value] || 0) + 1; });
    state.discards.forEach(function (d) { seen[d.card.value] = (seen[d.card.value] || 0) + 1; });
    state.setAside.forEach(function (c) { seen[c.value] = (seen[c.value] || 0) + 1; });
    var best = 4, bestLeft = -1;
    for (var v = 2; v <= 8; v++) {
      var left = CARD_INFO[v].count - (seen[v] || 0);
      if (left > bestLeft) { bestLeft = left; best = v; }
    }
    return best;
  }

  /** 生成玩家视角（隐藏他人手牌） */
  function getView(state, viewerId) {
    var revealAll = state.phase !== 'playing';
    var viewer = findPlayer(state, viewerId);
    var players = state.players.map(function (p) {
      var isViewer = p.id === viewerId;
      var cards = null;
      if (revealAll || isViewer) cards = p.hand.slice();
      return {
        id: p.id,
        name: p.name,
        seat: p.seat,
        tokens: p.tokens,
        handCount: p.hand.length,
        out: p.out,
        protected: p.protected,
        isCurrent: state.phase === 'playing' && state.currentSeat === p.seat,
        isViewer: isViewer,
        isHost: !!p.isHost,
        connected: p.connected !== false,
        cards: cards
      };
    });
    var lastActionLog = [];
    var lastActionPrivate = [];
    if (state.lastAction) {
      var newLogs = state.log.slice(state.lastAction.logStart, state.lastAction.logEnd);
      lastActionLog = newLogs.filter(function (e) { return !e.to || e.to === viewerId; })
        .map(function (e) { return e.text; });
      lastActionPrivate = newLogs.filter(function (e) { return e.to && e.to === viewerId; })
        .map(function (e) { return e.text; });
    }
    return {
      phase: state.phase,
      round: state.round,
      targetTokens: state.targetTokens,
      currentPlayerId: state.phase === 'playing' ? state.players[state.currentSeat].id : null,
      deckCount: state.deck.length,
      discards: state.discards.slice(),
      setAside: state.setAside.slice(),
      burnedCount: state.burned.length,
      burned: revealAll ? state.burned.slice() : [],
      players: players,
      yourHand: viewer ? viewer.hand.slice() : [],
      yourId: viewer ? viewer.id : null,
      log: state.log.filter(function (e) { return !e.to || e.to === viewerId; })
        .map(function (e) { return e.text; }),
      lastAction: state.lastAction ? {
        actorId: state.lastAction.actorId,
        cardValue: state.lastAction.cardValue,
        targetId: state.lastAction.targetId,
        guess: state.lastAction.guess
      } : null,
      lastActionLog: lastActionLog,
      lastActionPrivate: lastActionPrivate,
      roundResult: state.roundResult,
      gameWinnerId: state.gameWinnerId,
      canAct: !!viewer && state.phase === 'playing' && state.players[state.currentSeat].id === viewerId,
      countessForced: !!viewer && viewer.hand.some(function (c) { return c.value === 7; }) &&
        viewer.hand.some(function (c) { return c.value === 5 || c.value === 6; }),
      version: state.version
    };
  }

  function createGame(defs, opts) {
    if (!Array.isArray(defs) || defs.length < 2 || defs.length > 4) {
      throw new Error('玩家人数必须是 2–4 人');
    }
    var players = defs.map(function (d, i) {
      return { id: d.id, name: d.name, seat: i, tokens: 0, hand: [], out: false, protected: false };
    });
    var state = {
      players: players,
      targetTokens: players.length === 2 ? 7 : players.length === 3 ? 5 : 4,
      deck: [], discards: [], setAside: [], burned: [],
      round: 0,
      currentSeat: 0,
      starterSeat: 0,
      phase: 'playing',
      roundResult: null,
      gameWinnerId: null,
      lastAction: null,
      log: [],
      rng: (opts && opts.rng) || Math.random,
      version: 0
    };
    startRound(state, 0);
    return state;
  }

  return {
    CARD_INFO: CARD_INFO,
    CARD_ORDER: CARD_ORDER,
    GUESSABLE: GUESSABLE,
    cardName: cardName,
    legalTargets: legalTargets,
    createGame: createGame,
    play: play,
    nextRound: nextRound,
    getView: getView,
    aiDecide: aiDecide,
    addNote: addNote,
    handValue: handValue,
    alivePlayers: alivePlayers
  };
});
