const net = require('../../utils/net');
const { Board, COLORS } = require('./renderer');
const { Gestures } = require('./input');

// 等待室里地图设置的显示文字
function mapView(s, autoSize) {
  const size = s.size || autoSize;
  return {
    auto: !s.size,
    size,
    sizeText: `${size} × ${size}`,
    mountains: s.mountains,
    cities: s.cities,
    cityCount: Math.round((size * size * s.cities) / 100),
  };
}

Page({
  data: {
    statusBar: 20,
    navH: 44,
    capsuleW: 100,
    phase: 'room', // room 等待室 | playing 对局中（结算浮层也在这个阶段）
    code: '',
    codeDigits: [],
    isHost: false,
    players: [],
    slots: [],
    mapView: {},
    turn: 0,
    scores: [],
    half: false,
    selArmy: '–',
    dpadLeft: false,
    dead: false,
    over: null,
    online: true,
  },

  onLoad() {
    const win = wx.getWindowInfo();
    const menu = wx.getMenuButtonBoundingClientRect();
    this.setData({
      statusBar: win.statusBarHeight,
      navH: (menu.top - win.statusBarHeight) * 2 + menu.height,
      capsuleW: win.windowWidth - menu.left + 8,
      dpadLeft: !!wx.getStorageSync('dpadLeft'),
    });

    this.queue = []; // 已发给服务器、还没执行的步骤 {id, from, to, half}
    this.selected = -1;
    this.moveId = 0;
    this.gestures = new Gestures({
      isPathStart: (x, y) => this.selected >= 0 && this.board.tileAt(x, y) === this.selected,
      tap: (x, y) => this.onTap(x, y),
      pathMove: (x, y) => {
        const i = this.board.tileAt(x, y);
        if (i !== this.selected && this.board.adjacent(this.selected, i)) this.queueMove(this.selected, i);
      },
      pan: (dx, dy) => {
        this.board.pan(dx, dy);
        this.redraw();
      },
      pinchBegin: () => this.board.size,
      pinch: (size, cx, cy) => {
        this.board.zoomTo(size, cx, cy);
        this.redraw();
      },
    });

    this.offs = [
      net.on('room_state', (m) => this.onRoomState(m)),
      // 断线太久已被移出房间
      net.on('hello_ok', (m) => {
        if (!m.room) this.exit('掉线太久，已离开房间');
      }),
      net.on('game_start', (m) => this.onGameStart(m)),
      net.on('tick', (m) => this.onTick(m)),
      net.on('game_over', (m) => this.onGameOver(m)),
      net.on('_status', (online) => this.setData({ online })),
      net.on('error', (m) => wx.showToast({ title: m.msg, icon: 'none' })),
    ];

    // 进入页面前可能已经收到了房间和对局消息
    const rs = net.last.room_state;
    if (rs) this.onRoomState(rs);
    if (rs && rs.playing && net.last.game_start) {
      this.onGameStart(net.last.game_start);
      if (net.last.tick) this.onTick(net.last.tick);
    }
  },

  onUnload() {
    this.offs.forEach((off) => off());
    wx.setKeepScreenOn({ keepScreenOn: false });
  },

  onShareAppMessage() {
    return {
      title: `来打一局将军争霸，房间号 ${this.data.code}`,
      path: `/pages/index/index?code=${this.data.code}`,
    };
  },

  // ---------- 房间 ----------

  onRoomState(m) {
    const me = net.pid();
    if (!m.players.some((p) => p.pid === me)) return this.exit('你已离开房间');
    const isHost = m.host === me;
    const players = m.players.map((p, i) => ({
      pid: p.pid,
      name: p.name,
      initial: p.name.slice(0, 1),
      color: COLORS[i],
      connected: p.connected,
      host: p.pid === m.host,
      me: p.pid === me,
      bot: !!p.bot,
    }));
    // 房主点第一个空位可以加电脑
    const slots = Array.from({ length: 8 }, (_, i) => players[i] || { empty: true, addable: isHost && i === players.length });
    this.settings = m.settings;
    this.autoSize = m.autoSize;
    this.setData({
      code: m.code,
      codeDigits: m.code.split(''),
      isHost,
      players,
      slots,
      mapView: mapView(m.settings, m.autoSize),
    });
    // 对局结束后，结算浮层关掉之前留在对局画面
    if (!m.playing && this.data.phase === 'playing' && !this.data.over) this.toRoom();
  },

  start() {
    net.send({ type: 'start' });
  },

  addBot() {
    const levels = ['easy', 'medium', 'hard'];
    wx.showActionSheet({
      itemList: ['简单', '中等', '困难'],
      success: (r) => net.send({ type: 'add_bot', level: levels[r.tapIndex] }),
    });
  },

  removeBot(e) {
    net.send({ type: 'remove_bot', pid: e.currentTarget.dataset.pid });
  },

  // 拖动滑块时先在本地更新显示，松手再发给服务器
  onSetting(e) {
    const draft = { ...this.settings, [e.currentTarget.dataset.key]: e.detail.value };
    this.setData({ mapView: mapView(draft, this.autoSize) });
  },

  onSettingDone(e) {
    net.send({ type: 'set_settings', [e.currentTarget.dataset.key]: e.detail.value });
  },

  setAutoSize() {
    net.send({ type: 'set_settings', size: null });
  },

  leave() {
    const playing = this.data.phase === 'playing' && !this.data.over && !this.data.dead;
    wx.showModal({
      title: playing ? '离开会直接判负，确定吗？' : '离开房间？',
      success: (r) => {
        if (!r.confirm) return;
        net.send({ type: 'leave' });
        this.exit();
      },
    });
  },

  exit(toast) {
    if (this.exited) return;
    this.exited = true;
    net.last.hello_ok = null;
    net.last.room_state = null;
    wx.reLaunch({ url: '/pages/index/index' });
    if (toast) wx.showToast({ title: toast, icon: 'none' });
  },

  toRoom() {
    this.board = null;
    wx.setKeepScreenOn({ keepScreenOn: false });
    this.setData({ phase: 'room', over: null, dead: false });
  },

  // ---------- 对局 ----------

  onGameStart(m) {
    const same = this.gameId === m.gameId;
    this.gameId = m.gameId;
    this.me = m.me;
    this.names = m.players;
    this.queue = [];
    if (same) {
      // 断线重连回到同一局：服务器那边可能还留着旧队列，清掉保持一致
      net.send({ type: 'clear_queue' });
      return;
    }
    this.selected = -1;
    this.located = false;
    this.moveId = 0;
    this.board = null;
    this.pendingCells = null;
    wx.setKeepScreenOn({ keepScreenOn: true });
    this.setData({ phase: 'playing', over: null, dead: false, half: false }, () => this.initCanvas(m));
  },

  initCanvas(m) {
    wx.createSelectorQuery()
      .select('#board')
      .fields({ node: true, size: true })
      .exec(([res]) => {
        if (!res || !res.node) return;
        const board = new Board(res.node, res.width, res.height, wx.getWindowInfo().pixelRatio);
        board.setGame(m.width, m.height);
        this.board = board;
        if (this.pendingCells) this.applyCells(this.pendingCells);
        this.redraw();
      });
  },

  onTick(m) {
    if (m.ack > this.moveId) this.moveId = m.ack;
    this.queue = this.queue.filter((q) => q.id > m.ack);
    const scores = m.scores
      .map((s, i) => ({ ...s, name: this.names[i], color: COLORS[i], me: i === this.me }))
      .sort((a, b) => b.alive - a.alive || b.army - a.army);
    this.setData({ turn: m.turn, scores, dead: !m.scores[this.me].alive });
    if (this.board) this.applyCells(m.cells);
    else this.pendingCells = m.cells;
  },

  applyCells(cells) {
    this.pendingCells = null;
    this.board.setCells(cells);
    if (this.selected < 0 && !this.located) {
      const g = this.board.findGeneral(this.me);
      if (g >= 0) {
        this.selected = g;
        this.located = true;
        this.board.center(g);
      }
    }
    this.redraw();
  },

  onGameOver(m) {
    wx.setKeepScreenOn({ keepScreenOn: false });
    const won = m.winner === this.me;
    this.setData({ over: { title: won ? '你赢了' : `${m.winnerName} 获胜`, won } });
  },

  closeOver() {
    this.toRoom();
  },

  redraw() {
    if (!this.board) return;
    this.board.requestDraw({ selected: this.selected, half: this.data.half, queue: this.queue });
    // 操作区显示选中格的兵力，只显示自己的格子
    const b = this.board, i = this.selected;
    const selArmy = i >= 0 && b.owner[i] === this.me ? String(b.army[i]) : '–';
    if (selArmy !== this.data.selArmy) this.setData({ selArmy });
  },

  // ---------- 操作 ----------

  queueMove(from, to) {
    if (this.data.dead || this.data.over || this.board.isMountain(to)) return;
    const half = this.data.half;
    const move = { id: ++this.moveId, from, to, half };
    net.send({ type: 'move', ...move });
    this.queue.push(move);
    this.selected = to;
    if (half) this.setData({ half: false });
    this.board.follow(to);
    this.redraw();
  },

  onTap(x, y) {
    const i = this.board.tileAt(x, y);
    if (i < 0) return;
    if (this.board.adjacent(this.selected, i)) this.queueMove(this.selected, i);
    else this.selected = i === this.selected ? -1 : i;
    this.redraw();
  },

  dir(e) {
    if (!this.board || this.selected < 0) return;
    const to = this.board.neighbor(this.selected, Number(e.currentTarget.dataset.d));
    if (to >= 0) this.queueMove(this.selected, to);
  },

  // 半兵只作用于下一步，走完自动回到全兵
  setFull() {
    this.setData({ half: false }, () => this.redraw());
  },

  setHalf() {
    this.setData({ half: true }, () => this.redraw());
  },

  swapHands() {
    const dpadLeft = !this.data.dpadLeft;
    wx.setStorageSync('dpadLeft', dpadLeft);
    this.setData({ dpadLeft });
  },

  touchStart(e) {
    if (this.board) this.gestures.start(e);
  },

  touchMove(e) {
    if (this.board) this.gestures.move(e);
  },

  touchEnd(e) {
    if (this.board) this.gestures.end(e);
  },
});
