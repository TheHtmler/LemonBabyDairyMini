// app.js
// 跨分包共享工具：主包显式引用，避免「主包未使用的 JS」质量检测误报
require('./utils/nutritionTargetPreview');
const feedback = require('./utils/feedback');
const { isOwnerMedia, resolveOwnerUrls } = require('./utils/ownerMedia');
const { getCurrentBabyUid, ensureBabyOwner, listCreatorBindings, clearOwnerVerifications } = require('./utils/babyAccount');

const ACCOUNT_LOGGED_OUT_KEY = 'account_logged_out';

App({
  globalData: {
    userInfo: null,
    openid: null,
    permission: false,
    isOwner: false,
    isLoggedIn: true,
    babyInfo: null,
    babyUid: null,
    userRole: '',
    creatorPhone: '',
    cloudEnvId: 'prod-7g5lap9xcf106dbf',
    isInitialized: false,
    initError: null
  },

  // 添加openid就绪的Promise
  openidReady: null,
  // 新增：完整的初始化Promise
  initReady: null,

  onLaunch: function() {
    // 旧版会持久化参与者绑定。冷启动先撤下活动档案，待云端确认归属后再恢复。
    this.preferredBabyUid = wx.getStorageSync('baby_uid') || '';
    // 我的页面曾将宝宝头像复制进账号缓存；保留昵称等资料，重新取回已确权宝宝的头像。
    const userInfo = wx.getStorageSync('userInfo');
    if (userInfo?.avatarUrl) {
      const { avatarUrl, ...profile } = userInfo;
      wx.setStorageSync('userInfo', profile);
    }
    this.clearActiveBaby();
    wx.removeStorageSync('openid');
    if (!wx.cloud) {
      console.error('请使用 2.2.3 或以上的基础库以使用云能力');
      return;
    }
    
    // 初始化云环境
    const cloudEnvId = 'prod-7g5lap9xcf106dbf';
    this.globalData.cloudEnvId = cloudEnvId;
    
    wx.cloud.init({
      env: cloudEnvId,
      traceUser: true,
    });
    
    // 创建完整的初始化Promise
    this.initReady = this.initializeApp();
  },

  onShow() {
    feedback.refreshUnreadSilently({ force: true });
  },
  
  /**
   * 完整的应用初始化流程
   * 1. 获取openid
   * 2. 获取用户角色
   * 3. 验证宝宝信息
   */
  async initializeApp() {
    try {
      console.log('=== 开始应用初始化 ===');
      
      // 1. 获取openid
      console.log('步骤1: 获取openid...');
      this.openidReady = this.getOpenid();
      const openid = await this.openidReady;
      console.log('openid获取成功:', openid);
      
      // 2. 获取用户角色
      console.log('步骤2: 获取用户角色...');
      const userRole = await this.getUserRole();
      console.log('用户角色获取完成:', userRole);
      
      const babyInfoValid = await this.validateBabyInfo();

      // 标记初始化完成
      this.globalData.isInitialized = true;
      this.globalData.initError = null;
      feedback.refreshUnreadSilently();
      
      console.log('=== 应用初始化完成 ===');
      return {
        openid,
        userRole,
        babyInfoValid,
        success: true
      };
      
    } catch (error) {
      console.error('应用初始化失败:', error);
      this.globalData.initError = error.message || '初始化失败';
      this.globalData.isInitialized = false;
      this.initReady = null;
      throw error;
    }
  },
  
  // 获取openid
  async getOpenid() {
    try {
      const cachedOpenid = this.globalData.openid;
      if (cachedOpenid) {
        console.log('使用缓存openid');
        this.globalData.openid = cachedOpenid;
        return cachedOpenid;
      }

      console.log('调用云函数获取openid...');
      const result = await wx.cloud.callFunction({
        name: 'getOpenid'
      });
      
      if (result && result.result && result.result.openid) {
        console.log('===getOpenid成功===', result.result);
        const openid = result.result.openid;
        this.globalData.openid = openid;
        wx.setStorageSync('openid', openid);
        return openid;
      } else {
        throw new Error('云函数返回的openid为空');
      }
    } catch (error) {
      console.error('获取openid失败:', error);
      throw new Error(`获取openid失败: ${error.message}`);
    }
  },
  
  // 注销账户
  async logout() {
    try {
      // 清除全局数据（保留openid和云环境ID）
      const openid = this.globalData.openid;
      const cloudEnvId = this.globalData.cloudEnvId;
      
      // 重置全局数据
      this.globalData = {
        userInfo: null,
        openid: openid,
        permission: false,
        isOwner: false,
        isLoggedIn: false,
        babyInfo: null,
        babyUid: null,
        userRole: '',
        creatorPhone: '',
        cloudEnvId: cloudEnvId,
        isInitialized: false,
        initError: null
      };
      // 作废已缓存的初始化 Promise，否则注销后角色选择页 waitForInitialization
      // 会拿到旧的「已登录」结果而错误跳回首页。
      this.initReady = null;
      feedback.resetFeedbackState();
      
      // 重置用户的角色选择状态
      wx.setStorageSync(ACCOUNT_LOGGED_OUT_KEY, true);
      this.clearActiveBaby();
      this.preferredBabyUid = '';

      // 跳转到角色选择页面
      wx.reLaunch({
        url: '/pages/role-selection/index'
      });
      
      return true;
    } catch (error) {
      console.error('注销失败:', error);
      return false;
    }
  },

  clearActiveBaby() {
    clearOwnerVerifications();
    this.verifiedBabyUid = '';
    Object.assign(this.globalData, {
      babyUid: null, babyInfo: null, userRole: '', creatorPhone: '',
      isOwner: false, permission: false
    });
    for (const key of ['baby_uid', 'baby_info', 'baby_info_completed', 'user_role',
      'has_selected_role', 'creator_phone', 'bound_creator_phone']) {
      wx.removeStorageSync(key);
    }
  },

  // 仅在当前微信账号通过云端归属验证后激活本地档案。
  activateCreatorBaby(babyUid, infoCompleted = true) {
    if (this.verifiedBabyUid !== babyUid) {
      this.globalData.babyInfo = null;
      wx.removeStorageSync('baby_info');
    }
    this.verifiedBabyUid = babyUid;
    this.preferredBabyUid = babyUid;
    Object.assign(this.globalData, {
      babyUid, userRole: 'creator', isOwner: true, permission: true, isLoggedIn: true
    });
    wx.setStorageSync('baby_uid', babyUid);
    wx.setStorageSync('user_role', 'creator');
    wx.setStorageSync('has_selected_role', true);
    wx.setStorageSync('baby_info_completed', infoCompleted);
    wx.removeStorageSync(ACCOUNT_LOGGED_OUT_KEY);
  },

  async checkPermission() {
    const allowed = !!getCurrentBabyUid();
    this.globalData.isOwner = allowed;
    this.globalData.permission = allowed;
    return allowed;
  },

  // 更新用户资料
  async updateUserProfile(userInfo) {
    try {
      if (!userInfo) return false;
      
      this.globalData.userInfo = userInfo;
      
      // 保存到本地
      wx.setStorageSync('userInfo', userInfo);
      
      return true;
    } catch (error) {
      console.error('更新用户资料失败:', error);
      return false;
    }
  },
  
  // 获取用户角色
  async getUserRole() {
    const openid = this.globalData.openid;
    if (!openid || wx.getStorageSync(ACCOUNT_LOGGED_OUT_KEY)) return null;

    const bindings = await listCreatorBindings();
    const preferred = getCurrentBabyUid() || this.preferredBabyUid;
    const preferredIndex = bindings.findIndex((item) => item.babyUid === preferred);
    if (preferredIndex > 0) bindings.unshift(...bindings.splice(preferredIndex, 1));
    let unfinishedBabyUid = '';
    for (const creator of bindings) {
      if (!creator.babyUid || !await ensureBabyOwner(creator.babyUid)) continue;
      const babyInfo = await this.fetchBabyInfo(creator.babyUid);
      if (!babyInfo) {
        // 云端已分配身份但建档中断时，下次补填沿用同一个宝宝 ID。
        if (!unfinishedBabyUid) unfinishedBabyUid = creator.babyUid;
        continue;
      }
      const infoCompleted = !!(babyInfo.name && babyInfo.birthday && babyInfo.weight);
      this.activateCreatorBaby(creator.babyUid, infoCompleted);
      if (creator.phone) {
        this.globalData.creatorPhone = creator.phone;
        wx.setStorageSync('creator_phone', creator.phone);
      }
      await this.cacheBabyInfo(babyInfo, { forceRefresh: true });
      return 'creator';
    }
    if (unfinishedBabyUid) {
      this.activateCreatorBaby(unfinishedBabyUid, false);
      return 'creator';
    }
    this.clearActiveBaby();
    return null;
  },

  getDefaultBabyAvatarUrl() {
    return '/images/LemonLogo.png';
  },

  async resolveBabyAvatarUrl(babyInfo, options = {}) {
    const fileID = babyInfo?.avatarFileId || babyInfo?.avatarUrl || '';
    if (!isOwnerMedia(fileID)) return babyInfo?.avatarUrl || this.getDefaultBabyAvatarUrl();
    try {
      const urls = await resolveOwnerUrls([fileID], options.forceRefresh === true);
      return urls.get(fileID) || this.getDefaultBabyAvatarUrl();
    } catch (error) {
      console.warn('读取宝宝头像失败:', error);
      return this.getDefaultBabyAvatarUrl();
    }
  },

  async cacheBabyInfo(babyInfo, options = {}) {
    const babyUid = babyInfo?.babyUid;
    if (!babyUid || babyUid !== getCurrentBabyUid()) return null;
    const avatarUrl = await this.resolveBabyAvatarUrl(babyInfo, options);
    // 切换宝宝期间可能仍有先前的头像请求返回。
    if (babyUid !== getCurrentBabyUid()) return null;
    const normalizedBabyInfo = {
      ...babyInfo,
      avatarUrl: avatarUrl || this.getDefaultBabyAvatarUrl()
    };
    this.globalData.babyInfo = normalizedBabyInfo;
    wx.setStorageSync('baby_info', normalizedBabyInfo);
    return normalizedBabyInfo;
  },

  async fetchBabyInfo(babyUid) {
    const db = wx.cloud.database();
    const result = await db.collection('baby_info').where({ babyUid }).limit(1).get();
    return result.data?.[0] || null;
  },

  async validateBabyInfo() {
    return !!getCurrentBabyUid() && !!wx.getStorageSync('baby_info_completed');
  },

  /**
   * 等待应用初始化完成
   * 供页面调用的方法
   */
  async waitForInitialization() {
    if (this.globalData.isInitialized) {
      const userRole = this.globalData.userRole;
      return {
        openid: this.globalData.openid,
        userRole,
        babyInfoValid: userRole ? await this.validateBabyInfo() : false,
        success: true
      };
    }
    
    if (this.initReady) {
      return await this.initReady;
    }
    
    // 如果initReady不存在，重新初始化
    this.initReady = this.initializeApp();
    return await this.initReady;
  },

  /**
   * 获取宝宝信息
   * 主要用于页面逻辑中的快速读取
   */
  async getBabyInfo(options = {}) {
    try {
      const {
        forceDb = false,
        refreshAvatar = true,
        forceRefreshAvatar = false
      } = options;

      // 首先检查本地缓存
      const babyUid = getCurrentBabyUid();
      if (!babyUid) return null;
      const babyInfoCompleted = wx.getStorageSync('baby_info_completed');
      if (!forceDb && this.globalData.babyInfo?.babyUid === babyUid) {
        console.log('从全局缓存获取宝宝信息');
        return refreshAvatar
          ? await this.cacheBabyInfo(this.globalData.babyInfo, { forceRefresh: forceRefreshAvatar })
          : this.globalData.babyInfo;
      }
      if (!forceDb && babyInfoCompleted) {
        // 尝试从本地缓存获取完整信息
        const cachedBabyInfo = wx.getStorageSync('baby_info');
        if (cachedBabyInfo?.babyUid === babyUid) {
          console.log('从本地缓存获取宝宝信息');
          return refreshAvatar
            ? await this.cacheBabyInfo(cachedBabyInfo, { forceRefresh: forceRefreshAvatar })
            : cachedBabyInfo;
        }
      }
      
      const babyInfo = await this.fetchBabyInfo(babyUid);
      return this.cacheBabyInfo(babyInfo, { forceRefresh: refreshAvatar && forceRefreshAvatar });
    } catch (error) {
      console.error('获取宝宝信息失败:', error);
      return null;
    }
  },

  /**
   * 重新初始化应用
   * 用于错误恢复
   */
  async reinitializeApp() {
    console.log('重新初始化应用...');
    this.globalData.isInitialized = false;
    this.globalData.initError = null;
    this.initReady = this.initializeApp();
    return await this.initReady;
  },
});
