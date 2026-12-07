// app.js
// 跨分包共享工具：主包显式引用，避免「主包未使用的 JS」质量检测误报
require('./utils/nutritionTargetPreview');
const feedback = require('./utils/feedback');
const { invalidateCloudTempUrl } = require('./utils/cloudTempUrlCache');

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
    this.refreshBabyMedia();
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
      const openid = await this.getOpenid();
      console.log('openid获取成功:', openid);
      
      // 2. 获取用户角色
      console.log('步骤2: 获取用户角色...');
      const userRole = await this.getUserRole();
      console.log('用户角色获取完成:', userRole);
      
      // 3. 验证宝宝信息（如果用户角色存在）
      let babyInfoValid = false;
      if (userRole) {
        console.log('步骤3: 验证宝宝信息...');
        babyInfoValid = await this.validateBabyInfo();
        console.log('宝宝信息验证完成:', babyInfoValid);
      } else {
        console.log('步骤3: 跳过宝宝信息验证（无用户角色）');
      }
      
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
      
      throw error;
    }
  },
  
  // 获取openid
  async getOpenid() {
    try {
      const cachedOpenid = this.globalData.openid || wx.getStorageSync('openid');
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
      wx.removeStorageSync('has_selected_role');
      wx.removeStorageSync('user_role');
      wx.removeStorageSync('baby_uid');
      wx.removeStorageSync('creator_phone');
      wx.removeStorageSync('bound_creator_phone');
      wx.removeStorageSync('baby_info_completed');
      wx.removeStorageSync('baby_info');
      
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

  // 检查用户权限
  async checkPermission() {
    console.log('===app.checkPermission开始===');
    try {
      // 获取openid
      const openid = this.globalData.openid || wx.getStorageSync('openid');
      if (!openid) {
        console.log('未找到openid，无法检查权限');
        this.globalData.permission = false;
        this.globalData.isOwner = false;
        return false;
      }
      
      // 获取宝宝ID
      const babyUid = this.globalData.babyUid || wx.getStorageSync('baby_uid');
      if (!babyUid) {
        console.log('未找到宝宝ID，默认为创建者权限');
        this.globalData.isOwner = true;
        this.globalData.permission = true;
        return true;
      }

      // 查询数据库判断用户角色
      const db = wx.cloud.database({
        env: this.globalData.cloudEnvId
      });
      
      // 检查是否为创建者
      const creatorRes = await db.collection('baby_creators').where({
        _openid: openid,
        babyUid: babyUid
      }).get();
      
      if (creatorRes.data && creatorRes.data.length > 0) {
        console.log('用户是创建者');
        this.globalData.isOwner = true;
        this.globalData.permission = true;
        return true;
      }
      
      // 检查是否为参与者
      const participantRes = await db.collection('baby_participants').where({
        _openid: openid,
        babyUid: babyUid
      }).get();
      
      if (participantRes.data && participantRes.data.length > 0) {
        console.log('用户是参与者');
        this.globalData.isOwner = false;
        this.globalData.permission = true;
        return true;
      }
      
      // 默认没有权限
      console.log('用户无权限访问当前宝宝');
      this.globalData.isOwner = false;
      this.globalData.permission = false;
      return false;
    } catch (error) {
      console.error('检查权限失败:', error);
      this.globalData.isOwner = false;
      this.globalData.permission = false;
      return false;
    }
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
    try {
      const openid = this.globalData.openid;
      if (!openid) {
        console.error('getUserRole: openid为空，无法获取用户角色');
        return null;
      }

      if (wx.getStorageSync(ACCOUNT_LOGGED_OUT_KEY)) {
        console.log('检测到本机已注销，跳过云端角色自动恢复');
        return null;
      }
      
      console.log('开始查询用户角色，openid:', openid);
      const db = wx.cloud.database();
      const storedBabyUid = this.globalData.babyUid || wx.getStorageSync('baby_uid') || '';

      console.log('检查用户是否为创建者...');
      const creatorResult = await db.collection('baby_creators').where({
        _openid: openid
      }).get();
      const participantResult = await db.collection('baby_participants').where({
        _openid: openid
      }).get();

      const bindings = [];
      const validBabyInfoMap = new Map();
      for (const creatorInfo of creatorResult.data || []) {
        if (!creatorInfo?.babyUid) continue;
        const babyInfo = await this.fetchCompleteBabyInfo(creatorInfo.babyUid);
        if (!babyInfo) continue;
        validBabyInfoMap.set(creatorInfo.babyUid, babyInfo);
        bindings.push({ ...creatorInfo, role: 'creator' });
      }
      for (const participantInfo of participantResult.data || []) {
        if (!participantInfo?.babyUid) continue;
        if (bindings.some((item) => item.babyUid === participantInfo.babyUid)) continue;
        const babyInfo = await this.fetchCompleteBabyInfo(participantInfo.babyUid);
        if (!babyInfo) continue;
        validBabyInfoMap.set(participantInfo.babyUid, babyInfo);
        bindings.push({ ...participantInfo, role: 'participant' });
      }

      const activeBinding = bindings.find((item) => item.babyUid === storedBabyUid)
        || bindings.find((item) => item.role === 'creator')
        || bindings[0]
        || null;
      if (activeBinding) {
        const detectedRole = activeBinding.role;
        this.globalData.userRole = detectedRole;
        this.globalData.isLoggedIn = true;
        wx.setStorageSync('user_role', detectedRole);
        wx.setStorageSync('has_selected_role', true);
        if (detectedRole === 'creator' && activeBinding.phone) {
          wx.setStorageSync('creator_phone', activeBinding.phone);
          this.globalData.creatorPhone = activeBinding.phone;
        }
        if (detectedRole === 'participant' && activeBinding.creatorPhone) {
          wx.setStorageSync('bound_creator_phone', activeBinding.creatorPhone);
          this.globalData.creatorPhone = activeBinding.creatorPhone;
        }
        wx.setStorageSync('baby_uid', activeBinding.babyUid);
        this.globalData.babyUid = activeBinding.babyUid;
        wx.setStorageSync('baby_info_completed', true);
        // 只缓存最终选中宝宝的信息；校验阶段不再逐个写缓存，避免多宝宝时张冠李戴
        const activeBabyInfo = validBabyInfoMap.get(activeBinding.babyUid);
        if (activeBabyInfo) {
          try {
            await this.cacheBabyInfo(activeBabyInfo, { forceRefresh: true });
          } catch (cacheError) {
            console.warn('缓存当前宝宝信息失败（已忽略）:', cacheError);
          }
        }
        console.log('===app.getUserRole结束：恢复宝宝', activeBinding.babyUid, detectedRole, '===');
        return detectedRole;
      }
      
      // 数据库中也没有找到用户角色信息
      console.log('===app.getUserRole结束：数据库中未找到用户角色信息===');
      return null;
      
    } catch (error) {
      console.error('app.getUserRole失败:', error);
      throw new Error(`获取用户角色失败: ${error.message}`);
    }
  },

  getDefaultBabyAvatarUrl() {
    return '/images/LemonLogo.png';
  },

  getAvatarCacheKey(babyUid) {
    return babyUid ? `baby_avatar_cache_${babyUid}` : '';
  },

  async refreshBabyMedia() {
    const { babyUid, openid, babyInfo } = this.globalData;
    if (!babyUid || !openid || babyInfo?.babyUid !== babyUid) return null;
    const current = () => this.globalData.babyUid === babyUid && this.globalData.openid === openid;
    const existing = this._babyMediaRefresh;
    if (existing?.babyUid === babyUid && existing.openid === openid) return existing.promise;

    const unchanged = () => current() && (this.globalData.babyInfo?.avatarFileId || '') === (babyInfo.avatarFileId || '');
    const promise = (async () => {
      try {
        const { data } = await wx.cloud.database({ env: this.globalData.cloudEnvId }).collection('baby_info')
          .where({ babyUid }).field({ babyUid: true, avatarFileId: true, avatarUrl: true, mediaRevision: true, updatedAt: true })
          .limit(1).get();
        const remote = data?.[0];
        if (!remote || !unchanged()) return null;
        const fileId = remote.avatarFileId || '';
        const legacyUrl = remote.avatarUrl || this.getDefaultBabyAvatarUrl();
        const changed = fileId !== (babyInfo.avatarFileId || '') || (!fileId && legacyUrl !== babyInfo.avatarUrl);
        const mediaRevision = Number(remote.mediaRevision) || 0;
        const cached = fileId && wx.getStorageSync(this.getAvatarCacheKey(babyUid));
        const needsUrl = changed || (fileId && (cached?.fileId !== fileId || !cached.url || !(cached.expiresAt > Date.now())));
        if (!needsUrl && mediaRevision === (Number(babyInfo.mediaRevision) || 0)
            && String(remote.updatedAt || '') === String(babyInfo.updatedAt || '')) return this.globalData.babyInfo;
        const avatarUrl = needsUrl
          ? await this.resolveBabyAvatarUrl(remote, { isCurrent: unchanged })
          : this.globalData.babyInfo.avatarUrl;
        if (!unchanged()) return null;
        const next = { ...this.globalData.babyInfo, avatarFileId: fileId, avatarUrl, mediaRevision, updatedAt: remote.updatedAt || null };
        this.globalData.babyInfo = next;
        wx.setStorageSync('baby_info', next);
        return next;
      } catch (_) {
        return current() ? this.globalData.babyInfo : null;
      }
    })();
    this._babyMediaRefresh = { babyUid, openid, promise };
    try { return await promise; }
    finally {
      if (this._babyMediaRefresh?.promise === promise) this._babyMediaRefresh = null;
    }
  },

  async resolveBabyAvatarUrl(babyInfo, options = {}) {
    const { forceRefresh = false, isCurrent = () => true } = options;
    const babyUid = babyInfo?.babyUid || this.globalData.babyUid || wx.getStorageSync('baby_uid');
    const fileId = babyInfo?.avatarFileId || '';
    const cacheKey = this.getAvatarCacheKey(babyUid);
    const now = Date.now();
    const cached = cacheKey ? wx.getStorageSync(cacheKey) : null;

    if (
      !forceRefresh &&
      cached &&
      cached.url &&
      cached.expiresAt > now &&
      cached.fileId === fileId
    ) {
      return cached.url;
    }

    if (cached && cached.fileId !== fileId && isCurrent()) {
      wx.removeStorageSync(cacheKey);
      invalidateCloudTempUrl(cached.fileId);
    }

    if (!babyUid || !fileId) {
      return babyInfo?.avatarUrl || this.getDefaultBabyAvatarUrl();
    }

    try {
      const { fileList } = await wx.cloud.getTempFileURL({
        fileList: [{ fileID: fileId, maxAge: 604800 }],
        config: { env: this.globalData.cloudEnvId }
      });
      const url = fileList?.[0]?.tempFileURL;
      if (url) {
        if (isCurrent()) wx.setStorageSync(cacheKey, {
          fileId,
          url,
          expiresAt: now + 6 * 24 * 60 * 60 * 1000
        });
        return url;
      }
    } catch (error) {
      console.error('解析宝宝头像失败:', error);
    }

    return babyInfo?.avatarUrl || this.getDefaultBabyAvatarUrl();
  },

  async resolveBabyCaregiverInfo(babyUid) {
    if (!babyUid) {
      return {
        creatorInfo: null,
        participantsInfo: { count: 0, displayNames: [] }
      };
    }

    try {
      const db = wx.cloud.database();
      const [creatorRes, participantRes] = await Promise.all([
        db.collection('baby_creators').where({ babyUid }).limit(1).get(),
        db.collection('baby_participants').where({ babyUid }).get()
      ]);
      const creator = creatorRes.data && creatorRes.data[0];
      const participants = participantRes.data || [];

      return {
        creatorInfo: creator ? {
          role: 'creator',
          displayName: creator.displayName || '创建者'
        } : null,
        participantsInfo: {
          count: participants.length,
          displayNames: participants.map((item, index) => (
            item.displayName || `参与者${index + 1}`
          ))
        }
      };
    } catch (error) {
      console.error('读取宝宝协作信息失败:', error);
      return {
        creatorInfo: null,
        participantsInfo: { count: 0, displayNames: [] }
      };
    }
  },

  async cacheBabyInfo(babyInfo, options = {}) {
    if (!babyInfo) return null;

    const avatarUrl = await this.resolveBabyAvatarUrl(babyInfo, options);
    const caregiverInfo = await this.resolveBabyCaregiverInfo(babyInfo.babyUid);
    const { inviteCode, inviteCodeExpiry, ...profile } = babyInfo;
    const normalizedBabyInfo = {
      ...profile,
      avatarUrl: avatarUrl || this.getDefaultBabyAvatarUrl(),
      ...caregiverInfo
    };

    if (normalizedBabyInfo.babyUid) {
      this.globalData.babyUid = normalizedBabyInfo.babyUid;
    }
    this.globalData.babyInfo = normalizedBabyInfo;
    wx.setStorageSync('baby_info', normalizedBabyInfo);

    return normalizedBabyInfo;
  },

  /**
   * 轻量校验宝宝信息是否完整（无副作用）
   * 与 validateBabyInfoFromDB 不同：不写本地缓存、不改全局状态，
   * 供多宝宝场景下逐个校验绑定关系时使用，避免缓存被刷成最后一个校验的宝宝。
   * @returns {Promise<Object|null>} 信息完整时返回 baby_info 文档，否则 null
   */
  async fetchCompleteBabyInfo(babyUid) {
    try {
      if (!babyUid) return null;
      const db = wx.cloud.database();
      const babyInfoResult = await db.collection('baby_info').where({
        babyUid: babyUid
      }).get();
      const babyInfo = babyInfoResult.data && babyInfoResult.data[0];
      if (babyInfo && babyInfo.name && babyInfo.birthday && babyInfo.weight) {
        return babyInfo;
      }
      return null;
    } catch (error) {
      console.error('fetchCompleteBabyInfo失败:', babyUid, error);
      return null;
    }
  },

  /**
   * 从数据库验证宝宝信息
   * 初始化时使用，确保数据是最新的
   */
  async validateBabyInfoFromDB(openid, babyUid) {
    try {
      if (!openid || !babyUid) {
        console.log('validateBabyInfoFromDB: 缺少openid或babyUid');
        return false;
      }

      console.log('从数据库验证宝宝信息:', { openid, babyUid });
      const db = wx.cloud.database();
      
      // 检查宝宝信息表
      const babyInfoResult = await db.collection('baby_info').where({
        babyUid: babyUid
      }).get();
      
      if (babyInfoResult.data && babyInfoResult.data.length > 0) {
        const babyInfo = babyInfoResult.data[0];
        
        // 验证宝宝信息是否完整
        if (babyInfo.name && babyInfo.birthday && babyInfo.weight) {
          console.log('宝宝信息验证成功，信息完整');
          
          // 更新本地缓存
          wx.setStorageSync('baby_info_completed', true);
          wx.setStorageSync('baby_uid', babyUid);
          
          // 更新全局数据
          this.globalData.babyUid = babyUid;
          await this.cacheBabyInfo(babyInfo, { forceRefresh: true });
          
          return true;
        } else {
          console.log('宝宝信息不完整:', babyInfo);
          return false;
        }
      } else {
        console.log('数据库中未找到宝宝信息');
        return false;
      }
      
    } catch (error) {
      console.error('从数据库验证宝宝信息失败:', error);
      return false;
    }
  },

  /**
   * 验证宝宝信息
   * 检查本地存储的宝宝信息是否与数据库一致
   * 主要用于页面逻辑中的快速检查
   */
  async validateBabyInfo() {
    try {
      const openid = this.globalData.openid;
      if (!openid) {
        console.error('validateBabyInfo: openid为空，无法验证宝宝信息');
        return false;
      }

      // 检查本地存储状态
      const babyInfoCompleted = wx.getStorageSync('baby_info_completed');
      const babyUid = wx.getStorageSync('baby_uid');
      const creatorPhone = wx.getStorageSync('creator_phone');
      const boundCreatorPhone = wx.getStorageSync('bound_creator_phone');
      
      console.log('宝宝信息验证状态:', {
        babyInfoCompleted,
        hasBabyUid: !!babyUid,
        hasCreatorPhone: !!creatorPhone,
        hasBoundCreatorPhone: !!boundCreatorPhone
      });
      
      // 如果本地没有标记完成，直接返回false
      if (!babyInfoCompleted) {
        console.log('本地未标记宝宝信息完成');
        return false;
      }

      // 如果有babyUid，验证数据库中的信息
      if (babyUid) {
        const db = wx.cloud.database();
        
        // 检查创建者表
        const creatorResult = await db.collection('baby_creators').where({
          _openid: openid,
          babyUid: babyUid
        }).get();
        
        if (creatorResult.data && creatorResult.data.length > 0) {
          console.log('宝宝信息验证成功：创建者');
          return true;
        }
        
        // 检查参与者表
        const participantResult = await db.collection('baby_participants').where({
          _openid: openid,
          babyUid: babyUid
        }).get();
        
        if (participantResult.data && participantResult.data.length > 0) {
          console.log('宝宝信息验证成功：参与者');
          return true;
        }
        
        console.log('数据库验证失败：未找到对应的宝宝信息');
        return false;
      }
      
      // 如果没有babyUid但有手机号，可能是新用户
      if (creatorPhone || boundCreatorPhone) {
        console.log('有手机号但无babyUid，可能是新用户');
        return false;
      }
      
      console.log('宝宝信息验证失败：缺少必要信息');
      return false;
      
    } catch (error) {
      console.error('验证宝宝信息失败:', error);
      return false;
    }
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
      const babyUid = this.globalData.babyUid || wx.getStorageSync('baby_uid');
      const babyInfoCompleted = wx.getStorageSync('baby_info_completed');
      // 多宝宝场景：缓存必须属于当前宝宝，否则视为脏缓存丢弃（切换宝宝后旧缓存会张冠李戴）
      const isStaleCache = (cached) => !!(
        cached && cached.babyUid && babyUid && cached.babyUid !== babyUid
      );
      if (!forceDb && this.globalData.babyInfo && !isStaleCache(this.globalData.babyInfo)) {
        console.log('从全局缓存获取宝宝信息');
        return refreshAvatar
          ? await this.cacheBabyInfo(this.globalData.babyInfo, { forceRefresh: forceRefreshAvatar })
          : this.globalData.babyInfo;
      }
      if (!forceDb && babyUid && babyInfoCompleted) {
        // 尝试从本地缓存获取完整信息
        const cachedBabyInfo = wx.getStorageSync('baby_info');
        if (cachedBabyInfo && !isStaleCache(cachedBabyInfo)) {
          console.log('从本地缓存获取宝宝信息');
          return refreshAvatar
            ? await this.cacheBabyInfo(cachedBabyInfo, { forceRefresh: forceRefreshAvatar })
            : cachedBabyInfo;
        }
      }
      
      // 如果本地缓存不存在或不完整，从数据库获取
      if (babyUid) {
        console.log('从数据库获取宝宝信息');
        const db = wx.cloud.database();
        const babyInfoResult = await db.collection('baby_info').where({
          babyUid: babyUid
        }).get();

        if (babyInfoResult.data && babyInfoResult.data.length > 0) {
          const babyInfo = babyInfoResult.data[0];
          return refreshAvatar
            ? await this.cacheBabyInfo(babyInfo, { forceRefresh: forceRefreshAvatar })
            : await this.cacheBabyInfo(babyInfo);
        }
      }
      
      return null;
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
