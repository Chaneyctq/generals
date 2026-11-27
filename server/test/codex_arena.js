// Codex AI 对战擂台。
// 用法：node test/codex_arena.js [局数，默认 40]
const { Game } = require('../src/game');
const { generateMap } = require('../src/mapgen');
const { Bot: CodexBot } = require('../src/ai_codex');
const { Bot: HardBot } = require('../src/ai');

function play(levels, seed, maxTicks = 4000, settings = {}) {
  const n = levels.length;
  const g = new Game(generateMap(n, seed, settings), n);
  const bots = levels.map((type, p) => (
    type === 'codex'
      ? new CodexBot(p, g.width, g.height, 'hard', seed * 31 + p)
      : new HardBot(p, g.width, g.height, 'hard', seed * 31 + p)
  ));
  const ids = levels.map(() => 0);
  let codexWorst = 0;
  let decisions = 0;
  while (!g.over && g.t < maxTicks) {
    const scores = g.scores();
    for (let p = 0; p < n; p++) {
      if (!g.players[p].alive) continue;
      const t0 = process.hrtime.bigint();
      const move = bots[p].decide(g.view(p), g.t, scores);
      const elapsed = Number(process.hrtime.bigint() - t0) / 1e6;
      if (levels[p] === 'codex') codexWorst = Math.max(codexWorst, elapsed);
      decisions++;
      g.clearQueue(p);
      if (move) g.queueMove(p, { id: ++ids[p], ...move });
    }
    g.tick();
  }
  return { winner: g.winner, ticks: g.t, codexWorst, decisions, over: g.over };
}

function runTwoPlayer(games, seedBase = 1000) {
  const result = { codex: 0, hard: 0, draw: 0 };
  let worst = 0;
  let totalTicks = 0;
  for (let k = 0; k < games; k++) {
    const levels = k % 2 ? ['hard', 'codex'] : ['codex', 'hard'];
    const game = play(levels, seedBase + k);
    if (game.winner < 0) result.draw++;
    else result[levels[game.winner]]++;
    worst = Math.max(worst, game.codexWorst);
    totalTicks += game.ticks;
  }
  console.log(`codex vs hard ${games} 局`, result);
  console.log(`Codex 胜率 ${(result.codex / games * 100).toFixed(1)}%`);
  console.log(`平均对局 ${(totalTicks / games / 2).toFixed(1)} 回合，Codex 单步最慢 ${worst.toFixed(3)} ms`);
}

function runEightPlayer() {
  const levels = ['codex', 'hard', 'hard', 'hard', 'hard', 'hard', 'hard', 'hard'];
  const game = play(levels, 9001, 5000, { size: 40 });
  console.log('8 人局', {
    winner: game.winner,
    ticks: game.ticks,
    codexAlive: game.winner === 0,
    codexWorst: `${game.codexWorst.toFixed(3)} ms`,
    over: game.over,
  });
}

function runFourPlayer(games = 40) {
  const result = { codex: 0, hard: 0, draw: 0 };
  let worst = 0;
  for (let k = 0; k < games; k++) {
    const levels = k % 2
      ? ['hard', 'codex', 'hard', 'codex']
      : ['codex', 'hard', 'codex', 'hard'];
    const game = play(levels, 20000 + k);
    if (game.winner < 0) result.draw++;
    else result[levels[game.winner]]++;
    worst = Math.max(worst, game.codexWorst);
  }
  console.log(`2+2 混战 ${games} 局`, result);
  console.log(`Codex 获胜席位率 ${(result.codex / games * 100).toFixed(1)}%，最慢 ${worst.toFixed(3)} ms`);
}

if (require.main === module) {
  const games = Math.max(100, Number(process.argv[2]) || 100);
  const seedBase = Number(process.argv[3]) || 1000;
  runTwoPlayer(games, seedBase);
  runFourPlayer(40);
  runEightPlayer();
}

module.exports = { play };
