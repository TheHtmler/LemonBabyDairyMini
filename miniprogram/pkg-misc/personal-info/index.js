const { getCurrentBabyUid } = require('../../utils/babyAccount');
const APP_VERSION = '1.0.0';

function roleText(role) {
  if (role === 'creator') return '创建者';
  return '未绑定';
}

function roleDescription(role) {
  if (role === 'creator') return '可查看和填写自己创建的宝宝档案';
  return '当前未绑定宝宝记录';
}

function defaultDisplayName(role) {
  if (role === 'creator') return '创建者';
  return '未绑定用户';
}

function displayNameCacheKey(babyUid, role) {
  return babyUid && role ? `personal_display_name_${babyUid}_${role}` : '';
}

function formatSystemInfo(systemInfo = {}) {
  const parts = [
    systemInfo.brand,
    systemInfo.model,
    systemInfo.platform,
    systemInfo.system
  ].filter(Boolean);

  const suffix = [
    systemInfo.version ? `微信 ${systemInfo.version}` : '',
    systemInfo.SDKVersion ? `基础库 ${systemInfo.SDKVersion}` : ''
  ].filter(Boolean);

  return [...parts, ...suffix].join(' | ') || '未获取';
}

function getCurrentRouteText() {
  const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
  const currentPage = pages && pages.length ? pages[pages.length - 1] : null;
  return currentPage?.route || 'pkg-misc/personal-info/index';
}

Page({
  data: {
    loading: true,
    saving: false,
    babyInfo: null,
    babyName: '暂无记录',
    babyUid: '',
    userRole: '',
    roleLabel: '未绑定',
    roleDescription: '当前未绑定宝宝记录',
    bindingStatus: '未绑定宝宝记录',
    displayName: '',
    displayNameInput: '',
    creatorInfoText: '未记录',
    currentRouteText: 'pkg-misc/personal-info/index',
    systemInfoText: '未获取',
    appVersion: APP_VERSION
  },

  onShow() {
    this.loadPersonalInfo();
  },

  async loadPersonalInfo() {
    const app = getApp();
    try {
      await app.waitForInitialization();
    } catch (error) {
      wx.showToast({ title: '暂时无法加载账号信息', icon: 'none' });
    }
    const babyUid = getCurrentBabyUid();
    const userRole = babyUid ? 'creator' : '';
    const babyInfo = babyUid ? await app.getBabyInfo({ refreshAvatar: false }).catch(() => null) : null;
    const relation = babyUid ? await this.loadRelationInfo(babyUid) : null;
    const cacheKey = displayNameCacheKey(babyUid, userRole);
    const cachedDisplayName = cacheKey ? wx.getStorageSync(cacheKey) : '';
    const displayName = relation?.displayName || cachedDisplayName || defaultDisplayName(userRole);
    const systemInfo = wx.getSystemInfoSync ? wx.getSystemInfoSync() : {};
    this.setData({
      loading: false,
      babyInfo,
      babyName: babyInfo?.name || '暂无记录',
      babyUid,
      userRole,
      roleLabel: roleText(userRole),
      roleDescription: roleDescription(userRole),
      bindingStatus: babyUid ? '已绑定宝宝记录' : '未绑定宝宝记录',
      displayName,
      displayNameInput: displayName,
      creatorInfoText: babyUid ? displayName : '未记录',
      currentRouteText: getCurrentRouteText(),
      systemInfoText: formatSystemInfo(systemInfo)
    });
  },

  async loadRelationInfo(babyUid) {
    const openid = getApp().globalData.openid;
    if (!openid || babyUid !== getCurrentBabyUid()) return null;

    try {
      const db = wx.cloud.database();
      const res = await db.collection('baby_creators').where({
        _openid: openid,
        babyUid
      }).limit(1).get();
      return (res.data && res.data[0]) || null;
    } catch (error) {
      console.error('读取个人身份信息失败:', error);
      return null;
    }
  },

  onDisplayNameInput(e) {
    this.setData({
      displayNameInput: e.detail.value || ''
    });
  },

  async saveDisplayName() {
    const displayName = String(this.data.displayNameInput || '').trim();
    if (!displayName) {
      wx.showToast({ title: '请输入展示名称', icon: 'none' });
      return;
    }
    if (displayName.length > 12) {
      wx.showToast({ title: '展示名称最多12个字', icon: 'none' });
      return;
    }

    const { userRole, babyUid } = this.data;
    const openid = getApp().globalData.openid;

    if (!openid || !babyUid || babyUid !== getCurrentBabyUid()) {
      wx.showToast({ title: '当前未绑定宝宝记录', icon: 'none' });
      return;
    }

    this.setData({ saving: true });
    try {
      const db = wx.cloud.database();
      const res = await db.collection('baby_creators').where({
        _openid: openid,
        babyUid
      }).limit(1).get();
      const relation = res.data && res.data[0];
      if (!relation) {
        throw new Error('未找到身份记录');
      }

      await db.collection('baby_creators').doc(relation._id).update({
        data: {
          displayName,
          updatedAt: db.serverDate()
        }
      });

      const cacheKey = displayNameCacheKey(babyUid, userRole);
      if (cacheKey) {
        wx.setStorageSync(cacheKey, displayName);
      }

      this.setData({
        displayName,
        displayNameInput: displayName,
        creatorInfoText: displayName,
        saving: false
      });
      wx.showToast({ title: '已保存', icon: 'success' });
    } catch (error) {
      console.error('保存展示名称失败:', error);
      this.setData({ saving: false });
      wx.showToast({ title: error.message || '保存失败', icon: 'none' });
    }
  },

  copyAccountStatus() {
    const app = typeof getApp === 'function' ? getApp() : { globalData: {} };
    const openid = app.globalData.openid || wx.getStorageSync('openid') || '';
    const lines = [
      '账号状态',
      `当前记录：${this.data.babyName || '暂无记录'}`,
      `当前身份：${this.data.roleLabel}`,
      `OpenID：${openid || '未获取'}`,
      `展示名称：${this.data.displayName || defaultDisplayName(this.data.userRole)}`,
      `创建者：${this.data.creatorInfoText}`,
      `绑定状态：${this.data.bindingStatus}`,
      `排查标识：${this.data.babyUid || '未绑定'}`,
      `当前页面：${this.data.currentRouteText}`,
      `设备信息：${this.data.systemInfoText}`,
      `小程序版本：${this.data.appVersion}`
    ];

    wx.setClipboardData({
      data: lines.join('\n'),
      success: () => {
        wx.showToast({ title: '账号状态已复制', icon: 'success' });
      }
    });
  }
});
