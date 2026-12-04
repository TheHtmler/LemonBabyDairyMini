const NO_ADMIN_ACCESS = { isSuperAdmin: false, permissions: [] };
let pendingAccess;

function getActiveOpenid() {
  if (wx.getStorageSync('account_logged_out') === true) return '';
  return getApp()?.globalData?.openid || '';
}

async function callAdminManager(action, data = {}) {
  const openid = getActiveOpenid();
  if (!openid) throw new Error('请先登录');

  const response = await wx.cloud.callFunction({ name: 'adminManager', data: { ...data, action } });
  if (getActiveOpenid() !== openid) throw new Error('账号状态已变化，请重新进入页面');

  const result = response?.result;
  if (!result?.ok) {
    const error = new Error(result?.message || '管理员服务暂时不可用，请稍后重试');
    error.code = result?.code;
    throw error;
  }
  return result.data;
}

async function fetchAdminAccess() {
  const app = getApp();
  if (wx.getStorageSync('account_logged_out') === true) return NO_ADMIN_ACCESS;
  if (!getActiveOpenid() && app?.initReady) await app.initReady;
  const openid = getActiveOpenid();
  if (!openid) return NO_ADMIN_ACCESS;
  if (pendingAccess?.openid === openid) return pendingAccess.request;

  // 只合并进行中的查询，每次重新进入管理页面都从云端确认权限。
  const request = callAdminManager('getMyAccess').finally(() => {
    if (pendingAccess?.request === request) pendingAccess = null;
  });
  pendingAccess = { openid, request };
  return request;
}

function hasAdminPermission(access, permission) {
  return access?.isSuperAdmin === true || (Array.isArray(access?.permissions) && access.permissions.includes(permission));
}

async function checkAdminPermission(permission) {
  return hasAdminPermission(await fetchAdminAccess(), permission);
}

module.exports = { callAdminManager, fetchAdminAccess, hasAdminPermission, checkAdminPermission };
