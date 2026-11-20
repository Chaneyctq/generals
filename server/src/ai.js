const {
  MOUNTAIN, CITY, GENERAL, FOG, FOG_OBSTACLE,
} = require('./constants');
const { mulberry32 } = require('./mapgen');

// 电脑玩家。和真人一样只拿到自己视角的地图（Game.view 的编码），看不到迷雾里的东西。
// 难度差别不在“作弊”，而在反应速度、思考停顿、规划深度和运营意识：
//   简单：反应慢、经常发呆、不会规划开局、一次只往外走两格、不打城市、敌军贴脸才发现
//   中等：像普通玩家——约 2 秒才留意一次全局、每做完一件事停顿 1 秒；开局还行但不精、会打近处的城市、
//         能防守、找到敌人就打，但不会推理王城位置
//   困难：每步都用、开局按最优节奏扩张、兵力领先时积极抢城、根据出生点规则和敌方领地推断王城位置、
//         算准兵力斩首、和对手互相斩首时比谁先到
const LEVELS = {
  easy: {
    scanEvery: 6, // 每隔几 tick 才留意一次威胁 / 斩首机会
    pause: 5, // 每个计划做完后发呆几 tick
    threatRange: 4, // 敌军离王城多近才察觉
    alertRadius: 0, // 王城周围几步内的敌军会合起来算（0 不会这么想）
    killRange: 6, // 离敌方王城多近才会想去斩首
    gatherBudget: 8, // 一次集兵最多走几步
    minPush: 8, // 集够多少兵才出击
    opening: null, // 开局只会无脑一格一格扩
    maxExpand: 2, // 每次最多往外走几格
    cities: 0, // 最多同时占几座城市（主动去打）
    scout: false, // 推断敌方王城位置
    noise: 0.6, // 决策随机扰动
    killMargin: 1.6, // 斩首时要求的兵力余量（倍数）
    press: 1.8, // 总兵力达到最强对手的几倍就进入压制：少发呆、少顺手占地、多集兵进攻
  },
  medium: {
    scanEvery: 4,
    pause: 2,
    threatRange: 9,
    alertRadius: 4,
    killRange: 14,
    gatherBudget: 16,
    minPush: 14,
    opening: { first: 7, wave: 7, transit: 2, late: 4 },
    cities: 2,
    cityArmy: 0, // 打城市前要求兵力不低于最强对手的倍数（0 不看）
    scout: false,
    noise: 0.25,
    killMargin: 1.25,
    press: 1.2,
  },
  hard: {
    scanEvery: 1,
    pause: 0,
    threatRange: 9,
    alertRadius: 4,
    killRange: 30,
    gatherBudget: 26,
    minPush: 18,
    opening: { first: 13, wave: 3, transit: 0.3 },
    cities: 99,
    cityArmy: 1,
    scout: true,
    noise: 0,
    killMargin: 1.05,
    press: 1, // 只要不落后就压着打
  },
};

const OPENING_END = 50; // 前 25 回合算开局（第 50 tick 全图领地 +1 兵）
const QUICK_STREAK = 40; // 连续顺手占地这么多次后强制集兵出击
const PRESS_STREAK = 2; // 压制时的上述次数

class Bot {
  constructor(me, width, height, level = 'medium', seed = Date.now()) {
    this.me = me;
    this.w = width;
    this.h = height;
    const n = (this.n = width * height);
    this.level = LEVELS[level] ? level : 'medium';
    this.cfg = LEVELS[this.level];
    this.rand = mulberry32(seed);
    // 记忆：迷雾里保留最后一次看到的样子
    this.terr = new Int8Array(n).fill(-1); // -1 没见过；FOG_OBSTACLE 表示“山或城，看不清”
    this.own = new Int8Array(n).fill(-1);
    this.arm = new Int32Array(n);
    this.seenAt = new Int32Array(n).fill(-1);
    this.vis = new Uint8Array(n);
    this.general = -1;
    this.enemyGenerals = new Map(); // 玩家 -> 王城格
    this.alive = [];
    this.exploreGoal = -1;
    this.quickStreak = 0;
    this.plan = null;
    this.idle = 0;
    this.t = 0;
    this.nb = [];
    for (let i = 0; i < n; i++) {
      const x = i % width, y = (i / width) | 0, a = [];
      if (y > 0) a.push(i - width);
      if (x < width - 1) a.push(i + 1);
      if (y < height - 1) a.push(i + width);
      if (x > 0) a.push(i - 1);
      this.nb.push(a);
    }
  }

  // 每 tick 调用一次，返回这一步要走的 {from, to} 或 null
  decide(cells, t, scores) {
    this.update(cells, t, scores);
    if (this.general < 0 || !this.alive[this.me]) return null;
    if (t % this.cfg.scanEvery === 0) {
      const def = this.defendPlan();
      const killing = this.plan && this.plan.prio === 2;
      const kill = killing ? null : this.killPlan();
      // 双方互相斩首时比谁先到：我先打到对方王城就不回防
      const race = (killing ? this.plan : kill);
      const urgent = def && !(race && race.doneAt <= this.t + def.eta) ? def : kill;
      if (urgent && (!this.plan || urgent.prio > this.plan.prio || (urgent === kill && def))) {
        this.plan = urgent;
        this.idle = 0;
      }
    }
    for (let tries = 0; tries < 3; tries++) {
      if (!this.plan) {
        if (this.idle > 0) {
          this.idle--;
          return null;
        }
        this.plan = this.newPlan();
        if (!this.plan) return null;
      }
      const mv = this.nextStep();
      if (mv) return mv;
    }
    return null;
  }

  // ---------- 记忆 ----------

  update(cells, t, scores) {
    this.t = t;
    if (scores) {
      this.scores = scores;
      this.alive = scores.map((s) => s.alive);
    }
    for (let i = 0; i < this.n; i++) {
      const c = cells[i];
      const ter = c & 7;
      if (ter === FOG || ter === FOG_OBSTACLE) {
        this.vis[i] = 0;
        if (ter === FOG_OBSTACLE && this.terr[i] < 0) this.terr[i] = FOG_OBSTACLE;
        continue;
      }
      const o = ((c >> 3) & 15) - 1;
      this.vis[i] = 1;
      this.terr[i] = ter;
      this.own[i] = o;
      this.arm[i] = Math.floor(c / 128);
      this.seenAt[i] = t;
      if (ter === GENERAL) {
        if (o === this.me) this.general = i;
        else if (o >= 0) this.enemyGenerals.set(o, i);
      }
    }
    for (const [p, g] of this.enemyGenerals) {
      if (!this.alive[p] || this.terr[g] !== GENERAL) this.enemyGenerals.delete(p);
    }
    // 兵力明显占优时进入压制（排行榜上的总兵力是公开信息）
    this.pressing = false;
    if (this.scores) {
      let top = 0;
      this.scores.forEach((sc, p) => {
        if (p !== this.me && sc.alive) top = Math.max(top, sc.army);
      });
      this.pressing = top > 0 && this.scores[this.me].army >= top * this.cfg.press;
    }
  }

  isEnemy(o) {
    return o >= 0 && o !== this.me && this.alive[o] !== false;
  }

  blocked(i) {
    return this.terr[i] === MOUNTAIN || this.terr[i] === FOG_OBSTACLE;
  }

  isNeutralCity(i) {
    return this.terr[i] === CITY && !this.isEnemy(this.own[i]) && this.own[i] !== this.me;
  }

  // 估计一个非己方格子上的兵力。迷雾里的敌方王城 / 城市按经过的时间补上产兵
  estArmy(i) {
    if (this.vis[i] || this.seenAt[i] < 0) return this.arm[i];
    const grows = this.isEnemy(this.own[i]) && (this.terr[i] === GENERAL || this.terr[i] === CITY);
    return grows ? this.arm[i] + ((this.t - this.seenAt[i]) >> 1) : this.arm[i];
  }

  // ---------- 计划执行 ----------

  // 计划 = 一串步骤。skip 为 true 的计划（集兵）遇到走不了的步骤就跳过，否则整条放弃
  nextStep() {
    const p = this.plan;
    while (p.i < p.steps.length) {
      const s = p.steps[p.i++];
      if (this.own[s.from] === this.me && this.arm[s.from] > 1 && !this.blocked(s.to)) return s;
      if (!p.skip) {
        p.then = null;
        break;
      }
    }
    this.plan = p.then ? p.then() : null;
    if (!this.plan) this.idle = this.pressing ? this.cfg.pause >> 1 : this.cfg.pause;
    return null;
  }

  newPlan() {
    const cfg = this.cfg;
    if (cfg.opening && this.t < OPENING_END) return this.openingPlan();
    // 地盘大了以后顺手占地永远有得做；连续做太多次就强制搞一次集兵出击，免得主力一直堆在家里。
    // 压制时更是只零碎占几下就要出击
    const due = this.quickStreak >= (this.pressing ? PRESS_STREAK : QUICK_STREAK);
    const plan = (due && this.strategicPlan()) || this.quickPlan() || this.strategicPlan() || this.growPlan();
    if (plan && plan.kind === 'quick') this.quickStreak++;
    else if (plan) this.quickStreak = 0;
    return plan;
  }

  // 没别的事可做（比如兵还不够出击）时，王城的兵不闲着，继续往外扩地
  growPlan() {
    const g = this.general;
    if (this.arm[g] < 3) return null;
    const ex = this.expansionFrom(g, Math.min(this.arm[g] + 4, this.cfg.maxExpand || 99), 1);
    if (!ex || ex.value < (this.arm[g] - 1) * 0.5) return null;
    const steps = this.stepsOf(ex.path);
    return { prio: 0, kind: 'grow', steps, i: 0 };
  }

  // ---------- 搜索工具 ----------

  // 按步数的广度优先；同样步数时选 gain 累计更高的路线。返回到每格的步数和回到起点方向的父节点
  search(sources, pass, gain) {
    const n = this.n;
    const dist = new Int32Array(n).fill(-1);
    const par = new Int32Array(n).fill(-1);
    const val = gain ? new Float64Array(n) : null;
    let layer = [];
    for (const s of sources) {
      if (dist[s] === -1) {
        dist[s] = 0;
        layer.push(s);
      }
    }
    for (let d = 0; layer.length; d++) {
      const next = [];
      for (const u of layer) {
        for (const v of this.nb[u]) {
          if (dist[v] !== -1 && dist[v] <= d) continue;
          if (!pass(v)) continue;
          if (dist[v] === -1) {
            dist[v] = d + 1;
            par[v] = u;
            next.push(v);
            if (val) val[v] = val[u] + gain(v);
          } else if (val) {
            const c = val[u] + gain(v);
            if (c > val[v]) {
              val[v] = c;
              par[v] = u;
            }
          }
        }
      }
      layer = next;
    }
    return { dist, par };
  }

  // 进攻路线的偏好：路过己方格能捎上兵，打敌方格比打中立格划算
  attackGain(i) {
    if (this.own[i] === this.me) return this.arm[i] - 1;
    return -(this.estArmy(i) + 1) + (this.isEnemy(this.own[i]) ? 1.5 : 0.5);
  }

  passFor(goal) {
    return (i) => !this.blocked(i) && (i === goal || !this.isNeutralCity(i));
  }

  // 沿 par 指针从 s 走到搜索的起点
  pathFrom(par, s) {
    const path = [s];
    for (let j = par[s]; j !== -1; j = par[j]) path.push(j);
    return path;
  }

  // 拿 start 兵沿 path 打过去，返回能走到的最后下标和到那时还能带走的兵
  simulate(path, start, lastCost) {
    let m = start - 1;
    let k = 1;
    for (; k < path.length; k++) {
      const j = path[k];
      if (this.own[j] === this.me) {
        m += this.arm[j] - 1;
        continue;
      }
      const a = k === path.length - 1 && lastCost !== undefined ? lastCost : this.estArmy(j);
      if (m <= a) break;
      m -= a + 1;
    }
    return { reach: k - 1, m };
  }

  stepsOf(path) {
    const steps = [];
    for (let k = 1; k < path.length; k++) steps.push({ from: path[k - 1], to: path[k] });
    return steps;
  }

  // 把周围己方格子的兵沿树往 target 收拢，最多走 budget 步。贪心挑“每步收兵最多”的支路
  gatherPlan(target, budget) {
    const { dist, par } = this.search([target], (i) => this.own[i] === this.me);
    const sel = new Uint8Array(this.n);
    sel[target] = 1;
    const cand = [];
    for (let i = 0; i < this.n; i++) {
      if (dist[i] > 0 && dist[i] <= budget && this.arm[i] > 1) cand.push(i);
    }
    const chosen = [];
    let used = 0, total = 0;
    while (used < budget) {
      let best = -1, bestR = 0, bestC = 0, bestG = 0;
      for (const i of cand) {
        if (sel[i]) continue;
        let c = 0, g = 0;
        for (let j = i; !sel[j]; j = par[j]) {
          c++;
          g += this.arm[j] - 1;
        }
        if (used + c > budget) continue;
        const r = g / c;
        if (r > bestR) {
          best = i;
          bestR = r;
          bestC = c;
          bestG = g;
        }
      }
      if (best < 0) break;
      for (let j = best; !sel[j]; j = par[j]) {
        sel[j] = 1;
        chosen.push(j);
      }
      used += bestC;
      total += bestG;
    }
    if (!chosen.length) return null;
    // 先动最远的，兵一路滚到 target
    chosen.sort((a, b) => dist[b] - dist[a]);
    return { steps: chosen.map((i) => ({ from: i, to: par[i] })), total };
  }

  // 从 src 出发尽量多占格子的一条路（中立空地算 1 分，敌方格算 2 分），transit 是路过己方格的惩罚
  expansionFrom(src, maxLen, transit) {
    const { me, own, arm, n } = this;
    const m0 = arm[src] - 1;
    if (m0 < 1) return null;
    const dist = new Int32Array(n).fill(-1);
    const par = new Int32Array(n).fill(-1);
    const mv = new Int32Array(n);
    const val = new Float64Array(n);
    dist[src] = 0;
    mv[src] = m0;
    let layer = [src], best = -1, bestScore = 0;
    for (let d = 0; layer.length && d < maxLen; d++) {
      const next = [];
      for (const u of layer) {
        if (mv[u] < 1) continue;
        for (const v of this.nb[u]) {
          if (dist[v] !== -1 && dist[v] <= d) continue;
          let m, gain;
          if (own[v] === me) {
            m = mv[u] + arm[v] - 1;
            gain = 0;
          } else {
            if (this.blocked(v) || this.isNeutralCity(v)) continue;
            const a = this.estArmy(v);
            if (mv[u] <= a) continue;
            m = mv[u] - a - 1;
            gain = this.isEnemy(own[v]) ? (this.terr[v] === GENERAL ? 1000 : this.terr[v] === CITY ? 6 : 2) : 1;
          }
          const c = val[u] + gain;
          if (dist[v] === -1) {
            dist[v] = d + 1;
            next.push(v);
          } else if (c < val[v] || (c === val[v] && m <= mv[v])) {
            continue;
          }
          val[v] = c;
          mv[v] = m;
          par[v] = u;
        }
      }
      for (const v of next) {
        if (val[v] <= 0) continue;
        // 终点周围还有空地的更好，下次能接着扩
        let open = 0;
        for (const x of this.nb[v]) if (own[x] < 0 && !this.blocked(x) && !this.isNeutralCity(x)) open++;
        const score = val[v] - transit * (dist[v] - val[v]) + 0.1 * open;
        if (score > bestScore) {
          bestScore = score;
          best = v;
        }
      }
      layer = next;
    }
    if (best < 0) return null;
    const path = this.pathFrom(par, best).reverse();
    return { path, value: val[best], score: bestScore };
  }

  // ---------- 各类计划 ----------

  // 开局：王城攒够兵再一口气沿新地扩出去，不在己方格子上来回浪费
  openingPlan() {
    const { first, wave, transit, late = 8 } = this.cfg.opening;
    const g = this.general;
    const A = this.arm[g];
    const launched = this.landCount() > 1;
    if (A < (launched ? wave : first)) return null;
    const ex = this.expansionFrom(g, 40, transit);
    if (!ex) return null;
    // 走得太绕（大半是在己方格子上赶路）就再等等，攒多点兵
    if (ex.value < (A - 1) * 0.6 && this.t < OPENING_END - late) return null;
    return { prio: 0, kind: 'open', steps: this.stepsOf(ex.path), i: 0 };
  }

  // 集兵步数：后期每格都有几十兵，地盘越大越要多集一些才打得穿
  budget() {
    return Math.min(80, Math.max(this.cfg.gatherBudget, Math.round(this.landCount() * this.cfg.gatherBudget / 100)));
  }

  landCount() {
    let c = 0;
    for (let i = 0; i < this.n; i++) if (this.own[i] === this.me) c++;
    return c;
  }

  // 前线小格子上的余兵顺手占地、吃掉旁边弱小的敌方格子。王城和城市的兵留着集中用
  quickPlan() {
    const { me, own, arm, terr } = this;
    const srcs = [];
    for (let i = 0; i < this.n; i++) {
      if (own[i] !== me || arm[i] < 2) continue;
      if (terr[i] === GENERAL || terr[i] === CITY) {
        // 简单难度没有开局规划，王城的兵也拿来一格一格扩
        if (this.cfg.opening || this.t >= OPENING_END * 2) continue;
      }
      if (this.nb[i].some((j) => own[j] !== me && !this.blocked(j) && !this.isNeutralCity(j) && arm[i] - 1 > this.estArmy(j))) {
        srcs.push(i);
      }
    }
    if (!srcs.length) return null;
    srcs.sort((a, b) => arm[b] - arm[a]);
    let best = null, bestScore = 0;
    for (const s of srcs.slice(0, 12)) {
      const ex = this.expansionFrom(s, Math.min(arm[s] + 2, this.cfg.maxExpand || 99), 1);
      if (!ex) continue;
      const score = ex.score / ex.path.length + this.rand() * this.cfg.noise;
      if (score > bestScore) {
        bestScore = score;
        best = ex;
      }
    }
    if (!best) return null;
    return { prio: 0, kind: 'quick', steps: this.stepsOf(best.path), i: 0 };
  }

  // 大方向：打城市、进攻敌人或者往未知区域推进
  strategicPlan() {
    const cfg = this.cfg;
    const reach = this.reachMap();
    if (this.t >= OPENING_END && this.wantCity()) {
      const c = this.cityPlan(reach);
      if (c) return c;
    }
    const goal = this.pickGoal(reach);
    if (goal >= 0) return this.gatherPush(goal, this.budget(), this.pressing ? cfg.minPush >> 1 : cfg.minPush, 1);
    // 能走的地方都占完了，去路被中立城市堵着：打城开路
    return this.t >= OPENING_END ? this.cityPlan(reach) : null;
  }

  // 从己方领地出发、不穿过中立城市能走到的格子（值为步数，-1 走不到）
  reachMap() {
    const mine = [];
    for (let i = 0; i < this.n; i++) if (this.own[i] === this.me) mine.push(i);
    return this.search(mine, (i) => !this.blocked(i) && !this.isNeutralCity(i)).dist;
  }

  // 要不要主动打城市：附近没敌人，城市数没到上限，兵力不落后于最强的对手
  wantCity() {
    const cfg = this.cfg;
    let mine = 0;
    for (let i = 0; i < this.n; i++) if (this.own[i] === this.me && this.terr[i] === CITY) mine++;
    if (mine >= cfg.cities || this.enemyNear(this.general, 8)) return false;
    if (!cfg.cityArmy || !this.scores) return true;
    let top = 0;
    this.scores.forEach((s, p) => {
      if (p !== this.me && s.alive) top = Math.max(top, s.army);
    });
    return this.scores[this.me].army >= top * cfg.cityArmy;
  }

  // 在离 goal 最近的己方格子集兵，再打过去
  gatherPush(goal, budget, minArmy, prio) {
    const { launch, dist } = this.launchFor(goal);
    if (launch < 0) return null;
    const ga = this.gatherPlan(launch, budget);
    const army = this.arm[launch] + (ga ? ga.total : 0);
    // 主力（通常是王城）离前线太远、集兵够不着它时，直接让最大的兵团出发，沿途经过己方格子会顺路带上兵
    let big = -1;
    for (let i = 0; i < this.n; i++) {
      if (this.own[i] === this.me && dist[i] > 0 && (big < 0 || this.arm[i] > this.arm[big])) big = i;
    }
    if (big >= 0 && this.arm[big] > army && this.arm[big] >= minArmy) return this.pushPlan(big, goal, prio);
    if (army < minArmy) return null;
    const push = () => this.pushPlan(launch, goal, prio);
    if (!ga) return push();
    return { prio, kind: 'gather', steps: ga.steps, i: 0, skip: true, then: push };
  }

  // 从 src 沿最划算的路线打向 goal，兵不够时打到哪算哪
  pushPlan(src, goal, prio) {
    if (this.own[src] !== this.me) return null;
    const { par, dist } = this.search([goal], this.passFor(goal), (i) => this.attackGain(i));
    if (dist[src] < 0) return null;
    const path = this.pathFrom(par, src);
    const { reach } = this.simulate(path, this.arm[src]);
    if (reach < 1) return null;
    const last = path[reach];
    return { prio, kind: 'push', steps: this.stepsOf(path.slice(0, reach + 1)), i: 0, then: () => this.rollOn(last) };
  }

  // 推进打到目标后还有余兵，就接着往敌人深处滚，不停在边上：
  // 先就近挑一条能吃最多敌方/中立格子的路一路吃过去，附近没什么可吃了再奔下一个目标
  rollOn(src) {
    if (this.own[src] !== this.me || this.arm[src] < Math.max(4, this.cfg.minPush >> 2)) return null;
    const ex = this.expansionFrom(src, this.arm[src] + 2, 1);
    if (ex && ex.value >= 3) {
      const end = ex.path[ex.path.length - 1];
      return { prio: 1, kind: 'push', steps: this.stepsOf(ex.path), i: 0, then: () => this.rollOn(end) };
    }
    const goal = this.pickGoal(this.reachMap());
    if (goal >= 0 && goal !== src) return this.pushPlan(src, goal, 1);
    return null;
  }

  // 挑一座挨着可达区域、最便宜最近的中立城市，集够兵拿下（城市每回合 +1 兵）
  cityPlan(reach) {
    let best = -1, bestCost = Infinity;
    for (let i = 0; i < this.n; i++) {
      if (!this.isNeutralCity(i) || this.seenAt[i] < 0) continue;
      let d = Infinity;
      for (const j of this.nb[i]) if (reach[j] >= 0) d = Math.min(d, reach[j]);
      if (d === Infinity) continue;
      const cost = this.arm[i] + d * 2 + this.rand() * this.cfg.noise * 20;
      if (cost < bestCost) {
        bestCost = cost;
        best = i;
      }
    }
    if (best < 0) return null;
    return this.gatherPush(best, this.budget() + 6, this.arm[best] + 3, 1);
  }

  // 离 goal 最近的己方格子（一样近选兵多的）作为出发点
  launchFor(goal) {
    const { dist } = this.search([goal], this.passFor(goal));
    let launch = -1;
    for (let i = 0; i < this.n; i++) {
      if (this.own[i] !== this.me || dist[i] < 0) continue;
      if (launch < 0 || dist[i] < dist[launch] || (dist[i] === dist[launch] && this.arm[i] > this.arm[launch])) launch = i;
    }
    return { launch, dist };
  }

  // 以 tile 为中心 r 步内有没有看得到的敌方兵团
  enemyNear(tile, r) {
    const x0 = tile % this.w, y0 = (tile / this.w) | 0;
    for (let i = 0; i < this.n; i++) {
      if (!this.vis[i] || !this.isEnemy(this.own[i]) || this.arm[i] < 3) continue;
      if (Math.abs(i % this.w - x0) + Math.abs(((i / this.w) | 0) - y0) <= r) return true;
    }
    return false;
  }

  // 进攻目标（只挑走得到的）：已知敌方王城 > （困难）推断的王城位置 > 最近的敌方领地 > 未探索区域
  pickGoal(reach) {
    let best = -1;
    for (const tile of this.enemyGenerals.values()) {
      if (reach[tile] >= 0 && (best < 0 || reach[tile] < reach[best])) best = tile;
    }
    if (best >= 0) return best;
    if (this.cfg.scout) {
      best = this.guessGeneral(reach);
      if (best >= 0) return best;
    }
    for (let i = 0; i < this.n; i++) {
      if (this.isEnemy(this.own[i]) && reach[i] > 0 && (best < 0 || reach[i] < reach[best])) best = i;
    }
    if (best >= 0) return best;
    return this.explore(reach);
  }

  // 随便挑一个远处没去过的地方走过去，到了再换
  explore(reach) {
    const e = this.exploreGoal;
    if (e >= 0 && this.seenAt[e] < 0 && reach[e] >= 0) return e;
    const cand = [];
    for (let i = 0; i < this.n; i++) {
      if (this.seenAt[i] < 0 && reach[i] >= this.w / 4) cand.push(i);
    }
    if (!cand.length) for (let i = 0; i < this.n; i++) if (this.seenAt[i] < 0 && reach[i] > 0) cand.push(i);
    this.exploreGoal = cand.length ? cand[Math.floor(this.rand() * cand.length)] : -1;
    return this.exploreGoal;
  }

  // 推断敌方王城：王城不会移动，所以看到过的格子都不是；
  // 地图生成时王城两两曼哈顿距离不小于 0.6 倍边长；敌方领地是从王城长出来的，越靠近它们越可能
  guessGeneral(reach) {
    const { n, w } = this;
    const g = this.general;
    const gx = g % w, gy = (g / w) | 0;
    const minD = Math.floor(w * 0.6);
    const enemy = [];
    for (let i = 0; i < n; i++) if (this.isEnemy(this.own[i])) enemy.push(i);
    const dE = enemy.length ? this.search(enemy, (i) => !this.blocked(i)).dist : null;
    let best = -1, bestScore = -Infinity;
    for (let i = 0; i < n; i++) {
      if (this.seenAt[i] >= 0 || reach[i] < 0) continue;
      const md = Math.abs(i % w - gx) + Math.abs(((i / w) | 0) - gy);
      let s = md >= minD ? 0 : (md - minD) * 3;
      if (dE) {
        if (dE[i] < 0) continue;
        s += -dE[i] * 2 + md * 0.3; // 贴着敌方领地、并且在离我更远的那一侧
      } else {
        s += -reach[i] * 0.5 + this.rand() * 4; // 没有线索：先探最近的可能位置
      }
      if (s > bestScore) {
        bestScore = s;
        best = i;
      }
    }
    return best;
  }

  // 敌军能打到王城就回防：附近有大兵团先拦截，否则把兵收回王城
  defendPlan() {
    const g = this.general;
    const { arm, own, vis } = this;
    const { dist, par } = this.search([g], (i) => !this.blocked(i) && !this.isNeutralCity(i));
    let worst = null;
    for (let e = 0; e < this.n; e++) {
      if (!vis[e] || !this.isEnemy(own[e]) || arm[e] < 3) continue;
      // 王城和城市上的兵还没出动，出动后落到普通格子上会被下一次扫描发现
      if (this.terr[e] === GENERAL || this.terr[e] === CITY) continue;
      const d = dist[e];
      if (d < 0 || d > this.cfg.threatRange) continue;
      // 敌军沿最短路打过来，到王城时还剩多少
      let m = arm[e] - 1;
      for (let j = par[e]; j !== g && m > 0; j = par[j]) {
        m += own[j] === own[e] ? arm[j] - 1 : -(arm[j] + 1);
      }
      const deficit = m - (arm[g] + (d >> 1)) + 2;
      if (deficit > 0 && (!worst || deficit / d > worst.deficit / worst.d)) worst = { e, d, deficit };
    }
    // 王城附近几个小兵团加起来也可能是对方在集兵准备斩首
    const R = this.cfg.alertRadius;
    if (R) {
      let sum = 0, dmin = Infinity, big = -1;
      for (let e = 0; e < this.n; e++) {
        if (!vis[e] || !this.isEnemy(own[e]) || arm[e] < 5 || dist[e] < 0 || dist[e] > R) continue;
        if (this.terr[e] === GENERAL || this.terr[e] === CITY) continue;
        sum += arm[e] - 1;
        dmin = Math.min(dmin, dist[e]);
        if (big < 0 || arm[e] > arm[big]) big = e;
      }
      const deficit = sum - arm[g] + 2;
      if (big >= 0 && deficit > 0 && (!worst || deficit > worst.deficit)) worst = { e: big, d: dmin + 2, deficit };
    }
    if (!worst) return null;
    const hit = this.interceptPlan(worst.e);
    if (hit) return { ...hit, eta: worst.d };
    const ga = this.gatherPlan(g, Math.max(1, worst.d - 1));
    if (!ga) return null;
    return { prio: 3, kind: 'defend', steps: ga.steps, i: 0, skip: true, eta: worst.d };
  }

  interceptPlan(e) {
    const { dist, par } = this.search([e], (i) => !this.blocked(i) && !this.isNeutralCity(i), (i) => this.attackGain(i));
    let best = null;
    for (let s = 0; s < this.n; s++) {
      if (this.own[s] !== this.me || dist[s] < 1 || dist[s] > 3 || this.arm[s] <= this.arm[e]) continue;
      const path = this.pathFrom(par, s);
      const r = this.simulate(path, this.arm[s]);
      if (r.reach === path.length - 1 && (!best || path.length < best.length)) best = path;
    }
    return best && { prio: 3, kind: 'intercept', steps: this.stepsOf(best), i: 0 };
  }

  // 知道敌方王城在哪，兵力够就直接斩首；不够但能集够，就先集兵再打
  killPlan() {
    if (!this.enemyGenerals.size) return null;
    const cfg = this.cfg;
    let best = null;
    for (const gt of this.enemyGenerals.values()) {
      const est = this.estArmy(gt);
      const need = Math.ceil(est * cfg.killMargin) + (this.vis[gt] ? 0 : 3);
      const { dist, par } = this.search([gt], this.passFor(gt), (i) => this.attackGain(i));
      // 现成的兵团能直接打穿
      for (let s = 0; s < this.n; s++) {
        if (this.own[s] !== this.me || dist[s] < 1 || dist[s] > cfg.killRange || this.arm[s] < 2) continue;
        const path = this.pathFrom(par, s);
        const r = this.simulate(path, this.arm[s], need);
        if (r.reach === path.length - 1 && (!best || path.length < best.len)) {
          best = { len: path.length, plan: { prio: 2, kind: 'kill', steps: this.stepsOf(path), i: 0, doneAt: this.t + path.length } };
        }
      }
      if (best) continue;
      // 集兵后能打穿
      const { launch } = this.launchFor(gt);
      if (launch < 0 || dist[launch] > cfg.killRange) continue;
      const ga = this.gatherPlan(launch, this.budget());
      if (!ga) continue;
      const path = this.pathFrom(par, launch);
      const r = this.simulate(path, this.arm[launch] + ga.total, need);
      if (r.reach === path.length - 1) {
        const then = () => {
          const p = this.pushPlan(launch, gt, 2);
          return p && { ...p, kind: 'kill', doneAt: this.t + p.steps.length };
        };
        const len = path.length + ga.steps.length;
        best = { len, plan: { prio: 2, kind: 'gather', steps: ga.steps, i: 0, skip: true, then, doneAt: this.t + len } };
      }
    }
    return best && best.plan;
  }
}

module.exports = { Bot, LEVELS };
