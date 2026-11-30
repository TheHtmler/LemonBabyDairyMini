const mealPickerStorage = require('../utils/mealPickerStorage');
const FoodModel = require('../../models/food');
const { normalizeFoodNutritionValues } = require('../../utils/nutritionProvenance');
const FoodIntakeRecordModel = require('../../models/foodIntakeRecord');
const RecipeModel = require('../../models/recipe');
const DailySummaryV2Model = require('../../models/dailySummaryV2');
const DailyRecordV2Service = require('../../utils/dailyRecordV2Service');
const { getBabyUid } = require('../../utils/index');
const { isElderMode, finishElderRecord } = require('../../utils/elderMode');
const {
  scaleNutrition,
  scaleNutritionByFactor,
  summarizeBatchFromIngredients,
  resolveDayPremiumProteinBase,
  resolveFoodIntakePremiumProteinSplit,
  summarizeMealItemsPremiumProtein
} = require('../../utils/recipeNutritionUtils');
const {
  getNutritionTargetPreferences,
  pickCoefficient
} = require('../../utils/nutritionTargetPreferences');
const {
  buildEntryTargetPreview,
  summarizeFoodItems,
  normalizeSummary,
  withDayPremiumFromDailySummary,
  addSummaries,
  subtractSummaries
} = require('../../utils/nutritionTargetPreview');
const {
  buildUpcomingReminderCandidates
} = require('../../utils/upcomingReminderCandidates');
const {
  rescheduleReminderSubscriptions
} = require('../../utils/reminderSubscriptionPrompt');

const app = getApp();
const MEAL_LABELS = ['早餐', '午餐', '晚餐', '加餐'];
const FOOD_PLACEHOLDER_IMAGE = '/images/LemonLogo.png';
const FOOD_PICKER_SELECTION_KEY = 'meal_food_picker_selection';
const FOOD_PICKER_TARGET_CONTEXT_KEY = 'meal_food_picker_target_context';
const RECIPE_PICKER_SELECTION_KEY = 'meal_recipe_picker_selection';
const RECIPE_DAY_PROTEIN_CONTEXT_KEY = 'meal_recipe_day_protein_context';
const RECIPE_BATCH_EDIT_CONTEXT_KEY = 'meal_recipe_batch_edit_context';

function canLoadDailyTargetContext() {
  try {
    const wxApi = typeof wx !== 'undefined' ? wx : null;
    const command = wxApi?.cloud?.database?.().command;
    return !!(command && typeof command.gte === 'function' && typeof command.lte === 'function');
  } catch (error) {
    return false;
  }
}

function formatDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, '0');
  const day = `${date.getDate()}`.padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatDisplayDate(dateKey) {
  const [year, month, day] = (dateKey || '').split('-');
  if (!year || !month || !day) return '';
  return `${year}年${month}月${day}日`;
}

function formatTime(date = new Date()) {
  const hours = `${date.getHours()}`.padStart(2, '0');
  const minutes = `${date.getMinutes()}`.padStart(2, '0');
  return `${hours}:${minutes}`;
}

function roundNumber(value, precision = 2) {
  if (isNaN(value)) return 0;
  const multiplier = Math.pow(10, precision);
  return Math.round(value * multiplier) / multiplier;
}

function roundCalories(value) {
  const num = Number(value);
  if (isNaN(num)) return 0;
  return Math.round(num);
}

function formatProteinText(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return '0.00';
  }
  return roundNumber(num, 2).toFixed(2);
}

function withProteinNutritionDisplay(nutrition = {}) {
  return {
    ...nutrition,
    proteinText: formatProteinText(nutrition.protein)
  };
}

function withPremiumProteinDisplay(item = {}) {
  const naturalProtein = item.naturalProtein !== undefined
    && item.naturalProtein !== null
    && item.naturalProtein !== ''
    ? Number(item.naturalProtein) || 0
    : Number(item.nutrition?.naturalProtein) || 0;
  const split = resolveFoodIntakePremiumProteinSplit(item, naturalProtein);
  const premiumProtein = Number(split.premiumProtein) || 0;
  const premiumRatio = Number(split.premiumRatio) || 0;
  return {
    ...item,
    nutrition: withProteinNutritionDisplay(item.nutrition || {}),
    premiumProteinText: (split.premiumProteinEstimated ? '约' : '') + formatProteinText(premiumProtein),
    premiumRatio,
    showPremiumProtein: premiumProtein > 0 || !!split.premiumProteinEstimated
  };
}

function resolveNaturalSpecialFromFood(food = {}, protein = 0) {
  const proteinSource = food.proteinSource || 'natural';
  let naturalProtein = protein;
  let specialProtein = 0;
  if (proteinSource === 'special') {
    naturalProtein = 0;
    specialProtein = protein;
  } else if (proteinSource === 'mixed' && food.proteinSplit) {
    const naturalRatio = Number(food.proteinSplit.natural) || 0;
    const specialRatio = Number(food.proteinSplit.special) || 0;
    const total = naturalRatio + specialRatio || 1;
    naturalProtein = protein * (naturalRatio / total);
    specialProtein = protein * (specialRatio / total);
  }
  return {
    naturalProtein: roundNumber(naturalProtein, 2),
    specialProtein: roundNumber(specialProtein, 2)
  };
}

function buildFoodNutritionPreview(food, quantity, itemExtras = {}) {
  if (!food || !(Number(quantity) > 0)) return null;
  const nutrition = withProteinNutritionDisplay(FoodModel.calculateNutrition(food, Number(quantity)));
  const proteinSplit = resolveNaturalSpecialFromFood(food, Number(nutrition.protein) || 0);
  const previewItem = withPremiumProteinDisplay({
    foodId: food._id || itemExtras.foodId || '',
    food,
    foodSnapshot: itemExtras.foodSnapshot || FoodModel.buildFoodSnapshot(food),
    quantity: Number(quantity) || 0,
    unit: food.baseUnit || itemExtras.unit || 'g',
    nutrition: {
      ...nutrition,
      ...proteinSplit
    },
    ...proteinSplit,
    proteinSource: food.proteinSource || itemExtras.proteinSource || 'natural',
    proteinQuality: food.proteinQuality || itemExtras.proteinQuality || '',
    sourceType: food.sourceType || itemExtras.sourceType || ''
  });
  return {
    ...nutrition,
    ...proteinSplit,
    premiumProteinText: previewItem.premiumProteinText,
    premiumRatio: previewItem.premiumRatio,
    showPremiumProtein: previewItem.showPremiumProtein
  };
}

function buildRecipeNutritionPreview(target, quantity) {
  const numQuantity = Number(quantity);
  if (!target || !(numQuantity > 0)) return null;
  const nutrition = withProteinNutritionDisplay(
    scaleNutrition(target.nutritionPer100g || {}, numQuantity)
  );
  const previewItem = withPremiumProteinDisplay({
    ...target,
    quantity: numQuantity,
    nutrition
  });
  return {
    ...nutrition,
    premiumProteinText: previewItem.premiumProteinText,
    premiumRatio: previewItem.premiumRatio,
    showPremiumProtein: previewItem.showPremiumProtein
  };
}

function readFoodSelectionIds(value) {
  if (Array.isArray(value)) {
    return value.map(item => (typeof item === 'string' ? item : item?._id)).filter(Boolean);
  }
  if (Array.isArray(value?.items)) {
    return value.items.map(item => item?.foodId || item?._id).filter(Boolean);
  }
  if (Array.isArray(value?.foodIds)) {
    return value.foodIds.filter(Boolean);
  }
  return [];
}

function readFoodSelectionItems(value) {
  if (Array.isArray(value?.items)) {
    return value.items
      .map(item => ({
        foodId: item?.foodId || item?._id || '',
        quantity: item?.quantity
      }))
      .filter(item => item.foodId);
  }
  return [];
}

function writeFoodSelectionIds(foodIds = []) {
  mealPickerStorage.write(FOOD_PICKER_SELECTION_KEY, {
    schemaVersion: 2,
    foodIds: (foodIds || []).filter(Boolean)
  });
}

function writeFoodSelectionItems(items = []) {
  mealPickerStorage.write(FOOD_PICKER_SELECTION_KEY, {
    schemaVersion: 3,
    items: (items || [])
      .map(item => ({
        foodId: item.foodId,
        quantity: item.quantity
      }))
      .filter(item => item.foodId && item.quantity)
  });
}

function writeFoodPickerTargetContext(context = {}) {
  mealPickerStorage.write(FOOD_PICKER_TARGET_CONTEXT_KEY, {
    schemaVersion: 1,
    currentSummary: normalizeSummary(context.currentSummary || {}),
    previousSummary: normalizeSummary(context.previousSummary || {}),
    baseMealSummary: normalizeSummary(context.baseMealSummary || {}),
    weight: context.weight || '',
    targetPreferences: context.targetPreferences || {}
  });
}

function writeRecipeBatchTargetContext(context = {}) {
  mealPickerStorage.write(RECIPE_DAY_PROTEIN_CONTEXT_KEY, {
    schemaVersion: 2,
    currentSummary: normalizeSummary(context.currentSummary || {}),
    previousSummary: normalizeSummary(context.previousSummary || {}),
    baseMealSummary: normalizeSummary(context.baseMealSummary || {}),
    weight: context.weight || '',
    targetPreferences: context.targetPreferences || {},
    dayNaturalProtein: Number(context.dayNaturalProtein) || 0,
    dayPremiumProtein: Number(context.dayPremiumProtein) || 0
  });
}

function writeRecipeBatchEditContext(context = {}) {
  mealPickerStorage.write(RECIPE_BATCH_EDIT_CONTEXT_KEY, {
    schemaVersion: 1,
    localId: context.localId || '',
    originalIntakeId: context.originalIntakeId || '',
    recipeId: context.recipeId || '',
    ingredients: Array.isArray(context.ingredients) ? context.ingredients : [],
    intakeMode: context.intakeMode || 'grams',
    intakeValue: context.intakeValue != null ? String(context.intakeValue) : '',
    ...(context.measurement ? { measurement: context.measurement } : {})
  });
}

function hasBasicInfoValue(value) {
  return value !== '' && value !== null && value !== undefined;
}

function mergeMissingBasicInfo(primary = {}, fallback = {}) {
  const merged = { ...(primary || {}) };
  ['weight', 'naturalProteinCoefficient', 'specialProteinCoefficient', 'calorieCoefficient'].forEach(key => {
    if (!hasBasicInfoValue(merged[key]) && hasBasicInfoValue(fallback[key])) {
      merged[key] = fallback[key];
    }
  });
  return merged;
}

function readCachedBabyBasicInfo(babyUid = '') {
  try {
    const app = getApp();
    const cached = app?.globalData?.babyInfo || wx.getStorageSync('baby_info') || {};
    if (!babyUid || babyUid !== getBabyUid() || cached.babyUid !== babyUid) return {};
    const targetPreferences = cached.nutritionTargetPreferences || {};
    return {
      weight: cached.weight || '',
      naturalProteinCoefficient: cached.naturalProteinCoefficient || targetPreferences.naturalProteinCoefficient || '',
      specialProteinCoefficient: cached.specialProteinCoefficient || targetPreferences.specialProteinCoefficient || '',
      calorieCoefficient: cached.calorieCoefficient || targetPreferences.calorieCoefficient || ''
    };
  } catch (error) {
    return {};
  }
}

function getDateTimestamp(value) {
  if (!value) return 0;
  const date = value instanceof Date ? value : new Date(value);
  const ts = date.getTime();
  return Number.isNaN(ts) ? 0 : ts;
}

function getBasicInfoCompleteness(record = {}) {
  const basicInfo = record.basicInfo || {};
  let count = 0;
  ['weight', 'height', 'naturalProteinCoefficient', 'specialProteinCoefficient', 'calorieCoefficient'].forEach(key => {
    const value = basicInfo[key];
    if (value !== '' && value !== null && value !== undefined) {
      count += 1;
    }
  });
  return count;
}

function scoreFeedingRecord(record = {}) {
  const feedingsCount = Array.isArray(record.feedings) ? record.feedings.length : 0;
  const intakesCount = Array.isArray(record.intakes) ? record.intakes.length : 0;
  const basicInfoCompleteness = getBasicInfoCompleteness(record);
  const updatedAtTs = getDateTimestamp(record.updatedAt);
  const createdAtTs = getDateTimestamp(record.createdAt);
  const dateTs = getDateTimestamp(record.date);

  return (
    feedingsCount * 1000000 +
    intakesCount * 1000000 +
    basicInfoCompleteness * 10 +
    Math.max(updatedAtTs, createdAtTs, dateTs) / 1000000000000
  );
}

function pickPrimaryFeedingRecord(records = []) {
  if (!Array.isArray(records) || records.length === 0) return null;
  return [...records].sort((a, b) => {
    const scoreDiff = scoreFeedingRecord(b) - scoreFeedingRecord(a);
    if (scoreDiff !== 0) return scoreDiff;
    return getDateTimestamp(b?.updatedAt) - getDateTimestamp(a?.updatedAt);
  })[0];
}

function mergeBasicInfoFromRecords(records = []) {
  if (!Array.isArray(records) || records.length === 0) return {};
  return [...records]
    .sort((a, b) => getDateTimestamp(b?.updatedAt) - getDateTimestamp(a?.updatedAt))
    .reduce((merged, record) => {
      const basicInfo = record?.basicInfo || {};
      Object.keys(basicInfo).forEach(key => {
        const value = basicInfo[key];
        if (value !== '' && value !== null && value !== undefined && merged[key] === undefined) {
          merged[key] = value;
        }
      });
      return merged;
    }, {});
}

function dedupeIntakes(intakes = []) {
  const seen = new Set();
  return (intakes || []).filter(item => {
    if (!item) return false;
    const key = item._id || `${item.foodId || item.nameSnapshot || ''}_${item.recordedAt || ''}_${item.quantity || ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function mergeFeedingRecords(records = []) {
  const primary = pickPrimaryFeedingRecord(records);
  if (!primary) return null;

  return {
    ...primary,
    basicInfo: mergeBasicInfoFromRecords(records),
    feedings: records.flatMap(record => Array.isArray(record?.feedings) ? record.feedings : []),
    intakes: dedupeIntakes(records.flatMap(record => Array.isArray(record?.intakes) ? record.intakes : []))
  };
}

function getDefaultMealLabel(timeValue = formatTime(new Date())) {
  const hour = Number((timeValue || '00:00').split(':')[0]);
  if (hour < 10) return '早餐';
  if (hour < 15) return '午餐';
  if (hour < 20) return '晚餐';
  return '加餐';
}

function createEmptyMealSummary() {
  return {
    calories: 0,
    protein: 0,
    proteinText: '0.00',
    premiumProtein: 0,
    premiumProteinText: '0.00',
    premiumRatio: 0,
    showPremiumProtein: false,
    carbs: 0,
    fat: 0,
    fiber: 0,
    sodium: 0
  };
}

function calculateMealSummary(items = []) {
  const summary = (items || []).reduce((acc, item) => {
    const nutrition = normalizeFoodNutritionValues(item?.nutrition);
    acc.calories += Number(nutrition.calories) || 0;
    acc.protein += Number(nutrition.protein) || 0;
    acc.carbs += Number(nutrition.carbs) || 0;
    acc.fat += Number(nutrition.fat) || 0;
    acc.fiber += Number(nutrition.fiber) || 0;
    acc.sodium += Number(nutrition.sodium) || 0;
    return acc;
  }, createEmptyMealSummary());

  const premiumSummary = summarizeMealItemsPremiumProtein(items);
  const premiumProtein = Number(premiumSummary.premiumProtein) || 0;
  const premiumRatio = Number(premiumSummary.premiumRatio) || 0;

  return {
    calories: roundCalories(summary.calories),
    protein: roundNumber(summary.protein, 2),
    proteinText: formatProteinText(summary.protein),
    premiumProtein: roundNumber(premiumProtein, 2),
    premiumProteinText: (premiumSummary.premiumProteinEstimated ? '约' : '') + formatProteinText(premiumProtein),
    premiumRatio,
    showPremiumProtein: premiumProtein > 0 || !!premiumSummary.premiumProteinEstimated,
    carbs: roundNumber(summary.carbs, 2),
    fat: roundNumber(summary.fat, 2),
    fiber: roundNumber(summary.fiber, 2),
    sodium: roundNumber(summary.sodium, 2)
  };
}

function foodHasNutritionBasis(food = {}) {
  const nutrition = food.nutritionPerBasis || food.nutritionPer100g || food.nutritionPerUnit || {};
  return ['calories', 'protein', 'carbs', 'fat', 'fiber', 'sodium']
    .some((key) => Object.prototype.hasOwnProperty.call(nutrition, key));
}

/** 历史编辑沿用原快照；确实没有营养快照时才回退食物库。 */
function resolveFoodForNutritionCalc(item = {}, catalogFood = null) {
  const snapshot = item.foodSnapshot || {};
  const provenance = {
    ...(typeof snapshot.isPhotoAiRecognized === 'boolean' ? { isPhotoAiRecognized: snapshot.isPhotoAiRecognized } : {}),
    ...(snapshot.recognitionMeta ? { recognitionMeta: snapshot.recognitionMeta } : {}),
    ...(snapshot.nutrientStates ? { nutrientStates: snapshot.nutrientStates } : {})
  };
  const snapshotNutrition = snapshot.nutritionPerBasis
    || snapshot.nutritionPer100g
    || snapshot.nutritionPerUnit
    || {};
  const snapshotBasis = snapshot.nutritionBasis || {
    quantity: 100,
    unit: item.unit || 'g'
  };
  const base = catalogFood || item.food || null;
  if (foodHasNutritionBasis(snapshot)) {
    return {
      ...snapshot, ...provenance,
      _id: item.foodId || '',
      name: snapshot.name || item.nameSnapshot || '食物',
      category: snapshot.category || item.category || '辅食',
      baseUnit: snapshotBasis.unit,
      baseQuantity: snapshotBasis.quantity,
      nutritionBasis: snapshotBasis,
      nutritionPerBasis: snapshotNutrition,
      proteinSource: snapshot.proteinSource || item.proteinSource || 'natural',
      proteinQuality: snapshot.proteinQuality || item.proteinQuality || '',
      proteinSplit: snapshot.proteinSplit || null,
    proteinComposition: snapshot.proteinComposition || item.proteinComposition || null,
      sourceType: snapshot.sourceType || item.sourceType || '',
      libraryScope: snapshot.libraryScope || item.libraryScope || ''
    };
  }
  if (base && foodHasNutritionBasis(base)) {
    return base;
  }
  if (base) {
    return {
      ...provenance,
      ...base,
      baseUnit: base.baseUnit || item.unit || snapshotBasis.unit || 'g',
      baseQuantity: base.baseQuantity || snapshotBasis.quantity || 100,
      nutritionBasis: base.nutritionBasis || snapshotBasis,
      nutritionPerBasis: base.nutritionPerBasis
        || base.nutritionPer100g
        || base.nutritionPerUnit
        || snapshotNutrition,
      proteinSource: base.proteinSource || snapshot.proteinSource || item.proteinSource || 'natural',
      proteinQuality: base.proteinQuality || snapshot.proteinQuality || item.proteinQuality || '',
      proteinSplit: base.proteinSplit || snapshot.proteinSplit || null,
      proteinComposition: base.proteinComposition || snapshot.proteinComposition || null
    };
  }
  return {
    ...provenance,
    _id: item.foodId || '',
    name: item.nameSnapshot || snapshot.name || '食物',
    category: item.category || snapshot.category || '辅食',
    baseUnit: item.unit || snapshotBasis.unit || 'g',
    baseQuantity: snapshotBasis.quantity || 100,
    nutritionBasis: snapshotBasis,
    nutritionPerBasis: snapshotNutrition,
    proteinSource: snapshot.proteinSource || item.proteinSource || 'natural',
    proteinQuality: snapshot.proteinQuality || item.proteinQuality || '',
    proteinSplit: snapshot.proteinSplit || null,
    proteinComposition: snapshot.proteinComposition || item.proteinComposition || null,
    sourceType: item.sourceType || snapshot.sourceType || '',
    libraryScope: item.libraryScope || snapshot.libraryScope || ''
  };
}

Page({
  data: {
    elderMode: false,
    dateChanging: false,
    contextLoading: false,
    maxDate: '',
    mode: 'create',
    selectedDate: '',
    formattedSelectedDate: '',
    sourcePage: '',
    editMealBatchId: '',
    editRecordId: '',
    mealLabels: MEAL_LABELS,
    mealDraft: {
      mealTime: '',
      mealLabel: '',
      mealNote: '',
      items: []
    },
    mealSummary: createEmptyMealSummary(),
    mealTargetPreview: null,
    draftTargetPreview: null,
    batchTargetPreview: null,
    originalMealSummary: normalizeSummary(),
    dayProteinQualityBase: {
      naturalProtein: 0,
      premiumProtein: 0
    },
    targetContext: {
      currentSummary: normalizeSummary(),
      targetPreferences: {},
      weight: ''
    },
    targetContextLoaded: false,
    foodCatalog: [],
    showAddTypeSheet: false,
    drawerVisible: false,
    drawerStep: 'batch',
    batchFoodDrafts: [],
    currentFoodDraft: {
      foodId: '',
      food: null,
      quantity: '',
      unit: 'g',
      nutritionPreview: null
    },
    currentRecipeDraft: {
      localId: '',
      recipeName: '',
      quantity: '',
      nutritionPreview: null
    },
    editingItemId: '',
    isSaving: false,
    initialLoading: false
  },

  async onLoad(options = {}) {
    const selectedDate = options.date || formatDateKey(new Date());
    const mealTime = formatTime(new Date());
    const editMealBatchId = options.mealBatchId ? decodeURIComponent(options.mealBatchId) : '';
    const editRecordId = options.recordId || '';
    const isEditMode = !!(editMealBatchId || editRecordId);
    this.setData({
      elderMode: isElderMode(),
      maxDate: formatDateKey(new Date()),
      mode: isEditMode ? 'edit' : 'create',
      selectedDate,
      formattedSelectedDate: formatDisplayDate(selectedDate),
      sourcePage: options.from || '',
      editMealBatchId,
      editRecordId,
      initialLoading: isEditMode,
      mealDraft: {
        mealTime,
        mealLabel: getDefaultMealLabel(mealTime),
        mealNote: '',
        items: []
      },
      mealSummary: createEmptyMealSummary()
    });

    const targetContextPromise = this.ensureTargetContextLoaded();
    const catalogPromise = this.loadFoodCatalog().then(() => {
      this.hasLoadedCatalog = true;
    });

    try {
      if (isEditMode) {
        // 编辑态优先拉本顿（快照足够展示），不先卡在食物库空态
        await this.loadExistingMeal(editMealBatchId, editRecordId);
        await Promise.all([catalogPromise, targetContextPromise]);
        this.hydrateMealItemsFromCatalog();
        this.refreshTargetPreviews();
      } else {
        await Promise.all([catalogPromise, targetContextPromise]);
        this.refreshTargetPreviews();
      }
    } catch (error) {
      console.error('初始化记本顿页失败:', error);
      this.setData({ initialLoading: false });
    }
  },

  async onShow() {
    if (!this.hasLoadedCatalog) {
      return;
    }
    // 快捷去添加食物后，必须先刷新目录再消费选择结果，否则会按旧目录误报「未找到所选食物」
    if (this._foodCatalogDirty || FoodModel.hasCatalogChanged(this._seenCatalogGeneration)) {
      await this.loadFoodCatalog();
    }
    this.handleRecipePickerSelection();
    await this.handleFoodPickerSelection();
    await this.reloadTargetContextAndPreviews();
  },

  async loadTargetContext() {
    const babyUid = getBabyUid();
    if (!babyUid) return false;
    const selectedDate = this.data.selectedDate;
    const version = (this._dateContextVersion || 0) + 1;
    this._dateContextVersion = version;
    const isCurrent = () => version === this._dateContextVersion && selectedDate === this.data.selectedDate;
    this.setData({ contextLoading: true, targetContextLoaded: false });
    try {
      let daily = null;
      if (canLoadDailyTargetContext()) {
        try {
          daily = await DailyRecordV2Service.getDailyRecordV2(babyUid, selectedDate);
        } catch (error) {
          // 长辈补记必须确认选定日期，失败交由切换流程回滚，不能拿旧日数据保存。
          if (this.data.elderMode) throw error;
          console.warn('加载食物目标提醒每日汇总失败，将使用本地目标兜底:', error);
        }
      }
      const basicInfo = mergeMissingBasicInfo(
        daily?.basicInfo || daily?.summary?.basicInfo || {},
        readCachedBabyBasicInfo(babyUid)
      );
      let localTarget = {};
      try {
        localTarget = await getNutritionTargetPreferences(babyUid);
      } catch (error) {
        console.warn('加载本地目标系数失败:', error);
      }
      if (!isCurrent()) return false;
      const dayProteinQualityBase = resolveDayPremiumProteinBase(daily?.summary || {});
      this._contextReadyDate = selectedDate;
      this.setData({
        targetContext: {
          currentSummary: withDayPremiumFromDailySummary(
            daily?.summary?.macroSummary || daily?.overview?.macroSummary || {},
            daily?.summary || {}
          ),
          weight: basicInfo.weight || '',
          targetPreferences: {
            naturalProteinCoefficient: pickCoefficient(localTarget.naturalProteinCoefficient, basicInfo.naturalProteinCoefficient),
            specialProteinCoefficient: pickCoefficient(localTarget.specialProteinCoefficient, basicInfo.specialProteinCoefficient),
            calorieCoefficient: pickCoefficient(localTarget.calorieCoefficient, basicInfo.calorieCoefficient)
          }
        },
        dayProteinQualityBase,
        targetContextLoaded: true
      });
      return true;
    } catch (error) {
      if (!isCurrent()) return false;
      this._contextReadyDate = '';
      throw error;
    } finally {
      if (isCurrent()) this.setData({ contextLoading: false });
    }
  },

  ensureTargetContextLoaded() {
    if (this.data.targetContextLoaded && (!this.data.elderMode || this._contextReadyDate === this.data.selectedDate)) {
      return Promise.resolve();
    }
    if (!this.targetContextLoadPromise) {
      this.targetContextLoadPromise = this.loadTargetContext()
        .catch((error) => {
          console.error('加载食物日期信息失败：', error);
          wx.showToast({ title: '日期信息加载失败，请重试', icon: 'none' });
          return false;
        })
        .finally(() => {
          this.targetContextLoadPromise = null;
        });
    }
    return this.targetContextLoadPromise;
  },

  async reloadTargetContextAndPreviews(options = {}) {
    try {
      const loaded = await this.loadTargetContext();
      if (loaded !== false) this.refreshTargetPreviews();
      return loaded;
    } catch (error) {
      if (options.throwOnError) throw error;
      console.error('刷新食物日期信息失败：', error);
      wx.showToast({ title: '日期信息加载失败，请重试', icon: 'none' });
      return false;
    }
  },

  async handleNutritionTargetsSaved() {
    await this.reloadTargetContextAndPreviews();
  },

  refreshTargetPreviews() {
    this.refreshMealTargetPreview();
    this.refreshDraftTargetPreview();
    if ((this.data.batchFoodDrafts || []).length > 0) {
      this.refreshBatchTargetPreview();
    }
  },

  refreshMealTargetPreview() {
    const targetContext = this.data.targetContext || {};
    const mealSummary = summarizeFoodItems(this.data.mealDraft.items || []);
    const mealTargetPreview = buildEntryTargetPreview({
      currentSummary: targetContext.currentSummary || {},
      draftSummary: mealSummary,
      previousSummary: this.data.mode === 'edit' ? this.data.originalMealSummary : {},
      weight: targetContext.weight,
      targetPreferences: targetContext.targetPreferences || {},
      includeCalories: true
    });
    this.setData({ mealTargetPreview });
  },

  buildCurrentMealBaseSummaryForDraft() {
    const targetContext = this.data.targetContext || {};
    const currentWithoutOriginalMeal = this.data.mode === 'edit'
      ? subtractSummaries(targetContext.currentSummary || {}, this.data.originalMealSummary || {})
      : normalizeSummary(targetContext.currentSummary || {});
    return addSummaries(currentWithoutOriginalMeal, summarizeFoodItems(this.data.mealDraft.items || []));
  },

  refreshDraftTargetPreview() {
    const recipeTarget = this.data.drawerStep === 'recipe-edit'
      ? (this.data.mealDraft.items || []).find(item => item.localId === this.data.currentRecipeDraft.localId)
      : null;
    const pendingItem = recipeTarget
      ? this.updateRecipeMealItemQuantity(recipeTarget, this.data.currentRecipeDraft.quantity, false)
      : this.buildMealItemFromDraft(false);
    if (!pendingItem) {
      this.setData({ draftTargetPreview: null });
      return;
    }

    const previousItem = this.data.editingItemId
      ? (this.data.mealDraft.items || []).find(item => item.localId === this.data.editingItemId)
      : null;
    const targetContext = this.data.targetContext || {};
    const draftTargetPreview = buildEntryTargetPreview({
      currentSummary: this.buildCurrentMealBaseSummaryForDraft(),
      draftSummary: summarizeFoodItems([pendingItem]),
      previousSummary: previousItem ? summarizeFoodItems([previousItem]) : {},
      weight: targetContext.weight,
      targetPreferences: targetContext.targetPreferences || {},
      includeCalories: true
    });
    this.setData({ draftTargetPreview });
  },

  async loadFoodCatalog() {
    const babyUid = getBabyUid();
    try {
      const foods = await FoodModel.getAvailableFoods(babyUid, {
        preferLocalSystemIndex: true
      });
      const foodsWithImageUrls = await FoodModel.resolveFoodImageUrls(foods || []);
      const catalog = [...(foodsWithImageUrls || [])]
        .map(food => ({
          ...food,
          displayImage: food.imageUrl || food.image || FOOD_PLACEHOLDER_IMAGE,
          sourceLabel: this.getFoodSourceLabel(food)
        }))
        .sort((a, b) => {
        const categoryA = (a.category || '').toString();
        const categoryB = (b.category || '').toString();
        if (categoryA !== categoryB) return categoryA.localeCompare(categoryB);
        return (a.name || '').localeCompare(b.name || '');
        });
      this.setFoodCatalog(catalog);
      this._foodCatalogDirty = false;
      this._seenCatalogGeneration = FoodModel.getCatalogGeneration();
    } catch (error) {
      console.error('加载食物库失败:', error);
      this.setFoodCatalog([]);
    }
  },

  getFoodCatalog() {
    return Array.isArray(this._foodCatalog) ? this._foodCatalog : (this.data.foodCatalog || []);
  },

  setFoodCatalog(catalog = []) {
    const list = Array.isArray(catalog) ? catalog : [];
    this._foodCatalog = list;
    this._foodCatalogById = new Map(list.map(food => [food._id, food]));
  },

  getFoodById(foodId) {
    if (!foodId) return null;
    if (this._foodCatalogById && this._foodCatalogById.has(foodId)) {
      return this._foodCatalogById.get(foodId);
    }
    return this.getFoodCatalog().find(food => food._id === foodId) || null;
  },

  resolveMealItemFood(item = {}) {
    if (!item || item.sourceType === 'recipe') return item?.food || null;
    return resolveFoodForNutritionCalc(item, this.getFoodById(item.foodId));
  },

  hydrateMealItemsFromCatalog() {
    const items = (this.data.mealDraft.items || []).map((item) => {
      if (!item || item.sourceType === 'recipe') return item;
      const food = this.resolveMealItemFood(item);
      return food ? { ...item, food } : item;
    });
    this.setData({ 'mealDraft.items': items });
  },

  getFoodSourceLabel(food = {}) {
    if (food.isSystem) return '系统';
    if (food.isSystemSnapshot || food.sourceType === 'user_override') return '系统修订';
    return '我的';
  },

  getFoodLibraryScope(food = {}) {
    if (food.libraryScope) return food.libraryScope;
    if (food.foodSnapshot?.libraryScope) return food.foodSnapshot.libraryScope;
    return food.isSystem || food.sourceType === 'system' ? 'system' : 'mine';
  },

  onMealTimeChange(e) {
    const mealTime = e.detail.value;
    this.setData({
      'mealDraft.mealTime': mealTime,
      'mealDraft.mealLabel': this.data.mealDraft.mealLabel || getDefaultMealLabel(mealTime)
    });
  },

  async onElderDateChange(e) {
    if (!this.data.elderMode || this.data.mode === 'edit' || this.data.isSaving || this.data.initialLoading || this.data.dateChanging) return;
    const selectedDate = e.detail.value;
    if (!selectedDate || selectedDate === this.data.selectedDate) return;
    const previousContext = {
      selectedDate: this.data.selectedDate,
      formattedSelectedDate: this.data.formattedSelectedDate,
      targetContext: this.data.targetContext,
      dayProteinQualityBase: this.data.dayProteinQualityBase,
      targetContextLoaded: this.data.targetContextLoaded
    };
    const previousReadyDate = this._contextReadyDate;
    this.setData({ dateChanging: true });
    try {
      // 新日期请求自动使首次加载和返回页刷新中的旧请求失效。
      this.setData({ selectedDate, formattedSelectedDate: formatDisplayDate(selectedDate), targetContextLoaded: false });
      await this.reloadTargetContextAndPreviews({ throwOnError: true });
    } catch (error) {
      this._contextReadyDate = previousReadyDate;
      this.setData(previousContext);
      console.error('切换食物记录日期失败：', error);
      wx.showToast({ title: '日期加载失败，请重试', icon: 'none' });
    } finally {
      this.setData({ dateChanging: false });
    }
  },

  onMealLabelTap(e) {
    const { label } = e.currentTarget.dataset;
    if (!label) return;
    this.setData({ 'mealDraft.mealLabel': label });
  },

  onMealNoteInput(e) {
    this.setData({ 'mealDraft.mealNote': e.detail.value || '' });
  },

  openAddTypeSheet() {
    this.setData({ showAddTypeSheet: true });
  },

  closeAddTypeSheet() {
    this.setData({ showAddTypeSheet: false });
  },

  chooseFoodEntry() {
    this.setData({ showAddTypeSheet: false });
    this.openFoodDrawer();
  },

  async chooseRecipeEntry() {
    this.setData({ showAddTypeSheet: false });
    if (await this.ensureTargetContextLoaded() === false) return;
    const targetContext = this.data.targetContext || {};
    const dayBase = this.data.dayProteinQualityBase || {
      naturalProtein: 0,
      premiumProtein: 0
    };
    const previousItems = this.data.mode === 'edit'
      ? (this._originalMealItems || [])
      : [];
    const previous = summarizeMealItemsPremiumProtein(previousItems);
    const draft = summarizeMealItemsPremiumProtein(this.data.mealDraft.items || []);
    writeRecipeBatchTargetContext({
      currentSummary: targetContext.currentSummary || {},
      previousSummary: this.data.mode === 'edit' ? this.data.originalMealSummary : {},
      baseMealSummary: summarizeFoodItems(this.data.mealDraft.items || []),
      weight: targetContext.weight,
      targetPreferences: targetContext.targetPreferences || {},
      dayNaturalProtein: Math.max(
        0,
        roundNumber(
          (Number(dayBase.naturalProtein) || 0) - previous.naturalProtein + draft.naturalProtein,
          2
        )
      ),
      dayPremiumProtein: Math.max(
        0,
        roundNumber(
          (Number(dayBase.premiumProtein) || 0) - previous.premiumProtein + draft.premiumProtein,
          2
        )
      )
    });
    wx.navigateTo({
      url: '/pkg-records/recipe-picker/index'
    });
  },

  resetCurrentFoodDraft() {
    this.setData({
      currentFoodDraft: {
        foodId: '',
        food: null,
        quantity: '',
        unit: 'g',
        nutritionPreview: null
      },
      currentRecipeDraft: {
        localId: '',
        recipeName: '',
        quantity: '',
        nutritionPreview: null
      },
      editingItemId: '',
      drawerStep: 'batch',
      batchFoodDrafts: [],
      draftTargetPreview: null,
      batchTargetPreview: null
    });
  },

  async openFoodDrawer() {
    if (await this.ensureTargetContextLoaded() === false) return;
    const currentItems = (this.data.mealDraft.items || [])
      .map(item => ({
        foodId: item.foodId,
        quantity: item.quantity
      }))
      .filter(item => item.foodId && item.quantity);
    if (currentItems.length) {
      writeFoodSelectionItems(currentItems);
    } else {
      mealPickerStorage.remove(FOOD_PICKER_SELECTION_KEY);
    }
    const targetContext = this.data.targetContext || {};
    writeFoodPickerTargetContext({
      currentSummary: targetContext.currentSummary || {},
      previousSummary: this.data.mode === 'edit' ? this.data.originalMealSummary : {},
      baseMealSummary: summarizeFoodItems(this.data.mealDraft.items || []),
      weight: targetContext.weight,
      targetPreferences: targetContext.targetPreferences || {}
    });
    wx.navigateTo({
      url: '/pkg-records/food-picker/index'
    });
  },

  navigateToFoodManagement() {
    this._foodCatalogDirty = true;
    wx.navigateTo({
      url: '/pkg-milk/food-management/index?openAdd=1&from=meal-editor'
    });
  },

  closeFoodDrawer() {
    this.setData({
      drawerVisible: false
    });
    this.resetCurrentFoodDraft();
  },

  openBatchFoodDrawer(selectedFoods = []) {
    if (!selectedFoods.length) {
      return;
    }

    this.setData({
      drawerVisible: true,
      drawerStep: 'batch',
      batchFoodDrafts: selectedFoods.map(food => ({
        foodId: food._id,
        food,
        quantity: '',
        unit: food.baseUnit || 'g',
        nutritionPreview: null
      })),
      draftTargetPreview: null,
      batchTargetPreview: null
    }, () => {
      this.refreshBatchTargetPreview();
    });
  },

  handleRecipePickerSelection() {
    const selection = mealPickerStorage.read(RECIPE_PICKER_SELECTION_KEY);
    const selectedItems = Array.isArray(selection?.items) ? selection.items : [];
    if (!selectedItems.length) return false;
    mealPickerStorage.remove(RECIPE_PICKER_SELECTION_KEY);

    const items = [...(this.data.mealDraft.items || [])];
    let addedCount = 0;
    selectedItems.forEach((selected, index) => {
      const quantity = Number(selected.quantity);
      const intakePercent = Number(selected.intakePercent) || 0;
      const allowPercentWithoutGrams = selected.intakeMode === 'percent' && intakePercent > 0;
      if (
        !selected.recipeId
        || !selected.recipeName
        || (!(Number.isFinite(quantity) && quantity > 0) && !allowPercentWithoutGrams)
      ) {
        return;
      }
      const isFinishedWeight = selected.intakeMode === 'finishedGrams';
      const measuredBatchWeightG = Number(selected.measurement?.batchWeightG);
      if (isFinishedWeight && (!Number.isFinite(measuredBatchWeightG)
        || measuredBatchWeightG <= 0 || quantity > measuredBatchWeightG)) {
        return;
      }
      addedCount += 1;
      const eatenQuantity = Number.isFinite(quantity) && quantity > 0
        ? quantity
        : intakePercent;
      const localId = selected.localId || `meal_recipe_${Date.now()}_${index}`;
      const batchWeightG = isFinishedWeight
        ? measuredBatchWeightG
        : Number(selected.batchWeightG || selected.yieldWeightG) || 0;
      const batchNutrition = selected.batchNutrition || {};
      const nutritionPer100g = selected.nutritionPer100g
        || summarizeBatchFromIngredients([{ nutrition: batchNutrition, quantity: batchWeightG, unit: 'g' }]).nutritionPer100g;
      const nutrition = withProteinNutritionDisplay(
        selected.nutrition
        || (batchWeightG > 0
          ? scaleNutrition(nutritionPer100g, eatenQuantity)
          : scaleNutritionByFactor(batchNutrition, intakePercent / 100))
      );
      const ingredientsSnapshot = Array.isArray(selected.ingredientsSnapshot)
        ? selected.ingredientsSnapshot
        : [];
      const existingIndex = items.findIndex(item => item.localId === localId);
      const existingItem = existingIndex >= 0 ? items[existingIndex] : null;
      const nextItem = withPremiumProteinDisplay({
        localId,
        originalIntakeId: selected.originalIntakeId || existingItem?.originalIntakeId || '',
        createdAt: existingItem?.createdAt || null,
        createdBy: existingItem?.createdBy || '',
        foodId: '',
        food: null,
        foodSnapshot: {
          name: selected.recipeName,
          category: '食谱成品',
          nutritionBasis: { quantity: 100, unit: 'g' },
          nutritionPerBasis: nutritionPer100g,
          proteinSource: selected.proteinSource || 'natural'
        },
        recipeId: selected.recipeId,
        recipeName: selected.recipeName,
        nameSnapshot: selected.recipeName,
        category: '食谱成品',
        unit: 'g',
        quantity: eatenQuantity,
        nutritionPer100g,
        batchWeightG,
        batchNutrition,
        intakeMode: selected.intakeMode || 'grams',
        intakePercent,
        nutrition,
        proteinSource: selected.proteinSource || 'natural',
        sourceLabel: '食谱',
        sourceType: 'recipe',
        naturalProtein: Number(nutrition.naturalProtein) || 0,
        specialProtein: Number(nutrition.specialProtein) || 0,
        yieldWeightG: batchWeightG,
        ingredientsSnapshot,
        recipeSource: {
          recipeId: selected.recipeId,
          recipeName: selected.recipeName,
          yieldWeightG: batchWeightG,
          batchWeightG,
          intakeMode: selected.intakeMode || 'grams',
          intakePercent,
          ...(isFinishedWeight ? { measurement: { batchWeightG } } : {}),
          ingredientsSnapshot
        }
      });
      if (existingIndex >= 0) {
        items[existingIndex] = nextItem;
      } else {
        items.push(nextItem);
      }
    });

    if (!addedCount) {
      wx.showToast({ title: '食谱未加入本顿，请重新选择', icon: 'none' });
      return false;
    }

    this.setData({
      'mealDraft.items': items,
      mealSummary: calculateMealSummary(items)
    }, () => {
      this.refreshMealTargetPreview();
    });
    return true;
  },

  async handleFoodPickerSelection() {
    const selection = mealPickerStorage.read(FOOD_PICKER_SELECTION_KEY);
    const selectedItems = readFoodSelectionItems(selection);
    const selectedFoodIds = readFoodSelectionIds(selection);
    if (!selectedFoodIds.length) return false;
    mealPickerStorage.remove(FOOD_PICKER_SELECTION_KEY);
    const resolveSelectedFoods = () => selectedFoodIds.map(id => this.getFoodById(id)).filter(Boolean);
    let selectedFoods = resolveSelectedFoods();
    if (selectedFoods.length < selectedFoodIds.length) {
      await this.loadFoodCatalog();
      selectedFoods = resolveSelectedFoods();
    }
    if (!selectedFoods.length) {
      wx.showToast({ title: '未找到所选食物，请重新选择', icon: 'none' });
      return false;
    }
    if (selectedItems.length) {
      const selectedFoodMap = new Map(selectedFoods.map(food => [food._id, food]));
      this.addSelectedFoodItemsToMeal(
        selectedItems
          .map(item => ({
            food: selectedFoodMap.get(item.foodId),
            quantity: item.quantity
          }))
          .filter(item => item.food)
      );
      return true;
    }
    this.openBatchFoodDrawer(selectedFoods);
    return true;
  },

  async backToFoodPicker() {
    const currentFoods = (this.data.batchFoodDrafts || [])
      .map(draft => draft.food)
      .filter(Boolean);
    if (currentFoods.length) {
      writeFoodSelectionIds(currentFoods.map(food => food._id));
    }
    this.setData({
      drawerVisible: false,
      batchFoodDrafts: []
    }, async () => {
      if (await this.ensureTargetContextLoaded() === false) return;
      const targetContext = this.data.targetContext || {};
      writeFoodPickerTargetContext({
        currentSummary: targetContext.currentSummary || {},
        previousSummary: this.data.mode === 'edit' ? this.data.originalMealSummary : {},
        baseMealSummary: summarizeFoodItems(this.data.mealDraft.items || []),
        weight: targetContext.weight,
        targetPreferences: targetContext.targetPreferences || {}
      });
      wx.navigateTo({
        url: '/pkg-records/food-picker/index'
      });
    });
  },

  onDraftQuantityInput(e) {
    const quantity = e.detail.value || '';
    this.setData({
      'currentFoodDraft.quantity': quantity
    }, () => {
      this.updateCurrentFoodDraftPreview();
    });
  },

  onRecipeQuantityInput(e) {
    const quantity = e.detail.value || '';
    const target = (this.data.mealDraft.items || [])
      .find(item => item.localId === this.data.currentRecipeDraft.localId);
    this.setData({
      'currentRecipeDraft.quantity': quantity,
      'currentRecipeDraft.nutritionPreview': buildRecipeNutritionPreview(target, quantity)
    }, () => {
      this.refreshDraftTargetPreview();
    });
  },

  onBatchQuantityInput(e) {
    const { index } = e.currentTarget.dataset || {};
    const draftIndex = Number(index);
    if (!Number.isInteger(draftIndex) || draftIndex < 0) return;
    const quantity = e.detail.value || '';
    this.setData({
      [`batchFoodDrafts.${draftIndex}.quantity`]: quantity
    }, () => {
      this.updateBatchFoodDraftPreview(draftIndex);
    });
  },

  updateCurrentFoodDraftPreview() {
    const draft = this.data.currentFoodDraft || {};
    const { quantity } = draft;
    const editingItem = (this.data.mealDraft.items || [])
      .find(item => item.localId === this.data.editingItemId);
    const food = this.resolveMealItemFood(editingItem || {
      foodId: draft.foodId,
      food: draft.food,
      foodSnapshot: editingItem?.foodSnapshot || {},
      unit: draft.unit,
      nameSnapshot: draft.food?.name,
      proteinSource: draft.food?.proteinSource,
      proteinQuality: draft.food?.proteinQuality
    }) || draft.food;
    if (!food || !quantity) {
      this.setData({ 'currentFoodDraft.nutritionPreview': null, draftTargetPreview: null });
      return;
    }
    const numQuantity = parseFloat(quantity);
    if (isNaN(numQuantity) || numQuantity <= 0) {
      this.setData({ 'currentFoodDraft.nutritionPreview': null, draftTargetPreview: null });
      return;
    }
    this.setData({
      'currentFoodDraft.food': food,
      'currentFoodDraft.nutritionPreview': buildFoodNutritionPreview(food, numQuantity, {
        foodId: draft.foodId || food._id || '',
        foodSnapshot: editingItem?.foodSnapshot,
        unit: draft.unit,
        proteinSource: food.proteinSource,
        proteinQuality: food.proteinQuality,
        sourceType: food.sourceType || editingItem?.sourceType
      })
    }, () => {
      this.refreshDraftTargetPreview();
    });
  },

  updateBatchFoodDraftPreview(index) {
    const draft = this.data.batchFoodDrafts?.[index];
    if (!draft || !draft.food || !draft.quantity) {
      this.setData({ [`batchFoodDrafts.${index}.nutritionPreview`]: null }, () => {
        this.refreshBatchTargetPreview();
      });
      return;
    }
    const numQuantity = parseFloat(draft.quantity);
    if (isNaN(numQuantity) || numQuantity <= 0) {
      this.setData({ [`batchFoodDrafts.${index}.nutritionPreview`]: null }, () => {
        this.refreshBatchTargetPreview();
      });
      return;
    }
    this.setData({
      [`batchFoodDrafts.${index}.nutritionPreview`]: buildFoodNutritionPreview(
        draft.food,
        numQuantity,
        { foodId: draft.foodId || draft.food._id || '', unit: draft.unit }
      )
    }, () => {
      this.refreshBatchTargetPreview();
    });
  },

  refreshBatchTargetPreview() {
    const targetContext = this.data.targetContext || {};
    const pendingItems = (this.data.batchFoodDrafts || [])
      .map(draft => this.buildMealItemFromFoodDraft(draft, false))
      .filter(Boolean);
    const batchTargetPreview = buildEntryTargetPreview({
      currentSummary: targetContext.currentSummary || {},
      draftSummary: addSummaries(
        summarizeFoodItems(this.data.mealDraft.items || []),
        summarizeFoodItems(pendingItems)
      ),
      previousSummary: this.data.mode === 'edit' ? this.data.originalMealSummary : {},
      weight: targetContext.weight,
      targetPreferences: targetContext.targetPreferences || {},
      includeCalories: true
    });
    this.setData({ batchTargetPreview });
  },

  buildMealItemFromFoodDraft(draft = {}, showToast = true, options = {}) {
    const { foodId, food, quantity, nutritionPreview } = draft;
    if (!foodId || !food) {
      if (showToast) wx.showToast({ title: '请选择食物', icon: 'none' });
      return null;
    }

    const numQuantity = parseFloat(quantity);
    if (isNaN(numQuantity) || numQuantity <= 0) {
      if (showToast) wx.showToast({ title: '请输入有效的份量', icon: 'none' });
      return null;
    }

    const nutrition = nutritionPreview || FoodModel.calculateNutrition(food, numQuantity);
    const protein = Number(nutrition.protein) || 0;
    const proteinSource = food.proteinSource || 'natural';
    let naturalProtein = protein;
    let specialProtein = 0;

    if (proteinSource === 'special') {
      naturalProtein = 0;
      specialProtein = protein;
    } else if (proteinSource === 'mixed' && food.proteinSplit) {
      const naturalRatio = Number(food.proteinSplit.natural) || 0;
      const specialRatio = Number(food.proteinSplit.special) || 0;
      const total = naturalRatio + specialRatio || 1;
      naturalProtein = protein * (naturalRatio / total);
      specialProtein = protein * (specialRatio / total);
    }

    const editingItemId = options.editingItemId || '';
    const originalItem = editingItemId
      ? (this.data.mealDraft.items || []).find(item => item.localId === editingItemId)
      : null;
    const libraryScope = this.getFoodLibraryScope(food);
    const sourceLabel = this.getFoodSourceLabel(food);

    return withPremiumProteinDisplay({
      localId: editingItemId || `meal_item_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      originalIntakeId: originalItem?.originalIntakeId || '',
      createdAt: originalItem?.createdAt || null,
      createdBy: originalItem?.createdBy || '',
      foodId,
      food,
      foodSnapshot: originalItem && originalItem.foodId === foodId && foodHasNutritionBasis(originalItem.foodSnapshot || {})
        ? originalItem.foodSnapshot : FoodModel.buildFoodSnapshot(food),
      nameSnapshot: food.name,
      category: (food.category || '').toString().trim() || '辅食',
      unit: food.baseUnit || 'g',
      quantity: numQuantity,
      nutrition: normalizeFoodNutritionValues({
        calories: roundCalories(Number(nutrition.calories) || 0),
        protein: roundNumber(Number(nutrition.protein) || 0, 2),
        proteinText: formatProteinText(nutrition.protein),
        carbs: roundNumber(Number(nutrition.carbs) || 0, 2),
        fat: roundNumber(Number(nutrition.fat) || 0, 2),
        fiber: roundNumber(Number(nutrition.fiber) || 0, 2),
        sodium: roundNumber(Number(nutrition.sodium) || 0, 2),
        naturalProtein: roundNumber(naturalProtein, 2),
        specialProtein: roundNumber(specialProtein, 2)
      }),
      proteinSource,
      proteinQuality: food.proteinQuality || '',
      libraryScope,
      sourceLabel,
      sourceType: food.sourceType || (food.isSystem ? 'system' : 'user_custom'),
      naturalProtein: roundNumber(naturalProtein, 2),
      specialProtein: roundNumber(specialProtein, 2),
      milkType: food.milkType || ''
    });
  },

  buildMealItemFromDraft(showToast = true) {
    if (this.data.drawerStep === 'recipe-edit') {
      const target = (this.data.mealDraft.items || [])
        .find(item => item.localId === this.data.currentRecipeDraft.localId);
      return this.updateRecipeMealItemQuantity(target, this.data.currentRecipeDraft.quantity, showToast);
    }
    return this.buildMealItemFromFoodDraft(this.data.currentFoodDraft, showToast, {
      editingItemId: this.data.editingItemId
    });
  },

  updateRecipeMealItemQuantity(target, quantity, showToast = true) {
    if (!target || target.sourceType !== 'recipe') return null;
    if (target.intakeMode === 'finishedGrams') {
      if (showToast) wx.showToast({ title: '请在食谱页修改成品克重', icon: 'none' });
      return null;
    }
    const numQuantity = Number(quantity);
    if (!Number.isFinite(numQuantity) || numQuantity <= 0) {
      if (showToast) wx.showToast({ title: '请输入有效的食用克数', icon: 'none' });
      return null;
    }
    const batchWeightG = Number(target.batchWeightG || target.yieldWeightG) || 0;
    let nutrition;
    let intakePercent = Number(target.intakePercent) || 0;
    if (batchWeightG > 0 && target.batchNutrition) {
      if (numQuantity > batchWeightG) {
        if (showToast) wx.showToast({ title: '食用克数不能超过本次总重', icon: 'none' });
        return null;
      }
      const factor = numQuantity / batchWeightG;
      nutrition = withProteinNutritionDisplay(scaleNutritionByFactor(target.batchNutrition, factor));
      intakePercent = Math.round(factor * 10000) / 100;
    } else {
      nutrition = withProteinNutritionDisplay(scaleNutrition(target.nutritionPer100g || {}, numQuantity));
    }
    return withPremiumProteinDisplay({
      ...target,
      quantity: numQuantity,
      unit: 'g',
      intakeMode: 'grams',
      intakePercent,
      nutrition,
      naturalProtein: Number(nutrition.naturalProtein) || 0,
      specialProtein: Number(nutrition.specialProtein) || 0,
      recipeSource: {
        ...(target.recipeSource || {}),
        recipeId: target.recipeId,
        recipeName: target.recipeName,
        yieldWeightG: batchWeightG,
        batchWeightG,
        intakeMode: 'grams',
        intakePercent,
        ingredientsSnapshot: target.ingredientsSnapshot || []
      }
    });
  },

  addOrUpdateRecipeMealItem() {
    const target = (this.data.mealDraft.items || [])
      .find(item => item.localId === this.data.currentRecipeDraft.localId);
    const nextItem = this.updateRecipeMealItemQuantity(target, this.data.currentRecipeDraft.quantity);
    if (!nextItem) return;
    const items = (this.data.mealDraft.items || [])
      .map(item => item.localId === nextItem.localId ? nextItem : item);
    this.setData({
      'mealDraft.items': items,
      mealSummary: calculateMealSummary(items),
      drawerVisible: false
    }, () => {
      this.refreshMealTargetPreview();
      this.resetCurrentFoodDraft();
    });
    wx.showToast({ title: '已更新食谱份量', icon: 'success' });
  },

  addOrUpdateMealItem() {
    const nextItem = this.buildMealItemFromDraft();
    if (!nextItem) return;

    const items = [...(this.data.mealDraft.items || [])];
    const existingIndex = items.findIndex(item => item.localId === nextItem.localId);
    if (existingIndex >= 0) {
      items[existingIndex] = nextItem;
    } else {
      items.push(nextItem);
    }

    this.setData({
      'mealDraft.items': items,
      mealSummary: calculateMealSummary(items),
      drawerVisible: false
    }, () => {
      this.refreshMealTargetPreview();
      this.resetCurrentFoodDraft();
    });

    wx.showToast({
      title: existingIndex >= 0 ? '已更新食物' : '已加入本顿',
      icon: 'success'
    });
  },

  addSelectedFoodsToMeal() {
    const drafts = this.data.batchFoodDrafts || [];
    if (!drafts.length) {
      wx.showToast({ title: '请先选择食物', icon: 'none' });
      return;
    }

    const nextItems = [];
    for (let index = 0; index < drafts.length; index += 1) {
      const nextItem = this.buildMealItemFromFoodDraft(drafts[index], true);
      if (!nextItem) return;
      nextItems.push(nextItem);
    }

    const items = [...(this.data.mealDraft.items || []), ...nextItems];
    this.setData({
      'mealDraft.items': items,
      mealSummary: calculateMealSummary(items),
      drawerVisible: false
    }, () => {
      this.refreshMealTargetPreview();
      this.resetCurrentFoodDraft();
    });

    wx.showToast({
      title: `已加入 ${nextItems.length} 种食物`,
      icon: 'success'
    });
  },

  addSelectedFoodItemsToMeal(selectedItems = []) {
    if (!selectedItems.length) return;
    const items = [...(this.data.mealDraft.items || [])];
    let addedCount = 0;
    let updatedCount = 0;
    for (let index = 0; index < selectedItems.length; index += 1) {
      const { food, quantity } = selectedItems[index];
      const existingIndex = items.findIndex(item => item.foodId === food?._id);
      const nextItem = this.buildMealItemFromFoodDraft({
        foodId: food?._id,
        food,
        quantity,
        nutritionPreview: FoodModel.calculateNutrition(food, Number(quantity))
      }, true, {
        editingItemId: existingIndex >= 0 ? items[existingIndex].localId : ''
      });
      if (!nextItem) return;
      if (existingIndex >= 0) {
        items[existingIndex] = nextItem;
        updatedCount += 1;
      } else {
        items.push(nextItem);
        addedCount += 1;
      }
    }
    this.setData({
      'mealDraft.items': items,
      mealSummary: calculateMealSummary(items),
      drawerVisible: false,
      batchFoodDrafts: []
    }, () => {
      this.refreshMealTargetPreview();
      this.resetCurrentFoodDraft();
    });
    wx.showToast({
      title: addedCount > 0 ? `已加入 ${addedCount} 种食物` : `已更新 ${updatedCount} 种食物`,
      icon: 'success'
    });
  },

  async editMealItem(e) {
    const { id } = e.currentTarget.dataset;
    const target = (this.data.mealDraft.items || []).find(item => item.localId === id);
    if (!target) return;
    if (target.sourceType === 'recipe') {
      if (!target.recipeId) {
        wx.showToast({ title: '缺少食谱信息，无法编辑', icon: 'none' });
        return;
      }
      if (await this.ensureTargetContextLoaded() === false) return;
      const targetContext = this.data.targetContext || {};
      const dayBase = this.data.dayProteinQualityBase || {
        naturalProtein: 0,
        premiumProtein: 0
      };
      const otherItems = (this.data.mealDraft.items || [])
        .filter(item => item.localId !== target.localId);
      const previous = summarizeMealItemsPremiumProtein([target]);
      const draftBase = summarizeMealItemsPremiumProtein(otherItems);
      const intakeMode = target.intakeMode || 'grams';
      const intakeValue = intakeMode === 'percent'
        ? String(target.intakePercent || '')
        : String(target.quantity || '');
      writeRecipeBatchTargetContext({
        currentSummary: targetContext.currentSummary || {},
        previousSummary: summarizeFoodItems([target]),
        baseMealSummary: summarizeFoodItems(otherItems),
        weight: targetContext.weight,
        targetPreferences: targetContext.targetPreferences || {},
        dayNaturalProtein: Math.max(
          0,
          roundNumber(
            (Number(dayBase.naturalProtein) || 0) - previous.naturalProtein + draftBase.naturalProtein,
            2
          )
        ),
        dayPremiumProtein: Math.max(
          0,
          roundNumber(
            (Number(dayBase.premiumProtein) || 0) - previous.premiumProtein + draftBase.premiumProtein,
            2
          )
        )
      });
      writeRecipeBatchEditContext({
        localId: target.localId,
        originalIntakeId: target.originalIntakeId || '',
        recipeId: target.recipeId,
        ingredients: target.ingredientsSnapshot
          || target.recipeSource?.ingredientsSnapshot
          || [],
        intakeMode,
        intakeValue,
        measurement: intakeMode === 'finishedGrams' ? target.recipeSource?.measurement : undefined
      });
      wx.navigateTo({
        url: `/pkg-records/recipe-batch/index?recipeId=${encodeURIComponent(target.recipeId)}&mode=edit`
      });
      return;
    }
    const food = this.resolveMealItemFood(target) || target.food;
    const quantityText = String(target.quantity);
    const nutritionPreview = buildFoodNutritionPreview(food, target.quantity, {
      foodId: target.foodId,
      foodSnapshot: target.foodSnapshot,
      unit: target.unit,
      proteinSource: target.proteinSource,
      proteinQuality: target.proteinQuality,
      sourceType: target.sourceType
    }) || (target.nutrition ? withProteinNutritionDisplay(target.nutrition) : null);
    this.setData({
      drawerVisible: true,
      drawerStep: 'edit',
      editingItemId: target.localId,
      currentFoodDraft: {
        foodId: target.foodId,
        food,
        quantity: quantityText,
        unit: target.unit || food?.baseUnit || 'g',
        nutritionPreview
      }
    }, () => {
      this.refreshDraftTargetPreview();
    });
  },

  removeMealItem(e) {
    const { id } = e.currentTarget.dataset;
    const nextItems = (this.data.mealDraft.items || []).filter(item => item.localId !== id);
    const shouldResetDraft = this.data.editingItemId === id;
    this.setData({
      'mealDraft.items': nextItems,
      mealSummary: calculateMealSummary(nextItems),
      ...(shouldResetDraft ? {
        editingItemId: '',
        currentFoodDraft: {
          foodId: '',
          food: null,
          quantity: '',
          unit: 'g',
          nutritionPreview: null
        }
      } : {})
    }, () => {
      this.refreshTargetPreviews();
    });
  },

  async getMergedDayRecord(selectedDate, babyUid) {
    const db = wx.cloud.database();
    const _ = db.command;
    const [year, month, day] = selectedDate.split('-').map(Number);
    const startOfDay = new Date(year, month - 1, day, 0, 0, 0);
    const endOfDay = new Date(year, month - 1, day + 1, 0, 0, 0);

    const result = await db.collection('feeding_records').where({
      babyUid,
      date: _.gte(startOfDay).and(_.lt(endOfDay))
    }).get();

    if (result.data && result.data.length > 0) {
      return mergeFeedingRecords(result.data);
    }

    const legacyResult = await db.collection('feeding_records').where({
      babyUid,
      date: selectedDate
    }).get();

    return legacyResult.data && legacyResult.data.length > 0
      ? mergeFeedingRecords(legacyResult.data)
      : null;
  },

  async loadExistingMeal(mealBatchId, recordId = '') {
    const babyUid = getBabyUid();
    if (!babyUid || (!mealBatchId && !recordId)) {
      this.setData({ initialLoading: false });
      wx.showToast({ title: '餐次信息缺失', icon: 'none' });
      setTimeout(() => wx.navigateBack(), 300);
      return;
    }

    try {
      const loaded = mealBatchId
        ? await FoodIntakeRecordModel.findByMealBatch(babyUid, this.data.selectedDate, mealBatchId)
        : (await FoodIntakeRecordModel.findByDate(babyUid, this.data.selectedDate)).filter(item => item._id === recordId && !item.mealBatchId);
      const targetIntakes = loaded
        .sort((a, b) => {
          const sortDiff = (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0);
          if (sortDiff !== 0) return sortDiff;
          const timeA = String(a.recordedAt || '').replace(':', '');
          const timeB = String(b.recordedAt || '').replace(':', '');
          return timeA.localeCompare(timeB);
        });

      if (!targetIntakes.length) {
        this.setData({ initialLoading: false });
        wx.showToast({ title: '未找到这顿食物', icon: 'none' });
        setTimeout(() => wx.navigateBack(), 300);
        return;
      }

      const firstIntake = targetIntakes[0];
      this._editingBabyUid = babyUid;
      const originalMealTime = firstIntake.mealTime || firstIntake.recordedAt || '';
      this._originalMealReminderSourceKey = mealBatchId ? `food:${mealBatchId}` : '';
      this._originalMealReminderTimeKey = `${this.data.selectedDate} ${originalMealTime}`;
      const items = targetIntakes.map((intake, index) => {
        const catalogFood = this.getFoodById(intake.foodId);
        const snapshot = intake.foodSnapshot || {};
        const isRecipe = intake.sourceType === 'recipe' || !!intake.recipeSource;
        if (isRecipe) {
          const recipeSource = intake.recipeSource || {};
          const recipeName = recipeSource.recipeName || intake.foodName || intake.nameSnapshot || snapshot.name || '食谱';
          const nutritionPer100g = snapshot.nutritionPerBasis || {};
          const nutrition = withProteinNutritionDisplay(intake.nutrition || {});
          const batchWeightG = Number(recipeSource.batchWeightG || recipeSource.yieldWeightG) || 0;
          const ingredientsSnapshot = Array.isArray(recipeSource.ingredientsSnapshot)
            ? recipeSource.ingredientsSnapshot
            : [];
          const batchNutrition = batchWeightG > 0 && Number(intake.quantity) > 0
            ? scaleNutritionByFactor(intake.nutrition || {}, batchWeightG / Number(intake.quantity))
            : {};
          return withPremiumProteinDisplay({
            localId: intake._id || `meal_recipe_${index}`,
            originalIntakeId: intake._id || '',
            notes: intake.notes || '',
            createdAt: intake.createdAt || null,
            createdBy: intake.createdBy || '',
            foodId: '',
            food: null,
            foodSnapshot: {
              name: recipeName,
              category: '食谱成品',
              nutritionBasis: { quantity: 100, unit: 'g' },
              nutritionPerBasis: nutritionPer100g,
              proteinSource: snapshot.proteinSource || intake.proteinSource || 'natural'
            },
            recipeId: recipeSource.recipeId || '',
            recipeName,
            nameSnapshot: recipeName,
            category: '食谱成品',
            unit: intake.unit || 'g',
            quantity: Number(intake.quantity) || 0,
            nutritionPer100g,
            batchWeightG,
            batchNutrition,
            intakeMode: recipeSource.intakeMode || 'grams',
            intakePercent: Number(recipeSource.intakePercent) || 0,
            nutrition,
            proteinSource: snapshot.proteinSource || intake.proteinSource || 'natural',
            sourceLabel: '食谱',
            sourceType: 'recipe',
            naturalProtein: typeof nutrition.naturalProtein === 'number'
              ? nutrition.naturalProtein
              : (Number(intake.naturalProtein) || 0),
            specialProtein: typeof nutrition.specialProtein === 'number'
              ? nutrition.specialProtein
              : (Number(intake.specialProtein) || 0),
            yieldWeightG: batchWeightG,
            ingredientsSnapshot,
            recipeSource: {
              recipeId: recipeSource.recipeId || '',
              recipeName,
              yieldWeightG: batchWeightG,
              batchWeightG,
              intakeMode: recipeSource.intakeMode || 'grams',
              intakePercent: Number(recipeSource.intakePercent) || 0,
              ...(recipeSource.measurement ? { measurement: recipeSource.measurement } : {}),
              ingredientsSnapshot
            }
          });
        }
        const food = resolveFoodForNutritionCalc({
          foodId: intake.foodId || '',
          food: catalogFood,
          foodSnapshot: snapshot,
          nameSnapshot: intake.foodName || intake.nameSnapshot || snapshot.name || '食物',
          category: snapshot.category || intake.category || '辅食',
          unit: intake.unit || 'g',
          proteinSource: snapshot.proteinSource || intake.proteinSource || 'natural',
          proteinQuality: snapshot.proteinQuality || intake.proteinQuality || '',
          sourceType: intake.sourceType || snapshot.sourceType || '',
          libraryScope: intake.libraryScope || snapshot.libraryScope || '',
          milkType: intake.milkType || ''
        }, catalogFood);
        const libraryScope = intake.libraryScope || snapshot.libraryScope || this.getFoodLibraryScope(food);

        return withPremiumProteinDisplay({
          localId: intake._id || `meal_item_${index}`,
          originalIntakeId: intake._id || '',
          notes: intake.notes || '',
          createdAt: intake.createdAt || null,
          createdBy: intake.createdBy || '',
          foodId: intake.foodId || '',
          food,
          foodSnapshot: intake.foodSnapshot || FoodModel.buildFoodSnapshot(food),
          nameSnapshot: intake.foodName || intake.nameSnapshot || food.name,
          category: intake.category || food.category,
          unit: intake.unit || food.baseUnit || 'g',
          quantity: Number(intake.quantity) || 0,
          nutrition: withProteinNutritionDisplay(intake.nutrition || {}),
          proteinSource: snapshot.proteinSource || intake.proteinSource || food.proteinSource || 'natural',
          proteinQuality: snapshot.proteinQuality || intake.proteinQuality || (catalogFood?.proteinQuality) || '',
          libraryScope,
          sourceLabel: intake.sourceLabel || this.getFoodSourceLabel({
            ...food,
            libraryScope,
            isSystem: libraryScope === 'system'
          }),
          sourceType: intake.sourceType || snapshot.sourceType || food.sourceType || (libraryScope === 'system' ? 'system' : 'user_custom'),
          naturalProtein: typeof intake.nutrition?.naturalProtein === 'number'
            ? intake.nutrition.naturalProtein
            : (typeof intake.naturalProtein === 'number' ? intake.naturalProtein : 0),
          specialProtein: typeof intake.nutrition?.specialProtein === 'number'
            ? intake.nutrition.specialProtein
            : (typeof intake.specialProtein === 'number' ? intake.specialProtein : 0),
          milkType: intake.milkType || ''
        });
      });

      this.setData({
        initialLoading: false,
        editRecordId: recordId,
        mealDraft: {
          mealTime: originalMealTime || formatTime(new Date()),
          mealLabel: firstIntake.mealLabel || getDefaultMealLabel(firstIntake.mealTime || firstIntake.recordedAt || ''),
          mealNote: firstIntake.mealNote || '',
          items
        },
        mealSummary: calculateMealSummary(items),
        originalMealSummary: summarizeFoodItems(items)
      }, () => {
        this.refreshTargetPreviews();
      });
      this._originalMealItems = items.map((item) => ({ ...item }));
    } catch (error) {
      console.error('加载餐次失败:', error);
      this.setData({ initialLoading: false });
      wx.showToast({ title: '加载失败', icon: 'none' });
      setTimeout(() => wx.navigateBack(), 300);
    }
  },

  buildMealIntakes(mealBatchId) {
    const { mealTime, mealLabel, mealNote, items } = this.data.mealDraft;
    const now = new Date();
    return (items || []).map((item, index) => {
      const baseFields = {
        _id: item.originalIntakeId || `${Date.now()}_${index}_${Math.random().toString(36).slice(2, 8)}`,
        type: 'food',
        foodType: 'food',
        nameSnapshot: item.recipeName || item.nameSnapshot,
        notes: String(item.notes || '').trim(),
        recordedAt: mealTime,
        time: mealTime,
        mealBatchId,
        mealTime,
        mealLabel,
        mealNote: String(mealNote || '').trim(),
        sortOrder: index,
        createdAt: item.createdAt || now,
        updatedAt: now,
        createdBy: item.createdBy || app.globalData.openid || wx.getStorageSync('openid') || ''
      };

      if (item.sourceType === 'recipe') {
        return {
          ...baseFields,
          foodId: '',
          foodName: item.recipeName || item.nameSnapshot,
          category: '食谱成品',
          sourceType: 'recipe',
          foodSnapshot: {
            name: item.recipeName || item.nameSnapshot,
            category: '食谱成品',
            nutritionBasis: { quantity: 100, unit: 'g' },
            nutritionPerBasis: item.nutritionPer100g,
            proteinSource: item.proteinSource
          },
          recipeSource: {
            recipeId: item.recipeId,
            recipeName: item.recipeName,
            yieldWeightG: item.batchWeightG || item.yieldWeightG || 0,
            batchWeightG: item.batchWeightG || item.yieldWeightG || 0,
            intakeMode: item.intakeMode || 'grams',
            intakePercent: Number(item.intakePercent) || 0,
            ...(item.recipeSource?.measurement ? { measurement: item.recipeSource.measurement } : {}),
            ingredientsSnapshot: item.ingredientsSnapshot || []
          },
          quantity: item.quantity,
          unit: item.unit || 'g',
          proteinSource: item.proteinSource || 'natural',
          naturalProtein: item.nutrition?.naturalProtein || 0,
          specialProtein: item.nutrition?.specialProtein || 0,
          nutrition: {
            ...(item.nutrition || {}),
            naturalProtein: item.nutrition?.naturalProtein || 0,
            specialProtein: item.nutrition?.specialProtein || 0
          }
        };
      }

      return {
        ...baseFields,
        category: item.category || '辅食',
        foodId: item.foodId,
        foodSnapshot: item.foodSnapshot || FoodModel.buildFoodSnapshot(item.food || {}),
        unit: item.unit || 'g',
        quantity: item.quantity,
        proteinSource: item.proteinSource || 'natural',
        proteinQuality: item.proteinQuality || '',
        libraryScope: item.libraryScope || item.foodSnapshot?.libraryScope || this.getFoodLibraryScope(item.food || {}),
        sourceLabel: item.sourceLabel || this.getFoodSourceLabel({
          ...(item.food || {}),
          libraryScope: item.libraryScope || item.foodSnapshot?.libraryScope,
          isSystem: (item.libraryScope || item.foodSnapshot?.libraryScope) === 'system'
        }),
        sourceType: item.sourceType || item.foodSnapshot?.sourceType || 'manual_food',
        naturalProtein: item.naturalProtein || 0,
        specialProtein: item.specialProtein || 0,
        milkType: item.milkType || '',
        foodName: item.nameSnapshot || item.food?.name || '',
        nutrition: normalizeFoodNutritionValues({
          calories: item.nutrition?.calories || 0,
          protein: item.nutrition?.protein || 0,
          carbs: item.nutrition?.carbs || 0,
          fat: item.nutrition?.fat || 0,
          fiber: item.nutrition?.fiber || 0,
          sodium: item.nutrition?.sodium || 0,
          naturalProtein: item.naturalProtein || item.nutrition?.naturalProtein || 0,
          specialProtein: item.specialProtein || item.nutrition?.specialProtein || 0
        })
      };
    });
  },

  async notifyPreviousPageRefresh() {
    const pages = getCurrentPages();
    const prevPage = pages[pages.length - 2];
    if (!prevPage) {
      return;
    }
    if (typeof prevPage.fetchDailyRecords === 'function') {
      await prevPage.fetchDailyRecords(this.data.selectedDate, {
        silent: true,
        skipNextOnShowRefresh: true
      });
      return;
    }
    if (prevPage.route === 'pages/daily-feeding/index' && typeof prevPage.loadTodayData === 'function') {
      await prevPage.loadTodayData(true);
    }
  },

  async touchActiveRecipeUsage(items = [], babyUid = '') {
    const recipeItems = (items || []).filter(item => (
      item.sourceType === 'recipe' && item.recipeId
    ));
    const recipeIds = [...new Set(recipeItems.map(item => item.recipeId).filter(Boolean))];
    if (!recipeIds.length) return;

    try {
      const {
        saveLastBatchQuantities
      } = require('../utils/recipeBatchQuantityMemory');
      recipeItems.forEach((item) => {
        const snapshot = item.ingredientsSnapshot
          || item.recipeSource?.ingredientsSnapshot
          || [];
        if (Array.isArray(snapshot) && snapshot.length) {
          saveLastBatchQuantities(babyUid, item.recipeId, snapshot);
        }
      });
    } catch (error) {
      console.warn('记住上次食谱用量失败:', error);
    }

    try {
      const activeResult = await RecipeModel.listActiveByBaby(babyUid);
      if (!activeResult.success) return;
      const activeIds = new Set((activeResult.data || []).map(recipe => recipe._id));
      await Promise.all(
        recipeIds
          .filter(recipeId => activeIds.has(recipeId))
          .map(recipeId => RecipeModel.touchUsage(recipeId, babyUid))
      );
    } catch (error) {
      console.warn('更新食谱使用统计失败，餐次已按快照保存:', error);
    }
  },

  async saveMeal() {
    if (this.data.isSaving || this.data.dateChanging) return;
    if (this.data.contextLoading) {
      wx.showToast({ title: '正在更新日期信息', icon: 'none' });
      return;
    }
    if (this.data.elderMode && this._contextReadyDate !== this.data.selectedDate) {
      try {
        await this.ensureTargetContextLoaded();
      } catch (error) {
        console.error('保存前加载食物日期信息失败：', error);
        wx.showToast({ title: '日期信息加载失败，请重试', icon: 'none' });
        return;
      }
      if (this.data.contextLoading || this._contextReadyDate !== this.data.selectedDate) return;
    }

    let items = [...(this.data.mealDraft.items || [])];
    if (this.data.drawerStep === 'recipe-edit' && this.data.currentRecipeDraft.localId) {
      const target = items.find(item => item.localId === this.data.currentRecipeDraft.localId);
      const pendingItem = this.updateRecipeMealItemQuantity(
        target,
        this.data.currentRecipeDraft.quantity
      );
      if (!pendingItem) return;
      items = items.map(item => item.localId === pendingItem.localId ? pendingItem : item);
      this.setData({ 'mealDraft.items': items });
    } else if (this.data.drawerStep === 'edit' && this.data.currentFoodDraft.food) {
      const pendingItem = this.buildMealItemFromDraft();
      if (!pendingItem) return;
      const pendingIndex = items.findIndex(item => item.localId === pendingItem.localId);
      if (pendingIndex >= 0) {
        items[pendingIndex] = pendingItem;
      } else {
        items.push(pendingItem);
      }
      this.setData({ 'mealDraft.items': items });
    }

    if (!items.length) {
      wx.showToast({ title: '请先添加食物', icon: 'none' });
      return;
    }

    const babyUid = getBabyUid();
    if (!babyUid) {
      wx.showToast({ title: '未找到宝宝信息', icon: 'none' });
      return;
    }

    if (this.data.mode === 'edit' && babyUid !== this._editingBabyUid) {
      wx.showToast({ title: '宝宝已切换，请重新进入', icon: 'none' });
      return;
    }
    const mealBatchId = this.data.editMealBatchId || (this.data.editRecordId
      ? `legacy_${this.data.editRecordId}` : `meal_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
    const mealIntakes = this.buildMealIntakes(mealBatchId);

    this.setData({ isSaving: true });
    wx.showLoading({ title: '保存中...', mask: true });

    let recordSaved = false;
    try {
      if (this.data.editRecordId) {
        // 无餐次编号的旧记录在保存时归入独立餐次，避免编辑被当成新增而留下两份。
        const existing = (await FoodIntakeRecordModel.findByDate(babyUid, this.data.selectedDate))
          .find(item => item._id === this.data.editRecordId);
        if (!existing || (existing.mealBatchId && existing.mealBatchId !== mealBatchId)) {
          throw new Error('食物记录已变化，请返回列表重新进入');
        }
        if (babyUid !== getBabyUid()) throw new Error('宝宝已切换，请重新进入');
        await FoodIntakeRecordModel.updateFoodIntake(this.data.editRecordId, { mealBatchId });
        this.setData({ editMealBatchId: mealBatchId });
      }
      const saveResult = await FoodIntakeRecordModel.replaceMealBatch({
        babyUid,
        date: this.data.selectedDate,
        mealBatchId,
        records: mealIntakes,
        operatorOpenid: app.globalData.openid || wx.getStorageSync('openid') || ''
      });
      recordSaved = true;

      const savedMealIntakes = mealIntakes.map((record, index) => ({
        ...record,
        _id: saveResult?.createdIds?.[index] || record._id,
        date: this.data.selectedDate
      }));
      const nextMealTimeKey = `${this.data.selectedDate} ${this.data.mealDraft.mealTime || ''}`;
      const shouldRescheduleReminder = this.data.mode === 'edit'
        && this._originalMealReminderSourceKey
        && this._originalMealReminderTimeKey
        && nextMealTimeKey !== this._originalMealReminderTimeKey;

      // 写库后的附属任务并行：食谱统计 / 日汇总脏标记 / 提醒改期
      await Promise.all([
        this.touchActiveRecipeUsage(items, babyUid),
        DailySummaryV2Model.markDirty(babyUid, this.data.selectedDate).catch((markError) => {
          console.error('标记当日汇总失效失败:', markError);
        }),
        shouldRescheduleReminder
          ? rescheduleReminderSubscriptions({
            sourceKey: this._originalMealReminderSourceKey,
            candidate: buildUpcomingReminderCandidates({
              foodIntakeRecords: savedMealIntakes
            }).food || {}
          })
          : Promise.resolve()
      ]);

      wx.hideLoading();
      if (this.data.elderMode) {
        finishElderRecord();
        return;
      }
      wx.showToast({ title: this.data.mode === 'edit' ? '已更新本顿' : '已保存本顿', icon: 'success' });
      // 不在此页阻塞拉整页上一页数据；返回后由上一页 onShow / 首页 dirty 刷新
      setTimeout(() => {
        wx.navigateBack();
      }, 500);
    } catch (error) {
      console.error('保存餐次失败:', error);
      wx.hideLoading();
      // 写库成功后不再开放保存，附属任务失败也不会重复创建同一顿。
      if (recordSaved) {
        if (this.data.elderMode) {
          finishElderRecord();
        } else {
          wx.showToast({ title: '已保存本顿', icon: 'success' });
          setTimeout(() => wx.navigateBack(), 500);
        }
        return;
      }
      wx.showToast({ title: '保存失败', icon: 'none' });
    } finally {
      if (!recordSaved) this.setData({ isSaving: false });
    }
  },

  onCancel() {
    if (this.data.isSaving) return;
    wx.navigateBack();
  }
});
