const { ADMIN_MENUS } = require('../../config/developer');
const { fetchAdminAccess, hasAdminPermission } = require('../../utils/adminAccess');

Page({
  data: {
    loading: true,
    error: '',
    configItems: []
  },

  onShow() {
    this.loadConfigItems();
  },

  onUnload() {
    this._accessRequest = null;
  },

  async loadConfigItems() {
    const request = fetchAdminAccess();
    this._accessRequest = request;
    this.setData({ loading: true, error: '', configItems: [] });
    try {
      const access = await request;
      if (this._accessRequest !== request) return;
      const configItems = ADMIN_MENUS.filter(item => (
        item.id !== 'feedback' && hasAdminPermission(access, item.id)
      ));
      this.setData({ loading: false, configItems });
    } catch (error) {
      if (this._accessRequest === request) {
        this.setData({ loading: false, error: error.message || '权限加载失败，请重试' });
      }
    }
  },

  onItemTap(e) {
    const path = e.currentTarget.dataset.path;
    if (this.data.configItems.some(item => item.path === path)) {
      wx.navigateTo({ url: path });
    }
  }
});
