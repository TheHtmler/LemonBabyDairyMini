const { checkAdminPermission } = require('./adminAccess');

function deniedError() {
  return Object.assign(new Error('当前账号无权访问'), { code: 'NO_PERMISSION' });
}

function isPermissionDenied(code) {
  return code === 'NO_PERMISSION' || code === 'FORBIDDEN';
}

function registerAdminPage(permission, { adminTitle, onAdminShow, onAdminAccessRevoked, onHide, onUnload, ...page }) {
  const initialData = JSON.stringify(page.data);

  Page({
    ...page,
    data: { ...page.data, hasAccess: false, checkingAccess: true, accessError: '' },

    onShow() {
      return this.checkAccess();
    },

    onHide() {
      this._accessCheck = null;
      this.setData({ checkingAccess: true });
      if (onHide) onHide.call(this);
    },

    onUnload() {
      this._adminPageClosed = true;
      this._accessCheck = null;
      if (onUnload) onUnload.call(this);
    },

    async checkAccess() {
      const check = {};
      this._accessCheck = check;
      if (adminTitle && this.data.hasAccess) wx.setNavigationBarTitle({ title: '系统配置' });
      this.setData({ checkingAccess: true, accessError: '' });

      let allowed;
      try {
        allowed = await checkAdminPermission(permission);
      } catch (error) {
        if (this._accessCheck === check) {
          this.setData({ checkingAccess: false, accessError: error.message || '权限校验失败，请重试' });
        }
        return;
      }
      if (this._accessCheck !== check) return;
      if (!allowed) {
        this.revokeAdminAccess();
        return;
      }

      const firstAccess = !this.data.hasAccess;
      this.setData({ hasAccess: true, checkingAccess: false });
      if (adminTitle) wx.setNavigationBarTitle({ title: adminTitle });
      if (onAdminShow) await onAdminShow.call(this, firstAccess);
    },

    revokeAdminAccess() {
      if (this._adminPageClosed) return;
      this._accessCheck = null;
      this._accessGeneration = (this._accessGeneration || 0) + 1;
      if (adminTitle && this.data.hasAccess && !this.data.checkingAccess) {
        wx.setNavigationBarTitle({ title: '系统配置' });
      }
      // 权限被撤回时清理已加载的列表和草稿，重新授权后按初次进入加载。
      this.setData({ ...JSON.parse(initialData), hasAccess: false, checkingAccess: false, accessError: '' });
      if (onAdminAccessRevoked) onAdminAccessRevoked.call(this);
    },

    async runAdminRequest(operation) {
      if (!this.data.hasAccess || this._adminPageClosed) throw deniedError();
      const generation = this._accessGeneration;
      try {
        const result = await operation();
        if (this._adminPageClosed || generation !== this._accessGeneration) throw deniedError();
        return result;
      } catch (error) {
        if (generation === this._accessGeneration && isPermissionDenied(error.code)) {
          this.revokeAdminAccess();
        }
        throw error;
      }
    },

    callAdminCloudFunction(options) {
      return this.runAdminRequest(async () => {
        const response = await wx.cloud.callFunction(options);
        if (!response.result?.ok && isPermissionDenied(response.result?.code)) {
          throw deniedError();
        }
        return response;
      });
    }
  });
}

module.exports = { registerAdminPage };
