// 全局唯一的 WebSocket 连接。断线自动重连；重连后发 hello，服务端会把玩家放回原房间。
const config = require('../config');

let task = null;
let open = false;
let connecting = false;
let retryTimer = null;
let retryDelay = 1000;
let pending = [];
const listeners = {}; // type -> Set<fn>
const last = {}; // type -> 最近一条消息，页面加载时可补读

function pid() {
  let id = wx.getStorageSync('pid');
  if (!id) {
    id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    wx.setStorageSync('pid', id);
  }
  return id;
}

function name() {
  return wx.getStorageSync('name') || '';
}

function setName(n) {
  wx.setStorageSync('name', n);
}

async function connect() {
  if (open || connecting) return;
  connecting = true;
  try {
    if (config.mode === 'cloud') {
      const res = await wx.cloud.connectContainer({
        config: { env: config.cloudEnv },
        service: config.cloudService,
        path: '/',
      });
      task = res.socketTask;
    } else {
      task = wx.connectSocket({ url: config.localUrl });
    }
  } catch (e) {
    connecting = false;
    scheduleRetry();
    return;
  }
  const t = task;
  t.onOpen(() => {
    if (t !== task) return;
    open = true;
    connecting = false;
    retryDelay = 1000;
    emit('_status', true);
    t.send({ data: JSON.stringify({ type: 'hello', pid: pid(), name: name() }) });
    const q = pending;
    pending = [];
    q.forEach((m) => t.send({ data: m }));
  });
  t.onMessage(({ data }) => {
    let msg;
    try {
      msg = JSON.parse(data);
    } catch (e) {
      return;
    }
    last[msg.type] = msg;
    emit(msg.type, msg);
  });
  const down = () => {
    if (t !== task) return;
    task = null;
    open = false;
    connecting = false;
    emit('_status', false);
    scheduleRetry();
  };
  t.onClose(down);
  t.onError(down);
}

function scheduleRetry() {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    connect();
  }, retryDelay);
  retryDelay = Math.min(retryDelay * 2, 5000);
}

function ensureConnected() {
  if (open || connecting) return;
  clearTimeout(retryTimer);
  retryTimer = null;
  retryDelay = 1000;
  connect();
}

function send(msg) {
  const data = JSON.stringify(msg);
  if (open) task.send({ data });
  else pending.push(data);
}

function on(type, fn) {
  (listeners[type] = listeners[type] || new Set()).add(fn);
  return () => listeners[type].delete(fn);
}

function emit(type, msg) {
  (listeners[type] || []).forEach((fn) => fn(msg));
}

// 保活：部分网络环境会掐掉长时间无数据的连接
setInterval(() => {
  if (open) task.send({ data: '{"type":"ping"}' });
}, 20000);

module.exports = {
  connect, ensureConnected, send, on, last, pid, name, setName,
  isOpen: () => open,
};
