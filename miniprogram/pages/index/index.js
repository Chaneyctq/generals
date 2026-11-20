const net = require('../../utils/net');

Page({
  data: {
    name: '',
    code: '',
    online: false,
  },

  onLoad(query) {
    this.setData({ name: net.name(), code: query.code || '', online: net.isOpen() });
    this.offs = [
      net.on('_status', (online) => this.setData({ online })),
      // 重启小程序后如果还在某个房间里，直接回到房间
      net.on('hello_ok', (msg) => {
        if (msg.room && this.visible) this.goGame();
      }),
      net.on('room_state', () => {
        if (this.waiting && this.visible) this.goGame();
      }),
      net.on('error', (msg) => {
        this.waiting = false;
        wx.hideLoading();
        wx.showToast({ title: msg.msg, icon: 'none' });
      }),
    ];
    this.visible = true;
    if (net.last.hello_ok && net.last.hello_ok.room) this.goGame();
    // 从分享卡片进来，带着房间号
    else if (query.code && net.name()) this.join();
  },

  onShow() {
    this.visible = true;
  },

  onHide() {
    this.visible = false;
  },

  onUnload() {
    this.offs.forEach((off) => off());
  },

  onName(e) {
    this.setData({ name: e.detail.value });
  },

  onCode(e) {
    this.setData({ code: e.detail.value });
  },

  checkName() {
    const name = this.data.name.trim();
    if (!name) {
      wx.showToast({ title: '先填个昵称', icon: 'none' });
      return null;
    }
    net.setName(name);
    return name;
  },

  create() {
    const name = this.checkName();
    if (!name) return;
    this.waiting = true;
    wx.showLoading({ title: '创建中' });
    net.send({ type: 'create_room', name });
  },

  // 建一个带电脑的房间，进等待室后还能调地图、再加电脑
  vsBot(e) {
    const name = this.checkName();
    if (!name) return;
    this.waiting = true;
    wx.showLoading({ title: '创建中' });
    net.send({ type: 'create_room', name, bot: e.currentTarget.dataset.level });
  },

  join() {
    const name = this.checkName();
    if (!name) return;
    if (!/^\d{4}$/.test(this.data.code)) {
      wx.showToast({ title: '房间号是 4 位数字', icon: 'none' });
      return;
    }
    this.waiting = true;
    wx.showLoading({ title: '加入中' });
    net.send({ type: 'join_room', code: this.data.code, name });
  },

  goGame() {
    this.waiting = false;
    wx.hideLoading();
    wx.reLaunch({ url: '/pages/game/game' });
  },
});
