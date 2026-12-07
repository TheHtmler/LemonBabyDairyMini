const { registerAdminPage } = require('../../utils/adminPageAccess');
const { formatRecognitionMessage } = require('../../utils/recognitionErrors');

const QUOTA_FIELDS = [
  { key: 'scan', title: '每日估算配额', description: '食物与包装的拍照查询、单独发起的参考估算共用该配额。',
    cloudFunction: 'recognizeNutritionLabel', updateAction: 'updateNutritionQuota' },
  { key: 'report', title: '每日上传配额', description: '仅统计提交处理的报告，同一份报告的 1～6 张图片合并计一次。',
    cloudFunction: 'recognizeReportCustom', updateAction: 'updateReportQuota' }
];

function accountKey() {
  return getApp().globalData.openid || wx.getStorageSync('openid') || '';
}

function parseLimit(value) {
  const text = String(value).trim();
  if (!/^\d{1,5}$/.test(text)) return null;
  const limit = Number(text);
  return limit <= 10000 ? limit : null;
}

registerAdminPage('nutrition-quota', {
  adminTitle: '每日配额配置',
  data: {
    quotas: QUOTA_FIELDS.map(field => ({ key: field.key, title: field.title, description: field.description,
      loading: false, saving: false, ready: false, limitInput: '', currentLimit: 0,
      configured: false, version: 0, canSave: false, fieldError: '', errorText: '', canReload: false }))
  },

  onAdminShow(firstAccess) {
    this._account = accountKey();
    if (firstAccess) return Promise.all(QUOTA_FIELDS.map(field => this.loadConfig(field.key)));
  },

  onUnload() { this._unloaded = true; },

  isCurrentAccount(generation = this._accessGeneration) {
    return !this._unloaded && this.data.hasAccess && generation === this._accessGeneration && this._account === accountKey();
  },

  updateField(key, patch) {
    if (this._unloaded) return;
    this.setData({ quotas: this.data.quotas.map(field => field.key === key ? { ...field, ...patch } : field) });
  },

  async callConfig(name, data) {
    const cloudEnvId = getApp().globalData.cloudEnvId;
    const response = await this.callAdminCloudFunction({ name, data, ...(cloudEnvId ? { config: { env: cloudEnvId } } : {}) });
    const result = response && response.result;
    if (!result || !result.ok) {
      throw Object.assign(new Error(formatRecognitionMessage(result && result.message) || '配置操作失败，请重试'), {
        code: result && result.code || 'REQUEST_FAILED'
      });
    }
    return result.config;
  },

  applyConfig(key, config) {
    if (!config || !Number.isInteger(config.dailyLimit) || config.dailyLimit < 0 || config.dailyLimit > 10000 ||
        !Number.isSafeInteger(config.version) || config.version < 0 || typeof config.configured !== 'boolean') {
      throw new Error('配置返回格式无效，请更新云函数后重试');
    }
    this.updateField(key, {
      ready: true, currentLimit: config.dailyLimit, limitInput: String(config.dailyLimit),
      configured: config.configured, version: config.version, canSave: !config.configured,
      fieldError: '', errorText: '', canReload: false
    });
  },

  async loadConfig(key) {
    const definition = QUOTA_FIELDS.find(field => field.key === key);
    const field = this.data.quotas.find(item => item.key === key);
    if (!definition || !field || field.loading || field.saving || !this.isCurrentAccount()) return;
    const generation = this._accessGeneration;
    this.updateField(key, { loading: true, ready: false, canSave: false, errorText: '', canReload: false });
    try {
      // 从实际识别函数分别读取，未配置时展示各自云函数真实的兜底值。
      const config = await this.callConfig(definition.cloudFunction, { action: 'getDailyLimit' });
      if (this.isCurrentAccount(generation)) this.applyConfig(key, config);
    } catch (error) {
      if (this.isCurrentAccount(generation)) this.updateField(key, { errorText: error.message || '加载失败，请重试', canReload: true });
    } finally {
      if (this.isCurrentAccount(generation)) this.updateField(key, { loading: false });
    }
  },

  reloadConfig(event) {
    return this.loadConfig(event.currentTarget.dataset.key);
  },

  onLimitInput(event) {
    const key = event.currentTarget.dataset.key;
    const field = this.data.quotas.find(item => item.key === key);
    if (!this.isCurrentAccount() || !field || field.loading || field.saving || !field.ready) return;
    const value = event.detail.value;
    const limit = parseLimit(value);
    this.updateField(key, {
      limitInput: value,
      fieldError: limit === null ? '请输入 0～10000 的整数' : '',
      canSave: limit !== null && (!field.configured || limit !== field.currentLimit)
    });
  },

  async onSaveConfig(event) {
    const key = event.currentTarget.dataset.key;
    const definition = QUOTA_FIELDS.find(field => field.key === key);
    const field = this.data.quotas.find(item => item.key === key);
    if (!this.isCurrentAccount() || !definition || !field || !field.ready || field.loading || field.saving || !field.canSave) return;
    const dailyLimit = parseLimit(field.limitInput);
    if (dailyLimit === null) {
      this.updateField(key, { fieldError: '请输入 0～10000 的整数', canSave: false }); return;
    }
    const generation = this._accessGeneration;
    this.updateField(key, { saving: true, errorText: '', canReload: false });
    try {
      const config = await this.callConfig('featureFlagManager', {
        action: definition.updateAction, dailyLimit, expectedVersion: field.version
      });
      if (!this.isCurrentAccount(generation)) return;
      this.applyConfig(key, config);
      wx.showToast({ title: '已保存', icon: 'success' });
    } catch (error) {
      if (!this.isCurrentAccount(generation)) return;
      this.updateField(key, { errorText: error.message || '保存失败，请重试', canReload: error.code === 'CONFIG_CONFLICT' });
    } finally {
      if (this.isCurrentAccount(generation)) this.updateField(key, { saving: false });
    }
  }
});
