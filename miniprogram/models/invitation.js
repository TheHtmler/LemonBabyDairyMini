// 旧邀请链接只打开当前微信账号的正常登录入口。
function openOwnRecords() {
  wx.reLaunch({ url: '/pages/role-selection/index' });
}

module.exports = { openOwnRecords };
