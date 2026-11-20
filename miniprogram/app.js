const config = require('./config');
const net = require('./utils/net');

App({
  onLaunch() {
    if (config.mode === 'cloud') {
      wx.cloud.init({ env: config.cloudEnv });
    }
    net.connect();
  },

  // 从后台回来时连接可能已被系统断开
  onShow() {
    net.ensureConnected();
  },

  // 体验版二维码或旧分享链接指向不存在的页面时，回到首页（必须同步跳转）
  onPageNotFound(res) {
    const code = res.query && res.query.code;
    wx.reLaunch({ url: code ? `/pages/index/index?code=${code}` : '/pages/index/index' });
  },
});
