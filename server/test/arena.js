// 电脑对战擂台：不走网络，直接用 Game + Bot 跑很多局，看各难度的胜率和开局占地。
// 用法：node test/arena.js hard medium [局数，默认 20]
//       node test/arena.js hard idle      （对手不动，只看开局扩张效率）
const { Game } = require('../src/game');
const { generateMap } = require('../src/mapgen');
const { Bot } = require('../src/ai');

function play(levels, seed, maxTicks = 4000) {
  const n = levels.length;
  const g = new Game(generateMap(n, seed), n);
  const bots = levels.map((lv, p) => (lv === 'idle' ? null : new Bot(p, g.width, g.height, lv, seed * 31 + p)));
  const ids = levels.map(() => 0);
  const land = { 50: [], 100: [] };
  let ms = 0;
  while (!g.over && g.t < maxTicks) {
    const scores = g.scores();
    for (let p = 0; p < n; p++) {
      if (!bots[p] || !g.players[p].alive) continue;
      const t0 = process.hrtime.bigint();
      const mv = bots[p].decide(g.view(p), g.t, scores);
      ms = Math.max(ms, Number(process.hrtime.bigint() - t0) / 1e6);
      g.clearQueue(p);
      if (mv) g.queueMove(p, { id: ++ids[p], from: mv.from, to: mv.to, half: mv.half });
    }
    g.tick();
    if (land[g.t]) land[g.t] = g.scores().map((s) => s.land);
  }
  return { winner: g.winner, t: g.t, land, ms };
}

module.exports = { play };

if (require.main === module) {
  const [a = 'hard', b = 'medium', games = 20] = process.argv.slice(2);
  const wins = { [a]: 0, [b]: 0, draw: 0 };
  const land50 = { [a]: [], [b]: [] };
  const turns = [];
  let worst = 0;
  for (let k = 0; k < Number(games); k++) {
    // 轮换座位，避免出生点偏差
    const levels = k % 2 ? [b, a] : [a, b];
    const r = play(levels, 1000 + k);
    if (r.winner < 0) wins.draw++;
    else wins[levels[r.winner]]++;
    levels.forEach((lv, p) => land50[lv].push(r.land[50][p]));
    turns.push(r.t >> 1);
    worst = Math.max(worst, r.ms);
  }
  const avg = (xs) => (xs.reduce((s, x) => s + x, 0) / xs.length).toFixed(1);
  console.log(`${a} vs ${b}:`, wins);
  console.log(`第 25 回合平均占地  ${a}: ${avg(land50[a])}  ${b}: ${avg(land50[b])}`);
  console.log(`平均对局 ${avg(turns)} 回合，单步决策最慢 ${worst.toFixed(1)} ms`);
}
