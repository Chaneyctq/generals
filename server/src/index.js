const http = require('http');
const { WebSocketServer } = require('ws');
const { Lobby } = require('./room');

const PORT = Number(process.env.PORT) || 3000;

// 普通 HTTP 请求只用于健康检查
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('ok');
});

const lobby = new Lobby();
const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', (data) => {
    let msg;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    lobby.handle(ws, msg);
  });
  ws.on('close', () => lobby.disconnect(ws));
});

// 清理已经断掉但没收到 close 的连接（比如手机切后台被系统掐断）
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) {
      ws.terminate();
      continue;
    }
    ws.alive = false;
    ws.ping();
  }
}, 30000);

server.listen(PORT, () => console.log(`listening on ${PORT}`));
