// 首页（今日概览看板）
const { guardNormalPage } = require('../../utils/elderMode');
// 取数统一走 dailyRecordV2Service（与「数据记录」页同源，天然兼容 v1/v2：喂奶 v2、食物过渡期 legacy）。
const MedicationRecordModel = require('../../models/medicationRecord');
const MedicationModel = require('../../models/medication');
const FeedingRecordV2Model = require('../../models/feedingRecordV2');
const DailySummaryV2Model = require('../../models/dailySummaryV2');
const SleepRecordModel = require('../../models/sleepRecord');
const DailyRecordV2Service = require('../../utils/dailyRecordV2Service');
const {
  waitForAppInitialization,
  checkUserPermission,
  getBabyInfo,
  getBabyUid,
  handleError,
  utils,
  validation
} = require('../../utils/index');
const dashboard = require('../../utils/homeDashboard');
const searchService = require('../../utils/searchService');
const { currentContext } = require('../../utils/searchSession');
const {
  readNutritionTargetPreferences,
  getNutritionTargetPreferences,
  saveNutritionTargetPreferences
} = require('../../utils/nutritionTargetPreferences');
const { formatBabyAgeText } = require('../../utils/babyAgeDisplay');
const feedback = require('../../utils/feedback');
const releaseNotice = require('../../utils/releaseNotice');
const {
  buildUpcomingReminderCandidates
} = require('../../utils/upcomingReminderCandidates');
const {
  invalidateReminderSubscriptions,
  rescheduleReminderSubscriptions
} = require('../../utils/reminderSubscriptionPrompt');
const {
  buildTimelineTabBar,
  loadTimelineTabsPreference,
  saveTimelineTabsPreference,
  normalizeTimelineTabsPreference,
  moveOrderedTab,
  togglePinnedTab
} = require('../../utils/timelineTabsPreference');

const app = getApp();

const TREND_DAYS = 7;
const HOME_BOOT_MIN_DURATION = 800;
const HOME_DASHBOARD_ONSHOW_TTL_MS = 15 * 1000;

// 近7天趋势可切换的指标（数据均来自 daily_summary_v2）
// 蛋白拆成 总/天然/特殊 三个独立单柱 tab，保证每天数值都标得清楚；
// 有系数副指标的（热量/三种蛋白）柱状画“量”，脚注同屏给出对应“系数”。
const TREND_METRICS = [
  { key: 'calorie', label: '热量', unit: 'kcal', secondary: { unit: 'kcal/kg', precision: 0 } },
  { key: 'totalProtein', label: '总蛋白', unit: 'g', secondary: { unit: 'g/kg', precision: 2 } },
  { key: 'naturalProtein', label: '天然蛋白', unit: 'g', secondary: { unit: 'g/kg', precision: 2 } },
  { key: 'specialProtein', label: '特殊蛋白', unit: 'g', secondary: { unit: 'g/kg', precision: 2 } },
  { key: 'weight', label: '体重', unit: 'kg' }
];

function trendMetricMeta(key) {
  return TREND_METRICS.find((m) => m.key === key) || TREND_METRICS[0];
}

// 趋势脚注三块：统一展示「最低 / 平均 / 最高」（针对窗口 T-1~T-7 内有记录的天）。
// 热量/三种蛋白额外在「平均」格下方给出「平均系数」——口径③：近7天 Σ值 / Σ体重
// （= 平均值/平均体重，按天总量加权，即「总摄入 / 总体重」）。
function buildTrendStats(metricKey, weeklyTrend = {}) {
  const meta = trendMetricMeta(metricKey);
  const hasData = !!weeklyTrend.hasData;
  const avg = hasData ? weeklyTrend.avg : null;
  const min = hasData ? weeklyTrend.min : null;
  const max = hasData ? weeklyTrend.max : null;
  const fmt = (v) => (v === null || v === undefined ? '--' : v);

  const secondary = !!meta.secondary;
  const avgCoef = secondary
    ? dashboard.weightedAverageCoefficient(weeklyTrend.points, meta.secondary.precision)
    : null;

  // coefRow 让三格都占住「系数行」高度，避免只有「平均」格变高导致标签错位。
  const mkItem = (value, label, coef) => {
    const it = { n: fmt(value), u: meta.unit, l: label };
    if (secondary) {
      it.coefRow = true;
      it.c = coef === undefined ? '' : fmt(coef);
      it.cu = meta.secondary.unit;
    }
    return it;
  };
  return [
    mkItem(min, '最低'),
    mkItem(avg, '平均', avgCoef),
    mkItem(max, '最高')
  ];
}

const TIMELINE_DISPLAY_LIMIT = 12;
// 把 "HH:MM" 拼到「今天」得到一个 Date（用于打卡记录的 actualDateTime）
function timeStrToToday(timeStr) {
  const now = new Date();
  const [h, m] = String(timeStr || '').split(':').map(Number);
  const d = new Date(now);
  if (Number.isFinite(h)) d.setHours(h, Number.isFinite(m) ? m : 0, 0, 0);
  return d;
}

function timelineTimeToMinutes(time) {
  if (!time || typeof time !== 'string') return null;
  const [h, m] = time.split(':').map((n) => parseInt(n, 10));
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 60 + m;
}

function formatTimelineGap(minutes) {
  if (!Number.isFinite(minutes) || minutes <= 0) return '';
  if (minutes < 60) return `间隔 ${minutes}分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `间隔 ${hours}小时${rest ? `${rest}分钟` : ''}`;
}

function filterTimeline(events, category) {
  const list = (events || []).filter((e) => (category === 'all' ? true : e.type === category));
  const visible = TIMELINE_DISPLAY_LIMIT > 0 ? list.slice(0, TIMELINE_DISPLAY_LIMIT) : list;
  return visible.map((item, index) => {
    const next = visible[index + 1];
    const currentMinutes = timelineTimeToMinutes(item.time);
    const nextMinutes = next ? timelineTimeToMinutes(next.time) : null;
    return {
      ...item,
      gapText: next && currentMinutes !== null && nextMinutes !== null
        ? formatTimelineGap(currentMinutes - nextMinutes)
        : ''
    };
  });
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function todayKey() {
  const now = new Date();
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

function shiftDateKey(baseKey, deltaDays) {
  const [y, m, d] = baseKey.split('-').map(Number);
  const date = new Date(y, m - 1, d + deltaDays);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function dateKeyToDate(dateKey) {
  const [y, m, d] = String(dateKey || '').split('-').map(Number);
  if (![y, m, d].every(Number.isFinite)) return new Date();
  return new Date(y, m - 1, d);
}

function buildGreeting() {
  const hour = new Date().getHours();
  if (hour < 6) return '夜深了，注意休息～';
  if (hour < 11) return '早上好，今天也要好好记录哦';
  if (hour < 14) return '中午好，别忘了午间这顿奶';
  if (hour < 18) return '下午好，宝宝今天怎么样？';
  return '晚上好，回顾下今天的喂养吧';
}

function normalizeGenderText(gender) {
  if (gender === 'male' || gender === '男' || gender === '男孩') return '男孩';
  if (gender === 'female' || gender === '女' || gender === '女孩') return '女孩';
  return '';
}

// 性别配色 class：男孩蓝、女孩粉（修复此前标签写死粉色的问题）
function genderClass(gender) {
  if (gender === 'male' || gender === '男' || gender === '男孩') return 'male';
  if (gender === 'female' || gender === '女' || gender === '女孩') return 'female';
  return '';
}

Page({
  data: {
    app: null,
    todayDate: '',
    greetingText: buildGreeting(),
    // 仅创建者可见的入口（如「数据共享」）
    isCreator: false,

    // 宝宝信息
    babyName: '',
    babyAvatarUrl: '/images/LemonLogo.png',
    babyGender: '',
    babyGenderClass: '',
    babyBirthdayText: '',
    babyAgeMonthsText: '',
    babyDays: 0,

    // 体重 / 身高 / 头围
    weight: '',
    height: '',
    headCircumference: '',
    showWeightModal: false,
    weightInput: '',
    showHeightModal: false,
    heightInput: '',
    showHeadCircumferenceModal: false,
    headCircumferenceInput: '',

    // 今日营养：未设置目标时展示实际摄入；设置后展示目标进度。
    nutrition: { calories: 0, caloriesPerKg: 0, naturalProtein: 0, specialProtein: 0, totalProtein: 0 },
    nutritionTarget: {
      mode: 'actual',
      hasAnyTarget: false,
      configuredModes: { protein: false, calorie: false },
      activeGoal: null,
      coefficientChips: [],
      rows: []
    },
    targetSettingsModalVisible: false,
    targetSettingsMode: 'protein',

    // 喂养
    feedingProgress: { count: 0, plannedMeals: dashboard.DEFAULT_PLANNED_MEALS, totalVolume: 0, remaining: dashboard.DEFAULT_PLANNED_MEALS, lastMealTime: '', dots: [] },
    feedingPlanHint: { hasPlan: false, parts: [], text: '', total: 0, seq: 0, refDate: '', exceeded: false },
    medUndo: { visible: false, name: '', time: '', recordId: '', localId: '' },
    medPanel: { visible: false, medicationId: '', name: '', meta: '', doseCount: 0, doseTotal: 0, entries: [] },
    foodCount: 0,
    ongoingSleep: null,

    // 用药
    medicationsList: [],
    medicationChecklist: { items: [], todayItems: [], doneCount: 0, totalCount: 0, allDone: false, hasPending: false },

    // 时间轴 & 趋势
    timeline: [],
    hasTimeline: false,
    timelineTabPrefs: loadTimelineTabsPreference(),
    timelineTabs: [],
    timelineMoreTabs: [],
    timelineShowMore: false,
    timelineCategory: 'all',
    showTimelineMoreSheet: false,
    showTimelineCustomizeSheet: false,
    customizeTimelineDraftPrefs: null,
    customizeTimelineTabs: [],
    trendMetrics: TREND_METRICS,
    trendMetric: 'calorie',
    trendStats: [],
    weeklyTrend: { points: [], current: null, delta: 0 },

    // 记录用药弹窗
    modals: { medication: false },
    selectedMedication: null,
    selectedMedicationInfo: null,
    selectedMedicationIndex: 0,
    currentModalTime: '',
    currentModalDateTime: null,
    currentModalDosage: '',
    currentModalNotes: '',

    // 消息角标汇总公告、个人回复与管理员待处理反馈。
    homeSearchEnabled: true,
    homeScanEnabled: true,
    notificationUnreadCount: 0,
    notificationAriaLabel: '消息中心',

    // 入场动画开关（每次 onShow 重置以重播）
    animReady: false,
    // 首页首屏用页面内主题 loading，避免从角色页跳入后再弹系统 loading。
    isHomeBooting: true,
    homeLoadingText: '宝宝记录准备中...',
    homeDataReady: false,
    trendLoading: false
  },

  onLoad() {
    if (guardNormalPage()) return;
    this._notificationAlive = true;
    this._unsubscribeFeedback = feedback.subscribeUnread(state => this.updateNotificationState(state));
    this.rangeSummaries = [];
    this._ready = false;
    this._lastDashboardLoadAt = 0;
    this._lastDashboardDate = '';
    this._lastDashboardBabyUid = '';
    this._skipHomeBoot = this.consumeSkipHomeBootFlag();
    this.setData({
      todayDate: todayKey(),
      isHomeBooting: this._skipHomeBoot ? false : true,
      homeDataReady: false
    });
    this.applyTimelineTabBar(loadTimelineTabsPreference(), 'all');
    this.initializePage();
  },

  applyTimelineTabBar(prefs, activeTab = this.data.timelineCategory) {
    const bar = buildTimelineTabBar(prefs, activeTab);
    this.setData({
      timelineTabPrefs: bar.prefs,
      timelineTabs: bar.visibleTabs,
      timelineMoreTabs: bar.moreTabs,
      timelineShowMore: bar.showMoreEntry,
      timelineCategory: bar.activeTab
    });
    return bar;
  },

  async onShow() {
    if (guardNormalPage()) return;
    this._notificationAccessLoading = true;
    this.updateNotificationState(feedback.getUnreadState());
    // 返回首页时重新确认反馈权限，确认期间继续显示个人未读数。
    feedback.refreshUnreadSilently({ force: true }).then(() => {
      this._notificationAccessLoading = false;
      this.updateNotificationState(feedback.getUnreadState());
    });
    const userRole = (app.globalData && app.globalData.userRole) || wx.getStorageSync('user_role');
    this.setData({ app, greetingText: buildGreeting(), isCreator: userRole === 'creator' });
    // 新用户引导：宝宝信息保存后选择“去设置”，会先切到首页并打上标记，
    // 由此处压入配奶设置页（栈为 [首页, 配奶设置页]），保证从配奶设置页返回时回到首页。
    if (this.maybeOpenNutritionSetup()) return;
    // 每次进入/返回首页都重播入场动画（CSS 动画需先卸下再挂上才会重新执行）
    this.replayEntrance();
    if (this._ready) {
      await this.refreshDashboardOnShow();
    }
    this.loadReleaseNotice();
    this.loadSearchCapabilities();
    this.maybeOpenMedicationModalFromFlag();
  },

  getHomeDashboardDirtyFlag() {
    return app.globalData && app.globalData.homeDashboardDirty;
  },

  hasPendingHomeDashboardDirty(babyUid) {
    const dirty = this.getHomeDashboardDirtyFlag();
    if (!dirty) return false;
    if (dirty === true) return true;
    if (!dirty.babyUid) return true;
    return dirty.babyUid === babyUid;
  },

  clearHomeDashboardDirtyFlag(babyUid, loadStartedAt = Date.now()) {
    if (!app.globalData || !app.globalData.homeDashboardDirty) return;
    const dirty = app.globalData.homeDashboardDirty;
    if (dirty?.babyUid && babyUid && dirty.babyUid !== babyUid) return;
    // 如果加载过程中又发生了本机写入，保留脏标记，下一次 onShow 继续强刷。
    if (dirty?.markedAt && dirty.markedAt > loadStartedAt) return;
    app.globalData.homeDashboardDirty = null;
  },

  shouldRefreshDashboardOnShow() {
    const babyUid = (app.globalData && app.globalData.babyUid) || wx.getStorageSync('baby_uid');
    const today = todayKey();
    if (!this._lastDashboardLoadAt) return true;
    if (this._lastDashboardDate !== today) return true;
    if (this._lastDashboardBabyUid !== babyUid) return true;
    if (this.hasPendingHomeDashboardDirty(babyUid)) return true;
    if (app.globalData?.pendingOpenMedicationModal && !(this.data.medicationsList || []).length) return true;
    return Date.now() - this._lastDashboardLoadAt >= HOME_DASHBOARD_ONSHOW_TTL_MS;
  },

  async refreshDashboardOnShow() {
    if (!this.shouldRefreshDashboardOnShow()) return;
    const babyUid = (app.globalData && app.globalData.babyUid) || wx.getStorageSync('baby_uid');
    // 宝宝已切换（如从添加宝宝页“切换过去”）：头部姓名/头像/月龄也要跟着换
    const babySwitched = !!(this._lastDashboardBabyUid && this._lastDashboardBabyUid !== babyUid);
    if (babySwitched) {
      await this.initBabyInfoCache();
    }
    const shouldRebuildTrend = this.hasPendingHomeDashboardDirty(babyUid);
    await this.loadDashboard({ silent: true, rebuildTrend: false });
    this.loadDeferredDashboardParts({ rebuildMissing: shouldRebuildTrend });
  },

  markDashboardCacheFresh(babyUid, date, loadStartedAt = Date.now()) {
    this._lastDashboardLoadAt = Date.now();
    this._lastDashboardDate = date;
    this._lastDashboardBabyUid = babyUid || '';
    this.clearHomeDashboardDirtyFlag(babyUid, loadStartedAt);
  },

  // 消费提醒页「用药」快捷入口标记：切回首页后自动弹出记录用药弹窗。
  // 用药列表随首页数据加载，故做短重试，等列表就绪再弹出，避免误判“未配置药物”。
  maybeOpenMedicationModalFromFlag() {
    if (!app.globalData || !app.globalData.pendingOpenMedicationModal) return;
    app.globalData.pendingOpenMedicationModal = false;
    const tryOpen = (retries) => {
      if ((this.data.medicationsList || []).length || retries <= 0) {
        this.openMedicationModal();
        return;
      }
      this._openMedModalTimer = setTimeout(() => tryOpen(retries - 1), 200);
    };
    tryOpen(15);
  },

  // 消费“引导去配奶设置”标记：命中则压入配奶设置页并返回 true（本次 onShow 不再继续首页逻辑）
  maybeOpenNutritionSetup() {
    if (!app.globalData.pendingNutritionSetup) return false;
    app.globalData.pendingNutritionSetup = false;
    wx.navigateTo({
      url: '/pkg-milk/powder-management/index?editBreastMilk=1',
      fail: (err) => console.error('打开奶粉管理页失败:', err)
    });
    return true;
  },

  // 重播卡片入场动画：先移除 anim-on，下一帧再加回去触发重排
  replayEntrance() {
    if (this._replayTimer) clearTimeout(this._replayTimer);
    this.setData({ animReady: false });
    this._replayTimer = setTimeout(() => {
      this.setData({ animReady: true });
    }, 30);
  },

  onHide() { this.hideMedUndo(); this.closeMedPanel(); if (this._openMedModalTimer) clearTimeout(this._openMedModalTimer); },
  onUnload() {
    this._notificationAlive = false;
    if (this._unsubscribeFeedback) this._unsubscribeFeedback();
    this._searchCapabilityEpoch = (this._searchCapabilityEpoch || 0) + 1;
    this.hideMedUndo();
    this.closeMedPanel();
    if (this._openMedModalTimer) clearTimeout(this._openMedModalTimer);
  },

  async onPullDownRefresh() {
    feedback.refreshUnreadSilently({ force: true });
    this.loadReleaseNotice();
    try {
      // rebuildTrend:true 已带 rebuildMissing，下拉一次即可刷新趋势
      await this.loadDashboard({ silent: true, rebuildTrend: true });
    } finally {
      wx.stopPullDownRefresh();
    }
  },

  onShareAppMessage() {
    return {
      title: '柠檬宝宝 · 每日喂养记录',
      path: '/pages/daily-feeding/index'
    };
  },

  async initializePage() {
    const bootStartedAt = Date.now();
    const skipHomeBoot = this._skipHomeBoot === true;
    try {
      this.setData({
        isHomeBooting: skipHomeBoot ? false : true,
        homeLoadingText: '宝宝记录准备中...'
      });
      await waitForAppInitialization();

      const hasPermission = await checkUserPermission();
      if (!hasPermission) {
        this.setData({ isHomeBooting: false });
        wx.showModal({
          title: '权限不足',
          content: '您没有权限访问此页面，请重新登录',
          showCancel: false,
          success: () => wx.reLaunch({ url: '/pages/role-selection/index' })
        });
        return;
      }

      this.setData({ app, homeLoadingText: '宝宝记录准备中...' });
      await this.initBabyInfoCache();
      await Promise.all([
        this.loadDashboard({ silent: true, rebuildTrend: false }),
        this.loadReleaseNotice()
      ]);
      this._ready = true;
      await this.finishHomeBoot(bootStartedAt, { skipMinDuration: skipHomeBoot });
      this.loadDeferredDashboardParts({ rebuildMissing: true });
    } catch (error) {
      await this.finishHomeBoot(bootStartedAt, { skipMinDuration: skipHomeBoot });
      handleError(error, { title: '页面初始化失败' });
    }
  },

  consumeSkipHomeBootFlag() {
    const shouldSkip = app.globalData && app.globalData.skipHomeBootOnce === true;
    if (app.globalData) {
      app.globalData.skipHomeBootOnce = false;
    }
    return shouldSkip;
  },

  async loadSearchCapabilities() {
    const epoch = this._searchCapabilityEpoch = (this._searchCapabilityEpoch || 0) + 1;
    let context = null;
    const isCurrent = () => {
      const current = currentContext();
      return epoch === this._searchCapabilityEpoch && (!context || (
        current.babyUid === context.babyUid && current.accountKey === context.accountKey
      ));
    };
    try {
      await waitForAppInitialization();
      if (epoch !== this._searchCapabilityEpoch) return;
      context = currentContext();
      if (!context.babyUid || !context.accountKey) {
        this._searchCapabilityContext = null;
        this.setData({ homeSearchEnabled: false, homeScanEnabled: false });
        return;
      }
      const previous = this._searchCapabilityContext;
      if (!previous || previous.babyUid !== context.babyUid || previous.accountKey !== context.accountKey) {
        // 通用入口默认开放；具体识别能力由扫描页独立核对。
        this.setData({ homeSearchEnabled: true, homeScanEnabled: true });
      }
      this._searchCapabilityContext = context;
      const result = await searchService.capabilities({ babyUid: context.babyUid });
      if (!isCurrent()) return;
      this.setData({ homeSearchEnabled: result.flags.home_search_enabled !== false, homeScanEnabled: result.flags.nutrition_scan_enabled !== false });
    } catch (error) {
      if (!isCurrent()) return;
      const code = error && (error.code || error.errCode) || 'SEARCH_FAILED';
      // 请求失败不等于功能关闭；仅明确拒绝访问时收起入口。
      if (code === 'FORBIDDEN' || code === 'FEATURE_DISABLED') {
        this.setData({ homeSearchEnabled: false, homeScanEnabled: false });
      }
      console.warn('[daily-feeding] loadSearchCapabilities failed', code);
    }
  },
  openHomeSearch() { if (this.data.homeSearchEnabled) wx.navigateTo({ url: '/pkg-milk/search/index' }); },
  openHomeScan() { if (this.data.homeScanEnabled) wx.navigateTo({ url: '/pkg-milk/nutrition-scan/index' }); },
  openNotificationCenter() {
    wx.navigateTo({ url: '/pkg-misc/notification-center/index' });
  },
  updateNotificationState(state) {
    if (!this._notificationAlive) return;
    const notice = releaseNotice.getReleaseNoticeState(state.identity);
    const unreadCount = state.count + notice.unreadCount;
    const adminPendingCount = !this._notificationAccessLoading && state.isFeedbackAdmin ? state.adminPendingCount : 0;
    const count = unreadCount + adminPendingCount;
    this.setData({
      notificationUnreadCount: count,
      notificationAriaLabel: adminPendingCount > 0
        ? `消息中心，${unreadCount} 条未读，${adminPendingCount} 条待处理反馈`
        : count > 0 ? `消息中心，${count} 条未读` : '消息中心'
    });
  },
  async loadReleaseNotice() {
    try {
      await waitForAppInitialization();
      if (!this._notificationAlive) return;
      await releaseNotice.loadReleaseNotice();
      this.updateNotificationState(feedback.getUnreadState());
    } catch (error) {
      console.warn('[daily-feeding] loadReleaseNotice failed', error);
    }
  },

  async finishHomeBoot(bootStartedAt, options = {}) {
    const { skipMinDuration = false } = options;
    const elapsed = Date.now() - bootStartedAt;
    if (!skipMinDuration && elapsed < HOME_BOOT_MIN_DURATION) {
      await new Promise(resolve => setTimeout(resolve, HOME_BOOT_MIN_DURATION - elapsed));
    }
    this.setData({ isHomeBooting: false, homeLoadingText: '' });
  },

  // === 宝宝信息 ===
  async initBabyInfoCache() {
    try {
      const babyInfo = await getBabyInfo();
      const birthday = babyInfo && babyInfo.birthday;
      this.setData({
        babyName: (babyInfo && babyInfo.name) || '柠檬宝宝',
        babyAvatarUrl: (babyInfo && babyInfo.avatarUrl) || '/images/LemonLogo.png',
        babyGender: normalizeGenderText(babyInfo && babyInfo.gender),
        babyGenderClass: genderClass(babyInfo && babyInfo.gender),
        babyBirthdayText: birthday || '',
        babyAgeMonthsText: birthday ? formatBabyAgeText(birthday) : '',
        babyDays: birthday ? this.calculateBabyDays(birthday) : 0
      });
      const { listAccessibleBabies } = require('../../utils/babyAccount');
      const babies = await listAccessibleBabies();
      this.setData({ canSwitchBaby: babies.length > 1 });
    } catch (error) {
      console.error('初始化宝宝信息失败:', error);
    }
  },

  calculateBabyDays(birthday) {
    const birthDate = new Date(birthday);
    const now = new Date();
    if (isNaN(birthDate.getTime())) return 0;
    return Math.max(0, Math.ceil(Math.abs(now - birthDate) / (1000 * 60 * 60 * 24)));
  },

  // === 核心：加载看板数据 ===
  async loadDashboard(options = {}) {
    const { silent, rebuildTrend = true } = options;
    const loadStartedAt = Date.now();
    try {
      if (!silent) wx.showLoading({ title: '加载中...' });

      const babyUid = (app.globalData && app.globalData.babyUid) || wx.getStorageSync('baby_uid');
      if (!babyUid) {
        if (!silent) wx.hideLoading();
        return;
      }

      const today = todayKey();
      if (this.data.todayDate !== today) {
        this.setData({ todayDate: today });
      }
      // 趋势窗口不含今天（T-1~T-7），故往前多取一天到 T-7。
      const startKey = shiftDateKey(today, -TREND_DAYS);
      const medsPromise = MedicationModel.getMedications();
      const rangeSummariesPromise = rebuildTrend
        ? DailyRecordV2Service.getDailySummariesForRange(babyUid, startKey, today, {
          rebuildMissing: true,
          skipDates: [today]
        })
        : Promise.resolve(this.rangeSummaries || []);

      const medicationHistoryPromise = medsPromise
        .then((meds) => {
          const periodicMedicationIds = dashboard.buildPeriodicMedicationIds(meds);
          return MedicationRecordModel
            .getLatestRecordsBeforeDateForMedications(babyUid, periodicMedicationIds, dateKeyToDate(today));
        })
        .then((records) => Array.isArray(records) ? records : (records && records.data) || [])
        .catch((error) => {
          console.warn('加载用药历史失败:', error);
          return null;
        });

      const [daily, rangeSummaries, meds, recentDay, medicationHistoryRecords, ongoingSleepResult] = await Promise.all([
        DailyRecordV2Service.getDailyRecordV2(babyUid, today),
        // 首屏不发趋势请求；完整补齐放到 loadDeferredDashboardParts，避免拖慢首页首屏。
        rangeSummariesPromise,
        medsPromise,
        // 下一顿参考：取上次（最近历史日）那天的全部喂奶记录，按今日已喂顿数对应同序号那一顿
        FeedingRecordV2Model.getRecentDayRecords(babyUid, today).catch(() => ({ date: '', records: [] })),
        medicationHistoryPromise,
        SleepRecordModel.findOngoing(babyUid).catch((error) => {
          console.warn('加载进行中睡眠失败:', error);
          return { success: false, data: [] };
        })
      ]);
      const plannedMeals = Array.isArray(recentDay?.records) ? recentDay.records.length : 0;
      const ongoingSleep = ongoingSleepResult?.success
        ? (ongoingSleepResult.data || [])[0] || null
        : null;

      this.rangeSummaries = Array.isArray(rangeSummaries) ? rangeSummaries : [];
      await this.applyDashboard({ daily, meds, plannedMeals, recentDay, medicationHistoryRecords, ongoingSleep, today });
      this.markDashboardCacheFresh(babyUid, today, loadStartedAt);

      if (!silent) wx.hideLoading();
    } catch (error) {
      if (!silent) wx.hideLoading();
      handleError(error, { title: '加载数据失败' });
    }
  },

  async loadDeferredDashboardParts(options = {}) {
    if (this._trendRefreshPromise) return this._trendRefreshPromise;

    const babyUid = (app.globalData && app.globalData.babyUid) || wx.getStorageSync('baby_uid');
    if (!babyUid) return Promise.resolve();

    // 普通 onShow 只读 daily_summary_v2 区间；首进 / 下拉 / dirty 才 rebuildMissing。
    const rebuildMissing = options.rebuildMissing === true;
    const startKey = shiftDateKey(todayKey(), -TREND_DAYS);
    const today = todayKey();
    this.setData({ trendLoading: true });

    this._trendRefreshPromise = DailyRecordV2Service.getDailySummariesForRange(babyUid, startKey, today, {
      rebuildMissing,
      skipDates: [today]
    })
      .then((rangeSummaries) => {
        this.rangeSummaries = Array.isArray(rangeSummaries) ? rangeSummaries : [];
        const trend = this.computeTrend(this.data.trendMetric, today);
        this.setData({
          weeklyTrend: trend.weeklyTrend,
          trendStats: trend.trendStats,
          trendLoading: false
        });
        this.rebuildMedChecklist();
      })
      .catch((error) => {
        console.warn('延后补齐首页趋势失败:', error);
        this.setData({ trendLoading: false });
      })
      .finally(() => {
        this._trendRefreshPromise = null;
      });

    return this._trendRefreshPromise;
  },

  async applyDashboard({ daily = {}, meds = [], plannedMeals = 0, recentDay = { date: '', records: [] }, medicationHistoryRecords = [], ongoingSleep = null, today }) {
    const summary = daily.summary || {};
    const basicInfo = daily.basicInfo || summary.basicInfo || {};
    const macroSummary = summary.macroSummary || {};
    const milkRecords = daily.milkRecords || [];

    // 用刚实时重算的当日汇总覆盖区间里“今天”那条：
    // rangeSummaries 是和 getDailyRecordV2 并行取的旧缓存，
    // 不覆盖的话趋势的“今天”会比营养卡滞后/缺失，导致两处对不上。
    if (today) {
      const previous = (this.rangeSummaries || []).filter((item) => item && item.date !== today);
      previous.push({ ...summary, date: today, basicInfo, macroSummary });
      this.rangeSummaries = previous;
    }

    const weight = basicInfo.weight || '';
    const height = basicInfo.height || '';
    const headCircumference = basicInfo.headCircumference || '';
    const foodCount = dashboard.buildFoodMealCount(daily.foodIntakeRecords || []);
    const nutrition = dashboard.buildNutritionSummary({ macroSummary, weight });
    const babyUid = getBabyUid();
    const targetPreferences = await getNutritionTargetPreferences(babyUid);
    const nutritionTarget = dashboard.buildNutritionTargetState({
      macroSummary,
      weight,
      targetPreferences
    });
    this._nutritionTargetContext = { macroSummary, weight, babyUid };
    const feedingProgress = dashboard.buildFeedingProgress({ milkRecords, plannedMeals });

    // 下一顿参考：按今日已喂顿数对应到上次那天的同序号那一顿（如今天已喂2顿→参考上次第3顿）
    const feedingPlanHint = dashboard.buildNextMealReference({
      referenceMeals: (recentDay && recentDay.records) || [],
      refDate: (recentDay && recentDay.date) || '',
      fedCount: feedingProgress.count
    });

    // 保存当日用药记录与上下文，供打卡的「乐观本地更新」复用，避免每次打卡都整页刷新
    this._medTodayRecords = (daily.medicationRecords || []).slice();
    this._medToday = today;
    this._medHistoryRecords = Array.isArray(medicationHistoryRecords) ? medicationHistoryRecords.slice() : null;
    this._medHistory = Array.isArray(this._medHistoryRecords)
      ? dashboard.buildMedicationHistoryFromRecords(this._medHistoryRecords, today)
      : null;
    const medicationChecklist = dashboard.buildMedicationChecklist({
      meds,
      todayRecords: this._medTodayRecords,
      history: this.buildMedicationHistory(today),
      todayKey: today
    });

    const timelineAll = dashboard.buildTimeline({
      milkRecords,
      foodIntakeRecords: daily.foodIntakeRecords || [],
      medicationRecords: daily.medicationRecords || [],
      treatmentRecords: daily.treatmentRecords || [],
      bowelRecords: daily.bowelRecords || [],
      waterRecords: daily.waterRecords || [],
      sleepRecords: daily.sleepRecords || [],
      limit: 0
    });
    this.timelineAll = timelineAll;
    const timeline = filterTimeline(timelineAll, this.data.timelineCategory);

    const trend = this.computeTrend(this.data.trendMetric, today);

    this.setData({
      weight,
      height,
      headCircumference,
      foodCount,
      nutrition,
      nutritionTarget,
      feedingProgress,
      feedingPlanHint,
      ongoingSleep,
      medicationsList: meds || [],
      medicationChecklist,
      timeline,
      hasTimeline: timelineAll.length > 0,
      weeklyTrend: trend.weeklyTrend,
      trendStats: trend.trendStats,
      homeDataReady: true
    });
  },

  // 按当前指标计算趋势（单柱，每天标值），统一不含今天（T-1~T-7）。
  computeTrend(metric, todayVal) {
    const weeklyTrend = dashboard.buildWeeklyTrend({
      summaries: this.rangeSummaries,
      todayKey: todayVal,
      days: TREND_DAYS,
      metric,
      includeToday: false
    });
    return {
      weeklyTrend,
      trendStats: buildTrendStats(metric, weeklyTrend)
    };
  },

  // 优先用原始 medication_records 推算隔 N 天用药；失败时退回范围汇总。
  buildMedicationHistory(today) {
    if (Array.isArray(this._medHistory)) {
      return this._medHistory;
    }
    return (this.rangeSummaries || [])
      .filter((summary) => summary && summary.date && summary.date < today)
      .map((summary) => ({
        date: summary.date,
        takenMedicationIds: (summary.medication && summary.medication.takenMedicationIds) || []
      }));
  },

  switchTimelineCategory(e) {
    const category = e.currentTarget.dataset.category;
    if (!category || category === this.data.timelineCategory) return;
    this.applyTimelineTabBar(this.data.timelineTabPrefs, category);
    this.setData({
      timeline: filterTimeline(this.timelineAll || [], category),
      showTimelineMoreSheet: false
    });
  },

  openTimelineMoreSheet() {
    if (!this.data.timelineShowMore && !(this.data.timelineMoreTabs || []).length) {
      this.openTimelineCustomizeSheet();
      return;
    }
    this.setData({ showTimelineMoreSheet: true });
  },

  closeTimelineMoreSheet() {
    this.setData({ showTimelineMoreSheet: false });
  },

  openTimelineCustomizeSheet() {
    const prefs = normalizeTimelineTabsPreference(this.data.timelineTabPrefs);
    const bar = buildTimelineTabBar(prefs, this.data.timelineCategory);
    this.setData({
      showTimelineMoreSheet: false,
      showTimelineCustomizeSheet: true,
      customizeTimelineDraftPrefs: bar.prefs,
      customizeTimelineTabs: bar.customizeTabs
    });
  },

  closeTimelineCustomizeSheet() {
    this.setData({
      showTimelineCustomizeSheet: false,
      customizeTimelineDraftPrefs: null
    });
  },

  refreshTimelineCustomizeLists(prefs) {
    const bar = buildTimelineTabBar(prefs, this.data.timelineCategory);
    this.setData({
      customizeTimelineDraftPrefs: bar.prefs,
      customizeTimelineTabs: bar.customizeTabs
    });
  },

  onMoveTimelineCustomizeTab(e) {
    const key = e.currentTarget.dataset.key;
    const dir = e.currentTarget.dataset.dir;
    const offset = dir === 'up' ? -1 : (dir === 'down' ? 1 : 0);
    if (!key || !offset) return;
    const next = moveOrderedTab(this.data.customizeTimelineDraftPrefs || this.data.timelineTabPrefs, key, offset);
    this.refreshTimelineCustomizeLists(next);
  },

  onToggleTimelinePinnedTab(e) {
    const key = e.currentTarget.dataset.key;
    if (!key) return;
    const next = togglePinnedTab(this.data.customizeTimelineDraftPrefs || this.data.timelineTabPrefs, key);
    this.refreshTimelineCustomizeLists(next);
  },

  saveTimelineTabCustomize() {
    const saved = saveTimelineTabsPreference(
      this.data.customizeTimelineDraftPrefs || this.data.timelineTabPrefs
    );
    this.applyTimelineTabBar(saved, this.data.timelineCategory);
    this.setData({
      showTimelineCustomizeSheet: false,
      customizeTimelineDraftPrefs: null,
      timeline: filterTimeline(this.timelineAll || [], this.data.timelineCategory)
    });
    wx.showToast({ title: '已保存本地设置', icon: 'success' });
  },

  resetTimelineTabCustomize() {
    this.refreshTimelineCustomizeLists(normalizeTimelineTabsPreference({}));
    wx.showToast({ title: '已恢复默认，保存后生效', icon: 'none' });
  },

  switchTrendMetric(e) {
    const metric = e.currentTarget.dataset.metric;
    if (!metric || metric === this.data.trendMetric) return;
    const trend = this.computeTrend(metric, todayKey());
    this.setData({
      trendMetric: metric,
      weeklyTrend: trend.weeklyTrend,
      trendStats: trend.trendStats
    });
  },

  // === 体重 ===
  openWeightModal() {
    this.setData({ showWeightModal: true, weightInput: this.data.weight || '' });
  },

  onWeightModalInput(e) {
    this.setData({ weightInput: e.detail.value });
  },

  closeWeightModal() {
    this.setData({ showWeightModal: false });
  },

  async saveWeightModal() {
    const value = String(this.data.weightInput || '').trim();
    if (!validation.validateData({ weight: value }, {
      weight: { required: true, type: 'number', min: 0, message: '请输入有效体重' }
    })) {
      return;
    }

    const babyUid = (app.globalData && app.globalData.babyUid) || wx.getStorageSync('baby_uid');
    if (!babyUid) {
      wx.showToast({ title: '未找到宝宝信息', icon: 'none' });
      return;
    }

    try {
      wx.showLoading({ title: '保存中...' });
      const today = todayKey();
      // 体重写入 v2 成长记录，与数据记录页一致；
      // 同时带上当前身高/头围，避免 upsert 把同一条成长记录里的其它体格值覆盖为空。
      await FeedingRecordV2Model.upsertGrowthRecordForDate(babyUid, today, {
        weight: value,
        height: this.data.height || '',
        headCircumference: this.data.headCircumference || ''
      });
      await this.updateBabyInfoFields({ weight: value });
      await DailySummaryV2Model.markDirty(babyUid, today);
      this.setData({ showWeightModal: false, weight: value });
      await this.loadDashboard({ silent: true });
      wx.hideLoading();
      wx.showToast({ title: '体重已记录', icon: 'success' });
    } catch (error) {
      wx.hideLoading();
      console.error('保存体重失败:', error);
      wx.showToast({ title: '保存失败', icon: 'none' });
    }
  },

  // === 身高 ===
  openHeightModal() {
    this.setData({ showHeightModal: true, heightInput: this.data.height || '' });
  },

  onHeightModalInput(e) {
    this.setData({ heightInput: e.detail.value });
  },

  closeHeightModal() {
    this.setData({ showHeightModal: false });
  },

  async saveHeightModal() {
    const value = String(this.data.heightInput || '').trim();
    if (!validation.validateData({ height: value }, {
      height: { required: true, type: 'number', min: 0, message: '请输入有效身高' }
    })) {
      return;
    }

    const babyUid = (app.globalData && app.globalData.babyUid) || wx.getStorageSync('baby_uid');
    if (!babyUid) {
      wx.showToast({ title: '未找到宝宝信息', icon: 'none' });
      return;
    }

    try {
      wx.showLoading({ title: '保存中...' });
      const today = todayKey();
      // 身高写入 v2 成长记录；带上当前体重/头围，避免覆盖同条记录的其它体格值。
      await FeedingRecordV2Model.upsertGrowthRecordForDate(babyUid, today, {
        height: value,
        weight: this.data.weight || '',
        headCircumference: this.data.headCircumference || ''
      });
      await this.updateBabyInfoFields({ height: value });
      await DailySummaryV2Model.markDirty(babyUid, today);
      this.setData({ showHeightModal: false, height: value });
      await this.loadDashboard({ silent: true });
      wx.hideLoading();
      wx.showToast({ title: '身高已记录', icon: 'success' });
    } catch (error) {
      wx.hideLoading();
      console.error('保存身高失败:', error);
      wx.showToast({ title: '保存失败', icon: 'none' });
    }
  },

  // === 头围 ===
  openHeadCircumferenceModal() {
    this.setData({
      showHeadCircumferenceModal: true,
      headCircumferenceInput: this.data.headCircumference || ''
    });
  },

  onHeadCircumferenceModalInput(e) {
    this.setData({ headCircumferenceInput: e.detail.value });
  },

  closeHeadCircumferenceModal() {
    this.setData({ showHeadCircumferenceModal: false });
  },

  async saveHeadCircumferenceModal() {
    const value = String(this.data.headCircumferenceInput || '').trim();
    if (!validation.validateData({ headCircumference: value }, {
      headCircumference: { required: true, type: 'number', min: 0, message: '请输入有效头围' }
    })) {
      return;
    }

    const babyUid = (app.globalData && app.globalData.babyUid) || wx.getStorageSync('baby_uid');
    if (!babyUid) {
      wx.showToast({ title: '未找到宝宝信息', icon: 'none' });
      return;
    }

    try {
      wx.showLoading({ title: '保存中...' });
      const today = todayKey();
      await FeedingRecordV2Model.upsertGrowthRecordForDate(babyUid, today, {
        headCircumference: value,
        weight: this.data.weight || '',
        height: this.data.height || ''
      });
      await this.updateBabyInfoFields({ headCircumference: value });
      await DailySummaryV2Model.markDirty(babyUid, today);
      this.setData({ showHeadCircumferenceModal: false, headCircumference: value });
      await this.loadDashboard({ silent: true });
      wx.hideLoading();
      wx.showToast({ title: '头围已记录', icon: 'success' });
    } catch (error) {
      wx.hideLoading();
      console.error('保存头围失败:', error);
      wx.showToast({ title: '保存失败', icon: 'none' });
    }
  },

  async updateBabyInfoFields(fields = {}) {
    try {
      const db = wx.cloud.database();
      const babyUid = (app.globalData && app.globalData.babyUid) || wx.getStorageSync('baby_uid');
      if (!babyUid) return;
      const result = await db.collection('baby_info').where({ babyUid }).get();
      if (result.data && result.data.length > 0) {
        await db.collection('baby_info').doc(result.data[0]._id).update({
          data: { ...fields, updatedAt: db.serverDate() }
        });
      }
    } catch (error) {
      console.error('更新宝宝信息失败:', error);
    }
  },

  // 用当前本地的当日用药记录重建打卡清单（不发网络请求，用于乐观更新/回滚）
  rebuildMedChecklist() {
    const meds = this.data.medicationsList || [];
    const today = this._medToday || todayKey();
    const medicationChecklist = dashboard.buildMedicationChecklist({
      meds,
      todayRecords: this._medTodayRecords || [],
      history: this.buildMedicationHistory(today),
      todayKey: today
    });
    this.setData({ medicationChecklist });
  },

  // 在时间轴里本地插入/移除一条用药事件（带 localId 便于回滚），避免整页刷新
  addLocalMedTimeline(localId, name, actualTime, dosage, unit) {
    const [h, m] = String(actualTime || '').split(':').map(Number);
    const sortValue = (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
    const event = {
      type: 'med',
      time: actualTime || '',
      title: `用药 · ${name || ''}`,
      desc: dosage ? `${dosage}${unit || ''}` : '',
      sortValue,
      _localId: localId
    };
    const all = (this.timelineAll || []).slice();
    all.push(event);
    all.sort((a, b) => b.sortValue - a.sortValue);
    this.timelineAll = all;
    this.setData({
      timeline: filterTimeline(all, this.data.timelineCategory),
      hasTimeline: all.length > 0
    });
  },

  removeLocalMedTimeline(localId) {
    const all = (this.timelineAll || []).filter((ev) => ev._localId !== localId);
    this.timelineAll = all;
    this.setData({
      timeline: filterTimeline(all, this.data.timelineCategory),
      hasTimeline: all.length > 0
    });
  },

  // === 用药打卡（清单一键打卡：乐观更新 + 触感 + 可撤销，不整页刷新） ===
  async quickTakeMedication(e) {
    const medicationId = e.currentTarget.dataset.id;
    const item = (this.data.medicationChecklist.todayItems || []).find((it) => it.medicationId === medicationId);
    const medInfo = (this.data.medicationsList || []).find((med) => (med._id || med.id) === medicationId);
    if (!item || !medInfo) return;

    if (item.completed) {
      wx.showToast({ title: '今日已完成', icon: 'none' });
      return;
    }

    const babyUid = getBabyUid();
    if (!babyUid) {
      wx.showToast({ title: '未找到宝宝信息', icon: 'none' });
      return;
    }

    // 触感反馈 + 即时打勾（乐观更新，无 loading、无整页刷新）
    wx.vibrateShort && wx.vibrateShort({ type: 'light' });
    const now = new Date();
    const actualTime = utils.formatTime(now);
    const localId = `med_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const optimistic = { medicationId, actualTime, _localId: localId };
    this._medTodayRecords = [...(this._medTodayRecords || []), optimistic];
    this.rebuildMedChecklist();
    this.addLocalMedTimeline(localId, medInfo.name, actualTime, medInfo.dosage, medInfo.unit);

    try {
      const res = await MedicationRecordModel.addRecord({
        medicationId,
        medicationName: medInfo.name,
        dosage: medInfo.dosage,
        unit: medInfo.unit,
        frequency: medInfo.frequency,
        actualTime,
        actualDateTime: now
      });
      const recordId = (res && (res._id || (res.result && res.result._id))) || '';
      optimistic._id = recordId;
      await DailySummaryV2Model.markDirty(babyUid, todayKey());
      this.showMedUndo({ name: medInfo.name, time: actualTime, recordId, localId });
    } catch (error) {
      console.error('用药打卡失败:', error);
      // 回滚乐观更新
      this._medTodayRecords = (this._medTodayRecords || []).filter((r) => r._localId !== localId);
      this.rebuildMedChecklist();
      this.removeLocalMedTimeline(localId);
      wx.showToast({ title: '打卡失败，请重试', icon: 'none' });
    }
  },

  showMedUndo({ name, time, recordId, localId }) {
    if (this._medUndoTimer) {
      clearTimeout(this._medUndoTimer);
      this._medUndoTimer = null;
    }
    this.setData({ medUndo: { visible: true, name, time, recordId, localId } });
    this._medUndoTimer = setTimeout(() => {
      this.hideMedUndo();
    }, 5000);
  },

  hideMedUndo() {
    if (this._medUndoTimer) {
      clearTimeout(this._medUndoTimer);
      this._medUndoTimer = null;
    }
    if (this.data.medUndo && this.data.medUndo.visible) {
      this.setData({ 'medUndo.visible': false });
    }
  },

  async undoMedCheckin() {
    const { recordId, localId, name } = this.data.medUndo || {};
    this.hideMedUndo();
    if (!recordId) return;

    // 先本地撤销，反馈即时
    this._medTodayRecords = (this._medTodayRecords || []).filter((r) => (r._id || r._localId) !== recordId && r._localId !== localId);
    this.rebuildMedChecklist();
    this.removeLocalMedTimeline(localId);
    wx.vibrateShort && wx.vibrateShort({ type: 'light' });

    try {
      await MedicationRecordModel.deleteRecord(recordId);
      await invalidateReminderSubscriptions({
        sourceKey: `medication:${recordId}`,
        status: 'cancelled',
        reason: 'record deleted'
      });
      const babyUid = getBabyUid();
      if (babyUid) await DailySummaryV2Model.markDirty(babyUid, todayKey());
      wx.showToast({ title: `已撤销 ${name || ''}`, icon: 'none' });
    } catch (error) {
      console.error('撤销打卡失败:', error);
      wx.showToast({ title: '撤销失败，请刷新', icon: 'none' });
      // 撤销失败：拉回真实数据，避免本地与云端不一致
      this.loadDashboard({ silent: true });
    }
  },

  // 收集某药今日已打卡记录（仅含已落库、带 _id 的，可改时间/删除）
  collectMedEntries(medicationId) {
    return (this._medTodayRecords || [])
      .filter((r) => r && r.medicationId === medicationId && r._id)
      .map((r) => ({ recordId: r._id, time: r.actualTime || '' }))
      .sort((a, b) => String(a.time).localeCompare(String(b.time)));
  },

  // 点药品行：打开「打卡面板」——看今日每一次、单独改时间/删除、或选时间补记
  openMedPanel(e) {
    const medicationId = e.currentTarget.dataset.id;
    const item = (this.data.medicationChecklist.todayItems || [])
      .concat(this.data.medicationChecklist.items || [])
      .find((it) => it.medicationId === medicationId);
    const medInfo = (this.data.medicationsList || []).find((med) => (med._id || med.id) === medicationId);
    if (!medInfo) return;

    this.hideMedUndo();
    const entries = this.collectMedEntries(medicationId);
    this.setData({
      medPanel: {
        visible: true,
        medicationId,
        name: medInfo.name || '',
        meta: `${medInfo.dosage || ''}${medInfo.unit || ''} · ${medInfo.frequency || ''}`,
        doseCount: item ? item.doseCount : entries.length,
        doseTotal: item ? item.doseTotal : entries.length,
        entries
      }
    });
  },

  closeMedPanel() {
    this.setData({ 'medPanel.visible': false });
  },

  // 面板数据已变时，从最新本地记录重新推导（供增删改后刷新面板）
  refreshMedPanel() {
    const mp = this.data.medPanel;
    if (!mp || !mp.visible) return;
    const item = (this.data.medicationChecklist.todayItems || [])
      .concat(this.data.medicationChecklist.items || [])
      .find((it) => it.medicationId === mp.medicationId);
    const entries = this.collectMedEntries(mp.medicationId);
    this.setData({
      'medPanel.entries': entries,
      'medPanel.doseCount': item ? item.doseCount : entries.length,
      'medPanel.doseTotal': item ? item.doseTotal : entries.length
    });
  },

  // 面板内：修改某一次打卡的时间
  async onMedPanelEntryTimeChange(e) {
    const recordId = e.currentTarget.dataset.recordId;
    const newTime = e.detail.value;
    if (!recordId) return;
    const babyUid = getBabyUid();
    const dateTime = timeStrToToday(newTime);
    const existingRecord = (this._medTodayRecords || []).find((record) => record && record._id === recordId);
    const medInfo = (this.data.medicationsList || []).find((med) => (
      (med._id || med.id) === existingRecord?.medicationId
    ));
    const candidate = buildUpcomingReminderCandidates({
      medicationRecords: [{
        ...(existingRecord || {}),
        _id: recordId,
        medicationName: medInfo?.name || existingRecord?.medicationName || '药物',
        dosage: medInfo?.dosage || existingRecord?.dosage || '',
        unit: medInfo?.unit || existingRecord?.unit || '',
        actualTime: newTime,
        actualDateTime: dateTime
      }]
    }).medication;
    try {
      wx.showLoading({ title: '更新中...', mask: true });
      await MedicationRecordModel.updateRecord(recordId, {
        actualTime: newTime,
        actualDateTime: dateTime
      });
      await rescheduleReminderSubscriptions({
        sourceKey: `medication:${recordId}`,
        candidate
      });
      if (babyUid) await DailySummaryV2Model.markDirty(babyUid, todayKey());
      await this.loadDashboard({ silent: true });
      this.refreshMedPanel();
      wx.hideLoading();
      wx.showToast({ title: '已更新', icon: 'success' });
    } catch (error) {
      wx.hideLoading();
      console.error('修改打卡时间失败:', error);
      wx.showToast({ title: '更新失败', icon: 'none' });
    }
  },

  // 面板内：删除某一次打卡
  deleteMedPanelEntry(e) {
    const recordId = e.currentTarget.dataset.recordId;
    if (!recordId) return;
    wx.showModal({
      title: '删除这次打卡？',
      content: '删除后该次记录将移除',
      confirmText: '删除',
      confirmColor: '#F44336',
      success: async (res) => {
        if (!res.confirm) return;
        const babyUid = getBabyUid();
        try {
          wx.showLoading({ title: '删除中...', mask: true });
          await MedicationRecordModel.deleteRecord(recordId);
          await invalidateReminderSubscriptions({
            sourceKey: `medication:${recordId}`,
            status: 'cancelled',
            reason: 'record deleted'
          });
          if (babyUid) await DailySummaryV2Model.markDirty(babyUid, todayKey());
          await this.loadDashboard({ silent: true });
          this.refreshMedPanel();
          wx.hideLoading();
        } catch (error) {
          wx.hideLoading();
          console.error('删除打卡失败:', error);
          wx.showToast({ title: '删除失败', icon: 'none' });
        }
      }
    });
  },

  // === 记录用药弹窗（自定义剂量/时间） ===
  openMedicationModal() {
    const meds = this.data.medicationsList || [];
    if (!meds.length) {
      wx.showToast({ title: '请先在「用药管理」添加药物', icon: 'none' });
      return;
    }
    const medInfo = meds[0];
    this.setData({
      'modals.medication': true,
      selectedMedication: medInfo._id || medInfo.id,
      selectedMedicationInfo: medInfo,
      selectedMedicationIndex: 0,
      currentModalTime: utils.formatTime(new Date()),
      currentModalDateTime: new Date(),
      currentModalDosage: medInfo.dosage || '',
      currentModalNotes: ''
    });
  },

  onMedicationPickerChange(e) {
    const index = Number(e.detail.value) || 0;
    const medInfo = (this.data.medicationsList || [])[index];
    if (!medInfo) return;
    this.setData({
      selectedMedicationIndex: index,
      selectedMedication: medInfo._id || medInfo.id,
      selectedMedicationInfo: medInfo,
      currentModalDosage: medInfo.dosage || this.data.currentModalDosage
    });
  },

  onMedicationDosageChange(e) {
    this.setData({ currentModalDosage: e.detail.value });
  },

  onMedicationTimeChange(e) {
    const timeStr = e.detail.value;
    this.setData({
      currentModalTime: timeStr,
      currentModalDateTime: utils.createTimeObject ? utils.createTimeObject(timeStr) : new Date()
    });
  },

  onMedicationNotesChange(e) {
    this.setData({ currentModalNotes: e.detail.value });
  },

  closeMedicationModal() {
    this.setData({
      'modals.medication': false,
      selectedMedication: null,
      selectedMedicationInfo: null,
      selectedMedicationIndex: 0,
      currentModalTime: '',
      currentModalDateTime: null,
      currentModalDosage: '',
      currentModalNotes: ''
    });
  },

  async recordMedication() {
    const medInfo = this.data.selectedMedicationInfo;
    if (!medInfo) {
      wx.showToast({ title: '药物信息不存在', icon: 'none' });
      return;
    }
    if (!validation.validateData({ dosage: this.data.currentModalDosage }, {
      dosage: { required: true, type: 'number', min: 0, message: '请输入有效的药物剂量' }
    })) {
      return;
    }

    const babyUid = getBabyUid();
    if (!babyUid) {
      wx.showToast({ title: '未找到宝宝信息', icon: 'none' });
      return;
    }

    let dateTime = this.data.currentModalDateTime;
    if (!dateTime) {
      const now = new Date();
      const [hours, minutes] = String(this.data.currentModalTime || '').split(':').map(Number);
      dateTime = new Date(now);
      if (Number.isFinite(hours)) dateTime.setHours(hours, minutes || 0, 0, 0);
    }

    try {
      wx.showLoading({ title: '保存中...' });
      const payload = {
        medicationId: this.data.selectedMedication,
        medicationName: medInfo.name,
        dosage: this.data.currentModalDosage,
        unit: medInfo.unit,
        frequency: medInfo.frequency,
        actualTime: this.data.currentModalTime,
        actualDateTime: dateTime
      };
      const notes = String(this.data.currentModalNotes || '').trim();
      if (notes) payload.notes = notes;

      await MedicationRecordModel.addRecord(payload);
      await DailySummaryV2Model.markDirty(babyUid, todayKey());
      this.closeMedicationModal();
      await this.loadDashboard({ silent: true });
      wx.hideLoading();
      wx.showToast({ title: `${medInfo.name} 已记录`, icon: 'success' });
    } catch (error) {
      wx.hideLoading();
      console.error('保存药物记录失败:', error);
      wx.showToast({ title: '保存失败', icon: 'none' });
    }
  },

  goToMedicationManage() {
    this.setData({ 'modals.medication': false });
    wx.navigateTo({ url: '/pkg-misc/medications/index' });
  },

  goToFutureReminders() {
    wx.navigateTo({ url: '/pkg-misc/future-reminders/index' });
  },

  // === 导航 ===
  onNavigate(e) {
    const url = e.currentTarget.dataset.url;
    if (url) wx.navigateTo({ url });
  },

  navigateToBabyInfo() {
    this.openBabySwitcher();
  },

  async openBabySwitcher() {
    try {
      const {
        listAccessibleBabies,
        switchToBaby,
        getCurrentBabyUid
      } = require('../../utils/babyAccount');
      const babies = await listAccessibleBabies();
      if (babies.length <= 1) {
        wx.navigateTo({ url: '/pkg-misc/baby-info/index?from=daily-feeding' });
        return;
      }
      const currentBabyUid = getCurrentBabyUid();
      wx.showActionSheet({
        itemList: babies.slice(0, 6).map((baby) => (
          baby.babyUid === currentBabyUid ? `${baby.name}（当前）` : baby.name
        )),
        success: async ({ tapIndex }) => {
          const baby = babies[tapIndex];
          if (!baby || baby.babyUid === currentBabyUid) return;
          switchToBaby(baby);
          // 整体重载而不是当前页局部刷新：其他已加载的 tab 页（数据记录/报告分析）
          // 都持有旧宝宝的页面级状态，只有 reLaunch 销毁所有页面才能保证不串数据
          wx.showToast({ title: `已切换到「${baby.name}」`, icon: 'none' });
          wx.reLaunch({ url: '/pages/daily-feeding/index' });
        }
      });
    } catch (error) {
      console.error('切换宝宝失败:', error);
      wx.navigateTo({ url: '/pkg-misc/baby-info/index?from=daily-feeding' });
    }
  },

  navigateToMilkFeedingEditor() {
    wx.navigateTo({ url: `/pkg-milk/milk-feeding-editor-v2/index?mode=create&source=daily&date=${todayKey()}` });
  },

  navigateToMealEditor() {
    wx.navigateTo({ url: `/pkg-records/meal-editor/index?date=${todayKey()}&from=daily` });
  },

  navigateToTreatmentRecord() {
    wx.navigateTo({ url: `/pkg-records/treatment-record/index?date=${todayKey()}` });
  },

  navigateToBowelRecord() {
    wx.navigateTo({ url: `/pkg-records/bowel-record/index?date=${todayKey()}` });
  },

  navigateToWaterRecord() {
    wx.navigateTo({ url: `/pkg-records/water-record/index?date=${todayKey()}` });
  },

  openOngoingSleep(record) {
    if (!record?._id) return;
    const date = record.dateKey || record.date || todayKey();
    wx.navigateTo({
      url: `/pkg-records/sleep-record/index?id=${encodeURIComponent(record._id)}&date=${encodeURIComponent(date)}`
    });
  },

  navigateToSleepRecord() {
    const ongoing = this.data.ongoingSleep;
    if (!ongoing) {
      wx.navigateTo({ url: `/pkg-records/sleep-record/index?date=${todayKey()}` });
      return;
    }

    wx.showActionSheet({
      itemList: ['补结束并继续新建', '先去结束上一段'],
      success: async ({ tapIndex }) => {
        if (tapIndex === 1) {
          this.openOngoingSleep(ongoing);
          return;
        }
        if (tapIndex !== 0) return;

        const result = await SleepRecordModel.completeSleep(ongoing._id);
        if (!result.success) {
          if (result.code === 'INVALID_END') {
            this.openOngoingSleep(ongoing);
          } else {
            wx.showToast({ title: result.message || '补结束失败', icon: 'none' });
          }
          return;
        }
        this.setData({ ongoingSleep: null });
        wx.navigateTo({ url: `/pkg-records/sleep-record/index?date=${todayKey()}` });
      }
    });
  },

  async wakeOngoingSleep() {
    const ongoing = this.data.ongoingSleep;
    if (!ongoing?._id) return;

    const result = await SleepRecordModel.completeSleep(ongoing._id);
    if (!result.success) {
      if (result.code === 'INVALID_END') {
        this.openOngoingSleep(ongoing);
      } else {
        wx.showToast({ title: result.message || '记录醒来失败', icon: 'none' });
      }
      return;
    }

    this.setData({ ongoingSleep: null });
    await this.loadDashboard({ silent: true, rebuildTrend: false });
    wx.showToast({ title: '已记录醒来', icon: 'success' });
  },

  rebuildNutritionTargetWithPreferences(targetPreferences = readNutritionTargetPreferences(getBabyUid())) {
    const context = this._nutritionTargetContext || {};
    const nutritionTarget = dashboard.buildNutritionTargetState({
      macroSummary: context.macroSummary || {},
      weight: context.weight || this.data.weight,
      targetPreferences
    });
    this.setData({ nutritionTarget });
    return nutritionTarget;
  },

  async switchNutritionTargetMode(e) {
    const mode = e.currentTarget.dataset.mode === 'calorie' ? 'calorie' : 'protein';
    const current = this.data.nutritionTarget || {};
    const configuredModes = current.configuredModes || {};
    if (!configuredModes[mode]) {
      wx.showToast({
        title: mode === 'calorie' ? '请先设置热量系数' : '请先设置天然/特殊蛋白系数',
        icon: 'none'
      });
      return;
    }

    const babyUid = getBabyUid();
    const targetPreferences = {
      ...await getNutritionTargetPreferences(babyUid),
      preferredTargetMode: mode
    };
    await saveNutritionTargetPreferences(babyUid, targetPreferences);
    this.rebuildNutritionTargetWithPreferences(targetPreferences);
  },

  openNutritionTargetSetup(e = {}) {
    const requested = e.currentTarget?.dataset?.mode;
    const currentMode = this.data.nutritionTarget?.mode;
    const mode = requested === 'calorie' || requested === 'protein'
      ? requested
      : (currentMode === 'calorie' || currentMode === 'protein' ? currentMode : 'protein');
    this.setData({
      targetSettingsModalVisible: true,
      targetSettingsMode: mode
    });
  },

  closeNutritionTargetSettings() {
    this.setData({ targetSettingsModalVisible: false });
  },

  handleNutritionTargetsSaved(e = {}) {
    const preferences = e.detail?.preferences || readNutritionTargetPreferences(getBabyUid());
    this.rebuildNutritionTargetWithPreferences(preferences);
  },

  navigateToMilkGoalPlanner(e = {}) {
    const requested = e.currentTarget?.dataset?.mode;
    const currentMode = this.data.nutritionTarget?.mode;
    const mode = requested === 'calorie' || requested === 'protein'
      ? requested
      : (currentMode === 'calorie' || currentMode === 'protein' ? currentMode : '');
    const modeParam = mode ? `&mode=${mode}` : '';
    wx.navigateTo({ url: `/pkg-milk/milk-goal-planner-v2/index?date=${todayKey()}&from=daily${modeParam}` });
  },

  goToDataRecords() {
    wx.switchTab({ url: '/pages/data-records-v2/index' });
  },

  navigateToDayMarkRecord() {
    if (app.globalData) {
      app.globalData.pendingOpenDayMarkForm = true;
    }
    wx.switchTab({ url: '/pages/data-records-v2/index' });
  },

  goToReport() {
    wx.switchTab({ url: '/pages/analysis-report/index' });
  },

  stopBubble() {}
});
