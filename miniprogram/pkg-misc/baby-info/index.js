const { uploadCheckedAvatar } = require('../../utils/ownerMedia');
const { getCurrentBabyUid, switchToBaby } = require('../../utils/babyAccount');
const AVATAR_SECURITY_RISK_MESSAGE = '头像含有违规内容，请更换后再试';
const AVATAR_SECURITY_CHECK_FAILED_MESSAGE = '头像安全检测失败，请稍后重试';

Page({
  data: {
    babyInfo: {
      name: '',
      gender: 'male', // 默认男孩
      birthday: '',
      weight: '',
      height: '',
      condition: 'MMA', // 默认甲基丙二酸血症
      notes: '',
      avatarUrl: '', // 添加头像URL字段
      babyUid: '' // 宝宝唯一标识
    },
    genders: ['男孩', '女孩'],
    genderIndex: 0,
    conditions: ['甲基丙二酸血症', '丙酸血症', '其他'],
    conditionIndex: 0,
    isFormValid: false,
    isFormSubmitting: false,
    firstLogin: false,
    isOwner: false,
    defaultAvatarUrl: '/images/LemonLogo.png', // 默认头像路径
    showAvatarCropper: false,
    avatarCropSrc: '',
    uploadingAvatar: false,
    // 新用户首次填写、尚未生成 babyUid 时，先把裁剪后的本地头像暂存这里，
    // 等点「保存」生成 babyUid 后再随表单一起上传落库。
    pendingAvatarPath: '',
    createMode: false,
    // 从库管理页「有更新」横幅跳入时预选同步来源宝宝（透传给 baby-sync-panel 组件）
    presetImportSource: ''
  },

  onLoad(options = {}) {
    // 获取app实例并保存为实例变量
    this.app = getApp();
    
    this.setData({
      firstLogin: options.firstLogin === 'true',
      createMode: options.mode === 'create',
      presetImportSource: options.importFrom || ''
    });
    if (this.isCreateMode()) wx.setNavigationBarTitle({ title: '添加宝宝' });
  },

  async onShow() {
    try {
      const session = await this.app.waitForInitialization();
      if (!session.openid) throw new Error('暂时无法确认登录身份');
      if (!this.isCreateMode()) await this.loadBabyInfo();
      this.setData({ isOwner: true });
      const syncPanel = this.selectComponent('#syncPanel');
      if (syncPanel) syncPanel.refresh();
    } catch (error) {
      this.setData({ isOwner: false, isFormValid: false });
      wx.showToast({ title: error.message || '档案加载失败，请稍后重试', icon: 'none' });
    }
  },

  isCreateMode() {
    return this.data.createMode;
  },


  // 加载宝宝信息
  async loadBabyInfo() {
    if (this.isCreateMode()) return;
    try {
      // 获取babyUid
      const babyUid = getCurrentBabyUid();
      if (!babyUid) {
        console.log('未找到宝宝UID，显示默认表单');
        return;
      }
      
      wx.showLoading({
        title: '加载信息...',
      });
      
      const db = wx.cloud.database({
        env: this.app.globalData.cloudEnvId
      });
      
      // 查询宝宝信息
      const babyRes = await db.collection('baby_info').where({
        babyUid: babyUid
      }).get();

      if (babyRes.data && babyRes.data.length > 0) {
        const babyInfo = await this.app.cacheBabyInfo(babyRes.data[0]);
        
        // 处理索引和配置
        const indexes = this.processInfoIndexes(babyInfo);
        this.setData({
          babyInfo: {
            name: babyInfo.name || '',
            gender: babyInfo.gender || 'male',
            birthday: babyInfo.birthday || '',
            weight: babyInfo.weight || '',
            height: babyInfo.height || '',
            condition: babyInfo.condition || 'MMA',
            notes: babyInfo.notes || '',
            avatarUrl: babyInfo.avatarUrl || this.data.defaultAvatarUrl,
            avatarFileId: babyInfo.avatarFileId || '',
            babyUid: babyInfo.babyUid || '',
            nutritionSettings: babyInfo.nutritionSettings
          },
          genderIndex: indexes.genderIndex,
          conditionIndex: indexes.conditionIndex,
          isFormValid: this.checkFormValid({
            name: babyInfo.name,
            weight: babyInfo.weight,
            birthday: babyInfo.birthday
          })
        });
      }
    } catch (error) {
      console.error('加载宝宝信息失败:', error);
      throw error;
    } finally {
      wx.hideLoading();
    }
  },

  // 处理索引值计算
  processInfoIndexes(babyInfo) {
    // 设置疾病类型索引
    let conditionIndex = 0;
    if (babyInfo.condition === 'MMA') {
      conditionIndex = 0;
    } else if (babyInfo.condition === 'PA') {
      conditionIndex = 1;
    } else {
      conditionIndex = 2;
    }

    // 设置性别索引
    const genderIndex = babyInfo.gender === 'male' ? 0 : 1;

    return {
      conditionIndex,
      genderIndex
    };
  },
  
  // 表单输入处理
  onInput(e) {
    const { field } = e.currentTarget.dataset;
    const { value } = e.detail;
    
    this.setData({
      [`babyInfo.${field}`]: value,
      isFormValid: this.checkFormValid({
        ...this.data.babyInfo,
        [field]: value
      })
    });
  },

  // 性别选择处理
  onGenderChange(e) {
    const genderIndex = e.detail.value;
    const gender = genderIndex == 0 ? 'male' : 'female';
    
    this.setData({
      genderIndex,
      'babyInfo.gender': gender
    });
  },

  // 疾病类型选择处理
  onConditionChange(e) {
    const conditionIndex = e.detail.value;
    let condition = 'MMA';
    
    if (conditionIndex == 0) {
      condition = 'MMA';
    } else if (conditionIndex == 1) {
      condition = 'PA';
    } else {
      condition = 'other';
    }
    
    this.setData({
      conditionIndex,
      'babyInfo.condition': condition
    });
  },

  // 选择生日
  onBirthdayChange(e) {
    this.setData({
      'babyInfo.birthday': e.detail.value,
      isFormValid: this.checkFormValid({
        ...this.data.babyInfo,
        birthday: e.detail.value
      })
    });
  },

    // 更新验证表单逻辑
  checkFormValid(formData) {
    // 简化表单验证，只验证基本必填项
    return formData.name && formData.weight && formData.birthday;
  },

  // 同一次表单提交重用请求标识，档案的实际 UID 由云端按创建者派生。
  getCreateRequestUid() {
    if (!this._createRequestUid) {
      this._createRequestUid = `baby_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    }
    return this._createRequestUid;
  },

  async ensureMilkNutritionProfile(babyUid, nutritionSettings) {
    if (!babyUid) return;
    try {
      const MilkNutritionProfileModel = require('../../models/nutritionProfile');
      if (typeof MilkNutritionProfileModel.ensureNutritionProfileSettings === 'function') {
        await MilkNutritionProfileModel.ensureNutritionProfileSettings(babyUid, {
          seedSettings: nutritionSettings
        });
      }
    } catch (error) {
      console.warn('绑定默认配奶档案失败（已忽略）:', error);
    }
  },

  // 创建默认的配奶设置
  createDefaultNutritionSettings() {
    return {
      natural_protein_coefficient: '',
      natural_milk_protein: 1.1,
      natural_milk_calories: 67,
      natural_milk_fat: 4.0,
      natural_milk_carbs: 6.8,
      natural_milk_fiber: 0,
      formula_milk_protein: '',
      formula_milk_calories: '',
      formula_milk_ratio: {
        powder: '',
        water: ''
      },
      special_milk_protein: '',
      special_milk_ratio: {
        powder: '',
        water: ''
      }
    };
  },

  // 保存宝宝信息
  async saveBabyInfo() {
    if (!this.data.isOwner || this._saving || this.data.isFormSubmitting) {
      return;
    }

    // 检查表单有效性
    if (!this.data.isFormValid) {
      wx.showToast({
        title: '请填写必填项',
        icon: 'none'
      });
      return;
    }

    this._saving = true;
    this.setData({ isFormSubmitting: true });

    wx.showLoading({
      title: '保存中...',
      mask: true
    });

    try {
      const activeBabyUid = getCurrentBabyUid();
      if (!this.isCreateMode() && this.data.babyInfo.babyUid && this.data.babyInfo.babyUid !== activeBabyUid) {
        throw new Error('当前宝宝已切换，请重新打开档案');
      }
      const create = this.isCreateMode() || !activeBabyUid;
      const requestUid = create ? this.getCreateRequestUid() : activeBabyUid;
      const { result } = await wx.cloud.callFunction({
        name: 'ensureBabyOwner',
        data: { babyUid: requestUid, create }
      });
      if (result?.ok !== true || !result.babyUid) throw new Error(result?.message || '无法确认宝宝档案归属');
      const babyUid = result.babyUid;
      const db = wx.cloud.database({ env: this.app.globalData.cloudEnvId });

      // 头像处理：新用户在 onAvatarCropped 时把本地头像暂存到 pendingAvatarPath，
      // 此刻才有了 babyUid，随表单一起上传落库；上传失败则回退默认头像，不阻塞保存。
      let avatarUrl = this.data.babyInfo.avatarUrl || this.data.defaultAvatarUrl;
      let avatarFileId = this.data.babyInfo.avatarFileId || '';
      if (this.data.pendingAvatarPath) {
        try {
          const uploaded = await this.uploadAvatarFile(this.data.pendingAvatarPath, babyUid);
          avatarUrl = uploaded.avatarUrl;
          avatarFileId = uploaded.avatarFileId;
        } catch (avatarErr) {
          if (avatarErr && (avatarErr.code === 'AVATAR_SECURITY_RISK' || avatarErr.code === 'AVATAR_SECURITY_CHECK_FAILED')) {
            throw avatarErr;
          }
          console.warn('保存时上传头像失败，回退默认头像:', avatarErr);
          avatarUrl = this.data.defaultAvatarUrl;
          avatarFileId = '';
        }
      }

      // 创建默认的配奶设置
      const nutritionSettings = this.data.babyInfo.nutritionSettings || this.createDefaultNutritionSettings();

      const babyInfo = {
        name: this.data.babyInfo.name,
        gender: this.data.babyInfo.gender,
        birthday: this.data.babyInfo.birthday,
        weight: this.data.babyInfo.weight,
        height: this.data.babyInfo.height,
        condition: this.data.babyInfo.condition,
        notes: this.data.babyInfo.notes,
        updatedAt: db.serverDate(),
        avatarUrl: avatarFileId || avatarUrl, // 临时链接仅用于当前预览
        avatarFileId: avatarFileId,
        babyUid: babyUid, // 添加宝宝唯一ID
        nutritionSettings
      };

      // 查询是否已有宝宝信息记录
      const res = await db.collection('baby_info').where({
        babyUid: babyUid
      }).get();

      if (res.data && res.data.length > 0) {
        // 更新现有记录
        await db.collection('baby_info').doc(res.data[0]._id).update({
          data: babyInfo
        });
        console.log('更新宝宝信息成功');
      } else {
        // 创建新记录
        await db.collection('baby_info').add({
          data: {
            _id: babyUid,
            ...babyInfo,
            nutritionSettingsConfirmed: false,
            createdAt: db.serverDate()
          }
        });
        console.log('创建宝宝信息成功');
      }

      if (!await switchToBaby({ babyUid, role: 'creator' })) {
        throw new Error('档案已保存，暂时无法打开，请重试');
      }

      // 设置宝宝信息已完成标志
      wx.setStorageSync('baby_info_completed', true);

      await this.app.cacheBabyInfo(babyInfo);
      // 新用户建档时同步绑定 milk_nutrition_profiles，避免喂奶页能看到系统母乳但算不出营养。
      await this.ensureMilkNutritionProfile(babyUid, nutritionSettings);

      // 头像已随保存上传落库：同步到本页数据并清掉待上传标记
      this.setData({
        'babyInfo.babyUid': babyUid,
        'babyInfo.avatarUrl': avatarUrl,
        'babyInfo.avatarFileId': avatarFileId,
        pendingAvatarPath: ''
      });

      wx.hideLoading();

      if (this.isCreateMode()) {
        // 创建者勾选了「从其他宝宝同步数据」时，在此一次性复制；复制后各宝宝数据隔离。
        // 同步失败不阻塞进入首页，babyDataImport 幂等，之后可重新执行。
        const syncPanel = this.selectComponent('#syncPanel');
        if (syncPanel) {
          await syncPanel.runImportForTarget(babyUid);
        }
        // 已 switchToBaby 到新宝宝：reLaunch 销毁所有页面（含已加载的 tab 页），
        // 避免旧宝宝的页面级状态残留（switchTab 不会销毁已加载的 tab 页）
        wx.reLaunch({
          url: '/pages/daily-feeding/index',
          fail: () => this.navigateToMainPage()
        });
        return;
      }

      // 显示成功提示，然后询问是否前往设置营养参数
      wx.showToast({
        title: '保存成功',
        icon: 'success',
        success: () => {
          const confirmContent = '建议完善天然蛋白浓度与奶粉档案，是否立即前往配奶设置？';
          wx.showModal({
            title: '完善配奶设置',
            content: confirmContent,
            confirmText: '去设置',
            cancelText: '稍后设置',
            success: (res) => {
              if (res.confirm) {
                // 标记“需要在首页之上打开配奶设置页”，随后切到首页（会关闭宝宝信息页）。
                // 由首页 onShow 消费该标记后再 navigateTo 配奶设置页，
                // 这样页面栈是 [首页, 配奶设置页]，从配奶设置页点左上角返回会回到首页，
                // 而不是已经保存过的宝宝信息填写页。
                // （switchTab 后紧跟 navigateTo 在微信里时序不稳定，故改由首页触发跳转。）
                this.app.globalData.pendingNutritionSetup = true;
                wx.switchTab({
                  url: '/pages/daily-feeding/index',
                  fail: (err) => {
                    console.error('跳转首页失败:', err);
                    this.app.globalData.pendingNutritionSetup = false;
                    this.navigateToMainPage();
                  }
                });
              } else {
                // 用户点击"稍后设置"，直接进入首页
                this.navigateToMainPage();
              }
            }
          });
        }
      });
      
      this._saving = false;
      this.setData({ isFormSubmitting: false });
    } catch (error) {
      console.error('保存宝宝信息失败:', error);
      wx.hideLoading();
      
      // 提供更详细的错误信息
      let errorMsg = '保存宝宝信息失败';
      if (error.errCode === -502005) {
        errorMsg = '保存宝宝信息失败: 数据库集合不存在，请联系客服';
      } else if (error.message) {
        errorMsg = error.message;
      }

      if (error.code === 'AVATAR_SECURITY_RISK' || error.code === 'AVATAR_SECURITY_CHECK_FAILED') {
        this.setData({
          'babyInfo.avatarUrl': this.data.defaultAvatarUrl,
          pendingAvatarPath: ''
        });
      }
      
      wx.showToast({
        title: errorMsg,
        icon: 'none',
        duration: 3000
      });
      
      this._saving = false;
      this.setData({ isFormSubmitting: false });
    }
  },
  
  // 导航到主页面
  navigateToMainPage() {
    wx.switchTab({
      url: '/pages/daily-feeding/index',
      success: () => {
        console.log('跳转到首页成功');
      },
      fail: (err) => {
        console.error('跳转到首页失败:', err);
      }
    });
  },
  
  // 点击头像更换（与「我的」页一致：从相册/相机选图 → 裁剪 → 上传）
  onAvatarClick() {
    if (!this.data.isOwner) {
      wx.showToast({ title: '仅信息所有者可更换头像', icon: 'none' });
      return;
    }
    if (this.data.uploadingAvatar) return;
    wx.chooseImage({
      count: 1,
      sizeType: ['compressed'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        const path = (res.tempFilePaths && res.tempFilePaths[0]) || '';
        if (!path) return;
        wx.showLoading({ title: '准备图片...' });
        const ext = (path.split('.').pop() || '').toLowerCase();
        const needConvert = ['webp', 'heic', 'heif'].includes(ext);
        const startCropper = (p) => {
          this.setData({
            showAvatarCropper: true,
            avatarCropSrc: p
          });
          wx.hideLoading();
        };
        if (needConvert) {
          wx.compressImage({
            src: path,
            quality: 80,
            success: (r) => startCropper(r.tempFilePath || path),
            fail: () => startCropper(path)
          });
        } else {
          startCropper(path);
        }
      }
    });
  },

  // 兼容旧入口：微信原生 open-type="chooseAvatar" 按钮回调
  onChooseAvatar(e) {
    const { avatarUrl } = e.detail || {};
    if (!avatarUrl) return;
    this.setData({
      showAvatarCropper: true,
      avatarCropSrc: avatarUrl
    });
  },

  hideAvatarCropper() {
    this.setData({
      showAvatarCropper: false,
      avatarCropSrc: ''
    });
  },

  onAvatarCropped(e) {
    const tempFilePath = e.detail.tempFilePath;
    const finish = (path) => {
      const babyUid = this.isCreateMode() ? '' : getCurrentBabyUid();
      if (babyUid) {
        // 已落库的宝宝：即时上传 + 同步（与「我的」页一致）
        this.setData({ uploadingAvatar: true });
        wx.showLoading({ title: '正在处理...' });
        this.uploadAvatarToCloud(path, { closeAfter: true });
      } else {
        // 新用户尚未保存（无 babyUid）：先本地预览，待点「保存」生成 babyUid 后再上传落库
        this.setData({
          'babyInfo.avatarUrl': path,
          pendingAvatarPath: path
        });
        this.hideAvatarCropper();
        wx.showToast({ title: '头像已选择，保存后生效', icon: 'none' });
      }
    };
    const ext = (tempFilePath.split('.').pop() || '').toLowerCase();
    const needConvert = ['heic', 'heif', 'webp'].includes(ext);
    // 尝试压缩/转码为兼容格式，避免 HEIC/WebP 黑屏
    wx.compressImage({
      src: tempFilePath,
      quality: 80,
      success: (res) => finish(res.tempFilePath || tempFilePath),
      fail: () => finish(tempFilePath)
    });
  },

  async uploadAvatarFile(localPath, babyUid) {
    return uploadCheckedAvatar(babyUid, localPath, (fileID, uid) => this.verifyUploadedAvatarSafety(fileID, uid));
  },

  async verifyUploadedAvatarSafety(avatarFileId, babyUid) {
    const res = await wx.cloud.callFunction({
      name: 'checkAvatarSecurity',
      data: {
        avatarFileId, babyUid
      }
    });
    const result = res && res.result;
    if (!result || !result.ok) {
      const isRisk = result?.code === 'AVATAR_SECURITY_RISK';
      const error = new Error(result?.message || (isRisk
        ? AVATAR_SECURITY_RISK_MESSAGE
        : AVATAR_SECURITY_CHECK_FAILED_MESSAGE));
      error.code = isRisk ? 'AVATAR_SECURITY_RISK' : 'AVATAR_SECURITY_CHECK_FAILED';
      throw error;
    }
    return true;
  },

  // 即时上传头像并落库（仅用于已存在 babyUid 的宝宝）
  async uploadAvatarToCloud(tempFilePath, options = {}) {
    try {
      const babyUid = this.isCreateMode() ? '' : getCurrentBabyUid();
      if (!babyUid) {
        wx.hideLoading();
        wx.showToast({
          title: '未找到宝宝信息，无法上传头像',
          icon: 'none'
        });
        this.setData({ uploadingAvatar: false });
        if (options.closeAfter) this.hideAvatarCropper();
        return;
      }

      const { avatarUrl, avatarFileId } = await this.uploadAvatarFile(tempFilePath, babyUid);
      // 更新本地头像
      this.setData({
        'babyInfo.avatarUrl': avatarUrl,
        'babyInfo.avatarFileId': avatarFileId
      });

      const updateRes = await wx.cloud.callFunction({
        name: 'updateBabyAvatar',
        data: {
          babyUid,
          avatarUrl,
          avatarFileId
        }
      });
      if (!updateRes?.result?.ok) {
        wx.hideLoading();
        wx.showToast({
          title: updateRes?.result?.message || '头像同步失败',
          icon: 'none'
        });
        this.setData({ uploadingAvatar: false });
        if (options.closeAfter) this.hideAvatarCropper();
        return;
      }

      const appInstance = getApp();
      const updatedBabyInfo = {
        ...(appInstance.globalData.babyInfo || {}),
        ...this.data.babyInfo,
        avatarUrl,
        avatarFileId
      };
      appInstance.globalData.babyInfo = updatedBabyInfo;
      wx.setStorageSync('baby_info', updatedBabyInfo);


      wx.hideLoading();
      wx.showToast({
        title: '头像已更新',
        icon: 'success',
      });
      this.setData({ uploadingAvatar: false });
      if (options.closeAfter) this.hideAvatarCropper();
    } catch (error) {
      console.error('上传头像失败:', error);
      wx.hideLoading();
      wx.showToast({
        title: error.message || '上传失败，请重试',
        icon: 'none',
      });
      this.setData({ uploadingAvatar: false });
      if (options.closeAfter) this.hideAvatarCropper();
    }
  }
});
