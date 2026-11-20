// 连接方式：
//   local：连本机起的服务（cd server && npm start）。真机预览时把 localhost 换成电脑的局域网 IP，
//          并在开发者工具「详情 → 本地设置」勾选「不校验合法域名」。
//   cloud：连微信云托管，填云托管环境 ID 和服务名。
module.exports = {
  mode: 'local',
  localUrl: 'ws://10.244.50.124:3000',
  cloudEnv: '',
  cloudService: 'generals',
};
