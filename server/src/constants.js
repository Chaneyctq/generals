// 真实地形
const EMPTY = 0;
const MOUNTAIN = 1;
const CITY = 2;
const GENERAL = 3;
// 只出现在下发给玩家的视图里
const FOG = 4;
const FOG_OBSTACLE = 5; // 迷雾中的山地或城市，看不出是哪种

const TICK_MS = Number(process.env.TICK_MS) || 500;
const RECONNECT_GRACE_MS = Number(process.env.RECONNECT_GRACE_MS) || 60000;
const MAX_PLAYERS = 8;
const MAX_QUEUE = 200;

// 房主可调的地图设置。size 为 null 时按人数自动决定边长；mountains / cities 是占格子总数的百分比
const DEFAULT_SETTINGS = { size: null, mountains: 20, cities: 3 };
const SETTINGS_LIMITS = { size: [12, 40], mountains: [0, 40], cities: [0, 10] };

module.exports = {
  EMPTY, MOUNTAIN, CITY, GENERAL, FOG, FOG_OBSTACLE,
  TICK_MS, RECONNECT_GRACE_MS, MAX_PLAYERS, MAX_QUEUE,
  DEFAULT_SETTINGS, SETTINGS_LIMITS,
};
