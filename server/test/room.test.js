const test = require('node:test');
const assert = require('node:assert');
const { Lobby } = require('../src/room');

function client(lobby, pid) {
  const ws = { readyState: 1, msgs: [], send(m) { this.msgs.push(JSON.parse(m)); }, close() {} };
  lobby.handle(ws, { type: 'hello', pid, name: pid });
  ws.last = (type) => ws.msgs.filter((m) => m.type === type).at(-1);
  return ws;
}

test('地图设置：只有房主能改，数值截断到范围内，开局按设置生成', () => {
  const lobby = new Lobby();
  const a = client(lobby, 'host-0000');
  const b = client(lobby, 'guest-000');
  lobby.handle(a, { type: 'create_room' });
  const code = a.last('room_state').code;
  lobby.handle(b, { type: 'join_room', code });
  assert.deepStrictEqual(a.last('room_state').settings, { size: null, mountains: 20, cities: 3 });
  assert.strictEqual(a.last('room_state').autoSize, 18);

  lobby.handle(b, { type: 'set_settings', size: 30 });
  assert.strictEqual(a.last('room_state').settings.size, null);

  lobby.handle(a, { type: 'set_settings', size: 99, mountains: -5, cities: 4.6 });
  assert.deepStrictEqual(b.last('room_state').settings, { size: 40, mountains: 0, cities: 5 });
  lobby.handle(a, { type: 'set_settings', size: null });
  assert.strictEqual(b.last('room_state').settings.size, null);
  lobby.handle(a, { type: 'set_settings', size: 25 });

  lobby.handle(a, { type: 'start' });
  assert.strictEqual(b.last('game_start').width, 25);
  lobby.handle(a, { type: 'set_settings', size: 30 }); // 对局中不能改
  assert.strictEqual(a.last('room_state').settings.size, 25);

  lobby.handle(a, { type: 'leave' });
  lobby.handle(b, { type: 'leave' });
});

test('人机对战：建房带电脑，房主可增删电脑，电脑会自己走，真人走光后房间解散', () => {
  const lobby = new Lobby();
  const a = client(lobby, 'host-0000');
  const b = client(lobby, 'guest-000');
  lobby.handle(a, { type: 'create_room', bot: 'hard' });
  let rs = a.last('room_state');
  assert.deepStrictEqual(rs.players.map((p) => p.bot), [null, 'hard']);
  assert.strictEqual(rs.players[1].name, '电脑·困难');
  const code = rs.code;

  lobby.handle(b, { type: 'join_room', code });
  lobby.handle(b, { type: 'add_bot', level: 'easy' }); // 不是房主
  lobby.handle(a, { type: 'add_bot', level: 'nope' }); // 没有这个难度
  lobby.handle(a, { type: 'add_bot', level: 'hard' });
  rs = a.last('room_state');
  assert.deepStrictEqual(rs.players.map((p) => p.name), ['host-0000', '电脑·困难', 'guest-000', '电脑·困难2']);

  lobby.handle(a, { type: 'remove_bot', pid: rs.players[2].pid }); // 真人不能被当成电脑移除
  lobby.handle(a, { type: 'remove_bot', pid: rs.players[3].pid });
  assert.strictEqual(a.last('room_state').players.length, 3);

  lobby.handle(b, { type: 'leave' });
  lobby.handle(a, { type: 'start' });
  const room = lobby.rooms.get(code);
  clearInterval(room.timer); // 手动推进
  assert.strictEqual(a.last('game_start').players.length, 2);
  lobby.handle(a, { type: 'add_bot', level: 'easy' }); // 对局中不能加
  assert.strictEqual(room.members.length, 2);
  for (let i = 0; i < 60 && room.game; i++) lobby.step(room);
  assert.ok(a.last('tick').scores[1].land > 5, '电脑没有扩张');

  lobby.handle(a, { type: 'leave' });
  assert.strictEqual(lobby.rooms.has(code), false);
});
