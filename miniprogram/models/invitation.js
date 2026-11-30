// 已发布的邀请链接可能被收藏，统一送回账号自己的档案入口。
function openOwnRecords() {
  wx.reLaunch({ url: '/pages/role-selection/index' });
}

module.exports = { openOwnRecords };
