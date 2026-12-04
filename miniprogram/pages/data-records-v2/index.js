const { currentContext, invalidateSearchForBaby } = require('../../utils/searchSession');
// 获取某月的天数
function getDaysInMonth(year, month) {
  return new Date(year, month, 0).getDate();
}

// 获取某天是星期几
function getWeekday(date) {
  const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
  return weekdays[date.getDay()];
}

// 引入配奶设置模型
const NutritionModel = require('../../models/nutrition');
// 引入药物记录模型
const MedicationRecordModel = require('../../models/medicationRecord');
const MedicationModel = require('../../models/medication');
const TreatmentRecordModel = require('../../models/treatmentRecord');
const WaterRecordModel = require('../../models/waterRecord');
const SleepRecordModel = require('../../models/sleepRecord');
// 引入食物模型
const FoodModel = require('../../models/food');
const { normalizeFoodNutritionValues } = require('../../utils/nutritionProvenance');
const FoodIntakeRecordModel = require('../../models/foodIntakeRecord');
const DailySummaryV2Model = require('../../models/dailySummaryV2');
const DailyRecordV2Service = require('../../utils/dailyRecordV2Service');
const {
  createEmptyTreatmentOverview,
  mergeTreatmentIntoMacroSummary,
  mergeTreatmentIntoOverview,
  formatTreatmentRecordsForDisplay
} = require('../../utils/treatmentUtils');
const {
  buildDataRecordsSummaryPreview
} = require('../../utils/dataRecordsSummaryPreview');
const {
  resolveFoodIntakePremiumProteinSplit
} = require('../../utils/recipeNutritionUtils');
const {
  isOngoingSleep,
  formatDurationLabel
} = require('../../utils/sleepRecordUtils');
const {
  buildRecordTabBar,
  loadRecordTabsPreference,
  saveRecordTabsPreference,
  moveOrderedTab,
  normalizeRecordTabsPreference
} = require('../../utils/recordTabsPreference');
const { findOrCreateDailyRecord } = require('../../utils/feedingRecordStore');
const FeedingRecordV2Model = require('../../models/feedingRecordV2');
const { buildNutritionSummary, hasFeedingComponents } = require('../../utils/feedingRecordV2Utils');
const { createDailyRecordFromV2 } = require('../../utils/dataRecordsV2Adapter');
const { calculator: feedingCalculator } = require('../../utils/feedingUtils');
// 通用工具
const { getBabyUid, waitForAppInitialization, checkUserPermission } = require('../../utils/index');
const DayCalendarMarkModel = require('../../models/dayCalendarMark');
const DAY_MARK_PRESETS = require('../../constants/dayMarkPresets');
const DAY_MARK_COLORS = require('../../constants/dayMarkColors');
const DAY_MARK_DEFAULT_COLOR = '#8E8E93';
const {
  attachMarksToCalendarDays,
  attachMarksToDateList,
  buildCalendarMarksMap,
  formatDayMarkForDisplay,
  getColorName
} = require('../../utils/dayCalendarMarkUtils');
const { buildMedicationDayStats } = require('../../utils/medicationDayStats');

// 母乳热量 67kcal/100ml
// 特奶热量 69.5kcal/100ml
const BREAST_MILK_KCAL = 0.67;
const SPECIAL_MILK_KCAL = 0.70;
const DEFAULT_BREAST_MILK_PROTEIN = 1.1;
const DEFAULT_FORMULA_MILK_PROTEIN = 2.1;
const DEFAULT_FORMULA_MILK_CALORIES = 0;
const DEFAULT_FORMULA_RATIO = {
  powder: 7,
  water: 100
};
const DEFAULT_SPECIAL_MILK_PROTEIN = 13.1;
const DEFAULT_SPECIAL_MILK_PROTEIN_ML = 1.97;
const MILK_CATEGORY_ALIASES = ['milk', '奶类', '奶制品', '乳制品'];
const MAX_RECENT_FOODS = 10;
const FOOD_OPTION_RENDER_BATCH = 50;
const FUTURE_PRERECORD_DAYS = 7;
const CALORIE_RANGE_BY_AGE = [
  { maxMonths: 6, min: 72, max: 109, label: '0-6月龄推荐' },
  { maxMonths: 12, min: 65, max: 97, label: '6-12月龄推荐' },
  { maxMonths: 36, min: 66, max: 99, label: '1-3岁推荐' },
  { maxMonths: 84, min: 59, max: 88, label: '3-7岁推荐' },
  { maxMonths: 144, min: 43, max: 65, label: '7-12岁推荐' }
];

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

function createEmptyBowelStats() {
  return {
    stool: 0,
    urine: 0,
    mixed: 0,
    total: 0
  };
}

function buildBowelStats(records = []) {
  return (records || []).reduce((stats, record = {}) => {
    const type = record.type || '';
    if (type === 'stool' || type === 'urine' || type === 'mixed') {
      stats[type] += 1;
      stats.total += 1;
    }
    return stats;
  }, createEmptyBowelStats());
}

function getBowelTypeIcon(type) {
  const icons = {
    stool: '💩',
    urine: '💧',
    mixed: '🌈'
  };
  return icons[type] || '🧷';
}

function getBowelConsistencyIcon(consistency) {
  const icons = {
    liquid: '💧',
    loose: '🌊',
    soft: '🥣',
    normal: '💩',
    hard: '🪨'
  };
  return icons[consistency] || '🧷';
}

function getBowelSmellIcon(smell) {
  const icons = {
    normal: '🌿',
    sour: '🍋',
    fishy: '🐟',
    odorless: '☁'
  };
  return icons[smell] || '👃';
}

function getUrineAmountText(amount) {
  const amountMap = {
    small: '尿量偏少',
    medium: '尿量正常',
    large: '尿量较多'
  };
  return amountMap[amount] || '';
}

function getUrineAmountIcon(amount) {
  const icons = {
    small: '💧',
    medium: '💦',
    large: '🌊'
  };
  return icons[amount] || '💧';
}

function getUrineColorText(color) {
  const colorMap = {
    clear: '清亮',
    light_yellow: '淡黄',
    dark_yellow: '深黄'
  };
  return colorMap[color] || '';
}

function getUrineColorIcon(color) {
  const icons = {
    clear: '⚪',
    light_yellow: '🟡',
    dark_yellow: '🟠'
  };
  return icons[color] || '💧';
}

function pickFirstFilled(...values) {
  for (const value of values) {
    if (value !== undefined && value !== null && value !== '') {
      return value;
    }
  }
  return '';
}

function calculateFormulaPowder(naturalMilkVolume, calculation_params = {}) {
  if (!calculation_params || !naturalMilkVolume || naturalMilkVolume <= 0) {
    return 0;
  }
  const ratioPowder = Number(calculation_params.formula_milk_ratio?.powder);
  const ratioWater = Number(calculation_params.formula_milk_ratio?.water);
  if (!ratioPowder || !ratioWater) {
    return 0;
  }
  return Math.round((naturalMilkVolume * ratioPowder / ratioWater) * 10) / 10;
}

function getFormulaMilkPowder(feeding, nutritionSettings = {}) {
  return feedingCalculator.getFormulaMilkPowder(feeding, nutritionSettings);
}

function calculateSpecialMilkPowder(specialMilkVolume, calculation_params = {}) {
  if (!calculation_params || !specialMilkVolume || specialMilkVolume <= 0) {
    return 0;
  }
  const ratioPowder = Number(calculation_params.special_milk_ratio?.powder);
  const ratioWater = Number(calculation_params.special_milk_ratio?.water);
  if (!ratioPowder || !ratioWater) {
    return 0;
  }
  return Math.round((specialMilkVolume * ratioPowder / ratioWater) * 10) / 10;
}

function aggregateMilkComponentTotals(feedings = [], nutritionSettings = {}) {
  return (feedings || []).reduce((totals, feeding) => {
    const naturalVolume = parseFloat(feeding.naturalMilkVolume) || 0;
    const naturalType = (feeding.naturalMilkType || 'breast') === 'formula' ? 'formula' : 'breast';

    if (naturalVolume > 0) {
      if (naturalType === 'formula') {
        totals.formulaVolume += naturalVolume;
        totals.formulaPowderWeight += feedingCalculator.getFormulaMilkPowder(feeding, nutritionSettings);
      } else {
        totals.breastVolume += naturalVolume;
      }
    }

    const specialVolume = feedingCalculator.getSpecialMilkVolume(feeding);
    if (specialVolume > 0) {
      totals.specialVolume += specialVolume;
      totals.specialPowderWeight += feedingCalculator.getSpecialMilkPowder(feeding, nutritionSettings);
    }

    return totals;
  }, {
    breastVolume: 0,
    formulaVolume: 0,
    formulaPowderWeight: 0,
    specialVolume: 0,
    specialPowderWeight: 0
  });
}

function isMilkCategory(category) {
  if (!category) return false;
  return MILK_CATEGORY_ALIASES.includes(category);
}

function formatTime(date = new Date()) {
  const hours = `${date.getHours()}`.padStart(2, '0');
  const minutes = `${date.getMinutes()}`.padStart(2, '0');
  return `${hours}:${minutes}`;
}

function calculateMilkNutrition(feeding, nutritionSettings = {}) {
  if (feeding?.isV2FeedingRecord && feeding.nutritionSummary) {
    const summary = feeding.nutritionSummary;
    const calories = roundCalories(Number(summary.calories) || 0);
    return {
      naturalProtein: roundNumber(Number(summary.naturalProtein) || 0, 2),
      specialProtein: roundNumber(Number(summary.specialProtein) || 0, 2),
      protein: roundNumber(Number(summary.protein) || 0, 2),
      calories,
      naturalCalories: calories,
      specialCalories: 0,
      fat: roundNumber(Number(summary.fat) || 0, 2),
      carbs: roundNumber(Number(summary.carbs) || 0, 2)
    };
  }

  const naturalMilkVolume = parseFloat(feeding.naturalMilkVolume) || 0;
  const specialMilkVolume = feedingCalculator.getSpecialMilkVolume(feeding);
  const specialPowderWeight = feedingCalculator.getSpecialMilkPowder(feeding, nutritionSettings);
  const formulaPowderWeight = getFormulaMilkPowder(feeding, nutritionSettings);
  const naturalMilkType = feeding.naturalMilkType || 'breast';

  let naturalProtein = 0;
  let naturalFat = 0;
  let naturalCarbs = 0;
  let naturalCalories = naturalMilkVolume * BREAST_MILK_KCAL;
  if (naturalMilkType === 'formula') {
    const powderWeight = formulaPowderWeight || calculateFormulaPowder(naturalMilkVolume, nutritionSettings);
    const formulaProteinPer100g = Number(nutritionSettings.formula_milk_protein) || DEFAULT_FORMULA_MILK_PROTEIN;
    const formulaFatPer100g = Number(nutritionSettings.formula_milk_fat) || 0;
    const formulaCarbsPer100g = Number(nutritionSettings.formula_milk_carbs) || 0;
    if (powderWeight > 0 && formulaProteinPer100g > 0) {
      naturalProtein = (powderWeight * formulaProteinPer100g) / 100;
      naturalFat = (powderWeight * formulaFatPer100g) / 100;
      naturalCarbs = (powderWeight * formulaCarbsPer100g) / 100;
      const formulaCaloriesPer100g = Number(nutritionSettings.formula_milk_calories) || DEFAULT_FORMULA_MILK_CALORIES;
      if (formulaCaloriesPer100g) {
        naturalCalories = (powderWeight * formulaCaloriesPer100g) / 100;
      }
    } else {
      const naturalProteinPer100ml = Number(nutritionSettings.natural_milk_protein) || DEFAULT_BREAST_MILK_PROTEIN;
      naturalProtein = (naturalMilkVolume * naturalProteinPer100ml) / 100;
    }
  } else {
    const naturalProteinPer100ml = Number(nutritionSettings.natural_milk_protein) || DEFAULT_BREAST_MILK_PROTEIN;
    naturalProtein = (naturalMilkVolume * naturalProteinPer100ml) / 100;
    const naturalFatPer100ml = Number(nutritionSettings.natural_milk_fat) || 0;
    const naturalCarbsPer100ml = Number(nutritionSettings.natural_milk_carbs) || 0;
    naturalFat = (naturalMilkVolume * naturalFatPer100ml) / 100;
    naturalCarbs = (naturalMilkVolume * naturalCarbsPer100ml) / 100;
    const naturalCaloriesPer100ml = Number(nutritionSettings.natural_milk_calories);
    if (naturalCaloriesPer100ml > 0) {
      naturalCalories = (naturalMilkVolume * naturalCaloriesPer100ml) / 100;
    }
  }

  let specialProtein = 0;
  let specialCalories = 0;
  let specialFat = 0;
  let specialCarbs = 0;
  if (specialPowderWeight > 0) {
    const specialProteinPer100g = Number(nutritionSettings.special_milk_protein) || DEFAULT_SPECIAL_MILK_PROTEIN;
    const specialCaloriesPer100g = Number(nutritionSettings.special_milk_calories);
    const specialFatPer100g = Number(nutritionSettings.special_milk_fat) || 0;
    const specialCarbsPer100g = Number(nutritionSettings.special_milk_carbs) || 0;
    specialProtein = (specialPowderWeight * specialProteinPer100g) / 100;
    specialFat = (specialPowderWeight * specialFatPer100g) / 100;
    specialCarbs = (specialPowderWeight * specialCarbsPer100g) / 100;
    if (specialCaloriesPer100g > 0) {
      specialCalories = (specialPowderWeight * specialCaloriesPer100g) / 100;
    } else {
      specialCalories = specialMilkVolume * SPECIAL_MILK_KCAL;
    }
  } else if (specialMilkVolume > 0) {
    const ratioPowder = Number(nutritionSettings.special_milk_ratio?.powder);
    const ratioWater = Number(nutritionSettings.special_milk_ratio?.water);
    const specialProteinPer100g = Number(nutritionSettings.special_milk_protein);
    const specialFatPer100g = Number(nutritionSettings.special_milk_fat);
    const specialCarbsPer100g = Number(nutritionSettings.special_milk_carbs);
    const powderWeight = ratioPowder > 0 && ratioWater > 0
      ? specialMilkVolume * ratioPowder / ratioWater
      : 0;
    if (powderWeight > 0 && specialProteinPer100g > 0) {
      specialProtein = (powderWeight * specialProteinPer100g) / 100;
      if (specialFatPer100g > 0) {
        specialFat = (powderWeight * specialFatPer100g) / 100;
      }
      if (specialCarbsPer100g > 0) {
        specialCarbs = (powderWeight * specialCarbsPer100g) / 100;
      }
    } else {
      const specialProteinPer100ml = Number(nutritionSettings.special_milk_protein_ml) || DEFAULT_SPECIAL_MILK_PROTEIN_ML;
      specialProtein = (specialMilkVolume * specialProteinPer100ml) / 100;
    }

    const specialCaloriesPer100g = Number(nutritionSettings.special_milk_calories);
    if (specialCaloriesPer100g > 0 && powderWeight > 0) {
      specialCalories = (powderWeight * specialCaloriesPer100g) / 100;
    } else {
      specialCalories = specialMilkVolume * SPECIAL_MILK_KCAL;
    }
  }

  return {
    calories: roundCalories(naturalCalories + specialCalories),
    protein: roundNumber(naturalProtein + specialProtein, 2),
    naturalProtein: roundNumber(naturalProtein, 2),
    specialProtein: roundNumber(specialProtein, 2),
    naturalCalories: roundCalories(naturalCalories),
    specialCalories: roundCalories(specialCalories),
    specialPowder: roundNumber(specialPowderWeight, 2),
    carbs: roundNumber(naturalCarbs + specialCarbs, 2),
    fat: roundNumber(naturalFat + specialFat, 2)
  };
}

function createEmptyIntakeOverview() {
  return {
    milk: {
      totalCalories: 0,
      normal: { volume: 0, calories: 0, protein: 0, carbs: 0, fat: 0, coefficient: '' },
      special: { volume: 0, calories: 0, protein: 0, carbs: 0, fat: 0, coefficient: '' }
    },
    food: {
      count: 0,
      totalCalories: 0,
      protein: 0,
      naturalProtein: 0,
      specialProtein: 0,
      premiumProtein: 0,
      regularProtein: 0,
      fluidVolume: 0,
      carbs: 0,
      fat: 0
    },
    water: {
      volume: 0,
      count: 0
    },
    sleep: {
      durationMinutes: 0,
      durationLabel: '0分',
      count: 0,
      ongoingCount: 0
    },
    treatment: createEmptyTreatmentOverview()
  };
}

function formatSleepOverviewDuration(minutes) {
  const durationMinutes = Number(minutes) || 0;
  return {
    durationMinutes,
    durationLabel: formatDurationLabel(durationMinutes) || '0分'
  };
}

function formatWaterRecordsForDisplay(records = []) {
  return (records || []).map((record = {}) => {
    let timeString = record.timeString || '';
    if (!timeString && record.recordTime) {
      const date = new Date(record.recordTime);
      if (!Number.isNaN(date.getTime())) {
        timeString = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
      }
    }
    return {
      ...record,
      timeString: timeString || '--:--',
      volumeMl: Number(record.volumeMl) || 0,
      notes: String(record.notes || '').trim()
    };
  });
}

function formatSleepRecordsForDisplay(records = []) {
  return (records || []).map((record = {}) => {
    const ongoing = isOngoingSleep(record);
    const durationMinutes = Number(record.durationMinutes) || 0;
    const durationLabel = ongoing
      ? '睡觉中'
      : (formatDurationLabel(durationMinutes) || '--');
    const displayTitle = ongoing
      ? '睡眠 · 睡觉中'
      : (durationLabel !== '--' ? `睡眠 · ${durationLabel}` : '睡眠');

    return {
      ...record,
      startTime: record.startTime || '--:--',
      endTime: ongoing ? '' : (record.endTime || '--:--'),
      durationMinutes,
      durationLabel,
      ongoing,
      notes: String(record.notes || '').trim(),
      displayTitle
    };
  });
}

function calculateIntakeOverview(feedings = [], intakes = [], weight = 0, nutritionSettings = {}, treatmentRecords = []) {
  const overview = createEmptyIntakeOverview();
  const addMilkStats = (group, { volume = 0, calories = 0, protein = 0, carbs = 0, fat = 0 }) => {
    group.volume += volume;
    group.calories += Number(calories) || 0;
    group.protein += protein;
    group.carbs += carbs || 0;
    group.fat += fat || 0;
  };

  const v2Feedings = (feedings || []).filter(feeding => feeding?.isV2FeedingRecord && feeding.nutritionSummary);
  v2Feedings.forEach(feeding => {
    const nutrition = calculateMilkNutrition(feeding, nutritionSettings);
    const milkOverview = feeding.milkOverviewSnapshot || {};
    const normalOverview = milkOverview.normal || {};
    const specialOverview = milkOverview.special || {};
    const hasSnapshotOverview = !!feeding.milkOverviewSnapshot;
    addMilkStats(overview.milk.normal, {
      volume: hasSnapshotOverview ? Number(normalOverview.volume) || 0 : Number(feeding.naturalMilkVolume) || 0,
      calories: hasSnapshotOverview ? Number(normalOverview.calories) || 0 : nutrition.calories || 0,
      protein: nutrition.naturalProtein || 0,
      carbs: hasSnapshotOverview ? Number(normalOverview.carbs) || 0 : nutrition.carbs || 0,
      fat: hasSnapshotOverview ? Number(normalOverview.fat) || 0 : nutrition.fat || 0
    });
    addMilkStats(overview.milk.special, {
      volume: hasSnapshotOverview ? Number(specialOverview.volume) || 0 : Number(feeding.specialMilkVolume) || 0,
      calories: hasSnapshotOverview ? Number(specialOverview.calories) || 0 : 0,
      protein: nutrition.specialProtein || 0,
      carbs: hasSnapshotOverview ? Number(specialOverview.carbs) || 0 : 0,
      fat: hasSnapshotOverview ? Number(specialOverview.fat) || 0 : 0
    });
  });

  const legacyFeedings = (feedings || []).filter(feeding => !feeding?.isV2FeedingRecord);
  const milkTotals = aggregateMilkComponentTotals(legacyFeedings, nutritionSettings);

  if (milkTotals.breastVolume > 0) {
    const nutrition = calculateMilkNutrition({
      naturalMilkVolume: milkTotals.breastVolume,
      naturalMilkType: 'breast',
      specialMilkVolume: 0,
      specialMilkPowder: 0
    }, nutritionSettings);
    addMilkStats(overview.milk.normal, {
      volume: milkTotals.breastVolume,
      calories: nutrition.naturalCalories || 0,
      protein: nutrition.naturalProtein || 0,
      carbs: nutrition.carbs || 0,
      fat: nutrition.fat || 0
    });
  }

  if (milkTotals.formulaVolume > 0) {
    const nutrition = calculateMilkNutrition({
      naturalMilkVolume: milkTotals.formulaVolume,
      naturalMilkType: 'formula',
      formulaPowderWeight: milkTotals.formulaPowderWeight,
      specialMilkVolume: 0,
      specialMilkPowder: 0
    }, nutritionSettings);
    addMilkStats(overview.milk.normal, {
      volume: milkTotals.formulaVolume,
      calories: nutrition.naturalCalories || 0,
      protein: nutrition.naturalProtein || 0,
      carbs: nutrition.carbs || 0,
      fat: nutrition.fat || 0
    });
  }

  if (milkTotals.specialVolume > 0) {
    const nutrition = calculateMilkNutrition({
      naturalMilkVolume: 0,
      naturalMilkType: 'breast',
      specialMilkVolume: milkTotals.specialVolume,
      specialMilkPowder: milkTotals.specialPowderWeight
    }, nutritionSettings);
    addMilkStats(overview.milk.special, {
      volume: milkTotals.specialVolume,
      calories: nutrition.specialCalories || 0,
      protein: nutrition.specialProtein || 0,
      carbs: nutrition.carbs || 0,
      fat: nutrition.fat || 0
    });
  }

  (intakes || []).forEach(intake => {
    const nutrition = intake.nutrition || {};
    const calories = Number(nutrition.calories) || 0;
    const protein = Number(nutrition.protein) || 0;
    const naturalProtein = typeof intake.naturalProtein === 'number'
      ? intake.naturalProtein
      : (intake.proteinSource === 'special' ? 0 : protein);
    const specialProtein = typeof intake.specialProtein === 'number'
      ? intake.specialProtein
      : (intake.proteinSource === 'special' ? protein : 0);

    if (intake.type === 'milk') {
      const quantity = parseFloat(intake.quantity) || 0;
      const isSpecial = intake.proteinSource === 'special' || intake.milkType === 'special_formula';
      const target = isSpecial ? overview.milk.special : overview.milk.normal;

      let naturalCalories = 0;
      let specialCalories = 0;
      const totalProtein = naturalProtein + specialProtein;
      if (totalProtein > 0 && calories > 0) {
        naturalCalories = calories * (naturalProtein / totalProtein);
        specialCalories = calories - naturalCalories;
      } else if (calories > 0) {
        if (isSpecial) {
          specialCalories = calories;
        } else {
          naturalCalories = calories;
        }
      }

      addMilkStats(target, {
        volume: quantity,
        calories: isSpecial ? specialCalories : naturalCalories,
        protein: isSpecial ? specialProtein : naturalProtein,
        carbs: Number(nutrition.carbs) || 0,
        fat: Number(nutrition.fat) || 0
      });
      return;
    }

    overview.food.count += 1;
    if ((intake.unit || '').toLowerCase() === 'ml') {
      overview.food.fluidVolume += Number(intake.quantity) || 0;
    }
    overview.food.totalCalories += calories;
    overview.food.protein += protein;
    overview.food.naturalProtein += naturalProtein;
    overview.food.specialProtein += specialProtein;
    const qualitySplit = resolveFoodIntakePremiumProteinSplit(intake, naturalProtein);
    overview.food.premiumProtein += Number(qualitySplit.premiumProtein) || 0;
    if (qualitySplit.premiumProteinEstimated) overview.food.premiumProteinEstimated = true;
    overview.food.regularProtein += Number(qualitySplit.regularProtein) || 0;
    overview.food.carbs += Number(nutrition.carbs) || 0;
    overview.food.fat += Number(nutrition.fat) || 0;
  });

  overview.milk.normal = {
    volume: roundNumber(overview.milk.normal.volume, 2),
    calories: roundCalories(overview.milk.normal.calories),
    protein: roundNumber(overview.milk.normal.protein, 2),
    carbs: roundNumber(overview.milk.normal.carbs, 2),
    fat: roundNumber(overview.milk.normal.fat, 2),
    coefficient: ''
  };
  overview.milk.special = {
    volume: roundNumber(overview.milk.special.volume, 2),
    calories: roundCalories(overview.milk.special.calories),
    protein: roundNumber(overview.milk.special.protein, 2),
    carbs: roundNumber(overview.milk.special.carbs, 2),
    fat: roundNumber(overview.milk.special.fat, 2),
    coefficient: ''
  };
  overview.milk.totalCalories = roundCalories(
    (overview.milk.normal.calories || 0) + (overview.milk.special.calories || 0)
  );

  const parsedWeight = parseFloat(weight) || 0;
  if (parsedWeight > 0) {
    overview.milk.normal.coefficient = roundNumber(overview.milk.normal.protein / parsedWeight, 2);
    overview.milk.special.coefficient = roundNumber(overview.milk.special.protein / parsedWeight, 2);
  }

  overview.food.totalCalories = roundCalories(overview.food.totalCalories);
  overview.food.protein = roundNumber(overview.food.protein, 2);
  overview.food.naturalProtein = roundNumber(overview.food.naturalProtein, 2);
  overview.food.specialProtein = roundNumber(overview.food.specialProtein, 2);
  overview.food.premiumProtein = roundNumber(overview.food.premiumProtein, 2);
  overview.food.regularProtein = roundNumber(overview.food.regularProtein, 2);
  overview.food.fluidVolume = roundNumber(overview.food.fluidVolume, 2);
  overview.food.carbs = roundNumber(overview.food.carbs, 2);
  overview.food.fat = roundNumber(overview.food.fat, 2);

  return mergeTreatmentIntoOverview(overview, treatmentRecords);
}

function hasOwnField(source = {}, field) {
  return Object.prototype.hasOwnProperty.call(source, field);
}

function normalizeFoodNutritionFields(nutrition = {}, options = {}) {
  const normalizeMacro = (value) => options.roundMacros
    ? roundNumber(Number(value) || 0, 2)
    : Number(value) || 0;
  const normalized = {
    calories: roundCalories(Number(nutrition.calories) || 0),
    protein: normalizeMacro(nutrition.protein),
    carbs: normalizeMacro(nutrition.carbs),
    fat: normalizeMacro(nutrition.fat),
    fiber: normalizeMacro(nutrition.fiber),
    sodium: normalizeMacro(nutrition.sodium)
  };

  if (options.includeProteinSplit) {
    normalized.naturalProtein = roundNumber(Number(nutrition.naturalProtein) || 0, 2);
    normalized.specialProtein = roundNumber(Number(nutrition.specialProtein) || 0, 2);
  }

  return normalized;
}

function isValidCompletionPercent(value) {
  const percent = Number(value);
  return Number.isFinite(percent) && percent > 0 && percent <= 100;
}

function normalizeCompletionPercent(value) {
  const percent = Number(value);
  if (!isValidCompletionPercent(percent)) return 100;
  return roundNumber(percent, 2);
}

function formatFoodQuantity(quantity, unit = 'g') {
  const amount = Number(quantity);
  if (!Number.isFinite(amount)) return '';
  return `${roundNumber(amount, 2)}${unit || 'g'}`;
}

function buildFoodIntakeDisplayFields(intake = {}) {
  const unit = intake.unit || 'g';
  const quantity = Number(intake.quantity) || 0;
  const displayQuantity = formatFoodQuantity(quantity, unit);
  const completionPercent = normalizeCompletionPercent(intake.completionPercent);
  const hasValidCompletionPercent = intake.hasValidCompletionPercent === true
    || (!hasOwnField(intake, 'hasValidCompletionPercent') && isValidCompletionPercent(intake.completionPercent));
  const hasPartialCompletion = hasValidCompletionPercent && completionPercent !== 100;
  const hasPlannedQuantity = hasOwnField(intake, 'plannedQuantity') && Number.isFinite(Number(intake.plannedQuantity));
  const plannedQuantity = hasPlannedQuantity ? Number(intake.plannedQuantity) : null;
  const plannedDisplayQuantity = hasPlannedQuantity ? formatFoodQuantity(plannedQuantity, unit) : '';
  const hasQuantityDifference = hasPlannedQuantity && roundNumber(plannedQuantity, 2) !== roundNumber(quantity, 2);
  const hasPlannedDifference = hasPlannedQuantity && (hasQuantityDifference || hasPartialCompletion);
  const hasCompletionDisplay = hasValidCompletionPercent;

  return {
    displayQuantity,
    hasPlannedQuantity,
    plannedDisplayQuantity,
    completionPercent,
    hasValidCompletionPercent,
    hasCompletionDisplay,
    hasPartialCompletion,
    hasPlannedDifference,
    plannedActualText: hasPlannedDifference ? `准备 ${plannedDisplayQuantity} / 实际 ${displayQuantity}` : ''
  };
}

function normalizeIntakes(intakes = []) {
  if (!Array.isArray(intakes)) return [];

  return intakes
    .map(item => {
      if (!item) return null;
      const nutrition = item.nutrition || {};
      const proteinSource = item.proteinSource || (item.milkType === 'special_formula' ? 'special' : 'natural');
      const recordedAt = item.recordedAt || formatTimeFromDate(item.createdAt);
      const rawCategory =
        item.category || (item.type === 'milk' || item.milkType ? 'milk' : '');
      const normalizedCategory = rawCategory || '辅食';
      const hasProtein = Number(nutrition.protein) > 0;
      const milkLike = isMilkCategory(normalizedCategory) || item.type === 'milk' || !!item.milkType;
      const inferredType = !!item.milkType || (milkLike && hasProtein) ? 'milk' : 'food';
      let resolvedType = item.foodType || item.type || inferredType;
      if (!item.foodType && !item.milkType && item.type === 'milk' && !hasProtein) {
        resolvedType = 'food';
      }
      const hasPlannedQuantity = hasOwnField(item, 'plannedQuantity') && Number.isFinite(Number(item.plannedQuantity));
      const hasPlannedNutrition = hasOwnField(item, 'plannedNutrition') && item.plannedNutrition;
      const hasValidCompletionPercent = hasOwnField(item, 'hasValidCompletionPercent')
        ? item.hasValidCompletionPercent === true
        : isValidCompletionPercent(item.completionPercent);
      const normalizedItem = {
        ...item,
        type: resolvedType === 'milk' ? 'milk' : 'food',
        foodType: resolvedType,
        category: normalizedCategory,
        recordedAt,
        nutrition: normalizeFoodNutritionFields(nutrition),
        naturalProtein: typeof item.naturalProtein === 'number' ? item.naturalProtein : null,
        specialProtein: typeof item.specialProtein === 'number' ? item.specialProtein : null,
        proteinSource,
        proteinQuality: item.proteinQuality || '',
        sourceType: item.sourceType || 'manual_food',
        completionPercent: normalizeCompletionPercent(item.completionPercent),
        hasValidCompletionPercent
      };

      if (hasPlannedQuantity) {
        normalizedItem.plannedQuantity = Number(item.plannedQuantity);
      } else {
        delete normalizedItem.plannedQuantity;
      }

      if (hasPlannedNutrition) {
        normalizedItem.plannedNutrition = normalizeFoodNutritionFields(item.plannedNutrition, { includeProteinSplit: true, roundMacros: true });
      } else {
        delete normalizedItem.plannedNutrition;
      }

      return {
        ...normalizedItem,
        ...buildFoodIntakeDisplayFields(normalizedItem),
        ...buildRecipeIntakeDisplay(normalizedItem)
      };
    })
    .filter(Boolean)
    .sort((a, b) => {
      const timeA = (a.recordedAt || '').replace(':', '');
      const timeB = (b.recordedAt || '').replace(':', '');
      return timeB.localeCompare(timeA);
    });
}

function foodIntakeRecordToLegacyIntake(record = {}) {
  const nutrition = record.nutrition || {};
  const plannedNutrition = record.plannedNutrition || {};
  const foodSnapshot = record.foodSnapshot || {};
  const proteinSourceResolved = foodSnapshot.proteinSource || record.proteinSource || 'natural';
  // 兼容两种食物结构：v2 food_intake_records 的拆分在 nutrition 内；
  // v1 feeding_records.intakes 的拆分在顶层。都缺失时按 proteinSource 兜底，
  // 否则 v1 食物的天然/特殊蛋白会被清零，导致蛋白总计与系数漏算食物。
  const isNum = (value) => typeof value === 'number' && Number.isFinite(value);
  const proteinTotal = Number(nutrition.protein) || 0;
  const naturalProteinResolved = isNum(nutrition.naturalProtein)
    ? nutrition.naturalProtein
    : (isNum(record.naturalProtein)
      ? record.naturalProtein
      : (proteinSourceResolved === 'special' ? 0 : proteinTotal));
  const specialProteinResolved = isNum(nutrition.specialProtein)
    ? nutrition.specialProtein
    : (isNum(record.specialProtein)
      ? record.specialProtein
      : (proteinSourceResolved === 'special' ? proteinTotal : 0));
  const intake = {
    _id: record._id || record.id || '',
    type: 'food',
    foodType: 'food',
    category: foodSnapshot.category || record.category || '辅食',
    foodId: record.foodId || '',
    // v2 food_intake_records 使用 foodName/foodSnapshot.name；迁移数据可能仍带 nameSnapshot。
    nameSnapshot: record.foodName || foodSnapshot.name || record.nameSnapshot || '食物',
    unit: record.unit || 'g',
    quantity: Number(record.quantity) || 0,
    proteinSource: proteinSourceResolved,
    proteinQuality: record.proteinQuality || foodSnapshot.proteinQuality || '',
    foodSnapshot: FoodIntakeRecordModel.normalizeFoodSnapshot(foodSnapshot),
    nutrition: normalizeFoodNutritionFields(nutrition, { roundMacros: true }),
    naturalProtein: roundNumber(naturalProteinResolved, 2),
    specialProtein: roundNumber(specialProteinResolved, 2),
    // 迁移数据可能保留旧文档 id；主删除路径已经走 food_intake_records。
    legacyRecordId: record.legacyRecordId || '',
    milkType: '',
    recordedAt: record.time || formatTimeFromDate(record.recordedAt),
    mealBatchId: record.mealBatchId || '',
    mealTime: record.time || formatTimeFromDate(record.recordedAt),
    mealLabel: record.mealLabel || '',
    sourceType: record.sourceType || 'manual_food',
    recipeSource: FoodIntakeRecordModel.normalizeRecipeSource(record.recipeSource),
    sortOrder: record.sortOrder || 0,
    createdAt: record.createdAt || null,
    updatedAt: record.updatedAt || null,
    createdBy: record.createdBy || ''
  };

  if (hasOwnField(record, 'plannedQuantity') && Number.isFinite(Number(record.plannedQuantity))) {
    intake.plannedQuantity = Number(record.plannedQuantity);
  }
  if (hasOwnField(record, 'plannedNutrition') && plannedNutrition) {
    intake.plannedNutrition = normalizeFoodNutritionFields(plannedNutrition, { includeProteinSplit: true, roundMacros: true });
  }
  intake.completionPercent = normalizeCompletionPercent(record.completionPercent);
  intake.hasValidCompletionPercent = isValidCompletionPercent(record.completionPercent);

  return {
    ...intake,
    ...buildFoodIntakeDisplayFields(intake)
  };
}

function foodIntakeRecordsToLegacyIntakes(records = []) {
  return normalizeIntakes((records || []).map(record => foodIntakeRecordToLegacyIntake(record)));
}

function isRecipeIntake(intake = {}) {
  const recipeSource = intake.recipeSource;
  const hasValidRecipeSource = !!(
    recipeSource
    && typeof recipeSource === 'object'
    && String(recipeSource.recipeId || '').trim()
  );
  return intake.sourceType === 'recipe' || hasValidRecipeSource;
}

function buildRecipeIntakeDisplay(intake = {}) {
  if (!isRecipeIntake(intake)) {
    return {
      isRecipe: false,
      recipeName: '',
      sourceLabel: intake.sourceLabel || '',
      recipeExpanded: false,
      recipeIngredientRows: []
    };
  }

  const recipeSource = intake.recipeSource || {};
  const recipeName = String(
    recipeSource.recipeName
    || intake.nameSnapshot
    || intake.foodName
    || '食谱成品'
  ).trim();
  const yieldWeightG = Number(recipeSource.yieldWeightG || recipeSource.batchWeightG) || 0;
  const quantity = Number(intake.quantity) || 0;
  const scale = intake.unit === '%'
    ? quantity / 100
    : yieldWeightG > 0 ? quantity / yieldWeightG : 0;
  const nutritionFields = [
    'calories',
    'protein',
    'naturalProtein',
    'specialProtein',
    'fat',
    'carbs',
    'fiber',
    'sodium'
  ];
  const ingredients = Array.isArray(recipeSource.ingredientsSnapshot)
    ? recipeSource.ingredientsSnapshot
    : [];
  const recipeIngredientRows = scale > 0
    ? ingredients.map((ingredient = {}) => {
        const unit = ingredient.unit || 'g';
        const quantity = roundNumber((Number(ingredient.quantity) || 0) * scale, 2);
        const nutrition = nutritionFields.reduce((result, field) => {
          result[field] = roundNumber((Number(ingredient.nutrition?.[field]) || 0) * scale, 2);
          return result;
        }, {});
        return {
          foodName: ingredient.foodName || ingredient.foodSnapshot?.name || '原料',
          quantity,
          unit,
          quantityText: `${quantity}${unit}`,
          nutrition
        };
      })
    : [];

  return {
    isRecipe: true,
    recipeName,
    sourceLabel: '食谱',
    recipeExpanded: false,
    recipeIngredientRows
  };
}

function groupFoodIntakesByMeal(intakes = []) {
  if (!Array.isArray(intakes) || intakes.length === 0) return [];

  const groups = new Map();

  intakes.forEach((intake, index) => {
    if (!intake || intake.type === 'milk' || !intake.mealBatchId) return;

    const mealTime = intake.mealTime || intake.recordedAt || '--:--';
    const groupKey = intake.mealBatchId
      ? `meal:${intake.mealBatchId}`
      : `single:${intake._id || `${intake.foodId || intake.nameSnapshot || 'food'}_${index}`}`;

    if (!groups.has(groupKey)) {
      groups.set(groupKey, {
        id: groupKey,
        mealBatchId: intake.mealBatchId || '',
        mealLabel: intake.mealLabel || '食物记录',
        mealTime,
        sortKey: Number(String(mealTime).replace(':', '')) || 0,
        itemCount: 0,
        summary: {
          calories: 0,
          protein: 0,
          premiumProtein: 0,
          naturalProtein: 0,
          carbs: 0,
          fat: 0
        },
        completionCandidates: [],
        items: []
      });
    }

    const group = groups.get(groupKey);
    const nutrition = intake.nutrition || {};
    const naturalProtein = Number(
      intake.naturalProtein !== undefined && intake.naturalProtein !== null && intake.naturalProtein !== ''
        ? intake.naturalProtein
        : nutrition.naturalProtein
    ) || 0;
    const premiumSplit = resolveFoodIntakePremiumProteinSplit(intake, naturalProtein);
    const enrichedIntake = {
      ...intake,
      ...buildFoodIntakeDisplayFields(intake),
      ...buildRecipeIntakeDisplay(intake),
      mealGroupId: groupKey,
      displayKey: intake._id || intake.localId || `${groupKey}:${index}`,
      originalIndex: index
    };

    group.items.push(enrichedIntake);
    group.itemCount += 1;
    group.summary.calories += Number(nutrition.calories) || 0;
    group.summary.protein += Number(nutrition.protein) || 0;
    group.summary.premiumProtein += Number(premiumSplit.premiumProtein) || 0;
    if (premiumSplit.premiumProteinEstimated) group.summary.premiumProteinEstimated = true;
    group.summary.naturalProtein += naturalProtein;
    group.summary.carbs += Number(nutrition.carbs) || 0;
    group.summary.fat += Number(nutrition.fat) || 0;
    group.completionCandidates.push({
      completionPercent: enrichedIntake.completionPercent,
      hasValidCompletionPercent: enrichedIntake.hasValidCompletionPercent,
      hasPlannedQuantity: enrichedIntake.hasPlannedQuantity
    });
  });

  return Array.from(groups.values())
    .map(group => {
      const items = group.items.sort((a, b) => {
        const timeA = String(a.recordedAt || '').replace(':', '');
        const timeB = String(b.recordedAt || '').replace(':', '');
        return timeB.localeCompare(timeA);
      });
      const validCompletion = group.completionCandidates.find(candidate => candidate.hasValidCompletionPercent);
      const completionPercent = validCompletion ? validCompletion.completionPercent : 100;
      const hasPartialCompletion = !!validCompletion && completionPercent !== 100;
      const hasCompletionDisplay = !!validCompletion;
      const displayGroup = { ...group };
      delete displayGroup.completionCandidates;

      return {
        ...displayGroup,
        expanded: false,
        completionPercent,
        completionPercentText: hasCompletionDisplay ? `吃完 ${completionPercent}%` : '',
        hasCompletionDisplay,
        hasPartialCompletion,
        hasPlannedDifference: hasPartialCompletion || items.some(item => item.hasPlannedDifference),
        summary: (() => {
          const premiumProtein = roundNumber(group.summary.premiumProtein, 2);
          const naturalProtein = roundNumber(group.summary.naturalProtein, 2);
          const premiumRatio = naturalProtein > 0
            ? Math.round((premiumProtein / naturalProtein) * 100)
            : 0;
          return {
            calories: roundCalories(group.summary.calories),
            protein: roundNumber(group.summary.protein, 2),
            proteinText: formatProteinText(group.summary.protein),
            premiumProtein,
            premiumProteinText: (group.summary.premiumProteinEstimated ? '约' : '') + formatProteinText(premiumProtein),
            premiumRatio,
            showPremiumProtein: premiumProtein > 0 || !!group.summary.premiumProteinEstimated,
            carbs: roundNumber(group.summary.carbs, 2),
            fat: roundNumber(group.summary.fat, 2)
          };
        })(),
        items
      };
    })
    .sort((a, b) => b.sortKey - a.sortKey);
}

const LEGACY_RECIPE_GROUP_ID = 'legacy';

function getLegacyFoodIntakes(intakes = []) {
  if (!Array.isArray(intakes) || intakes.length === 0) return [];

  return intakes.reduce((result, intake, index) => {
    if (!intake || intake.type === 'milk' || intake.mealBatchId) return result;
    result.push({
      ...intake,
      ...buildRecipeIntakeDisplay(intake),
      displayKey: intake._id || intake.localId || `${LEGACY_RECIPE_GROUP_ID}:${index}`,
      originalIndex: index
    });
    return result;
  }, []);
}

function calculateMacroSummary(intakes = [], feedings = [], nutritionSettings = {}, treatmentRecords = []) {
  const summary = {
    calories: 0,
    protein: 0,
    naturalProtein: 0,
    specialProtein: 0,
    carbs: 0,
    fat: 0
  };

  (intakes || []).forEach(intake => {
    const nutrition = intake.nutrition || {};
    const protein = Number(nutrition.protein) || 0;
    const naturalProtein = typeof intake.naturalProtein === 'number'
      ? intake.naturalProtein
      : (intake.proteinSource === 'special' ? 0 : protein);
    const specialProtein = typeof intake.specialProtein === 'number'
      ? intake.specialProtein
      : (intake.proteinSource === 'special' ? protein : 0);

    summary.calories += Number(nutrition.calories) || 0;
    summary.protein += protein;
    summary.naturalProtein += naturalProtein;
    summary.specialProtein += specialProtein;
    summary.carbs += Number(nutrition.carbs) || 0;
    summary.fat += Number(nutrition.fat) || 0;
  });

  const v2Feedings = (feedings || []).filter(feeding => feeding?.isV2FeedingRecord && feeding.nutritionSummary);
  v2Feedings.forEach(feeding => {
    const nutrition = calculateMilkNutrition(feeding, nutritionSettings);
    summary.calories += nutrition.calories;
    summary.protein += nutrition.protein;
    summary.naturalProtein += nutrition.naturalProtein;
    summary.specialProtein += nutrition.specialProtein;
    summary.carbs += nutrition.carbs;
    summary.fat += nutrition.fat;
  });

  const legacyFeedings = (feedings || []).filter(feeding => !feeding?.isV2FeedingRecord);
  const milkTotals = aggregateMilkComponentTotals(legacyFeedings, nutritionSettings);

  if (milkTotals.breastVolume > 0) {
    const nutrition = calculateMilkNutrition({
      naturalMilkVolume: milkTotals.breastVolume,
      naturalMilkType: 'breast',
      specialMilkVolume: 0,
      specialMilkPowder: 0
    }, nutritionSettings);
    summary.calories += nutrition.calories;
    summary.protein += nutrition.protein;
    summary.naturalProtein += nutrition.naturalProtein;
    summary.specialProtein += nutrition.specialProtein;
    summary.carbs += nutrition.carbs;
    summary.fat += nutrition.fat;
  }

  if (milkTotals.formulaVolume > 0) {
    const nutrition = calculateMilkNutrition({
      naturalMilkVolume: milkTotals.formulaVolume,
      naturalMilkType: 'formula',
      formulaPowderWeight: milkTotals.formulaPowderWeight,
      specialMilkVolume: 0,
      specialMilkPowder: 0
    }, nutritionSettings);
    summary.calories += nutrition.calories;
    summary.protein += nutrition.protein;
    summary.naturalProtein += nutrition.naturalProtein;
    summary.specialProtein += nutrition.specialProtein;
    summary.carbs += nutrition.carbs;
    summary.fat += nutrition.fat;
  }

  if (milkTotals.specialVolume > 0) {
    const nutrition = calculateMilkNutrition({
      naturalMilkVolume: 0,
      naturalMilkType: 'breast',
      specialMilkVolume: milkTotals.specialVolume,
      specialMilkPowder: milkTotals.specialPowderWeight
    }, nutritionSettings);
    summary.calories += nutrition.calories;
    summary.protein += nutrition.protein;
    summary.naturalProtein += nutrition.naturalProtein;
    summary.specialProtein += nutrition.specialProtein;
    summary.carbs += nutrition.carbs;
    summary.fat += nutrition.fat;
  }

  summary.calories = roundCalories(summary.calories);
  summary.protein = roundNumber(summary.protein, 2);
  summary.naturalProtein = roundNumber(summary.naturalProtein, 2);
  summary.specialProtein = roundNumber(summary.specialProtein, 2);
  summary.carbs = roundNumber(summary.carbs, 2);
  summary.fat = roundNumber(summary.fat, 2);

  return mergeTreatmentIntoMacroSummary(summary, treatmentRecords);
}

function formatTimeFromDate(dateInput) {
  if (!dateInput) return '';
  if (typeof dateInput === 'string' && dateInput.includes(':')) {
    return dateInput;
  }
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (isNaN(date.getTime())) return '';
  const hours = date.getHours().toString().padStart(2, '0');
  const minutes = date.getMinutes().toString().padStart(2, '0');
  return `${hours}:${minutes}`;
}

function toDateKey(dateInput) {
  if (!dateInput) return '';
  if (typeof dateInput === 'string') {
    const trimmed = dateInput.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return trimmed;
    }
    const parsed = new Date(trimmed);
    if (!isNaN(parsed.getTime())) {
      return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`;
    }
    return '';
  }
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function buildDateTimeFromDateKey(dateKey, timeValue = '00:00') {
  const safeDateKey = toDateKey(dateKey);
  if (!safeDateKey) return null;
  const [year, month, day] = safeDateKey.split('-').map(Number);
  const [hours, minutes] = (timeValue || '00:00').split(':').map(Number);
  return new Date(
    year,
    month - 1,
    day,
    Number.isFinite(hours) ? hours : 0,
    Number.isFinite(minutes) ? minutes : 0,
    0
  );
}

function formatTreatmentRecords(records = []) {
  return formatTreatmentRecordsForDisplay(records);
}

function createCopyEntryId(prefix) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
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

  // Prefer the record that actually contains daily content; timestamps only break ties.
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
    const updatedDiff = getDateTimestamp(b?.updatedAt) - getDateTimestamp(a?.updatedAt);
    if (updatedDiff !== 0) return updatedDiff;
    const createdDiff = getDateTimestamp(b?.createdAt) - getDateTimestamp(a?.createdAt);
    if (createdDiff !== 0) return createdDiff;
    return getDateTimestamp(b?.date) - getDateTimestamp(a?.date);
  })[0];
}

function mergeBasicInfoFromRecords(records = []) {
  if (!Array.isArray(records) || records.length === 0) return {};
  return [...records]
    .sort((a, b) => {
      const completenessDiff = getBasicInfoCompleteness(b) - getBasicInfoCompleteness(a);
      if (completenessDiff !== 0) return completenessDiff;
      return getDateTimestamp(b?.updatedAt) - getDateTimestamp(a?.updatedAt);
    })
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

function mergeFeedingRecords(records = [], nutritionSettings = {}) {
  const primary = pickPrimaryFeedingRecord(records);
  if (!primary) return null;

  const mergedFeedings = records.flatMap(record => Array.isArray(record?.feedings) ? record.feedings : []);
  const mergedIntakes = dedupeIntakes(records.flatMap(record => Array.isArray(record?.intakes) ? record.intakes : []));
  const mergedBasicInfo = mergeBasicInfoFromRecords(records);
  const mergedSummary = calculateMacroSummary(mergedIntakes, mergedFeedings, nutritionSettings);

  return {
    ...primary,
    basicInfo: mergedBasicInfo,
    feedings: mergedFeedings,
    intakes: mergedIntakes,
    summary: mergedSummary
  };
}

function cloneV2FeedingForDate(feeding = {}, selectedDate, babyUid) {
  const startTime = feeding.startTime || formatTimeFromDate(feeding.startDateTime) || '00:00';
  const {
    _id,
    id,
    _openid,
    formattedStartTime,
    displayTime,
    milkSummaryItems,
    milkSummaryText,
    nutritionDisplay,
    naturalMilkType,
    naturalMilkVolume,
    totalMilkVolume,
    formulaPowderWeight,
    specialMilkVolume,
    specialMilkPowder,
    energyPowderWeight,
    isV2FeedingRecord,
    source,
    schemaVersion,
    recordType,
    status,
    createdAt,
    updatedAt,
    deletedAt,
    notes,
    futurePrerecordBatchId,
    ...rest
  } = feeding;

  return {
    ...rest,
    babyUid: babyUid || feeding.babyUid || '',
    date: selectedDate,
    startTime,
    endTime: feeding.endTime || '',
    startDateTime: buildDateTimeFromDateKey(selectedDate, startTime),
    endDateTime: null
  };
}

function getCopyableV2Feedings(records = []) {
  const seen = new Set();
  return records.filter((record) => {
    if (!hasFeedingComponents(record)) return false;
    const key = record._id || record.id || `${record.startTime || ''}:${JSON.stringify(record.formulaComponents || [])}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function getPreparedFeedingComponents(feeding) {
  return Array.isArray(feeding?.preparedComponents) ? feeding.preparedComponents : [];
}

function buildFeedingPrerecord(feeding, date) {
  const startTime = feeding.startTime || formatTimeFromDate(feeding.startDateTime) || '00:00';
  // 原日有剩奶时沿用冲配量，目标日可按实际摄入填写余量。
  const preparedComponents = getPreparedFeedingComponents(feeding);
  const formulaComponents = preparedComponents.length ? preparedComponents : feeding.formulaComponents;
  return {
    startTime,
    endTime: '',
    startDateTime: buildDateTimeFromDateKey(date, startTime),
    endDateTime: null,
    formulaComponents,
    nutritionSummary: buildNutritionSummary(formulaComponents)
  };
}

function buildFeedingCopyMonth(monthKey, firstMonth, lastMonth, describeDay) {
  const [year, month] = monthKey.split('-').map(Number);
  const firstWeekday = new Date(year, month - 1, 1).getDay();
  const dayCount = getDaysInMonth(year, month);
  // 两个页签始终保留六周，月外的空格只参与排版。
  const days = Array.from({ length: 42 }, (_, slot) => {
    const day = slot - firstWeekday + 1;
    if (day < 1 || day > dayCount) return { key: `blank-${slot}` };
    const date = `${monthKey}-${String(day).padStart(2, '0')}`;
    return { key: date, date, day, ...describeDay(date) };
  });
  return {
    month: monthKey,
    label: `${year}年${month}月`,
    canGoBack: !firstMonth || monthKey > firstMonth,
    canGoForward: monthKey < lastMonth,
    days
  };
}

function buildFeedingSourceCalendar(month, today, targetDate, recordedDates) {
  return buildFeedingCopyMonth(month, null, today.slice(0, 7), (date) => {
    if (date === targetDate) return { disabled: true, status: '当前日期' };
    if (date > today || !recordedDates) return { disabled: true };
    const available = recordedDates.has(date);
    return { disabled: !available, status: available ? '' : '无记录' };
  });
}

async function readFeedingCopySourceMonth(babyUid, month, today, targetDate) {
  const [year, monthNumber] = month.split('-').map(Number);
  const monthEnd = `${month}-${getDaysInMonth(year, monthNumber)}`;
  const records = await FeedingRecordV2Model.getRecordsForCopyCalendar(
    babyUid, `${month}-01`, today < monthEnd ? today : monthEnd
  );
  const dates = new Set(records.filter(hasFeedingComponents).map((record) => record.date));
  dates.delete(targetDate);
  return dates;
}

function buildFeedingImportFutureDays(today, sourceDate, previousDays = []) {
  const previousByDate = new Map(previousDays.map((day) => [day.date, day]));
  return Array.from({ length: FUTURE_PRERECORD_DAYS }, (_, index) => {
    const date = addDaysToDateKey(today, index + 1);
    const previous = previousByDate.get(date);
    const occupied = previous?.occupied ?? false;
    return {
      date,
      label: `${Number(date.slice(5, 7))}月${Number(date.slice(8))}日`,
      occupied,
      disabled: occupied || date === sourceDate,
      selected: previous?.selected ?? false
    };
  });
}

function buildFeedingFutureCalendar(month, futureDays, sourceDate, availabilityKnown) {
  const firstMonth = futureDays[0].date.slice(0, 7);
  const lastMonth = futureDays[futureDays.length - 1].date.slice(0, 7);
  const visibleMonth = month >= firstMonth && month <= lastMonth ? month : firstMonth;
  const byDate = new Map(futureDays.map((day) => [day.date, day]));
  return buildFeedingCopyMonth(visibleMonth, firstMonth, lastMonth, (date) => {
    if (date === sourceDate) return { disabled: true, status: '来源日期' };
    const day = byDate.get(date);
    if (!day || !availabilityKnown) return { disabled: true };
    return { disabled: day.disabled, status: day.occupied ? '已有记录' : '', selected: day.selected };
  });
}

function hasSameDateRange(first, second) {
  return first.length === second.length
    && first[0]?.date === second[0]?.date
    && first[first.length - 1]?.date === second[second.length - 1]?.date;
}

async function waitForFeedingImportWrites(writes) {
  const results = await Promise.allSettled(writes);
  const failure = results.find(({ status }) => status === 'rejected');
  if (failure) throw failure.reason;
}

function cloneIntakeForDate(intake = {}, openid = '') {
  const now = new Date();
  const {
    _id,
    createdAt,
    updatedAt,
    createdBy,
    notes,
    mealNote,
    ...rest
  } = intake;

  return {
    ...rest,
    _id: createCopyEntryId('intake'),
    recordedAt: intake.recordedAt || formatTime(now),
    createdAt: now,
    updatedAt: now,
    createdBy: openid || createdBy || ''
  };
}

function cloneMedicationForDate(record = {}, selectedDate, babyUid) {
  const now = new Date();
  const actualTime = record.actualTime || formatTimeFromDate(record.actualDateTime) || '00:00';
  const {
    _id,
    createdAt,
    updatedAt,
    actualDateTime,
    date,
    ...rest
  } = record;

  return {
    ...rest,
    babyUid: babyUid || record.babyUid || '',
    date: buildDateTimeFromDateKey(selectedDate, '00:00'),
    actualTime,
    actualDateTime: buildDateTimeFromDateKey(selectedDate, actualTime),
    createdAt: now,
    updatedAt: now
  };
}

function cloneTreatmentForDate(record = {}, selectedDate, babyUid) {
  const {
    _id,
    id,
    date,
    dateKey,
    startDateTime,
    createdAt,
    updatedAt,
    formattedStartTime,
    groupSummaryText,
    summaryText,
    ...rest
  } = record;

  return {
    ...rest,
    babyUid: babyUid || record.babyUid || '',
    date: selectedDate,
    startTime: record.startTime || formatTimeFromDate(startDateTime) || '00:00',
    groups: Array.isArray(record.groups) ? record.groups : []
  };
}

function calculateAgeInMonths(birthday, referenceDateStr) {
  if (!birthday) return null;
  const birthDate = new Date(birthday);
  if (isNaN(birthDate.getTime())) return null;
  const refDate = referenceDateStr ? new Date(referenceDateStr) : new Date();
  if (isNaN(refDate.getTime())) return null;
  let months = (refDate.getFullYear() - birthDate.getFullYear()) * 12 + (refDate.getMonth() - birthDate.getMonth());
  if (refDate.getDate() < birthDate.getDate()) {
    months -= 1;
  }
  return months < 0 ? 0 : months;
}

function isFutureDateKey(dateStr) {
  const target = toDateKey(dateStr);
  const today = toDateKey(new Date());
  if (!target || !today) return false;
  return target > today;
}

function addDaysToDateKey(dateKey, days) {
  const date = parseDateKey(dateKey);
  date.setDate(date.getDate() + days);
  return toDateKey(date);
}

function getFuturePrerecordEndDateKey(referenceDate = new Date()) {
  return addDaysToDateKey(toDateKey(referenceDate), FUTURE_PRERECORD_DAYS);
}

function isBeyondFuturePrerecordDate(dateStr) {
  const target = toDateKey(dateStr);
  const endDate = getFuturePrerecordEndDateKey(new Date());
  return !!target && target > endDate;
}

function parseDateKey(dateStr) {
  if (!dateStr) return new Date();
  const [year, month, day] = String(dateStr).split('-').map(Number);
  if ([year, month, day].some(Number.isNaN)) return new Date(dateStr);
  return new Date(year, month - 1, day);
}

function createDataRecordsPageConfig(options = {}) {
  return {
  recordSource: options.recordSource || 'legacy',
  data: {
    isV2RecordsPage: options.recordSource === 'v2',
    selectedDate: '',
    formattedSelectedDate: '', // 格式化后的日期显示
    dateList: [],
    feedingRecords: [],
    intakes: [],
    foodIntakes: [],
    foodMealGroups: [],
    legacyFoodIntakes: [],
    // 食物弹窗相关
    showFoodIntakeModal: false,
    showFoodIntakeExperimentModal: false,
    foodCatalog: [],
    foodCategories: [],
    categorizedFoods: {},
    filteredFoodOptions: [],
    filteredFoodOptionCount: 0,
    filteredFoodOptionRenderLimit: FOOD_OPTION_RENDER_BATCH,
    hasMoreFilteredFoodOptions: false,
    foodSearchQuery: '',
    foodModalMode: 'create',
    editingFoodIntakeId: '',
    editingFoodIntakeIndex: -1,
    newFoodIntake: {
      category: '',
      foodId: '',
      food: null,
      quantity: '',
      unit: '',
      nutritionPreview: null,
      proteinSource: 'natural',
      recordTime: ''
    },
    foodExperiment: {
      foodId: '',
      food: null,
      quantity: '',
      unit: '',
      nutritionPreview: null,
      recordTime: ''
    },
    foodExperimentSearchQuery: '',
    foodExperimentCategories: [],
    foodExperimentCategory: 'recent',
    foodExperimentStep: 'select',
    filteredFoodExperimentOptions: [],
    filteredFoodExperimentOptionCount: 0,
    foodExperimentRenderLimit: FOOD_OPTION_RENDER_BATCH,
    hasMoreFoodExperimentOptions: false,
    recentFoodOptions: [],
    intakeOverview: createEmptyIntakeOverview(),
    medicationRecords: [],
    treatmentRecords: [],
    groupedMedicationRecords: [], // 按药物名称分组的药物记录
    medicationStats: [],
    bowelRecords: [], // 排便记录
    groupedBowelRecords: [], // 按类型分组的排便记录
    bowelStats: createEmptyBowelStats(),
    waterRecords: [],
    sleepRecords: [],
    totalNaturalMilk: 0,
    totalSpecialMilk: 0,
    totalMilk: 0,
    goalKcalRange: {
      min: 0,
      max: 0
    },
    calorieGoalPerKgRange: {
      min: 0,
      max: 0,
      label: ''
    },
    caloriePerKg: '',
    dailyCaloriesTotal: 0,
    proteinSummaryDisplay: {
      natural: '0.00',
      special: '0.00',
      total: '0.00'
    },
    // 生长数据
    weight: '--',
    height: '--',
    headCircumference: '--',
    weightSource: 'empty',
    heightSource: 'empty',
    headCircumferenceSource: 'empty',
    naturalProteinCoefficientInput: '',
    specialProteinCoefficientInput: '',
    // 蛋白质系数
    naturalProteinCoefficient: '', // 天然蛋白系数 g/kg
    specialProteinCoefficient: '', // 特殊蛋白系数 g/kg
    // 日历相关数据
    showCalendarPicker: false,
    calendarYear: new Date().getFullYear(),
    calendarMonth: new Date().getMonth() + 1,
    calendarDays: [],
    copyCalendarContext: null,
    feedingImport: null,
    dayMarkPresets: DAY_MARK_PRESETS,
    dayMarkColors: DAY_MARK_COLORS,
    dayMarks: [],
    showDayMarksSheet: false,
    showDayMarkForm: false,
    dayMarkFormMode: 'add',
    editingDayMarkId: '',
    dayMarkForm: {
      label: '',
      presetKey: '',
      color: '',
      note: '',
      time: ''
    },
    dayMarkFormPreviewText: '',
    dayMarkCanSave: false,
    isSelectedToday: true,
    // 滚动相关
    currentDateId: '',
    selectedDateIndex: 0,
    isSelectedFuture: false,
    isReturning: false,
    showAddFeedingModal: false,
    showAddMedicationModal: false,
    // 新增记录相关
    newFeeding: {
      startTime: '',
      naturalMilkVolume: '',
      naturalMilkType: 'breast',
      totalVolume: '',
      specialMilkVolume: 0,
      specialMilkPowder: 0
    },
    newFeedingDisplay: null,
    newMedication: {
      name: '',
      dosage: '',
      unit: '',
      time: '',
      notes: ''
    },
    selectedMedicationIndex: 0,
    // 编辑相关
    showEditFeedingModal: false,
    showEditMedicationModal: false,
    editingFeedingIndex: -1,
    editingMedicationIndex: -1,
    editingFeeding: null,
    editingFeedingDisplay: null,
    editingMedication: null,
    // 其他
    medications: [], // 药物配置列表
    showDeleteConfirm: false,
    deleteConfirmMessage: '',
    deleteType: '', // 'feeding' 或 'medication'
    deleteIndex: -1,
    deleteRecordId: '', // 药物记录的ID
    todayFullDate: '', // 今日完整日期（年月日）
    babyInfo: null, // 存储宝宝基本信息
    isDataLoading: false, // 新增数据加载状态
    scrollTimer: null, // 滚动定时器
    dateRangeLength: 30, // 显示最近30天记录
    // 配奶参数设置
    nutritionSettings: null,
    needsNutritionSetup: false,
    promptingNutrition: false,
    hasShownNutritionPrompt: false,
    totalBreastMilkKcal: 0,
    totalSpecialMilkKcal: 0,
    macroSummary: {
      calories: 0,
      protein: 0,
      naturalProtein: 0,
      specialProtein: 0,
      carbs: 0,
      fat: 0
    },
    macroRatios: {
      protein: 0,
      carbs: 0,
      fat: 0
    },
    fatRatioRangeText: '',
    showFatRatioPopup: false,
    fatRatioPopupLines: [
      '0-6月: 45%-50%',
      '>6月: 35%-40%',
      '1-2岁: 30%-35%',
      '>6岁: 25%-30%'
    ],
    activeTab: 'feeding',
    recordTabPrefs: normalizeRecordTabsPreference(),
    recordTabs: [],
    showRecordTabCustomizeSheet: false,
    customizeDraftPrefs: null,
    customizeRecordTabs: [],
    loadedRecordTabs: {},
    loadingRecordTabs: {},
    summaryPreview: buildDataRecordsSummaryPreview({ isV2RecordsPage: options.recordSource === 'v2' }),
    activeMetricInfoLabel: '',
    activeMetricInfoTitle: '',
    activeMetricInfoLines: [],
    showBasicInfoModal: false,
    isSavingBasicInfo: false,
    editingField: '',
    editingLabel: '',
    editingUnit: '',
    editBasicInfoValue: ''
  },

  // 显示食物摄入弹窗
  async showFoodIntakeModal(options = {}) {
    if (options && options.currentTarget) {
      options = options.currentTarget.dataset || {};
    }
    const preferredCategory = options.category || options.preferredCategory || '';
    await this.loadFoodCatalog();
    const catalog = this.getFoodCatalog();
    if (!catalog.length) {
      wx.showToast({
        title: '请先前往“我的-食物管理”添加食物',
        icon: 'none'
      });
      return;
    }
    const categories = this.data.foodCategories.length > 0 ? this.data.foodCategories : ['婴幼儿辅食'];
    let defaultCategory = preferredCategory || categories[0];
    let foodsInCategory = catalog.filter(food => (food.category || '婴幼儿辅食') === defaultCategory);
    let defaultOptions = foodsInCategory.length > 0 ? foodsInCategory : catalog;
    let defaultFood = defaultOptions[0] || null;
    if (!defaultFood) {
      wx.showToast({ title: '暂无可用食物，请先添加', icon: 'none' });
      return;
    }
    const recordTime = formatTime(new Date());
    this.setData({
      'newFoodIntake.category': defaultCategory,
      'newFoodIntake.foodId': defaultFood?._id || '',
      'newFoodIntake.food': defaultFood || null,
      'newFoodIntake.quantity': '',
      'newFoodIntake.unit': this._getFoodUnit(defaultFood),
      'newFoodIntake.nutritionPreview': null,
      'newFoodIntake.proteinSource': defaultFood?.proteinSource || 'natural',
      'newFoodIntake.recordTime': recordTime,
      foodModalMode: 'create',
      editingFoodIntakeId: '',
      editingFoodIntakeIndex: -1,
      foodSearchQuery: '',
      filteredFoodOptions: [],
      filteredFoodOptionCount: 0,
      filteredFoodOptionRenderLimit: FOOD_OPTION_RENDER_BATCH,
      hasMoreFilteredFoodOptions: false,
      showFoodIntakeModal: true
    }, () => {
      this.filterFoodOptions('');
    });
  },

  hideFoodIntakeModal() {
    this.setData({
      showFoodIntakeModal: false,
      newFoodIntake: {
        category: '',
        foodId: '',
        food: null,
        quantity: '',
        unit: '',
        nutritionPreview: null,
        proteinSource: 'natural',
        recordTime: ''
      },
      foodSearchQuery: '',
      filteredFoodOptions: [],
      filteredFoodOptionCount: 0,
      filteredFoodOptionRenderLimit: FOOD_OPTION_RENDER_BATCH,
      hasMoreFilteredFoodOptions: false,
      foodModalMode: 'create',
      editingFoodIntakeId: '',
      editingFoodIntakeIndex: -1
    }, () => {
      this.filterFoodOptions('');
    });
  },

  async showFoodIntakeExperimentModal() {
    await this.loadFoodCatalog();
    if (!this.getFoodCatalog().length) {
      wx.showToast({
        title: '请先前往“我的-食物管理”添加食物',
        icon: 'none'
      });
      return;
    }
    const recordTime = formatTime(new Date());
    this.setData({
      foodExperiment: {
        foodId: '',
        food: null,
        quantity: '',
        unit: '',
        nutritionPreview: null,
        recordTime: recordTime
      },
      foodExperimentSearchQuery: '',
      foodExperimentStep: 'select',
      filteredFoodExperimentOptions: [],
      filteredFoodExperimentOptionCount: 0,
      foodExperimentRenderLimit: FOOD_OPTION_RENDER_BATCH,
      hasMoreFoodExperimentOptions: false,
      showFoodIntakeExperimentModal: true
    }, () => {
      this.loadRecentFoodOptions().then(() => {
        this.initFoodExperimentCategories(true);
        this.filterFoodExperimentOptions('');
      });
    });
  },

  navigateToMealEditor() {
    const selectedDate = this.data.selectedDate || this.formatDate(new Date());
    wx.navigateTo({
      url: `/pkg-records/meal-editor/index?date=${selectedDate}&from=records`
    });
  },

  getMilkFeedingEditorPath() {
    return '/pkg-milk/milk-feeding-editor-v2/index';
  },

  navigateToMilkFeedingEditor() {
    const selectedDate = this.data.selectedDate || this.formatDate(new Date());
    const editorPath = this.getMilkFeedingEditorPath();
    wx.navigateTo({
      url: `${editorPath}?mode=create&source=records&date=${selectedDate}`
    });
  },

  navigateToMilkFeedingEditorForEdit(e) {
    const index = (e.detail && e.detail.index !== undefined) ? e.detail.index : e.currentTarget?.dataset?.index;
    if (index === undefined || index === null || index < 0) return;
    const selectedDate = this.data.selectedDate || this.formatDate(new Date());
    const editorPath = this.getMilkFeedingEditorPath();
    const targetRecord = (this.data.feedingRecords || [])[index] || {};
    const targetRecordId = targetRecord._id || targetRecord.id || e.detail?.id || '';
    const recordIdParam = targetRecordId ? `&recordId=${encodeURIComponent(targetRecordId)}` : '';
    wx.navigateTo({
      url: `${editorPath}?mode=edit&source=records&date=${selectedDate}&index=${encodeURIComponent(index)}${recordIdParam}`
    });
  },

  navigateToTreatmentRecord() {
    const selectedDate = this.data.selectedDate || this.formatDate(new Date());
    wx.navigateTo({
      url: `/pkg-records/treatment-record/index?date=${selectedDate}`
    });
  },

  openEditTreatmentRecord(e) {
    const recordId = e.currentTarget?.dataset?.recordId || e.detail?.recordId;
    const selectedDate = this.data.selectedDate || this.formatDate(new Date());
    if (!recordId) return;
    wx.navigateTo({
      url: `/pkg-records/treatment-record/index?id=${encodeURIComponent(recordId)}&date=${selectedDate}`
    });
  },

  navigateToBowelRecord() {
    const selectedDate = this.data.selectedDate || this.formatDate(new Date());
    wx.navigateTo({
      url: `/pkg-records/bowel-record/index?date=${selectedDate}`
    });
  },

  openEditBowelRecord(e) {
    const recordId = e.currentTarget?.dataset?.recordId || e.detail?.recordId;
    const selectedDate = this.data.selectedDate || this.formatDate(new Date());
    if (!recordId) return;
    wx.navigateTo({
      url: `/pkg-records/bowel-record/index?id=${encodeURIComponent(recordId)}&date=${selectedDate}`
    });
  },

  navigateToWaterRecord() {
    const selectedDate = this.data.selectedDate || this.formatDate(new Date());
    wx.navigateTo({
      url: `/pkg-records/water-record/index?date=${selectedDate}`
    });
  },

  openEditWaterRecord(e) {
    const recordId = e.currentTarget?.dataset?.recordId || e.detail?.recordId;
    const selectedDate = this.data.selectedDate || this.formatDate(new Date());
    if (!recordId) return;
    wx.navigateTo({
      url: `/pkg-records/water-record/index?id=${encodeURIComponent(recordId)}&date=${selectedDate}`
    });
  },

  async deleteWaterRecord(e) {
    const recordId = e.currentTarget?.dataset?.recordId || e.detail?.recordId;
    if (!recordId) return;
    wx.showModal({
      title: '删除喝水记录',
      content: '确认删除这条喝水记录吗？',
      success: async (res) => {
        if (!res.confirm) return;
        try {
          wx.showLoading({ title: '删除中...' });
          const result = await WaterRecordModel.delete(recordId);
          if (!result.success) {
            throw new Error(result.message || '删除失败');
          }
          wx.hideLoading();
          wx.showToast({ title: '已删除', icon: 'success' });
          await this.fetchDailyRecords(this.data.selectedDate, { silent: true });
        } catch (error) {
          wx.hideLoading();
          wx.showToast({ title: error.message || '删除失败', icon: 'none' });
        }
      }
    });
  },

  navigateToSleepRecord() {
    const selectedDate = this.data.selectedDate || this.formatDate(new Date());
    wx.navigateTo({
      url: `/pkg-records/sleep-record/index?date=${selectedDate}`
    });
  },

  openEditSleepRecord(e) {
    const recordId = e.currentTarget?.dataset?.recordId || e.detail?.recordId;
    const selectedDate = this.data.selectedDate || this.formatDate(new Date());
    if (!recordId) return;
    wx.navigateTo({
      url: `/pkg-records/sleep-record/index?id=${encodeURIComponent(recordId)}&date=${selectedDate}`
    });
  },

  async deleteSleepRecord(e) {
    const recordId = e.currentTarget?.dataset?.recordId || e.detail?.recordId;
    if (!recordId) return;
    wx.showModal({
      title: '删除睡眠记录',
      content: '确认删除这条睡眠记录吗？',
      success: async (res) => {
        if (!res.confirm) return;
        try {
          wx.showLoading({ title: '删除中...' });
          const result = await SleepRecordModel.delete(recordId);
          if (!result.success) {
            throw new Error(result.message || '删除失败');
          }
          wx.hideLoading();
          wx.showToast({ title: '已删除', icon: 'success' });
          await this.fetchDailyRecords(this.data.selectedDate, { silent: true });
        } catch (error) {
          wx.hideLoading();
          wx.showToast({ title: error.message || '删除失败', icon: 'none' });
        }
      }
    });
  },

  deleteTreatmentRecord(e) {
    const recordId = e.currentTarget?.dataset?.recordId || e.detail?.recordId;
    if (!recordId) return;
    wx.showModal({
      title: '删除治疗记录',
      content: '确认删除这条治疗记录吗？',
      success: async (res) => {
        if (!res.confirm) return;
        try {
          wx.showLoading({ title: '删除中...' });
          const result = await TreatmentRecordModel.delete(recordId);
          if (!result.success) {
            throw new Error(result.message || '删除失败');
          }
          wx.hideLoading();
          wx.showToast({ title: '已删除', icon: 'success' });
          await this.fetchDailyRecords(this.data.selectedDate, { silent: true });
        } catch (error) {
          wx.hideLoading();
          console.error('删除治疗记录失败:', error);
          wx.showToast({ title: error.message || '删除失败', icon: 'none' });
        }
      }
    });
  },

  navigateToMealGroupEditor(e) {
    const mealBatchId = e.currentTarget.dataset.mealBatchId;
    const selectedDate = this.data.selectedDate || this.formatDate(new Date());
    if (!mealBatchId) return;
    wx.navigateTo({
      url: `/pkg-records/meal-editor/index?date=${selectedDate}&from=records&mealBatchId=${encodeURIComponent(mealBatchId)}`
    });
  },

  onRecipeHeaderAction(e) {
    const detail = e.detail || {};
    this.toggleRecipeIngredients({
      currentTarget: {
        dataset: {
          groupId: detail.groupId || '',
          itemId: detail.itemId || ''
        }
      }
    });
  },

  toggleRecipeIngredients(e) {
    const dataset = e.currentTarget?.dataset || {};
    const detail = e.detail || {};
    const groupId = dataset.groupId || detail.groupId || '';
    const itemId = dataset.itemId || detail.itemId || '';
    if (!groupId || !itemId) return;

    if (groupId === LEGACY_RECIPE_GROUP_ID) {
      const legacyFoodIntakes = (this.data.legacyFoodIntakes || []).map(item => (
        item.displayKey === itemId
          ? { ...item, recipeExpanded: !item.recipeExpanded }
          : item
      ));
      this.setData({ legacyFoodIntakes });
      return;
    }

    const foodMealGroups = (this.data.foodMealGroups || []).map(group => {
      if (group.id !== groupId) return group;
      return {
        ...group,
        items: (group.items || []).map(item => (
          item.displayKey === itemId
            ? { ...item, recipeExpanded: !item.recipeExpanded }
            : item
        ))
      };
    });
    this.setData({ foodMealGroups });
  },

  async deleteMealGroup(e) {
    const { mealBatchId, mealLabel, itemCount } = e.currentTarget.dataset || {};
    if (!mealBatchId) {
      wx.showToast({ title: '餐次不存在', icon: 'none' });
      return;
    }

    const label = mealLabel || '本顿食物';
    const count = Number(itemCount) || 0;
    const remainingIntakes = (this.data.intakes || []).filter(item => item.mealBatchId !== mealBatchId);
    if (remainingIntakes.length === (this.data.intakes || []).length) {
      wx.showToast({ title: '未找到可删除的食物', icon: 'none' });
      return;
    }

    wx.showModal({
      title: '确认删除',
      content: `确定要删除${label}${count ? `（${count}项食物）` : ''}吗？`,
      success: async (res) => {
        if (!res.confirm) return;
        try {
          wx.showLoading({ title: '删除中...' });
          if (this.isV2RecordsSource()) {
            await FoodIntakeRecordModel.deleteMealBatch(getBabyUid(), this.data.selectedDate, mealBatchId, {
              operatorOpenid: wx.getStorageSync('openid') || ''
            });
            await DailySummaryV2Model.markDirty(getBabyUid(), this.data.selectedDate);
            wx.hideLoading();
            wx.showToast({ title: '本顿已删除', icon: 'success' });
            await this.fetchDailyRecords(this.data.selectedDate, { silent: true });
            return;
          }

          const db = wx.cloud.database();
          const updatedSummary = calculateMacroSummary(remainingIntakes, this.data.feedings, this.data.nutritionSettings || {}, this.data.treatmentRecords || []);
          const updatedOverview = calculateIntakeOverview(this.data.feedings || [], remainingIntakes, this.data.weight, this.data.nutritionSettings || {}, this.data.treatmentRecords || []);

          if (this.data.recordId) {
            const mutationBabyUid = getBabyUid();
            await db.collection('feeding_records').doc(this.data.recordId).update({
              data: {
                intakes: remainingIntakes,
                summary: updatedSummary,
                updatedAt: db.serverDate()
              }
            });
            invalidateSearchForBaby(mutationBabyUid, 'legacy_intake_deleted');
          }

          this.setData({
            intakes: remainingIntakes,
            foodIntakes: remainingIntakes.filter(item => item.type !== 'milk'),
            foodMealGroups: groupFoodIntakesByMeal(remainingIntakes.filter(item => item.type !== 'milk')),
            legacyFoodIntakes: getLegacyFoodIntakes(remainingIntakes.filter(item => item.type !== 'milk')),
            macroSummary: updatedSummary,
            macroRatios: this.computeMacroRatios(updatedSummary),
            intakeOverview: updatedOverview
          });

          wx.hideLoading();
          wx.showToast({ title: '本顿已删除', icon: 'success' });
          await this.fetchDailyRecords(this.data.selectedDate, { silent: true });
        } catch (error) {
          console.error('删除本顿食物失败:', error);
          wx.hideLoading();
          wx.showToast({ title: '删除失败', icon: 'none' });
        }
      }
    });
  },

  hideFoodIntakeExperimentModal() {
    this.setData({
      showFoodIntakeExperimentModal: false,
      foodExperiment: {
        foodId: '',
        food: null,
        quantity: '',
        unit: '',
        nutritionPreview: null,
        recordTime: ''
      },
      foodExperimentSearchQuery: '',
      foodExperimentCategories: [],
      foodExperimentCategory: 'recent',
      foodExperimentStep: 'select',
      filteredFoodExperimentOptions: [],
      filteredFoodExperimentOptionCount: 0,
      foodExperimentRenderLimit: FOOD_OPTION_RENDER_BATCH,
      hasMoreFoodExperimentOptions: false,
      foodModalMode: 'create',
      editingFoodIntakeId: '',
      editingFoodIntakeIndex: -1,
      recentFoodOptions: []
    });
  },

  initFoodExperimentCategories(preserveSelection = false) {
    const catalog = this.getFoodCatalog();
    const categorySet = new Set();
    catalog.forEach(food => {
      if (food.category) categorySet.add(food.category);
    });
    const categories = Array.from(categorySet)
      .sort((a, b) => a.localeCompare(b))
      .map(category => ({ value: category, label: category }));
    const list = [{ value: 'recent', label: '最近' }, ...categories];
    const current = preserveSelection ? (this.data.foodExperimentCategory || '') : '';
    const availableValues = new Set(list.map(item => item.value));
    const nextCategory = current && availableValues.has(current) ? current : 'recent';
    this.setData({
      foodExperimentCategories: list,
      foodExperimentCategory: nextCategory
    });
  },

  getRecentFoodExperimentOptions(limit = MAX_RECENT_FOODS) {
    return (this.data.recentFoodOptions || []).slice(0, limit);
  },

  async loadRecentFoodOptions() {
    const babyUid = getBabyUid();
    if (!babyUid) return;
    try {
      const db = wx.cloud.database();
      const recordRes = await db.collection('feeding_records')
        .where({ babyUid })
        .orderBy('date', 'desc')
        .limit(30)
        .get();
      const catalog = this.getFoodCatalog();
      const foodMap = new Map(catalog.map(food => [food._id, food]));
      const result = [];
      const seen = new Set();
      for (const record of recordRes.data || []) {
        const intakes = record?.intakes || [];
        for (const intake of intakes) {
          if (!intake || intake.type === 'milk') continue;
          const foodId = intake.foodId;
          if (!foodId || seen.has(foodId)) continue;
          const food = foodMap.get(foodId);
          if (!food) continue;
          seen.add(foodId);
          result.push(food);
          if (result.length >= MAX_RECENT_FOODS) break;
        }
        if (result.length >= MAX_RECENT_FOODS) break;
      }
      this.setData({ recentFoodOptions: result });
    } catch (error) {
      console.error('加载最近食物失败:', error);
      this.setData({ recentFoodOptions: [] });
    }
  },

  filterFoodExperimentOptions(query = this.data.foodExperimentSearchQuery || '', options = {}) {
    const normalized = (query || '').trim().toLowerCase();
    const catalog = this.getFoodCatalog();
    const currentCategory = this.data.foodExperimentCategory || 'recent';
    let baseList = [];

    if (normalized) {
      baseList = catalog;
    } else if (currentCategory === 'recent') {
      baseList = this.getRecentFoodExperimentOptions();
      if (!baseList.length) {
        this.loadRecentFoodOptions().then(() => {
          this.filterFoodExperimentOptions(query);
        });
        return;
      }
    } else {
      baseList = catalog.filter(food => (food.category || '').toString().trim() === currentCategory);
    }

    const filtered = normalized
      ? baseList.filter(food => {
          const name = (food.name || '').toLowerCase();
          const category = (food.category || '').toLowerCase();
          const alias = (food.aliasText || '').toLowerCase();
          return name.includes(normalized) || category.includes(normalized) || alias.includes(normalized);
        })
      : baseList;

    const renderLimit = options.append
      ? (Number(this.data.foodExperimentRenderLimit) || FOOD_OPTION_RENDER_BATCH) + FOOD_OPTION_RENDER_BATCH
      : FOOD_OPTION_RENDER_BATCH;
    const nextLimit = Math.min(renderLimit, filtered.length);
    this.setData({
      filteredFoodExperimentOptions: filtered.slice(0, nextLimit),
      filteredFoodExperimentOptionCount: filtered.length,
      foodExperimentRenderLimit: nextLimit,
      hasMoreFoodExperimentOptions: nextLimit < filtered.length
    });
  },

  onFoodExperimentSearchInput(e) {
    const query = e.detail.value || '';
    this.setData({ foodExperimentSearchQuery: query });
    this.filterFoodExperimentOptions(query);
  },

  loadMoreFoodExperimentOptions() {
    if (!this.data.hasMoreFoodExperimentOptions) return;
    this.filterFoodExperimentOptions(this.data.foodExperimentSearchQuery || '', { append: true });
  },

  onFoodExperimentCategorySelect(e) {
    const { category } = e.detail;
    if (!category) return;
    this.setData({
      foodExperimentCategory: category,
      'foodExperiment.foodId': '',
      'foodExperiment.food': null,
      'foodExperiment.quantity': '',
      'foodExperiment.unit': '',
      'foodExperiment.nutritionPreview': null
    }, () => {
      this.filterFoodExperimentOptions(this.data.foodExperimentSearchQuery || '');
    });
  },

  onFoodExperimentFoodSelect(e) {
    const { id } = e.detail;
    const selectedFood = this.getFoodById(id);
    if (!selectedFood) return;
    this.setData({
      'foodExperiment.foodId': selectedFood._id,
      'foodExperiment.food': selectedFood,
      'foodExperiment.quantity': '',
      'foodExperiment.unit': this._getFoodUnit(selectedFood),
      'foodExperiment.nutritionPreview': null,
      'foodExperiment.recordTime': this.data.foodExperiment.recordTime || formatTime(new Date())
    });
  },

  confirmFoodExperimentSelection() {
    if (!this.data.foodExperiment.foodId) {
      wx.showToast({ title: '请选择食物', icon: 'none' });
      return;
    }
    this.setData({ foodExperimentStep: 'form' });
  },

  backToFoodExperimentSelection() {
    this.setData({ foodExperimentStep: 'select' });
  },

  handleFoodExperimentFormCancel() {
    const isEdit = this.data.foodModalMode === 'edit' && this.data.editingFoodIntakeId;
    if (isEdit) {
      this.hideFoodIntakeExperimentModal();
      return;
    }
    this.backToFoodExperimentSelection();
  },

  onFoodExperimentQuantityInput(e) {
    const quantity = e.detail.value;
    this.setData({
      'foodExperiment.quantity': quantity
    }, () => {
      this.updateFoodExperimentPreview();
    });
  },

  updateFoodExperimentPreview() {
    const { food, quantity } = this.data.foodExperiment;
    if (!food || !quantity) {
      this.setData({ 'foodExperiment.nutritionPreview': null });
      return;
    }
    const numQuantity = parseFloat(quantity);
    if (isNaN(numQuantity) || numQuantity <= 0) {
      this.setData({ 'foodExperiment.nutritionPreview': null });
      return;
    }
    const nutritionPreview = FoodModel.calculateNutrition(food, numQuantity);
    this.setData({ 'foodExperiment.nutritionPreview': nutritionPreview });
  },

  onFoodExperimentRecordTimeChange(e) {
    this.setData({
      'foodExperiment.recordTime': e.detail.value
    });
  },

  async saveFoodIntakeExperiment() {
    const { foodId, food, quantity, recordTime, nutritionPreview } = this.data.foodExperiment;
    if (!foodId || !food) {
      wx.showToast({ title: '请选择食物', icon: 'none' });
      return;
    }
    const unit = this._getFoodUnit(food);
    const isEdit = this.data.foodModalMode === 'edit' && this.data.editingFoodIntakeId;
    this.setData({
      newFoodIntake: {
        category: food.category || '',
        foodId: foodId,
        food: food,
        quantity: quantity,
        unit: unit,
        nutritionPreview: nutritionPreview,
        proteinSource: food.proteinSource || 'natural',
        recordTime: recordTime
      },
      ...(isEdit ? {} : {
        foodModalMode: 'create',
        editingFoodIntakeId: '',
        editingFoodIntakeIndex: -1
      })
    }, async () => {
      await this.saveFoodIntake();
      this.hideFoodIntakeExperimentModal();
    });
  },

  openFoodManage() {
    wx.navigateTo({
      url: '/pkg-milk/food-management/index'
    });
  },

  buildSlimFoodCatalogItem(food = {}) {
    const nutritionBasis = food.nutritionBasis || {
      quantity: food.baseQuantity || 100,
      unit: food.baseUnit || (food.isLiquid ? 'ml' : 'g')
    };
    const nutritionPerBasis = food.nutritionPerBasis || food.nutritionPer100g || food.nutritionPerUnit || {};

    return {
      _id: food._id || '',
      name: food.name || '',
      category: food.category || '婴幼儿辅食',
      categoryLevel1: food.categoryLevel1 || food.category || '婴幼儿辅食',
      categoryLevel2: food.categoryLevel2 || '',
      baseUnit: nutritionBasis.unit || food.baseUnit || 'g',
      baseQuantity: Number(nutritionBasis.quantity || food.baseQuantity) || 100,
      nutritionBasis: {
        quantity: Number(nutritionBasis.quantity || food.baseQuantity) || 100,
        unit: nutritionBasis.unit || food.baseUnit || 'g'
      },
      nutritionPerBasis: {
        calories: Number(nutritionPerBasis.calories) || 0,
        protein: Number(nutritionPerBasis.protein) || 0,
        carbs: Number(nutritionPerBasis.carbs) || 0,
        fat: Number(nutritionPerBasis.fat) || 0,
        fiber: Number(nutritionPerBasis.fiber) || 0,
        sodium: Number(nutritionPerBasis.sodium) || 0
      },
      nutritionPerUnit: {
        calories: Number(nutritionPerBasis.calories) || 0,
        protein: Number(nutritionPerBasis.protein) || 0,
        carbs: Number(nutritionPerBasis.carbs) || 0,
        fat: Number(nutritionPerBasis.fat) || 0,
        fiber: Number(nutritionPerBasis.fiber) || 0,
        sodium: Number(nutritionPerBasis.sodium) || 0
      },
      proteinSource: food.proteinSource || 'natural',
      proteinQuality: food.proteinQuality || '',
      proteinComposition: food.proteinComposition || null,
      proteinSplit: food.proteinSplit || null,
      milkType: food.milkType || '',
      nutritionSource: food.nutritionSource || '',
      sourceType: food.sourceType || (food.isSystem ? 'system' : 'user_custom'),
      sourceSystemFoodId: food.sourceSystemFoodId || '',
      sourceFoodCode: food.sourceFoodCode || '',
      isSystem: !!food.isSystem,
      isLiquid: !!food.isLiquid || String(nutritionBasis.unit || '').toLowerCase() === 'ml',
      aliasText: food.aliasText || '',
      sourceLabel: food.sourceLabel || this.getFoodSourceLabel(food)
    };
  },

  getFoodCatalog() {
    return Array.isArray(this._foodCatalog) ? this._foodCatalog : (this.data.foodCatalog || []);
  },

  getFoodById(foodId) {
    if (!foodId) return null;
    if (this._foodCatalogById && this._foodCatalogById.has(foodId)) {
      return this._foodCatalogById.get(foodId);
    }
    return this.getFoodCatalog().find(food => food._id === foodId) || null;
  },

  async loadFoodCatalog() {
    try {
      const babyUid = getBabyUid();
      const remoteFoods = await FoodModel.getAvailableFoods(babyUid, {
        preferLocalSystemIndex: true
      });
      const combinedFoods = (remoteFoods || [])
        .filter(item => !!item && !!item._id)
        .map(food => {
          const normalizedCategory = this.normalizeFoodCategoryValue(
            food.category || food.categoryLevel1
          );
          const aliasText = food.aliasText ||
            (Array.isArray(food.alias) ? food.alias.join(' / ') : (food.alias || ''));
          return {
            ...food,
            category: normalizedCategory,
            categoryLevel1: normalizedCategory,
            categoryLevel2: food.categoryLevel2 || '',
            isSystem: !!food.isSystem,
            aliasText,
            sourceLabel: this.getFoodSourceLabel(food)
          };
        });

      const categorySet = new Set();
      combinedFoods.forEach(food => {
        categorySet.add(food.category || '婴幼儿辅食');
      });

      const slimFoods = combinedFoods.map(food => this.buildSlimFoodCatalogItem(food));
      const foodCategories = Array.from(categorySet).sort((a, b) => a.localeCompare(b));
      this._foodCatalog = slimFoods;
      this._foodCatalogById = new Map(slimFoods.map(food => [food._id, food]));

      this.setData({
        foodCatalog: [],
        categorizedFoods: {},
        foodCategories
      }, () => {
        this.filterFoodOptions(this.data.foodSearchQuery || '');
        this.loadRecentFoodOptions();
      });
    } catch (error) {
      console.error('加载食物库失败:', error);
      this._foodCatalog = [];
      this._foodCatalogById = new Map();
      this.setData({
        foodCatalog: [],
        foodCategories: [],
        categorizedFoods: {}
      }, () => {
        this.filterFoodOptions(this.data.foodSearchQuery || '');
      });
    }
  },

  normalizeFoodCategoryValue(category) {
    const text = (category || '').toString().trim();
    if (!text) return '婴幼儿辅食';
    const lower = text.toLowerCase();
    if (lower === 'milk' || text === '奶类') return '乳类及制品';
    if (lower === 'food') return '主食及谷薯';
    if (text === '辅食') return '婴幼儿辅食';
    return text;
  },

  _getFoodUnit(food) {
    if (!food) return 'g';
    return food.nutritionBasis?.unit || food.baseUnit || (food.isLiquid ? 'ml' : 'g');
  },

  getFoodSourceLabel(food = {}) {
    if (food.isSystem) return '系统';
    if (food.isSystemSnapshot || food.sourceType === 'user_override') return '系统修订';
    return '我的';
  },

  filterFoodOptions(query = this.data.foodSearchQuery || '', options = {}) {
    const normalized = (query || '').trim().toLowerCase();
    const catalog = this.getFoodCatalog();
    const filtered = normalized
      ? catalog.filter(food => {
          const name = (food.name || '').toLowerCase();
          const category = (food.category || '').toLowerCase();
          const alias = (food.aliasText || '').toLowerCase();
          return name.includes(normalized) || category.includes(normalized) || alias.includes(normalized);
        })
      : catalog;
    const renderLimit = options.append
      ? (Number(this.data.filteredFoodOptionRenderLimit) || FOOD_OPTION_RENDER_BATCH) + FOOD_OPTION_RENDER_BATCH
      : FOOD_OPTION_RENDER_BATCH;
    const nextLimit = Math.min(renderLimit, filtered.length);
    this.setData({
      filteredFoodOptions: filtered.slice(0, nextLimit),
      filteredFoodOptionCount: filtered.length,
      filteredFoodOptionRenderLimit: nextLimit,
      hasMoreFilteredFoodOptions: nextLimit < filtered.length
    });
  },

  onFoodSearchInput(e) {
    const value = e.detail.value || '';
    this.setData({ foodSearchQuery: value });
    this.filterFoodOptions(value);
  },

  loadMoreFilteredFoodOptions() {
    if (!this.data.hasMoreFilteredFoodOptions) return;
    this.filterFoodOptions(this.data.foodSearchQuery || '', { append: true });
  },

  onFoodSelect(e) {
    const id = e.currentTarget.dataset.id;
    const selectedFood = this.getFoodById(id);
    if (!selectedFood) return;
    this.setData({
      'newFoodIntake.category': selectedFood.category || '',
      'newFoodIntake.foodId': selectedFood._id,
      'newFoodIntake.food': selectedFood,
      'newFoodIntake.quantity': '',
      'newFoodIntake.unit': this._getFoodUnit(selectedFood),
      'newFoodIntake.nutritionPreview': null,
      'newFoodIntake.proteinSource': selectedFood.proteinSource || 'natural'
    });
  },

  onFoodQuantityInput(e) {
    const quantity = e.detail.value;
    this.setData({
      'newFoodIntake.quantity': quantity
    }, () => {
      const { food } = this.data.newFoodIntake;
      const numQuantity = parseFloat(quantity);
      if (!food || isNaN(numQuantity) || numQuantity <= 0) {
        this.setData({ 'newFoodIntake.nutritionPreview': null });
        return;
      }
      const nutritionPreview = FoodModel.calculateNutrition(food, numQuantity);
      this.setData({ 'newFoodIntake.nutritionPreview': nutritionPreview });
    });
  },

  onFoodRecordTimeChange(e) {
    this.setData({
      'newFoodIntake.recordTime': e.detail.value
    });
  },

  async openEditFoodModal(e) {
    const { index, id } = e.currentTarget.dataset;
    const foodIntakes = this.data.foodIntakes || [];
    let targetIndex = typeof index === 'number' ? index : -1;
    if (id) {
      const foundIndex = foodIntakes.findIndex(item => item._id === id);
      if (foundIndex !== -1) {
        targetIndex = foundIndex;
      }
    }
    const target = foodIntakes[targetIndex];
    if (!target) {
      wx.showToast({ title: '记录不存在', icon: 'none' });
      return;
    }
    await this.loadFoodCatalog();
    const catalogFood = this.getFoodById(target.foodId);
    const selectedFood = target.foodSnapshot?.proteinQuality === 'mixed' ? {
      ...target.foodSnapshot, _id: target.foodId || '',
      baseUnit: target.foodSnapshot.nutritionBasis?.unit || target.unit || 'g',
      baseQuantity: target.foodSnapshot.nutritionBasis?.quantity || 100
    } : catalogFood || {
      _id: target.foodId || '',
      name: target.nameSnapshot,
      baseUnit: target.unit || 'g',
      category: target.category || '',
      proteinSource: target.proteinSource || 'natural',
      proteinQuality: target.proteinQuality || '',
      milkType: target.milkType || '',
      nutritionSource: target.milkType ? 'babySettings' : '',
      aliasText: target.aliasText || ''
    };
    const recordTime = target.recordedAt || formatTime(new Date());
    this.setData({
      foodModalMode: 'edit',
      editingFoodIntakeId: target._id,
      editingFoodIntakeIndex: targetIndex,
      foodExperiment: {
        foodId: selectedFood._id,
        food: selectedFood,
        quantity: target.quantity,
        unit: target.unit || this._getFoodUnit(selectedFood),
        nutritionPreview: target.nutrition ? withProteinNutritionDisplay(target.nutrition) : null,
        recordTime: recordTime
      },
      foodExperimentSearchQuery: '',
      foodExperimentStep: 'form',
      foodExperimentCategory: (selectedFood.category || target.category || '').toString().trim() || 'recent',
      showFoodIntakeExperimentModal: true
    }, () => {
      this.initFoodExperimentCategories(true);
      this.filterFoodExperimentOptions('');
    });
  },

  // 迁移/回滚辅助：旧 intakes 里食物的唯一标识优先 _id，否则用组合键兜底。
  legacyIntakeKey(intake = {}) {
    if (intake._id) return `id:${intake._id}`;
    return [
      intake.mealBatchId || '',
      intake.foodId || '',
      intake.recordedAt || intake.mealTime || '',
      intake.quantity || '',
      intake.nameSnapshot || ''
    ].join('|');
  },

  // 迁移/回滚辅助：从旧 feeding_records 文档的 intakes 数组中移除匹配的食物。
  async deleteLegacyFoodIntakes(targets = []) {
    const db = wx.cloud.database();
    const byDoc = new Map();
    (targets || []).forEach(item => {
      const docId = item && item.legacyRecordId;
      if (!docId) return;
      if (!byDoc.has(docId)) byDoc.set(docId, []);
      byDoc.get(docId).push(item);
    });

    if (byDoc.size === 0) {
      throw new Error('未找到食物所属的旧记录');
    }

    for (const [docId, items] of byDoc.entries()) {
      const res = await db.collection('feeding_records').doc(docId).get();
      const record = res.data || {};
      const intakes = Array.isArray(record.intakes) ? record.intakes : [];
      const removeKeys = new Set(items.map(item => this.legacyIntakeKey(item)));
      const remaining = intakes.filter(intake => !removeKeys.has(this.legacyIntakeKey(intake)));
      await db.collection('feeding_records').doc(docId).update({
        data: {
          intakes: remaining,
          updatedAt: db.serverDate()
        }
      });
      invalidateSearchForBaby(record.babyUid, 'legacy_intake_deleted');
    }
  },

  async deleteFoodIntake(e) {
    const { index, id } = e.currentTarget.dataset;
    const foodIntakes = this.data.foodIntakes || [];
    let targetIndex = typeof index === 'number' ? index : -1;
    if (id) {
      const foundIndex = foodIntakes.findIndex(item => item._id === id);
      if (foundIndex !== -1) {
        targetIndex = foundIndex;
      }
    }
    const target = foodIntakes[targetIndex];
    if (!target) {
      wx.showToast({ title: '记录不存在', icon: 'none' });
      return;
    }
    wx.showModal({
      title: '确认删除',
      content: `确定要删除 ${target.nameSnapshot || '该食物'} 记录吗？`,
      success: async (res) => {
        if (!res.confirm) return;
        try {
          wx.showLoading({ title: '删除中...' });
          if (this.isV2RecordsSource()) {
            await FoodIntakeRecordModel.softDeleteFoodIntake(target._id, {
              babyUid: getBabyUid(),
              operatorOpenid: wx.getStorageSync('openid') || ''
            });
            await DailySummaryV2Model.markDirty(getBabyUid(), this.data.selectedDate);
            wx.hideLoading();
            wx.showToast({ title: '已删除', icon: 'success' });
            await this.fetchDailyRecords(this.data.selectedDate, { silent: true });
            return;
          }

          const db = wx.cloud.database();
          const remainingIntakes = (this.data.intakes || []).filter(item => item._id !== target._id);
          const updatedSummary = calculateMacroSummary(remainingIntakes, this.data.feedings, this.data.nutritionSettings || {}, this.data.treatmentRecords || []);
          const updatedOverview = calculateIntakeOverview(this.data.feedings || [], remainingIntakes, this.data.weight, this.data.nutritionSettings || {}, this.data.treatmentRecords || []);
          if (this.data.recordId) {
            const mutationBabyUid = getBabyUid();
            await db.collection('feeding_records').doc(this.data.recordId).update({
              data: {
                intakes: remainingIntakes,
                summary: updatedSummary,
                updatedAt: db.serverDate()
              }
            });
            invalidateSearchForBaby(mutationBabyUid, 'legacy_intake_deleted');
          }
          this.setData({
            intakes: remainingIntakes,
            foodIntakes: remainingIntakes.filter(item => item.type !== 'milk'),
            foodMealGroups: groupFoodIntakesByMeal(remainingIntakes.filter(item => item.type !== 'milk')),
            legacyFoodIntakes: getLegacyFoodIntakes(remainingIntakes.filter(item => item.type !== 'milk')),
            macroSummary: updatedSummary,
            macroRatios: this.computeMacroRatios(updatedSummary),
            intakeOverview: updatedOverview
          });
          wx.hideLoading();
          wx.showToast({ title: '已删除', icon: 'success' });
          await this.fetchDailyRecords(this.data.selectedDate, { silent: true });
        } catch (error) {
          console.error('删除食物记录失败:', error);
          wx.hideLoading();
          wx.showToast({ title: '删除失败', icon: 'none' });
        }
      }
    });
  },

  toggleFoodMealGroup(e) {
    const { id } = e.currentTarget.dataset || {};
    if (!id) return;

    const nextGroups = (this.data.foodMealGroups || []).map(group => (
      group.id === id ? { ...group, expanded: !group.expanded } : group
    ));

    this.setData({ foodMealGroups: nextGroups });
  },

  async saveFoodIntake() {
    const { foodId, food, quantity, recordTime, nutritionPreview, proteinSource } = this.data.newFoodIntake;
    if (!foodId || !food) {
      wx.showToast({ title: '请选择食物', icon: 'none' });
      return;
    }
    const numQuantity = parseFloat(quantity);
    if (isNaN(numQuantity) || numQuantity <= 0) {
      wx.showToast({ title: '请输入有效的重量', icon: 'none' });
      return;
    }
    const babyUid = getBabyUid();
    if (!babyUid) {
      wx.showToast({ title: '未找到宝宝信息', icon: 'none' });
      return;
    }
    let nutrition = nutritionPreview || FoodModel.calculateNutrition(food, numQuantity);
    const protein = Number(nutrition.protein) || 0;
    let naturalProtein = protein;
    let specialProtein = 0;
    if (proteinSource === 'special') {
      specialProtein = protein;
      naturalProtein = 0;
    } else if (proteinSource === 'mixed' && food.proteinSplit) {
      const naturalRatio = Number(food.proteinSplit.natural) || 0;
      const specialRatio = Number(food.proteinSplit.special) || 0;
      const totalRatio = naturalRatio + specialRatio || 1;
      naturalProtein = protein * (naturalRatio / totalRatio);
      specialProtein = protein * (specialRatio / totalRatio);
    }
    const categoryValue = (food.category && String(food.category).trim()) || '';
    const foodType = 'food';
    const isMilk = foodType === 'milk';
    const now = new Date();
    const recordTimeValue = recordTime || formatTime(now);
    const proteinQuality = food.proteinQuality || '';
    const intake = {
      _id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      type: isMilk ? 'milk' : 'food',
      foodType: foodType,
      category: categoryValue || (isMilk ? '奶类' : '辅食'),
      foodId: foodId,
      foodSnapshot: FoodModel.buildFoodSnapshot(food),
      nameSnapshot: food.name,
      unit: food.baseUnit || 'g',
      quantity: numQuantity,
      proteinSource,
      proteinQuality,
      sourceType: food.sourceType || (food.isSystem ? 'system' : 'user_custom'),
      nutrition: normalizeFoodNutritionValues({
        calories: roundCalories(Number(nutrition.calories) || 0),
        protein: roundNumber(Number(nutrition.protein) || 0, 2),
        naturalProtein: roundNumber(naturalProtein, 2),
        specialProtein: roundNumber(specialProtein, 2),
        carbs: roundNumber(Number(nutrition.carbs) || 0, 2),
        fat: roundNumber(Number(nutrition.fat) || 0, 2),
        fiber: roundNumber(Number(nutrition.fiber) || 0, 2),
        sodium: roundNumber(Number(nutrition.sodium) || 0, 2)
      }),
      naturalProtein: roundNumber(naturalProtein, 2),
      specialProtein: roundNumber(specialProtein, 2),
      milkType: food.milkType || '',
      recordedAt: recordTimeValue,
      createdAt: now,
      updatedAt: now,
      createdBy: wx.getStorageSync('openid') || ''
    };

    const isEdit = this.data.foodModalMode === 'edit' && this.data.editingFoodIntakeId;
    try {
      wx.showLoading({ title: '保存中...' });
      const foodIntakePayload = {
        ...intake,
        babyUid,
        date: this.data.selectedDate,
        foodName: food.name,
        time: recordTimeValue,
        source: 'data_records_v2',
        operatorOpenid: wx.getStorageSync('openid') || ''
      };
      if (isEdit) {
        await FoodIntakeRecordModel.updateFoodIntake(this.data.editingFoodIntakeId, foodIntakePayload);
      } else {
        await FoodIntakeRecordModel.createFoodIntake(foodIntakePayload);
      }
      await DailySummaryV2Model.markDirty(babyUid, this.data.selectedDate);
      wx.hideLoading();
      wx.showToast({ title: isEdit ? '修改成功' : '添加成功', icon: 'success' });
      this.loadRecentFoodOptions();
      this.hideFoodIntakeModal();
      await this.fetchDailyRecords(this.data.selectedDate, { silent: true });
    } catch (error) {
      console.error('保存食物摄入失败:', error);
      wx.hideLoading();
      wx.showToast({ title: '保存失败', icon: 'none' });
    }
  },

  onLoad: function() {
    if (require('../../utils/elderMode').guardNormalPage()) return;
    // 确保云环境已初始化
    if (!wx.cloud) {
      console.error('请使用 2.2.3 或以上的基础库以使用云能力');
    } else {
      wx.cloud.init({
        traceUser: true,
      });
    }

    // 获取并格式化今天的日期
    const today = new Date();
    const formattedDate = this.formatDate(today);
    const selectedIndex = this.initDateList(today);

    // 格式化今日完整日期显示（年月日）
    const todayFullDate = `${today.getFullYear()}年${today.getMonth() + 1}月${today.getDate()}日`;

    this.setData({
      selectedDate: formattedDate,
      formattedSelectedDate: this.formatDisplayDate(formattedDate),
      currentDateId: `date-${selectedIndex}`,
      selectedDateIndex: selectedIndex,
      todayFullDate: todayFullDate,
      isSelectedToday: true,
      isSelectedFuture: false
    });
    this.applyRecordTabBar(loadRecordTabsPreference(), this.data.activeTab);

    this.initCalendar(today.getFullYear(), today.getMonth() + 1);

    // 等待应用初始化完成后再加载数据
    this.initializePage(formattedDate);
  },

  applyRecordTabBar(prefs, activeTab = this.data.activeTab) {
    const bar = buildRecordTabBar(prefs, activeTab || 'feeding');
    this.setData({
      recordTabPrefs: bar.prefs,
      recordTabs: bar.visibleTabs
    });
    return bar;
  },

  async initializePage(formattedDate) {
    this._initializingRecords = true;
    try {
      wx.showLoading({ title: '加载中...', mask: true });

      await waitForAppInitialization();

      const hasPermission = await checkUserPermission();
      if (!hasPermission) {
        wx.showModal({
          title: '权限不足',
          content: '您没有权限访问此页面，请重新登录',
          showCancel: false,
          success: () => {
            wx.reLaunch({ url: '/pages/role-selection/index' });
          }
        });
        return;
      }

      // 初始化完成后再加载数据
      // 先加载宝宝信息（含生日），保证年龄段热卡系数区间能按当前宝宝年龄匹配（v2 模式同样需要）
      await this.getBabyInfo();
      if (!this.isV2RecordsSource()) {
        await this.loadNutritionSettings();
      }
      // 复用初始化期间的全屏 loading，等数据真正加载完成再关闭（silent 避免重复开关 loading）
      this.consumeSearchLocator();
      await this.fetchDailyRecords(this.data.selectedDate || formattedDate, { silent: true });
      await this.refreshDayMarkIndicators();
    } catch (error) {
      console.error('data-records 初始化失败:', error);
    } finally {
      this._initializingRecords = false;
      if (!this._dailyRecordsLoading) wx.hideLoading();
      this.maybeOpenDayMarkFormFromFlag();
    }
  },

  onShow: async function() {
    if (require('../../utils/elderMode').guardNormalPage()) return;
    require('../../utils/feedback').refreshUnreadSilently();
    const fromSearch = this.consumeSearchLocator();
    if (this._initializingRecords) return;
    if (!this.data.selectedDate) {
      return;
    }
    if (!fromSearch && this.consumeSkipNextOnShowRefresh(this.data.selectedDate)) {
      this.maybeOpenDayMarkFormFromFlag();
      return;
    }
    if (!this.data.babyInfo) {
      await this.getBabyInfo();
    }
    if (!this.isV2RecordsSource()) {
      await this.loadNutritionSettings();
    }
    await this.fetchDailyRecords(this.data.selectedDate);
    this.maybeOpenDayMarkFormFromFlag();
  },

  consumeSearchLocator() {
    const app = getApp(); const locator = app.globalData && app.globalData.pendingSearchLocator;
    if (!locator) return false;
    app.globalData.pendingSearchLocator = null;
    const context = currentContext();
    if (locator.babyUid !== context.babyUid || locator.accountKey !== context.accountKey || Date.now() - locator.createdAt > 300000 || !/^\d{4}-\d{2}-\d{2}$/.test(locator.date || '')) {
      wx.showToast({ title: '搜索定位已失效，请重新搜索', icon: 'none' }); return false;
    }
    const index = this.initDateList(parseDateKey(locator.date));
    this.setData({ selectedDate: locator.date, formattedSelectedDate: this.formatDisplayDate(locator.date), selectedDateIndex: index, currentDateId: index >= 0 ? `date-${index}` : '', isSelectedToday: locator.date === this.formatDate(new Date()), isSelectedFuture: isFutureDateKey(locator.date) });
    this.initCalendar(Number(locator.date.slice(0, 4)), Number(locator.date.slice(5, 7)));
    wx.showToast({ title: '已打开对应日期，请查看当日记录', icon: 'none' }); return true;
  },

  maybeOpenDayMarkFormFromFlag() {
    const app = getApp();
    if (!app.globalData || !app.globalData.pendingOpenDayMarkForm) return;
    app.globalData.pendingOpenDayMarkForm = false;
    const tryOpen = (retries) => {
      if (this.data.selectedDate && this.getDayMarkBabyUid()) {
        this.openDayMarkForm();
        return;
      }
      if (retries <= 0) return;
      if (this._openDayMarkFormTimer) clearTimeout(this._openDayMarkFormTimer);
      this._openDayMarkFormTimer = setTimeout(() => tryOpen(retries - 1), 200);
    };
    tryOpen(15);
  },

  consumeSkipNextOnShowRefresh(dateStr) {
    if (!this._skipNextOnShowRefreshForDate) return false;
    const shouldSkip = this._skipNextOnShowRefreshForDate === dateStr;
    this._skipNextOnShowRefreshForDate = '';
    return shouldSkip;
  },

  markSkipNextOnShowRefresh(dateStr, options = {}) {
    if (options.skipNextOnShowRefresh === true) {
      this._skipNextOnShowRefreshForDate = dateStr;
    }
  },

  onShareAppMessage() {
    return {
      title: '柠檬宝宝喂养记录',
      path: '/pages/role-selection/index',
      imageUrl: '/images/LemonLogo.png'
    };
  },

  // 初始化快速选择日期列表
  initDateList: function(baseDate = new Date()) {
    const selectedDate = baseDate instanceof Date ? new Date(baseDate) : parseDateKey(baseDate);
    const today = parseDateKey(this.formatDate(new Date()));
    const msPerDay = 24 * 60 * 60 * 1000;
    const selectedDateKey = this.formatDate(selectedDate);
    const todayKey = this.formatDate(today);
    const dayOffsetFromToday = Math.floor((selectedDate.getTime() - today.getTime()) / msPerDay);
    const daysToToday = Math.max(0, -dayOffsetFromToday);
    const baseRangeLength = this.data.dateRangeLength || 30;
    const historyRangeLength = Math.max(baseRangeLength - 1, daysToToday);
    const futureRangeLength = FUTURE_PRERECORD_DAYS;
    const dateList = [];
    
    // 顶部快捷日期条沿用原来的“新日期在左”顺序：未来 7 天 -> 今天 -> 历史日期。
    for (let offset = futureRangeLength; offset >= -historyRangeLength; offset -= 1) {
      const date = new Date(today);
      date.setDate(today.getDate() + offset);
      dateList.push({
        id: `date-${dateList.length}`,
        date: this.formatDate(date),
        day: date.getDate(),
        month: date.getMonth() + 1,
        weekday: getWeekday(date),
        isToday: this.formatDate(date) === todayKey,
        isFuture: this.formatDate(date) > todayKey
      });
    }
    
    this.setData({ dateList });
    this.refreshDayMarkIndicators(undefined, dateList);
    const selectedIndex = futureRangeLength - dayOffsetFromToday;
    if (selectedDateKey > getFuturePrerecordEndDateKey(today)) {
      return 0;
    }
    return Math.min(Math.max(selectedIndex, 0), Math.max(dateList.length - 1, 0));
  },

  // 初始化日历数据
  initCalendar: function(year, month) {
    const firstDay = new Date(year, month - 1, 1).getDay(); // 这个月第一天是星期几
    const daysInMonth = getDaysInMonth(year, month);
    const daysInPrevMonth = getDaysInMonth(year, month - 1);
    
    const calendarDays = [];
    
    // 上个月的日期
    for (let i = 0; i < firstDay; i++) {
      const day = daysInPrevMonth - firstDay + i + 1;
      const date = new Date(year, month - 2, day);
      calendarDays.push({
        day,
        date: this.formatDate(date),
        isCurrentMonth: false,
        isToday: this.formatDate(date) === this.formatDate(new Date())
      });
    }
    
    // 当前月的日期
    for (let i = 1; i <= daysInMonth; i++) {
      const date = new Date(year, month - 1, i);
      calendarDays.push({
        day: i,
        date: this.formatDate(date),
        isCurrentMonth: true,
        isToday: this.formatDate(date) === this.formatDate(new Date())
      });
    }
    
    // 补充下个月的日期，让日历呈现6行7列的形式
    const totalDays = 42; // 6行7列
    const remainingDays = totalDays - calendarDays.length;
    for (let i = 1; i <= remainingDays; i++) {
      const date = new Date(year, month, i);
      calendarDays.push({
        day: i,
        date: this.formatDate(date),
        isCurrentMonth: false,
        isToday: this.formatDate(date) === this.formatDate(new Date())
      });
    }
    
    this.setData({
      calendarYear: year,
      calendarMonth: month,
      calendarDays
    }, () => {
      this.refreshCalendarDayMarks(calendarDays);
    });
  },

  // 格式化日期为YYYY-MM-DD形式
  formatDate: function(date) {
    const year = date.getFullYear();
    const month = (date.getMonth() + 1).toString().padStart(2, '0');
    const day = date.getDate().toString().padStart(2, '0');
    return `${year}-${month}-${day}`;
  },
  
  // 格式化日期为更易读的显示形式，如"2023年5月21日 星期日"
  formatDisplayDate: function(dateStr) {
    if (!dateStr) return '';

    const parts = dateStr.split('-').map(Number);
    if (parts.length < 3 || parts.some(Number.isNaN)) {
      return dateStr;
    }

    const [year, month, day] = parts;
    const date = new Date(year, month - 1, day);
    const weekday = ['日', '一', '二', '三', '四', '五', '六'][date.getDay()];

    return `${year}年${month}月${day}日 星期${weekday}`;
  },

  // 格式化时间为HH:mm
  formatTime: function(dateObj) {
    if (!dateObj) return '';
    
    // 确保传入的是Date对象
    const date = dateObj instanceof Date ? dateObj : new Date(dateObj);
    
    // 检查日期是否有效
    if (isNaN(date.getTime())) {
      console.error('无效的日期:', dateObj);
      return '';
    }
    
    const hours = date.getHours().toString().padStart(2, '0');
    const minutes = date.getMinutes().toString().padStart(2, '0');
    return `${hours}:${minutes}`;
  },

  // 日期选择相关方法
  onDateSelected: function(e) {
    const selectedDate = e.currentTarget.dataset.date;
    const index = e.currentTarget.dataset.index || 0;
    
    this.setData({ 
      selectedDate,
      formattedSelectedDate: this.formatDisplayDate(selectedDate),
      selectedDateIndex: index,
      currentDateId: `date-${index}`,
      isSelectedToday: selectedDate === this.formatDate(new Date()),
      isSelectedFuture: isFutureDateKey(selectedDate)
    });
    
    this.fetchDailyRecords(selectedDate);
  },

  // 添加日期项点击处理函数
  onDateItemClick: function(e) {
    this.onDateSelected(e);
  },

  showCalendar: function() {
    this.setData({
      showCalendarPicker: true,
      copyCalendarContext: null
    });
  },

  async consolidateFeedingRecords(records = []) {
    if (!Array.isArray(records) || records.length === 0) {
      return records && records.length > 0 ? records[0] : null;
    }

    // 校验 babyUid 一致性，过滤掉不属于当前宝宝的记录
    const app = getApp();
    const currentBabyUid = app.globalData.babyUid || wx.getStorageSync('baby_uid');
    const safeRecords = currentBabyUid
      ? records.filter(r => r.babyUid === currentBabyUid)
      : records;

    if (safeRecords.length === 0) {
      return null;
    }
    if (safeRecords.length === 1) {
      return safeRecords[0];
    }

    return mergeFeedingRecords(safeRecords, this.data.nutritionSettings || {});
  },

  openCopyCalendar(type, feedingImport = null) {
    const configMap = {
      feeding: {
        hasSource: () => true,
        emptyText: '',
        label: '喂奶记录'
      },
      food: {
        hasSource: () => true,
        emptyText: '',
        label: '食物记录'
      },
      medication: {
        hasSource: () => true,
        emptyText: '',
        label: '用药记录'
      },
      treatment: {
        hasSource: () => true,
        emptyText: '',
        label: '治疗记录'
      }
    };

    const config = configMap[type];
    if (!config) return;

    if (!config.hasSource()) {
      wx.showToast({ title: config.emptyText, icon: 'none' });
      return;
    }

    if (!feedingImport) {
      const selectedDate = this.data.selectedDate || this.formatDate(new Date());
      const [year, month] = selectedDate.split('-').map(Number);
      this.initCalendar(year, month);
    }
    this.setData({
      showCalendarPicker: true,
      feedingImport,
      copyCalendarContext: {
        type,
        label: config.label
      }
    });
  },

  onCopyFeedingToDate() {
    if (this.data.feedingImport?.saving) return;
    const babyUid = getBabyUid();
    if (!babyUid) {
      wx.showToast({ title: '未找到宝宝信息', icon: 'none' });
      return;
    }
    const today = this.formatDate(new Date());
    const date = this.data.selectedDate || today;
    const displayDate = this.formatDisplayDate(date).split(' ')[0];
    const sourceMonth = (date > today ? today : date).slice(0, 7);
    this._feedingImportSession = { babyUid };
    this.openCopyCalendar('feeding', {
      mode: 'past',
      date,
      dateLabel: date.slice(0, 4) === today.slice(0, 4) ? displayDate.replace(/^\d+年/, '') : displayDate,
      pastDate: '',
      sourceCalendar: buildFeedingSourceCalendar(sourceMonth, today, date),
      sourceLoading: true,
      sourceLoadError: false,
      futureDays: [],
      futureCalendar: null,
      selectedCount: 0,
      loading: false,
      loadError: false,
      saving: false
    });
    return this.loadFeedingImportSourceDates({ findRecentIfEmpty: true });
  },

  switchFeedingImportMode(e) {
    const state = this.data.feedingImport;
    const mode = e.currentTarget.dataset.mode;
    if (!state || state.saving || !['past', 'future'].includes(mode) || mode === state.mode) return;
    if (mode === 'future') return this.loadFeedingImportFutureDays(true);
    this.setData({ 'feedingImport.mode': 'past' });
  },

  async loadFeedingImportSourceDates({ month, findRecentIfEmpty = false } = {}) {
    const session = this._feedingImportSession;
    const state = this.data.feedingImport;
    if (!session || !state || state.mode !== 'past') return;

    const today = this.formatDate(new Date());
    let sourceMonth = month || state.sourceCalendar.month;
    // 翻月、关闭后重开时，只接受当前月份的查询结果。
    const request = { month: sourceMonth, findRecentIfEmpty };
    session.sourceDatesRequest = request;
    this.setData({
      'feedingImport.sourceCalendar': buildFeedingSourceCalendar(sourceMonth, today, state.date),
      'feedingImport.sourceLoading': true,
      'feedingImport.sourceLoadError': false
    });
    const isCurrent = () => this._feedingImportSession === session && session.sourceDatesRequest === request;
    try {
      let dates = await readFeedingCopySourceMonth(session.babyUid, sourceMonth, today, state.date);
      if (!isCurrent()) return;
      if (!dates.size && findRecentIfEmpty) {
        const recentDate = await FeedingRecordV2Model.findLatestCopyableFeedingDate(session.babyUid, today, state.date);
        if (!isCurrent()) return;
        if (recentDate) {
          sourceMonth = recentDate.slice(0, 7);
          dates = await readFeedingCopySourceMonth(session.babyUid, sourceMonth, today, state.date);
          if (!isCurrent()) return;
        }
      }
      const pastDate = this.data.feedingImport.pastDate;
      this.setData({
        'feedingImport.sourceCalendar': buildFeedingSourceCalendar(sourceMonth, today, state.date, dates),
        'feedingImport.sourceLoading': false,
        'feedingImport.pastDate': dates.has(pastDate) ? pastDate : ''
      });
    } catch (error) {
      console.error('加载喂奶来源日期失败：', error);
      if (isCurrent()) {
        this.setData({ 'feedingImport.sourceLoading': false, 'feedingImport.sourceLoadError': true });
      }
    }
  },

  retryFeedingImportSourceDates() {
    const state = this.data.feedingImport;
    if (state?.sourceLoadError && !state.saving) {
      return this.loadFeedingImportSourceDates(this._feedingImportSession?.sourceDatesRequest);
    }
  },

  moveFeedingImportMonth(e) {
    const state = this.data.feedingImport;
    const offset = Number(e.currentTarget.dataset.offset);
    if (!state || state.saving) return;
    const isPast = state.mode === 'past';
    const calendar = isPast ? state.sourceCalendar : state.futureCalendar;
    if (!calendar || (isPast ? state.sourceLoading : state.loading)) return;
    if (!((offset === -1 && calendar.canGoBack) || (offset === 1 && calendar.canGoForward))) return;
    const [year, month] = calendar.month.split('-').map(Number);
    const nextMonth = this.formatDate(new Date(year, month - 1 + offset, 1)).slice(0, 7);
    if (isPast) return this.loadFeedingImportSourceDates({ month: nextMonth });
    this.setData({
      'feedingImport.futureCalendar': buildFeedingFutureCalendar(nextMonth, state.futureDays, state.date, !state.loadError)
    });
  },

  async loadFeedingImportFutureDays(openFutureTab = false) {
    const session = this._feedingImportSession;
    const state = this.data.feedingImport;
    if (!session || !state) return;
    if (state.loading) {
      if (openFutureTab) this.setData({ 'feedingImport.mode': 'future' });
      return;
    }
    const today = this.formatDate(new Date());
    const days = buildFeedingImportFutureDays(today, state.date, state.futureDays);
    const calendar = buildFeedingFutureCalendar(state.futureCalendar?.month, days, state.date, false);
    this.setData({
      'feedingImport.mode': openFutureTab ? 'future' : state.mode,
      'feedingImport.futureDays': days,
      'feedingImport.futureCalendar': calendar,
      'feedingImport.futureRangeLabel': `${days[0].label}至${days[days.length - 1].label}`,
      'feedingImport.loading': true,
      'feedingImport.loadError': false
    });
    try {
      const records = await FeedingRecordV2Model.getRecordsForCopyCalendar(
        session.babyUid, days[0].date, days[days.length - 1].date
      );
      const occupiedDates = new Set(records.map((record) => record.date));
      const futureDays = days.map((day) => {
        const occupied = occupiedDates.has(day.date);
        const disabled = occupied || day.date === state.date;
        return {
          ...day,
          occupied,
          disabled,
          selected: !disabled && day.selected
        };
      });
      if (this._feedingImportSession !== session) return;
      this.setData({
        'feedingImport.futureDays': futureDays,
        'feedingImport.futureCalendar': buildFeedingFutureCalendar(calendar.month, futureDays, state.date, true),
        'feedingImport.selectedCount': futureDays.filter((day) => day.selected).length,
        'feedingImport.loading': false
      });
    } catch (error) {
      console.error('加载未来喂奶日期失败：', error);
      if (this._feedingImportSession === session) {
        this.setData({ 'feedingImport.loadError': true, 'feedingImport.loading': false });
      }
    }
  },

  retryFeedingImportFutureDays() {
    if (!this.data.feedingImport?.saving) return this.loadFeedingImportFutureDays();
  },

  selectFeedingImportDay(e) {
    const state = this.data.feedingImport;
    if (!state || state.saving) return;
    const date = e.currentTarget.dataset.date;
    const isPast = state.mode === 'past';
    const calendar = isPast ? state.sourceCalendar : state.futureCalendar;
    if (isPast ? state.sourceLoading || state.sourceLoadError : state.loading || state.loadError) return;
    if (!date || !calendar?.days.some((day) => day.date === date && !day.disabled)) return;
    if (isPast) {
      this.setData({ 'feedingImport.pastDate': date });
      return;
    }
    const futureDays = state.futureDays.map((day) => day.date === date ? { ...day, selected: !day.selected } : day);
    this.setData({
      'feedingImport.futureDays': futureDays,
      'feedingImport.futureCalendar': buildFeedingFutureCalendar(calendar.month, futureDays, state.date, true),
      'feedingImport.selectedCount': futureDays.filter((day) => day.selected).length
    });
  },

  async confirmFeedingImport() {
    const session = this._feedingImportSession;
    const state = this.data.feedingImport;
    if (!session || !state || state.saving) return;
    if (session.babyUid !== getBabyUid() || state.date !== this.data.selectedDate) {
      this.hideCalendar();
      wx.showToast({ title: '查看日期或宝宝已变更', icon: 'none' });
      return;
    }
    const isPast = state.mode === 'past';
    if (isPast
      ? (state.sourceLoading || state.sourceLoadError || !state.sourceCalendar.days.some((day) => day.date === state.pastDate && !day.disabled))
      : (state.loading || state.loadError || !state.selectedCount)) return;

    this.setData({ 'feedingImport.saving': true });
    try {
      const sourceDateStr = state.pastDate;
      const targetDate = state.date;
      const complete = isPast
        ? await this.applyFeedingCopyToDate(sourceDateStr, targetDate)
        : await this.prerecordFeedingToSelectedDates(session.babyUid, state);
      if (complete) {
        this.setData({ 'feedingImport.saving': false });
        this.hideCalendar();
        if (isPast) await this.fetchDailyRecords(targetDate, { silent: true });
      } else if (!isPast) {
        await this.loadFeedingImportFutureDays();
      }
    } catch (error) {
      console.error('复制喂奶记录失败：', error);
      wx.showToast({ title: '复制失败，请重试', icon: 'none' });
    } finally {
      if (this._feedingImportSession === session) this.setData({ 'feedingImport.saving': false });
    }
  },

  async prerecordFeedingToSelectedDates(babyUid, state) {
    const sourceRecords = await FeedingRecordV2Model.getRecordsByDate(babyUid, state.date, { allRecords: true });
    const sourceFeedings = getCopyableV2Feedings(sourceRecords);
    if (!sourceFeedings.length) {
      wx.showToast({ title: '当前查看日期暂无喂奶记录', icon: 'none' });
      return false;
    }
    if (babyUid !== getBabyUid()) {
      wx.showToast({ title: '当前宝宝已切换', icon: 'none' });
      return false;
    }
    const outcomes = await Promise.all(state.futureDays.filter((day) => day.selected && !day.disabled).map(async ({ date, label }) => {
      if (!isFutureDateKey(date) || isBeyondFuturePrerecordDate(date) || date === state.date) {
        return { label, status: 'expired' };
      }
      try {
        const records = sourceFeedings.map((feeding) => buildFeedingPrerecord(feeding, date));
        const status = await FeedingRecordV2Model.addRecordsForEmptyDate(babyUid, date, records);
        return { label, status };
      } catch (error) {
        console.error('预录喂奶记录失败：', date, error);
        return { label, status: 'failed' };
      }
    }));
    const savedCount = outcomes.filter(({ status }) => status === 'saved').length;
    if (savedCount === outcomes.length) {
      wx.showToast({ title: `已复制到 ${savedCount} 个日期`, icon: 'success' });
      return true;
    }
    const messages = [`已复制到 ${savedCount} 个日期`];
    [
      ['occupied', '已有记录，已跳过'],
      ['conflict', '有其他复制操作，请查看对应日期'],
      ['expired', '已超出可选日期范围'],
      ['failed', '复制失败，可以重试'],
      ['unconfirmed', '请到对应日期核对记录']
    ].forEach(([status, message]) => {
      const labels = outcomes.filter((result) => result.status === status).map(({ label }) => label);
      if (labels.length) messages.push(`${labels.join('、')} ${message}`);
    });
    wx.showModal({ title: '复制结果', content: messages.join('\n'), showCancel: false });
    return false;
  },

  onCopyFoodToDate() {
    this.openCopyCalendar('food');
  },

  onCopyMedicationToDate() {
    this.openCopyCalendar('medication');
  },

  onCopyTreatmentToDate() {
    this.openCopyCalendar('treatment');
  },

  async handleCopyDatePicked(targetDateStr) {
    const sourceDateStr = targetDateStr;
    const targetDate = this.data.selectedDate || this.formatDate(new Date());
    if (!sourceDateStr || !targetDate) return;
    if (sourceDateStr === targetDate) {
      wx.showToast({
        title: '来源日期不能是当前日期',
        icon: 'none'
      });
      return;
    }

    const type = this.data.copyCalendarContext?.type;
    this.setData({
      showCalendarPicker: false,
      copyCalendarContext: null
    });

    if (type === 'food') {
      await this.applyFoodCopyToDate(sourceDateStr, targetDate);
      return;
    }
    if (type === 'medication') {
      await this.applyMedicationCopyToDate(sourceDateStr, targetDate);
      return;
    }
    if (type === 'treatment') {
      await this.applyTreatmentCopyToDate(sourceDateStr, targetDate);
    }
  },

  async confirmOverwriteForDimension({ targetDateStr, dimensionLabel, hasExisting }) {
    if (!hasExisting) return true;

    return new Promise(resolve => {
      wx.showModal({
        title: '当前日期已有记录',
        content: `${this.formatDisplayDate(targetDateStr)} 已有${dimensionLabel}，是否确认覆盖？`,
        confirmText: '确认覆盖',
        success: res => resolve(!!res.confirm),
        fail: () => resolve(false)
      });
    });
  },

  async applyFeedingCopyToDate(sourceDateStr, targetDateStr) {
    const babyUid = getBabyUid();
    if (!babyUid) {
      wx.showToast({ title: '未找到宝宝信息', icon: 'none' });
      return false;
    }

    // 喂奶复制只走 v2（feeding_records_v2）
    return this.applyV2FeedingCopyToDate(sourceDateStr, targetDateStr, babyUid);
  },

  async applyV2FeedingCopyToDate(sourceDateStr, targetDateStr, babyUid) {
    const sourceRecords = await FeedingRecordV2Model.getRecordsByDate(babyUid, sourceDateStr, { allRecords: true });
    const sourceFeedings = getCopyableV2Feedings(sourceRecords);
    if (sourceFeedings.length === 0) {
      wx.showToast({ title: '来源日期暂无喂奶记录', icon: 'none' });
      await this.loadFeedingImportSourceDates();
      return false;
    }
    const targetRecords = await FeedingRecordV2Model.getRecordsByDate(babyUid, targetDateStr, { allRecords: true });
    const shouldContinue = await this.confirmOverwriteForDimension({
      targetDateStr,
      dimensionLabel: '喂奶记录',
      hasExisting: (targetRecords || []).length > 0
    });
    if (!shouldContinue) return false;

    const copiedFeedings = sourceFeedings.map(item => cloneV2FeedingForDate(item, targetDateStr, babyUid));

    try {
      if (targetRecords && targetRecords.length > 0) {
        await waitForFeedingImportWrites(targetRecords.map(record => FeedingRecordV2Model.deleteRecord(record._id || record.id)));
      }
      if (copiedFeedings.length > 0) {
        await waitForFeedingImportWrites(copiedFeedings.map(record => FeedingRecordV2Model.addRecord(record)));
      }
      await DailySummaryV2Model.markDirty(babyUid, targetDateStr);
      wx.showToast({ title: '已复制到当前日期', icon: 'success' });
      return true;
    } catch (error) {
      console.error('复制v2喂奶记录失败:', error);
      wx.showToast({ title: '复制失败，请重试', icon: 'none' });
      return false;
    }
  },

  async applyFoodCopyToDate(sourceDateStr, targetDateStr) {
    const babyUid = getBabyUid();
    if (!babyUid) {
      wx.showToast({ title: '未找到宝宝信息', icon: 'none' });
      return;
    }

    const sourceFoodIntakes = normalizeIntakes(await FoodIntakeRecordModel.findByDate(babyUid, sourceDateStr));
    if (sourceFoodIntakes.length === 0) {
      wx.showToast({ title: '来源日期暂无食物记录', icon: 'none' });
      return;
    }

    const targetFoodIntakes = await FoodIntakeRecordModel.findByDate(babyUid, targetDateStr);
    const shouldContinue = await this.confirmOverwriteForDimension({
      targetDateStr,
      dimensionLabel: '食物记录',
      hasExisting: targetFoodIntakes.length > 0
    });
    if (!shouldContinue) return;

    const openid = wx.getStorageSync('openid') || '';
    const copiedFoodIntakes = sourceFoodIntakes.map(item => ({
      ...cloneIntakeForDate(item, openid),
      babyUid,
      date: targetDateStr,
      source: 'data_records_v2_copy',
      operatorOpenid: openid,
      nutrition: {
        ...(item.nutrition || {}),
        naturalProtein: item.nutrition?.naturalProtein ?? item.naturalProtein ?? 0,
        specialProtein: item.nutrition?.specialProtein ?? item.specialProtein ?? 0
      }
    }));

    wx.showLoading({ title: '导入中...' });
    try {
      if (targetFoodIntakes.length > 0) {
        await Promise.all(targetFoodIntakes.map(record => FoodIntakeRecordModel.softDeleteFoodIntake(record._id, {
          babyUid,
          operatorOpenid: openid
        })));
      }
      if (copiedFoodIntakes.length > 0) {
        await Promise.all(copiedFoodIntakes.map(record => FoodIntakeRecordModel.createFoodIntake(record)));
      }
      await DailySummaryV2Model.markDirty(babyUid, targetDateStr);
      wx.hideLoading();
      wx.showToast({ title: '已导入到当前日期', icon: 'success' });
      if (typeof this.forceRefreshData === 'function') {
        await this.forceRefreshData();
      }
    } catch (error) {
      console.error('复制食物记录失败:', error);
      wx.hideLoading();
      wx.showToast({ title: '导入失败', icon: 'none' });
    }
  },

  async applyMedicationCopyToDate(sourceDateStr, targetDateStr) {
    const babyUid = getBabyUid();
    if (!babyUid) {
      wx.showToast({ title: '未找到宝宝信息', icon: 'none' });
      return;
    }

    const sourceResult = await MedicationRecordModel.findByDate(sourceDateStr, babyUid);
    const sourceMedicationRecords = (sourceResult.success ? sourceResult.data : []) || [];
    if (sourceMedicationRecords.length === 0) {
      wx.showToast({ title: '来源日期暂无用药记录', icon: 'none' });
      return;
    }
    const targetResult = await MedicationRecordModel.findByDate(targetDateStr, babyUid);
    const targetRecords = (targetResult.success ? targetResult.data : []) || [];
    const shouldContinue = await this.confirmOverwriteForDimension({
      targetDateStr,
      dimensionLabel: '用药记录',
      hasExisting: targetRecords.length > 0
    });
    if (!shouldContinue) return;

    const copiedMedicationRecords = sourceMedicationRecords.map(record => cloneMedicationForDate(record, targetDateStr, babyUid));
    const db = wx.cloud.database();

    wx.showLoading({ title: '导入中...' });
    try {
      if (targetRecords.length > 0) {
        await Promise.all(targetRecords.map(record => db.collection('medication_records').doc(record._id).remove()));
      }
      if (copiedMedicationRecords.length > 0) {
        await Promise.all(
          copiedMedicationRecords.map(record =>
            db.collection('medication_records').add({
              data: {
                ...record,
                createdAt: db.serverDate(),
                updatedAt: db.serverDate()
              }
            })
          )
        );
      }
      // 直接写库的复制路径也要让目标日汇总失效（这里绕过了模型层的自动失效）。
      await DailySummaryV2Model.markDirty(babyUid, targetDateStr);
      wx.hideLoading();
      wx.showToast({ title: '已导入到当前日期', icon: 'success' });
      if (typeof this.forceRefreshData === 'function') {
        await this.forceRefreshData();
      }
    } catch (error) {
      console.error('复制用药记录失败:', error);
      wx.hideLoading();
      wx.showToast({ title: '导入失败', icon: 'none' });
    }
  },

  async applyTreatmentCopyToDate(sourceDateStr, targetDateStr) {
    const babyUid = getBabyUid();
    if (!babyUid) {
      wx.showToast({ title: '未找到宝宝信息', icon: 'none' });
      return;
    }

    const sourceResult = await TreatmentRecordModel.findByDate(sourceDateStr, babyUid);
    const sourceTreatmentRecords = (sourceResult.success ? sourceResult.data : []) || [];
    if (sourceTreatmentRecords.length === 0) {
      wx.showToast({ title: '来源日期暂无治疗记录', icon: 'none' });
      return;
    }
    const targetResult = await TreatmentRecordModel.findByDate(targetDateStr, babyUid);
    const targetRecords = (targetResult.success ? targetResult.data : []) || [];
    const shouldContinue = await this.confirmOverwriteForDimension({
      targetDateStr,
      dimensionLabel: '治疗记录',
      hasExisting: targetRecords.length > 0
    });
    if (!shouldContinue) return;

    const copiedTreatmentRecords = sourceTreatmentRecords.map(record => cloneTreatmentForDate(record, targetDateStr, babyUid));

    wx.showLoading({ title: '导入中...' });
    try {
      if (targetRecords.length > 0) {
        await Promise.all(targetRecords.map(record => TreatmentRecordModel.delete(record._id || record.id)));
      }
      if (copiedTreatmentRecords.length > 0) {
        const results = await Promise.all(copiedTreatmentRecords.map(record => TreatmentRecordModel.create(record)));
        const failed = results.find(result => !result.success);
        if (failed) {
          throw new Error(failed.message || '导入失败');
        }
      } else {
        await DailySummaryV2Model.markDirty(babyUid, targetDateStr);
      }
      wx.hideLoading();
      wx.showToast({ title: '已导入到当前日期', icon: 'success' });
      if (typeof this.forceRefreshData === 'function') {
        await this.forceRefreshData();
      }
    } catch (error) {
      console.error('复制治疗记录失败:', error);
      wx.hideLoading();
      wx.showToast({ title: error.message || '导入失败', icon: 'none' });
    }
  },

  hideCalendar: function() {
    if (this.data.feedingImport?.saving) return;
    this._feedingImportSession = null;
    this.setData({
      showCalendarPicker: false,
      copyCalendarContext: null,
      feedingImport: null
    });
  },

  prevMonth: function() {
    if (this.data.feedingImport?.saving) return;
    let year = this.data.calendarYear;
    let month = this.data.calendarMonth - 1;
    
    if (month < 1) {
      year--;
      month = 12;
    }
    
    this.initCalendar(year, month);
  },

  nextMonth: function() {
    if (this.data.feedingImport?.saving) return;
    let year = this.data.calendarYear;
    let month = this.data.calendarMonth + 1;
    
    if (month > 12) {
      year++;
      month = 1;
    }
    
    this.initCalendar(year, month);
  },

  getDayMarkBabyUid() {
    return getBabyUid();
  },

  createEmptyDayMarkForm() {
    return {
      label: '',
      presetKey: 'custom',
      color: DAY_MARK_DEFAULT_COLOR,
      note: '',
      time: ''
    };
  },

  updateDayMarkFormPreview(form = {}) {
    const label = String(form.label || '').trim();
    const colorName = getColorName(form.color || '');
    const preview = label ? `${label}${colorName ? ` · ${colorName}` : ''}` : '';
    this.setData({
      dayMarkFormPreviewText: preview,
      dayMarkCanSave: !!(label && form.color)
    });
  },

  async loadDayMarksForDate(dateStr) {
    const babyUid = this.getDayMarkBabyUid();
    const date = dateStr || this.data.selectedDate;
    const recordsRequest = this._dailyRecordsRequest;
    const request = {};
    this._dayMarksRequest = request;
    const isCurrent = () => this._dayMarksRequest === request
      && this._dailyRecordsRequest === recordsRequest
      && this.data.selectedDate === date
      && this.getDayMarkBabyUid() === babyUid;
    if (!babyUid || !date) {
      if (isCurrent()) this.setData({ dayMarks: [] });
      return [];
    }

    const records = await DayCalendarMarkModel.findByDate(babyUid, date);
    if (!isCurrent()) return records;
    const dayMarks = records.map((record) => formatDayMarkForDisplay(record));
    this.setData({
      dayMarks
    });
    return records;
  },

  async refreshDayMarkIndicators(calendarDaysInput, dateListInput) {
    const babyUid = this.getDayMarkBabyUid();
    const calendarDays = calendarDaysInput || this.data.calendarDays || [];
    const dateList = dateListInput || this.data.dateList || [];
    if (!babyUid) return;

    const dateKeys = [...new Set([
      ...calendarDays.map((day) => day.date),
      ...dateList.map((item) => item.date)
    ])].filter(Boolean).sort();

    if (!dateKeys.length) return;

    const records = await DayCalendarMarkModel.findByDateRange(
      babyUid,
      dateKeys[0],
      dateKeys[dateKeys.length - 1]
    );
    if (this.getDayMarkBabyUid() !== babyUid) return;
    const marksMap = buildCalendarMarksMap(records);
    const currentCalendar = this.data.calendarDays || [];
    const currentDates = this.data.dateList || [];
    const updates = {};
    // 旧月份的备忘加载完成时，不能覆盖用户已经翻到的新月份。
    if (hasSameDateRange(calendarDays, currentCalendar)) {
      updates.calendarDays = attachMarksToCalendarDays(currentCalendar, marksMap);
    }
    if (hasSameDateRange(dateList, currentDates)) {
      updates.dateList = attachMarksToDateList(currentDates, marksMap);
    }
    if (Object.keys(updates).length) this.setData(updates);
  },

  async refreshCalendarDayMarks(calendarDaysInput) {
    await this.refreshDayMarkIndicators(calendarDaysInput);
  },

  openDayMarksSheet() {
    this.setData({ showDayMarksSheet: true });
  },

  closeDayMarksSheet() {
    this.setData({ showDayMarksSheet: false });
  },

  openDayMarkForm(e) {
    const id = e?.currentTarget?.dataset?.id || '';
    if (id) {
      const target = (this.data.dayMarks || []).find((item) => item.id === id);
      if (!target) return;
      const presetKey = target.presetKey || 'custom';
      const form = {
        label: target.label,
        presetKey,
        color: target.color,
        note: target.note,
        time: target.time
      };
      this.setData({
        showDayMarkForm: true,
        dayMarkFormMode: 'edit',
        editingDayMarkId: id,
        dayMarkForm: form
      });
      this.updateDayMarkFormPreview(form);
      return;
    }

    const form = this.createEmptyDayMarkForm();
    this.setData({
      showDayMarkForm: true,
      dayMarkFormMode: 'add',
      editingDayMarkId: '',
      dayMarkForm: form
    });
    this.updateDayMarkFormPreview(form);
  },

  closeDayMarkForm() {
    this.setData({
      showDayMarkForm: false,
      editingDayMarkId: '',
      dayMarkForm: this.createEmptyDayMarkForm(),
      dayMarkFormPreviewText: '',
      dayMarkCanSave: false
    });
  },

  onDayMarkPresetTap(e) {
    const { key, label } = e.currentTarget.dataset;
    const form = {
      ...this.data.dayMarkForm,
      label: key === 'custom' ? '' : (label || ''),
      presetKey: key === 'custom' ? 'custom' : (key || '')
    };
    this.setData({ dayMarkForm: form });
    this.updateDayMarkFormPreview(form);
  },

  onDayMarkLabelInput(e) {
    const form = {
      ...this.data.dayMarkForm,
      label: e.detail.value || '',
      presetKey: 'custom'
    };
    this.setData({ dayMarkForm: form });
    this.updateDayMarkFormPreview(form);
  },

  onDayMarkColorTap(e) {
    const form = {
      ...this.data.dayMarkForm,
      color: e.currentTarget.dataset.color || ''
    };
    this.setData({ dayMarkForm: form });
    this.updateDayMarkFormPreview(form);
  },

  onDayMarkNoteInput(e) {
    this.setData({
      'dayMarkForm.note': e.detail.value || ''
    });
  },

  onDayMarkTimeChange(e) {
    this.setData({
      'dayMarkForm.time': e.detail.value || ''
    });
  },

  onDayMarkTimeClear() {
    this.setData({
      'dayMarkForm.time': ''
    });
  },

  async saveDayMark() {
    if (!this.data.dayMarkCanSave) {
      wx.showToast({ title: '请填写记录事件并选择颜色', icon: 'none' });
      return;
    }

    const babyUid = this.getDayMarkBabyUid();
    const payload = {
      ...this.data.dayMarkForm,
      presetKey: this.data.dayMarkForm.presetKey === 'custom' ? '' : this.data.dayMarkForm.presetKey,
      date: this.data.selectedDate
    };

    wx.showLoading({ title: '保存中...' });
    let result;
    if (this.data.dayMarkFormMode === 'edit' && this.data.editingDayMarkId) {
      result = await DayCalendarMarkModel.update(this.data.editingDayMarkId, babyUid, payload);
    } else {
      result = await DayCalendarMarkModel.create(babyUid, payload);
    }
    wx.hideLoading();

    if (!result.success) {
      wx.showToast({ title: result.message || '保存失败', icon: 'none' });
      return;
    }

    wx.showToast({ title: '已保存', icon: 'success' });
    this.closeDayMarkForm();
    await this.loadDayMarksForDate(this.data.selectedDate);
    await this.refreshCalendarDayMarks();
    this.openDayMarksSheet();
  },

  async deleteDayMark(e) {
    const id = e?.currentTarget?.dataset?.id || this.data.editingDayMarkId;
    if (!id) return;

    wx.showModal({
      title: '删除备忘',
      content: '确定删除这条备忘吗？',
      success: async (res) => {
        if (!res.confirm) return;
        wx.showLoading({ title: '删除中...' });
        const result = await DayCalendarMarkModel.remove(id, this.getDayMarkBabyUid());
        wx.hideLoading();
        if (!result.success) {
          wx.showToast({ title: result.message || '删除失败', icon: 'none' });
          return;
        }
        wx.showToast({ title: '已删除', icon: 'success' });
        this.closeDayMarkForm();
        await this.loadDayMarksForDate(this.data.selectedDate);
        await this.refreshCalendarDayMarks();
        this.setData({ showDayMarksSheet: true });
      }
    });
  },

  selectCalendarDay: function(e) {
    const selectedDate = e.currentTarget.dataset.date;
    if (this.data.copyCalendarContext) {
      if (isFutureDateKey(selectedDate)) {
        wx.showToast({
          title: '来源日期不能晚于今天',
          icon: 'none'
        });
        return;
      }
      this.handleCopyDatePicked(selectedDate);
      return;
    }

    if (isBeyondFuturePrerecordDate(selectedDate)) {
      wx.showToast({
        title: '最多可提前记录7天',
        icon: 'none'
      });
      return;
    }
    
    const selectedIndex = this.initDateList(parseDateKey(selectedDate));
    
    this.setData({ 
      selectedDate,
      formattedSelectedDate: this.formatDisplayDate(selectedDate),
      showCalendarPicker: false,
      selectedDateIndex: selectedIndex,
      currentDateId: selectedIndex >= 0 ? `date-${selectedIndex}` : '',
      isSelectedToday: selectedDate === this.formatDate(new Date()),
      isSelectedFuture: isFutureDateKey(selectedDate)
    });
    
    this.fetchDailyRecords(selectedDate);
  },

  goToToday: function() {
    const today = new Date();
    const formattedDate = this.formatDate(today);

    if (this.data.copyCalendarContext) {
      this.handleCopyDatePicked(formattedDate);
      return;
    }
    
    const selectedIndex = this.initDateList(today);
    this.setData({
      selectedDate: formattedDate,
      formattedSelectedDate: this.formatDisplayDate(formattedDate),
      showCalendarPicker: false,
      selectedDateIndex: selectedIndex,
      currentDateId: `date-${selectedIndex}`,
      isSelectedToday: true,
      isSelectedFuture: false
    });
    
    this.fetchDailyRecords(formattedDate);
    this.initCalendar(today.getFullYear(), today.getMonth() + 1);
  },

  isFutureCalendarDay(dateStr) {
    return isFutureDateKey(dateStr);
  },

  isBeyondFuturePrerecordDate(dateStr) {
    return isBeyondFuturePrerecordDate(dateStr);
  },

  switchTab: async function(e) {
    const tab = e.currentTarget.dataset.tab;
    if (!tab) return;
    this.setData({ activeTab: tab });
    this.applyRecordTabBar(this.data.recordTabPrefs, tab);
    if (this.isV2RecordsSource()) {
      try {
        await this.loadActiveTabDetails(this.data.selectedDate, getBabyUid());
      } catch (error) {
        console.error('加载记录分类明细失败:', error);
        wx.showToast({ title: '加载失败', icon: 'none' });
      }
    }
  },

  openRecordTabCustomizeSheet() {
    const prefs = normalizeRecordTabsPreference(this.data.recordTabPrefs);
    const bar = buildRecordTabBar(prefs, this.data.activeTab);
    this.setData({
      showRecordTabCustomizeSheet: true,
      customizeDraftPrefs: bar.prefs,
      customizeRecordTabs: bar.visibleTabs
    });
  },

  closeRecordTabCustomizeSheet() {
    this.setData({
      showRecordTabCustomizeSheet: false,
      customizeDraftPrefs: null
    });
  },

  refreshCustomizeLists(prefs) {
    const bar = buildRecordTabBar(prefs, this.data.activeTab);
    this.setData({
      customizeDraftPrefs: bar.prefs,
      customizeRecordTabs: bar.visibleTabs
    });
  },

  onMoveCustomizeTab(e) {
    const key = e.currentTarget.dataset.key;
    const dir = e.currentTarget.dataset.dir;
    const offset = dir === 'up' ? -1 : (dir === 'down' ? 1 : Number(e.currentTarget.dataset.offset));
    if (!key || !Number.isFinite(offset) || offset === 0) return;
    const next = moveOrderedTab(this.data.customizeDraftPrefs || this.data.recordTabPrefs, key, offset);
    this.refreshCustomizeLists(next);
  },

  saveRecordTabCustomize() {
    const saved = saveRecordTabsPreference(this.data.customizeDraftPrefs || this.data.recordTabPrefs);
    this.applyRecordTabBar(saved, this.data.activeTab);
    this.setData({
      showRecordTabCustomizeSheet: false,
      customizeDraftPrefs: null
    });
    wx.showToast({ title: '已保存本地设置', icon: 'success' });
  },

  resetRecordTabCustomize() {
    const draft = normalizeRecordTabsPreference({ orderedKeys: [] });
    this.refreshCustomizeLists(draft);
    wx.showToast({ title: '已恢复默认，保存后生效', icon: 'none' });
  },

  isV2RecordsSource() {
    return this.recordSource === 'v2';
  },

  buildV2FoodIntakePayloadFromLegacyIntake(intake = {}, babyUid, dateStr) {
    const nutrition = intake.nutrition || {};
    const time = intake.recordedAt || intake.mealTime || formatTime(new Date());
    const [year, month, day] = String(dateStr).split('-').map(Number);
    const [hours, minutes] = String(time || '00:00').split(':').map(Number);
    const catalogFood = this.getFoodById(intake.foodId) || {};

    return {
      babyUid,
      date: dateStr,
      mealBatchId: intake.mealBatchId || '',
      recordedAt: new Date(
        Number.isFinite(year) ? year : new Date().getFullYear(),
        Number.isFinite(month) ? month - 1 : 0,
        Number.isFinite(day) ? day : 1,
        Number.isFinite(hours) ? hours : 0,
        Number.isFinite(minutes) ? minutes : 0,
        0
      ),
      time,
      foodId: intake.foodId || '',
      foodName: intake.nameSnapshot || catalogFood.name || '',
      foodSnapshot: intake.foodSnapshot || FoodModel.buildFoodSnapshot(catalogFood),
      quantity: intake.quantity,
      unit: intake.unit || catalogFood.baseUnit || 'g',
      nutrition: {
        calories: nutrition.calories || 0,
        protein: nutrition.protein || 0,
        naturalProtein: intake.naturalProtein || nutrition.naturalProtein || 0,
        specialProtein: intake.specialProtein || nutrition.specialProtein || 0,
        fat: nutrition.fat || 0,
        carbs: nutrition.carbs || 0,
        fiber: nutrition.fiber || 0
      },
      mealLabel: intake.mealLabel || ''
    };
  },

  async loadV2FeedingResult(babyUid, dateStr) {
    const records = await FeedingRecordV2Model.getRecordsByDate(babyUid, dateStr);
    if (!records || records.length === 0) {
      return { data: [] };
    }

    return {
      data: [createDailyRecordFromV2(records, dateStr, babyUid)]
    };
  },

  async loadLegacyDailyRecordResult(db, dateRangeQuery, dateStr, babyUid) {
    let result = await db.collection('feeding_records').where(dateRangeQuery).get();
    if (!result.data || result.data.length === 0) {
      result = await db.collection('feeding_records').where({ date: dateStr, babyUid }).get();
    }
    return result;
  },

  async mergeV2FeedingWithLegacySecondaryData(feedingResult, legacyResult, dateStr, babyUid) {
    const v2Records = feedingResult.data || [];
    const legacyRecords = legacyResult?.data || [];
    if (v2Records.length === 0 && legacyRecords.length === 0) {
      return { data: [] };
    }

    const v2DailyRecord = v2Records.length > 0
      ? await this.consolidateFeedingRecords(v2Records)
      : {
          _id: `v2_${dateStr || ''}`,
          id: `v2_${dateStr || ''}`,
          babyUid,
          date: dateStr,
          basicInfo: {},
          feedings: [],
          intakes: [],
          summary: {}
        };
    const legacyDailyRecord = legacyRecords.length > 0
      ? await this.consolidateFeedingRecords(legacyRecords)
      : null;

    return {
      data: [
        {
          ...v2DailyRecord,
          _id: legacyDailyRecord?._id || v2DailyRecord._id,
          id: legacyDailyRecord?.id || legacyDailyRecord?._id || v2DailyRecord.id,
          intakes: legacyDailyRecord?.intakes || [],
          legacySecondaryRecordId: legacyDailyRecord?._id || ''
        }
      ]
    };
  },

  async mergeV2FeedingWithV2FoodIntakes(feedingResult, foodIntakeRecords, dateStr, babyUid) {
    const v2Records = feedingResult.data || [];
    const foodIntakes = foodIntakeRecordsToLegacyIntakes(foodIntakeRecords || []);
    if (v2Records.length === 0 && foodIntakes.length === 0) {
      return { data: [] };
    }

    const v2DailyRecord = v2Records.length > 0
      ? await this.consolidateFeedingRecords(v2Records)
      : {
          _id: `v2_${dateStr || ''}`,
          id: `v2_${dateStr || ''}`,
          babyUid,
          date: dateStr,
          basicInfo: {},
          feedings: [],
          intakes: [],
          summary: {}
        };

    return {
      data: [
        {
          ...v2DailyRecord,
          intakes: foodIntakes
        }
      ]
    };
  },

  buildDailyRecordFromV2ServiceResult(serviceResult = {}, dateStr, babyUid) {
    const milkRecords = serviceResult.milkRecords || [];
    const foodIntakes = foodIntakeRecordsToLegacyIntakes(serviceResult.foodIntakeRecords || []);
    const dailyRecord = milkRecords.length > 0
      ? createDailyRecordFromV2(milkRecords, dateStr, babyUid)
      : {
          _id: `v2_${dateStr || ''}`,
          id: `v2_${dateStr || ''}`,
          babyUid,
          date: dateStr,
          basicInfo: {},
          feedings: [],
          intakes: [],
          summary: {}
        };
    const basicInfo = serviceResult.basicInfo || serviceResult.summary?.basicInfo || {};

    return {
      ...dailyRecord,
      basicInfo: {
        ...(dailyRecord.basicInfo || {}),
        ...basicInfo
      },
      intakes: foodIntakes,
      summary: serviceResult.summary?.macroSummary || dailyRecord.summary || {}
    };
  },

  buildIntakeOverviewFromDailySummary(summary = {}) {
    const overview = createEmptyIntakeOverview();
    const milk = summary.milk || {};
    const food = summary.food || {};
    const treatment = summary.treatment || {};
    const counts = summary.recordCounts || {};
    const naturalMilkVolume = Number(milk.naturalMilkVolume) || 0;
    const specialMilkVolume = Number(milk.specialMilkVolume) || 0;

    overview.milk.normal = {
      ...overview.milk.normal,
      volume: naturalMilkVolume || Math.max((Number(milk.totalVolume) || 0) - specialMilkVolume, 0),
      calories: Number(milk.calories) || 0,
      protein: Number(milk.naturalProtein) || 0,
      carbs: Number(milk.carbs) || 0,
      fat: Number(milk.fat) || 0
    };
    overview.milk.special = {
      ...overview.milk.special,
      volume: specialMilkVolume,
      calories: 0,
      protein: Number(milk.specialProtein) || 0,
      carbs: 0,
      fat: 0
    };
    overview.milk.totalCalories = Number(milk.calories) || 0;
    overview.food = {
      ...overview.food,
      count: Number(counts.food) || 0,
      totalCalories: Number(food.calories) || 0,
      protein: Number(food.protein) || 0,
      naturalProtein: Number(food.naturalProtein) || 0,
      specialProtein: Number(food.specialProtein) || 0,
      premiumProtein: Number(food.premiumProtein) || 0,
      premiumProteinEstimated: !!food.premiumProteinEstimated,
      regularProtein: Number(food.regularProtein) || 0,
      carbs: Number(food.carbs) || 0,
      fat: Number(food.fat) || 0,
      fluidVolume: Number(food.fluidVolume) || 0
    };
    overview.treatment = {
      ...overview.treatment,
      count: Number(counts.treatment) || 0,
      totalCalories: Number(treatment.calories) || 0,
      protein: Number(treatment.protein) || 0,
      carbs: Number(treatment.carbs) || 0,
      fat: Number(treatment.fat) || 0,
      fluidVolume: Number(treatment.fluidVolume) || 0
    };
    const water = summary.water || {};
    overview.water = {
      volume: Number(water.totalVolume) || 0,
      count: Number(water.totalRecords) || Number(counts.water) || 0
    };
    const sleep = summary.sleep || {};
    overview.sleep = {
      ...formatSleepOverviewDuration(sleep.totalDurationMinutes),
      count: Number(sleep.totalRecords) || Number(counts.sleep) || 0,
      ongoingCount: Number(sleep.ongoingCount) || 0
    };

    return overview;
  },

  buildV2SummaryState(dateStr, summary = {}) {
    const basicInfo = summary.basicInfo || {};
    const recordWeight = basicInfo.weight || '';
    const recordHeight = basicInfo.height || '';
    const recordHeadCircumference = basicInfo.headCircumference || '';
    const macroSummary = summary.macroSummary || {};
    const intakeOverview = this.buildIntakeOverviewFromDailySummary(summary);
    const proteinSummaryDisplay = this.buildProteinSummaryDisplayFromMacroSummary(macroSummary, intakeOverview);
    const calorieMetrics = this.computeCalorieMetrics({
      totalCalories: macroSummary.calories,
      weight: recordWeight,
      dateStr
    });
    const totalMilk = Number(summary.milk?.totalVolume) || (
      (Number(intakeOverview.milk.normal.volume) || 0) + (Number(intakeOverview.milk.special.volume) || 0)
    );
    const coefficientWeight = Number(recordWeight) || 0;
    const naturalProteinIntakeNum = Number(proteinSummaryDisplay?.natural) || 0;
    const specialProteinIntakeNum = Number(proteinSummaryDisplay?.special) || 0;
    const naturalCoefficientDisplay = coefficientWeight > 0 && naturalProteinIntakeNum > 0
      ? roundNumber(naturalProteinIntakeNum / coefficientWeight, 2)
      : '';
    const specialCoefficientDisplay = coefficientWeight > 0 && specialProteinIntakeNum > 0
      ? roundNumber(specialProteinIntakeNum / coefficientWeight, 2)
      : '';
    const counts = summary.recordCounts || {};
    const hasRecord = ['milk', 'food', 'medication', 'treatment', 'bowel', 'water', 'sleep']
      .some(key => (Number(counts[key]) || 0) > 0);

    return {
      recordId: summary._id || `summary_${dateStr || ''}`,
      feedings: [],
      feedingRecords: [],
      intakes: [],
      foodIntakes: [],
      foodMealGroups: [],
      legacyFoodIntakes: [],
      medicationRecords: [],
      groupedMedicationRecords: [],
      medicationStats: [],
      treatmentRecords: [],
      bowelRecords: [],
      groupedBowelRecords: [],
      bowelStats: createEmptyBowelStats(),
      waterRecords: [],
      sleepRecords: [],
      loadedRecordTabs: {},
      loadingRecordTabs: {},
      macroSummary,
      macroRatios: this.computeMacroRatios(macroSummary),
      fatRatioRangeText: this.getFatRatioRangeText(dateStr),
      intakeOverview,
      proteinSummaryDisplay,
      weight: recordWeight || '--',
      height: recordHeight || '--',
      headCircumference: recordHeadCircumference || '--',
      weightSource: recordWeight ? 'record' : 'empty',
      heightSource: recordHeight ? 'record' : 'empty',
      headCircumferenceSource: recordHeadCircumference ? 'record' : 'empty',
      naturalProteinCoefficientInput: basicInfo.naturalProteinCoefficient || '',
      specialProteinCoefficientInput: basicInfo.specialProteinCoefficient || '',
      totalNaturalMilk: Math.round(intakeOverview.milk.normal.volume || 0),
      totalSpecialMilk: Math.round(intakeOverview.milk.special.volume || 0),
      totalMilk: Math.round(totalMilk),
      totalBreastMilkKcal: Math.round(intakeOverview.milk.normal.calories || 0),
      totalSpecialMilkKcal: Math.round(intakeOverview.milk.special.calories || 0),
      totalFormulaPowderWeight: Number(summary.milk?.totalPowderWeight) || 0,
      naturalProteinCoefficient: naturalCoefficientDisplay,
      specialProteinCoefficient: specialCoefficientDisplay,
      dailyCaloriesTotal: calorieMetrics.dailyCaloriesTotal,
      caloriePerKg: calorieMetrics.caloriePerKg,
      goalKcalRange: calorieMetrics.goalKcalRange,
      calorieGoalPerKgRange: calorieMetrics.calorieGoalPerKgRange,
      summaryPreview: this.buildSummaryPreviewData({
        formattedSelectedDate: this.formatDisplayDate(dateStr),
        feedings: [],
        intakeOverview,
        proteinSummaryDisplay,
        weight: recordWeight || '--',
        height: recordHeight || '--',
        headCircumference: recordHeadCircumference || '--',
        totalMilk,
        dailyCaloriesTotal: calorieMetrics.dailyCaloriesTotal,
        caloriePerKg: calorieMetrics.caloriePerKg,
        calorieGoalPerKgRange: calorieMetrics.calorieGoalPerKgRange,
        macroRatios: this.computeMacroRatios(macroSummary),
        naturalProteinCoefficient: naturalCoefficientDisplay,
        specialProteinCoefficient: specialCoefficientDisplay
      }),
      hasRecord,
      isDataLoading: false
    };
  },

  applyV2DailySummary(summary, dateStr) {
    // 汇总会重置明细，已在途的 Tab 请求也应同步失效。
    this._recordTabRequests = {};
    this.setData(this.buildV2SummaryState(dateStr, summary || {}));
  },

  applyDailyRecordTabDetails(tab, details = {}) {
    const loadedRecordTabs = {
      ...(this.data.loadedRecordTabs || {}),
      [tab]: true
    };
    const loadingRecordTabs = {
      ...(this.data.loadingRecordTabs || {}),
      [tab]: false
    };

    if (tab === 'feeding') {
      const milkRecords = details.milkRecords || [];
      const record = milkRecords.length > 0
        ? createDailyRecordFromV2(milkRecords, this.data.selectedDate, getBabyUid())
        : { feedings: [] };
      const feedings = record.feedings || [];
      this.setData({
        feedings,
        feedingRecords: feedings,
        summaryPreview: this.buildSummaryPreviewData({
          formattedSelectedDate: this.formatDisplayDate(this.data.selectedDate),
          feedings,
          intakeOverview: this.data.intakeOverview,
          proteinSummaryDisplay: this.data.proteinSummaryDisplay,
          weight: this.data.weight,
          height: this.data.height,
          totalMilk: this.data.totalMilk,
          dailyCaloriesTotal: this.data.dailyCaloriesTotal,
          caloriePerKg: this.data.caloriePerKg,
          calorieGoalPerKgRange: this.data.calorieGoalPerKgRange,
          macroRatios: this.data.macroRatios,
          naturalProteinCoefficient: this.data.naturalProteinCoefficient,
          specialProteinCoefficient: this.data.specialProteinCoefficient
        }),
        loadedRecordTabs,
        loadingRecordTabs
      });
      return;
    }

    if (tab === 'food') {
      const foodIntakes = foodIntakeRecordsToLegacyIntakes(details.foodIntakeRecords || []);
      this.setData({
        intakes: foodIntakes,
        foodIntakes,
        foodMealGroups: groupFoodIntakesByMeal(foodIntakes),
        legacyFoodIntakes: getLegacyFoodIntakes(foodIntakes),
        loadedRecordTabs,
        loadingRecordTabs
      });
      return;
    }

    if (tab === 'medication') {
      this.processMedicationData(details.medicationRecords || []);
      this.setData({ loadedRecordTabs, loadingRecordTabs });
      return;
    }

    if (tab === 'treatment') {
      this.setData({
        treatmentRecords: formatTreatmentRecords(details.treatmentRecords || []),
        loadedRecordTabs,
        loadingRecordTabs
      });
      return;
    }

    if (tab === 'bowel') {
      this.processBowelData(details.bowelRecords || []);
      this.setData({ loadedRecordTabs, loadingRecordTabs });
      return;
    }

    if (tab === 'water') {
      this.setData({
        waterRecords: formatWaterRecordsForDisplay(details.waterRecords || []),
        loadedRecordTabs,
        loadingRecordTabs
      });
      return;
    }

    if (tab === 'sleep') {
      this.setData({
        sleepRecords: formatSleepRecordsForDisplay(details.sleepRecords || []),
        loadedRecordTabs,
        loadingRecordTabs
      });
    }
  },

  isCurrentRecordsRequest(request) {
    return !!request && this._dailyRecordsRequest === request
      && this.data.selectedDate === request.date
      && getBabyUid() === request.babyUid;
  },

  async loadActiveTabDetails(dateStr = this.data.selectedDate, babyUid = getBabyUid(), options = {}) {
    const recordsRequest = this._dailyRecordsRequest;
    if (!this.isCurrentRecordsRequest(recordsRequest)
      || recordsRequest.date !== dateStr || recordsRequest.babyUid !== babyUid) return;

    const tab = this.data.activeTab || 'feeding';
    const loadedRecordTabs = this.data.loadedRecordTabs || {};
    if (!options.force && loadedRecordTabs[tab]) {
      return;
    }

    const request = {};
    this._recordTabRequests = this._recordTabRequests || {};
    this._recordTabRequests[tab] = request;
    const isCurrent = () => this.isCurrentRecordsRequest(recordsRequest)
      && this._recordTabRequests[tab] === request;
    this.setData({
      loadingRecordTabs: {
        ...(this.data.loadingRecordTabs || {}),
        [tab]: true
      }
    });

    try {
      const details = await DailyRecordV2Service.getDailyRecordTabDetails(babyUid, dateStr, tab);
      if (isCurrent()) this.applyDailyRecordTabDetails(tab, details);
    } catch (error) {
      if (isCurrent()) throw error;
    } finally {
      // 只清理本次请求，避免旧请求关闭新请求的加载状态。
      if (isCurrent()) {
        delete this._recordTabRequests[tab];
        this.setData({
          loadingRecordTabs: {
            ...(this.data.loadingRecordTabs || {}),
            [tab]: false
          }
        });
      }
    }
  },

  async applyV2DailyServiceResult(dateStr, babyUid, serviceResult = {}) {
    const record = this.buildDailyRecordFromV2ServiceResult(serviceResult, dateStr, babyUid);
    const feedings = record.feedings || [];
    const intakes = normalizeIntakes(record.intakes || []);
    const foodIntakes = intakes.filter(item => item.type !== 'milk');
    const foodMealGroups = groupFoodIntakesByMeal(foodIntakes);
    const legacyFoodIntakes = getLegacyFoodIntakes(foodIntakes);
    const basicInfo = serviceResult.basicInfo || serviceResult.summary?.basicInfo || record.basicInfo || {};
    const recordWeight = basicInfo.weight || '';
    const recordHeight = basicInfo.height || '';
    const recordHeadCircumference = basicInfo.headCircumference || '';
    const treatmentRecordsToSet = formatTreatmentRecords(serviceResult.treatmentRecords || []);
    const medicationRecordsToSet = serviceResult.medicationRecords || [];
    const bowelRecordsToSet = serviceResult.bowelRecords || [];
    const waterRecordsToSet = formatWaterRecordsForDisplay(serviceResult.waterRecords || []);
    const sleepRecordsToSet = formatSleepRecordsForDisplay(serviceResult.sleepRecords || []);
    const summaryMacro = serviceResult.summary?.macroSummary;
    const macroSummary = summaryMacro || calculateMacroSummary(intakes, feedings, this.data.nutritionSettings || {}, treatmentRecordsToSet);
    const intakeOverview = calculateIntakeOverview(feedings, intakes, recordWeight, this.data.nutritionSettings || {}, treatmentRecordsToSet);
    if (serviceResult.summary?.food) {
      // 明细和汇总共用逐条按零兜底的合计，避免展开后计算口径变化。
      intakeOverview.food = this.buildIntakeOverviewFromDailySummary(serviceResult.summary).food;
    }
    const waterFromSummary = serviceResult.summary?.water || {};
    const waterVolumeFromRecords = waterRecordsToSet.reduce((sum, item) => sum + (Number(item.volumeMl) || 0), 0);
    intakeOverview.water = {
      volume: Number(waterFromSummary.totalVolume) || waterVolumeFromRecords,
      count: Number(waterFromSummary.totalRecords) || waterRecordsToSet.length
    };
    const sleepFromSummary = serviceResult.summary?.sleep || {};
    const sleepDurationFromRecords = sleepRecordsToSet.reduce(
      (sum, item) => sum + (item.ongoing ? 0 : (Number(item.durationMinutes) || 0)),
      0
    );
    const ongoingSleepFromRecords = sleepRecordsToSet.filter(item => item.ongoing).length;
    intakeOverview.sleep = {
      ...formatSleepOverviewDuration(
        Number(sleepFromSummary.totalDurationMinutes) || sleepDurationFromRecords
      ),
      count: Number(sleepFromSummary.totalRecords) || sleepRecordsToSet.length,
      ongoingCount: Number(sleepFromSummary.ongoingCount) || ongoingSleepFromRecords
    };
    const proteinSummaryDisplay = summaryMacro
      ? this.buildProteinSummaryDisplayFromMacroSummary(summaryMacro, intakeOverview)
      : this.computeProteinSummaryDisplay(intakeOverview);
    const calorieMetrics = this.computeCalorieMetrics({
      totalCalories: macroSummary.calories,
      weight: recordWeight,
      dateStr
    });
    const totalMilk = (intakeOverview?.milk?.normal?.volume || 0) + (intakeOverview?.milk?.special?.volume || 0);
    // 蛋白系数 = 当天真实摄入蛋白量 / 体重，纯实时计算；
    // 没有真实摄入就显示“--”，不回退任何已存的目标系数（目标系数属于设定，不与记录混算）。
    const coefficientWeight = Number(recordWeight) || 0;
    const naturalProteinIntakeNum = Number(proteinSummaryDisplay?.natural) || 0;
    const specialProteinIntakeNum = Number(proteinSummaryDisplay?.special) || 0;
    const naturalCoefficientDisplay = coefficientWeight > 0 && naturalProteinIntakeNum > 0
      ? roundNumber(naturalProteinIntakeNum / coefficientWeight, 2)
      : '';
    const specialCoefficientDisplay = coefficientWeight > 0 && specialProteinIntakeNum > 0
      ? roundNumber(specialProteinIntakeNum / coefficientWeight, 2)
      : '';
    const hasRecord = feedings.length > 0
      || intakes.length > 0
      || medicationRecordsToSet.length > 0
      || treatmentRecordsToSet.length > 0
      || bowelRecordsToSet.length > 0
      || waterRecordsToSet.length > 0
      || sleepRecordsToSet.length > 0;

    this.setData({
      recordId: record._id,
      feedings,
      feedingRecords: feedings,
      intakes,
      foodIntakes,
      foodMealGroups,
      legacyFoodIntakes,
      macroSummary,
      macroRatios: this.computeMacroRatios(macroSummary),
      fatRatioRangeText: this.getFatRatioRangeText(dateStr),
      medicationRecords: medicationRecordsToSet,
      treatmentRecords: treatmentRecordsToSet,
      bowelRecords: bowelRecordsToSet,
      waterRecords: waterRecordsToSet,
      sleepRecords: sleepRecordsToSet,
      weight: recordWeight || '--',
      height: recordHeight || '--',
      headCircumference: recordHeadCircumference || '--',
      weightSource: recordWeight ? 'record' : 'empty',
      heightSource: recordHeight ? 'record' : 'empty',
      headCircumferenceSource: recordHeadCircumference ? 'record' : 'empty',
      naturalProteinCoefficientInput: basicInfo.naturalProteinCoefficient || '',
      specialProteinCoefficientInput: basicInfo.specialProteinCoefficient || '',
      intakeOverview,
      proteinSummaryDisplay,
      totalNaturalMilk: Math.round(intakeOverview?.milk?.normal?.volume || 0),
      totalSpecialMilk: Math.round(intakeOverview?.milk?.special?.volume || 0),
      totalMilk: Math.round(totalMilk),
      totalBreastMilkKcal: Math.round(intakeOverview?.milk?.normal?.calories || 0),
      totalSpecialMilkKcal: Math.round(intakeOverview?.milk?.special?.calories || 0),
      totalFormulaPowderWeight: feedings.reduce((sum, feeding) => (
        sum
        + (Number(feeding.formulaPowderWeight) || 0)
        + (Number(feeding.specialMilkPowder) || 0)
        + (Number(feeding.energyPowderWeight) || 0)
      ), 0),
      naturalProteinCoefficient: naturalCoefficientDisplay,
      specialProteinCoefficient: specialCoefficientDisplay,
      dailyCaloriesTotal: calorieMetrics.dailyCaloriesTotal,
      caloriePerKg: calorieMetrics.caloriePerKg,
      goalKcalRange: calorieMetrics.goalKcalRange,
      calorieGoalPerKgRange: calorieMetrics.calorieGoalPerKgRange,
      summaryPreview: this.buildSummaryPreviewData({
        formattedSelectedDate: this.formatDisplayDate(dateStr),
        feedings,
        intakeOverview,
        proteinSummaryDisplay,
        weight: recordWeight || '--',
        height: recordHeight || '--',
        headCircumference: recordHeadCircumference || '--',
        totalMilk,
        dailyCaloriesTotal: calorieMetrics.dailyCaloriesTotal,
        caloriePerKg: calorieMetrics.caloriePerKg,
        calorieGoalPerKgRange: calorieMetrics.calorieGoalPerKgRange,
        macroRatios: this.computeMacroRatios(macroSummary),
        naturalProteinCoefficient: naturalCoefficientDisplay,
        specialProteinCoefficient: specialCoefficientDisplay
      }),
      hasRecord,
      isDataLoading: false
    });

    this.processMedicationData(medicationRecordsToSet);
    this.processBowelData(bowelRecordsToSet);
  },

  async loadBasicInfoSnapshotForRecords(dateStr, babyUid) {
    if (!this.isV2RecordsSource()) {
      return this.loadHistoricalBasicInfoSnapshot(dateStr, babyUid);
    }

    const snapshot = await FeedingRecordV2Model.resolveBasicInfoSnapshot(babyUid, dateStr, {
      includeFallbacks: false,
      includeProfileInitial: true
    });
    const sourceTag = snapshot.source === 'v2_growth_record' ? 'record' : 'history-feeding';
    return {
      weight: snapshot.weight || '',
      height: snapshot.height || '',
      headCircumference: snapshot.headCircumference || '',
      naturalProteinCoefficient: snapshot.naturalProteinCoefficient || '',
      specialProteinCoefficient: snapshot.specialProteinCoefficient || '',
      calorieCoefficient: snapshot.calorieCoefficient || '',
      weightSource: snapshot.weight ? sourceTag : 'empty',
      heightSource: snapshot.height ? sourceTag : 'empty',
      headCircumferenceSource: snapshot.headCircumference ? sourceTag : 'empty'
    };
  },

  // 获取当天的详细记录
  async fetchDailyRecords(dateStr, options = {}) {
    if (dateStr !== this.data.selectedDate) return;
    const silent = options.silent;
    const babyUid = getBabyUid();
    const previousRequest = this._dailyRecordsRequest;
    const request = { date: dateStr, babyUid };
    this._dailyRecordsRequest = request;
    this._recordTabRequests = {};
    const isCurrent = () => this.isCurrentRecordsRequest(request);
    if (!silent) {
      // 先设置数据区域透明，创建平滑过渡效果
      this.setData({
        isDataLoading: true
      });
      this._dailyRecordsLoading = true;
      wx.showLoading({ title: '加载中...' });
    }
    
    try {
      const useV2Records = this.isV2RecordsSource();
      if (useV2Records) {
        const contextChanged = previousRequest?.date !== dateStr || previousRequest?.babyUid !== babyUid;
        // 换日期或宝宝时清空旧内容，加载失败也不会展示另一日期的记录。
        const resetState = contextChanged
          ? { ...this.buildV2SummaryState(dateStr), dayMarks: [] }
          : {};
        this.setData({
          ...resetState,
          loadedRecordTabs: {},
          loadingRecordTabs: {},
          isDataLoading: this.data.isDataLoading
        });
      }

      // 确保配奶设置已加载；v2 记录已带营养快照，不读取旧配奶设置回退。
      if (!useV2Records && !this.data.nutritionSettings) {
        await this.loadNutritionSettings();
      }
      if (!isCurrent()) return;
      
      const db = wx.cloud.database();
      const _ = db.command;
      
      // 将日期字符串转换为Date对象
      const [year, month, day] = dateStr.split('-').map(Number);
      const startOfDay = new Date(year, month - 1, day, 0, 0, 0);
      const endOfDay = new Date(year, month - 1, day, 23, 59, 59);
      
      if (!babyUid) {
        console.error('未找到宝宝UID，跳过数据查询');
        if (!silent) {
          this.setData({ isDataLoading: false });
          wx.showToast({ title: '未找到宝宝信息', icon: 'none' });
        }
        return;
      }

      if (useV2Records) {
        // 汇总的喂奶条数和奶品明细依赖喂奶记录，不应受当前 Tab 影响。
        const [summary, feedingDetails] = await Promise.all([
          DailyRecordV2Service.getDailySummaryForDate(babyUid, dateStr),
          DailyRecordV2Service.getDailyRecordTabDetails(babyUid, dateStr, 'feeding')
        ]);
        if (!isCurrent()) return;
        this.applyV2DailySummary(summary, dateStr);
        this.applyDailyRecordTabDetails('feeding', feedingDetails);
        await this.loadActiveTabDetails(dateStr, babyUid);
        if (!isCurrent()) return;
        this.markSkipNextOnShowRefresh(dateStr, options);
        return;
      }

      let query = {
        date: _.gte(startOfDay).and(_.lte(endOfDay)),
        babyUid: babyUid
      };
      
      const legacyDailyRecordResultPromise = useV2Records
        ? Promise.resolve(null)
        : this.loadLegacyDailyRecordResult(db, query, dateStr, babyUid);
      const feedingResult = useV2Records
        ? await this.loadV2FeedingResult(babyUid, dateStr)
        : await legacyDailyRecordResultPromise;
      if (!isCurrent()) return;
      const [medicationResult, treatmentResult, bowelResult, legacyDailyRecordResult, v2FoodIntakeRecords] = await Promise.all([
        MedicationRecordModel.findByDate(dateStr, babyUid),
        TreatmentRecordModel.findByDate(dateStr, babyUid),
        db.collection('bowel_records').where({
          babyUid: babyUid,
          recordTime: _.gte(startOfDay).and(_.lte(endOfDay))
        }).orderBy('recordTime', 'desc').get(),
        useV2Records ? Promise.resolve(null) : legacyDailyRecordResultPromise,
        useV2Records ? FoodIntakeRecordModel.findByDate(babyUid, dateStr) : Promise.resolve([])
      ]);
      const historicalBasicInfoSnapshot = await this.loadBasicInfoSnapshotForRecords(dateStr, babyUid);
      if (!isCurrent()) return;
      const treatmentRecordsToSet = formatTreatmentRecords((treatmentResult.success ? treatmentResult.data : []) || []);
      const effectiveFeedingResult = useV2Records
        ? await this.mergeV2FeedingWithV2FoodIntakes(feedingResult, v2FoodIntakeRecords, dateStr, babyUid)
        : feedingResult;
      if (!isCurrent()) return;

      if (effectiveFeedingResult.data && effectiveFeedingResult.data.length > 0) {
        const record = await this.consolidateFeedingRecords(effectiveFeedingResult.data);
        if (!isCurrent()) return;
        const feedings = record.feedings || [];
        const intakes = normalizeIntakes(record.intakes || []);
        const foodIntakes = intakes.filter(item => item.type !== 'milk');
        const basicInfoSnapshot = this.resolveBasicInfoSnapshot(record, dateStr, historicalBasicInfoSnapshot);
        const recordWeight = basicInfoSnapshot.weight;
        const recordHeight = basicInfoSnapshot.height;
        const recordHeadCircumference = basicInfoSnapshot.headCircumference;

        const macroSummary = calculateMacroSummary(intakes, feedings, this.data.nutritionSettings || {}, treatmentRecordsToSet);
        const intakeOverview = calculateIntakeOverview(feedings, intakes, recordWeight, this.data.nutritionSettings || {}, treatmentRecordsToSet);
        const proteinSummaryDisplay = this.computeProteinSummaryDisplay(intakeOverview);

        const weightForCalorie = recordWeight;
        const heightForDisplay = recordHeight;
        const headCircumferenceForDisplay = recordHeadCircumference;
        const calorieMetrics = this.computeCalorieMetrics({
          totalCalories: macroSummary.calories,
          weight: weightForCalorie,
          dateStr: dateStr
        });
        
        // 获取药物记录数据
        const medicationRecordsToSet = (medicationResult.success ? medicationResult.data : []) || [];
        
        // 获取排便记录数据
        const bowelRecordsToSet = bowelResult.data || [];
        
        this.setData({
          recordId: record._id,
          feedings: feedings,
          intakes: intakes,
          foodIntakes: foodIntakes,
          foodMealGroups: groupFoodIntakesByMeal(foodIntakes),
          legacyFoodIntakes: getLegacyFoodIntakes(foodIntakes),
          macroSummary: macroSummary,
          macroRatios: this.computeMacroRatios(macroSummary),
          fatRatioRangeText: this.getFatRatioRangeText(dateStr),
          medicationRecords: medicationRecordsToSet,
          treatmentRecords: treatmentRecordsToSet,
          bowelRecords: bowelRecordsToSet,
          weight: weightForCalorie || '--',
          height: heightForDisplay || '--',
          headCircumference: headCircumferenceForDisplay || '--',
          weightSource: basicInfoSnapshot.weightSource,
          heightSource: basicInfoSnapshot.heightSource,
          headCircumferenceSource: basicInfoSnapshot.headCircumferenceSource,
          naturalProteinCoefficientInput: record.basicInfo?.naturalProteinCoefficient || '',
          specialProteinCoefficientInput: record.basicInfo?.specialProteinCoefficient || '',
          intakeOverview,
          proteinSummaryDisplay,
          dailyCaloriesTotal: calorieMetrics.dailyCaloriesTotal,
          caloriePerKg: calorieMetrics.caloriePerKg,
          goalKcalRange: calorieMetrics.goalKcalRange,
          calorieGoalPerKgRange: calorieMetrics.calorieGoalPerKgRange,
          summaryPreview: this.buildSummaryPreviewData({
            formattedSelectedDate: this.formatDisplayDate(dateStr),
            feedings,
            intakeOverview,
            proteinSummaryDisplay,
            weight: weightForCalorie || '--',
            height: heightForDisplay || '--',
            headCircumference: headCircumferenceForDisplay || '--',
            totalMilk: (intakeOverview?.milk?.normal?.volume || 0) + (intakeOverview?.milk?.special?.volume || 0),
            dailyCaloriesTotal: calorieMetrics.dailyCaloriesTotal,
            caloriePerKg: calorieMetrics.caloriePerKg,
            calorieGoalPerKgRange: calorieMetrics.calorieGoalPerKgRange,
            macroRatios: this.computeMacroRatios(macroSummary),
            naturalProteinCoefficient: record.basicInfo?.naturalProteinCoefficient || '',
            specialProteinCoefficient: record.basicInfo?.specialProteinCoefficient || ''
          }),
          hasRecord: true,
          isDataLoading: false // 设置数据加载完成
        });
        
        // 处理喂奶、用药和排便记录
        this.processFeedingData(record.feedings || [], intakes);
        this.processMedicationData(medicationRecordsToSet);
        this.processBowelData(bowelRecordsToSet);
      } else {
        // 没有喂养记录，但可能有药物记录和排便记录
        const medicationRecordsToSet = (medicationResult.success ? medicationResult.data : []) || [];
        const bowelRecordsToSet = bowelResult.data || [];
        const basicInfoSnapshot = this.resolveBasicInfoSnapshot({}, dateStr, historicalBasicInfoSnapshot);
        const defaultWeight = basicInfoSnapshot.weight || '--';
        const defaultHeight = basicInfoSnapshot.height || '--';
        const defaultHeadCircumference = basicInfoSnapshot.headCircumference || '--';
        const calorieMetrics = this.computeCalorieMetrics({
          totalCalories: treatmentRecordsToSet.reduce((sum, record) => sum + (Number(record.summary?.totalCalories) || 0), 0),
          weight: basicInfoSnapshot.weight,
          dateStr: dateStr
        });
        const intakeOverview = mergeTreatmentIntoOverview(createEmptyIntakeOverview(), treatmentRecordsToSet);
        const macroSummary = mergeTreatmentIntoMacroSummary({
          calories: 0,
          protein: 0,
          naturalProtein: 0,
          specialProtein: 0,
          carbs: 0,
          fat: 0
        }, treatmentRecordsToSet);
        const proteinSummaryDisplay = this.computeProteinSummaryDisplay(intakeOverview);
        
        this.setData({
          recordId: '',
          feedings: [],
          intakes: [],
          foodIntakes: [],
          foodMealGroups: [],
          legacyFoodIntakes: [],
          macroSummary,
          macroRatios: this.computeMacroRatios(macroSummary),
          fatRatioRangeText: this.getFatRatioRangeText(dateStr),
          medicationRecords: medicationRecordsToSet,
          treatmentRecords: treatmentRecordsToSet,
          bowelRecords: bowelRecordsToSet,
          weight: defaultWeight,
          height: defaultHeight,
          headCircumference: defaultHeadCircumference,
          weightSource: basicInfoSnapshot.weightSource,
          heightSource: basicInfoSnapshot.heightSource,
          headCircumferenceSource: basicInfoSnapshot.headCircumferenceSource,
          hasRecord: medicationRecordsToSet.length > 0 || treatmentRecordsToSet.length > 0 || bowelRecordsToSet.length > 0, // 如果有药物/治疗/排便记录，也算有记录
          feedingRecords: [],
          totalNaturalMilk: 0,
          totalSpecialMilk: 0,
          totalMilk: 0,
          totalBreastMilkKcal: 0,
          totalSpecialMilkKcal: 0,
          goalKcalRange: calorieMetrics.goalKcalRange,
          calorieGoalPerKgRange: calorieMetrics.calorieGoalPerKgRange,
          dailyCaloriesTotal: calorieMetrics.dailyCaloriesTotal,
          caloriePerKg: calorieMetrics.caloriePerKg,
          totalFormulaPowderWeight: 0,
          naturalProteinCoefficient: '',
          specialProteinCoefficient: '',
          naturalProteinCoefficientInput: '',
          specialProteinCoefficientInput: '',
          intakeOverview,
          proteinSummaryDisplay,
          summaryPreview: this.buildSummaryPreviewData({
            formattedSelectedDate: this.formatDisplayDate(dateStr),
            feedings: [],
            intakeOverview,
            proteinSummaryDisplay,
            weight: defaultWeight,
            height: defaultHeight,
            headCircumference: defaultHeadCircumference,
            totalMilk: 0,
            dailyCaloriesTotal: calorieMetrics.dailyCaloriesTotal,
            caloriePerKg: calorieMetrics.caloriePerKg,
            calorieGoalPerKgRange: calorieMetrics.calorieGoalPerKgRange,
            macroRatios: this.computeMacroRatios(macroSummary),
            naturalProteinCoefficient: '',
            specialProteinCoefficient: ''
          }),
          isDataLoading: false // 设置数据加载完成
        });
        
        // 处理药物记录和排便记录
        this.processMedicationData(medicationRecordsToSet);
        this.processBowelData(bowelRecordsToSet);
        this.processFeedingData([], []);
      }
      this.markSkipNextOnShowRefresh(dateStr, options);
      
    } catch (error) {
      if (!isCurrent()) return;
      console.error('获取当日记录失败:', error);
      wx.showToast({
        title: '获取记录失败',
        icon: 'error'
      });
      
      // 即使加载失败也要重置加载状态
      this.setData({
        isDataLoading: false
      });
    } finally {
      if (isCurrent()) {
        this.setData({ isDataLoading: false });
        // 最新请求接管加载提示，包括静默刷新接续普通刷新的情况。
        if (this._dailyRecordsLoading) {
          this._dailyRecordsLoading = false;
          wx.hideLoading();
        }
        try {
          await this.loadDayMarksForDate(dateStr);
        } catch (error) {
          if (isCurrent()) console.error('加载当日备忘失败:', error);
        }
      }
    }
  },

  // 强制刷新数据（不使用缓存）
  async forceRefreshData() {
    try {
      // 清除本地数据
      this.setData({
      feedingRecords: [],
      intakes: [],
      foodIntakes: [],
      foodMealGroups: [],
      legacyFoodIntakes: [],
      medicationRecords: [],
      treatmentRecords: [],
      groupedMedicationRecords: [],
      medicationStats: [],
      bowelRecords: [],
      groupedBowelRecords: [],
      hasRecord: false,
      macroSummary: {
        calories: 0,
        protein: 0,
        naturalProtein: 0,
        specialProtein: 0,
        carbs: 0,
        fat: 0
      },
      macroRatios: { protein: 0, carbs: 0, fat: 0 }
    });
      
      // 重新获取数据
      await this.fetchDailyRecords(this.data.selectedDate);
      
      console.log('数据强制刷新完成');
    } catch (error) {
      console.error('强制刷新数据失败:', error);
      wx.showToast({
        title: '刷新数据失败',
        icon: 'error'
      });
    }
  },

  // 处理喂奶数据
  processFeedingData: function(feedingRecords, intakes = this.data.intakes || []) {
    if (!feedingRecords || feedingRecords.length === 0) {
      const calorieMetrics = this.computeCalorieMetrics({
        totalCalories: 0,
        weight: this.data.weight,
        dateStr: this.data.selectedDate
      });
      const intakeOverview = calculateIntakeOverview([], intakes, this.data.weight, this.data.nutritionSettings || {}, this.data.treatmentRecords || []);

      this.setData({
        noFeeding: true,
        feedingRecords: [],
        totalNaturalMilk: 0,
        totalSpecialMilk: 0,
        totalMilk: 0,
        totalBreastMilkKcal: 0,
        totalSpecialMilkKcal: 0,
        goalKcalRange: calorieMetrics.goalKcalRange,
        calorieGoalPerKgRange: calorieMetrics.calorieGoalPerKgRange,
        caloriePerKg: calorieMetrics.caloriePerKg,
        dailyCaloriesTotal: calorieMetrics.dailyCaloriesTotal,
        totalFormulaPowderWeight: 0,
        naturalProteinCoefficient: '',
        specialProteinCoefficient: '',
        intakeOverview,
        proteinSummaryDisplay: this.computeProteinSummaryDisplay(intakeOverview),
        summaryPreview: this.buildSummaryPreviewData({
          feedings: [],
          intakeOverview,
          proteinSummaryDisplay: this.computeProteinSummaryDisplay(intakeOverview),
          totalMilk: 0,
          dailyCaloriesTotal: calorieMetrics.dailyCaloriesTotal,
          caloriePerKg: calorieMetrics.caloriePerKg,
          calorieGoalPerKgRange: calorieMetrics.calorieGoalPerKgRange,
          macroRatios: this.computeMacroRatios(this.data.macroSummary),
          // 没有喂奶就没有真实摄入，系数必须显式清空，不能回退到上一日期残留值。
          naturalProteinCoefficient: '',
          specialProteinCoefficient: ''
        })
      });
      return;
    }

    console.log('处理喂奶记录数据:', JSON.stringify(feedingRecords));
    
    // 按时间排序（优先使用startDateTime，其次使用startTime）
    feedingRecords.sort((a, b) => {
      let timeA, timeB;
      
      // 优先使用startDateTime进行排序
      if (a.startDateTime && b.startDateTime) {
        timeA = a.startDateTime instanceof Date ? a.startDateTime : new Date(a.startDateTime);
        timeB = b.startDateTime instanceof Date ? b.startDateTime : new Date(b.startDateTime);
        return timeB - timeA;
      }
      
      // 其次使用startTime进行排序
      if (a.startTime && b.startTime) {
        timeA = a.startTime instanceof Date ? a.startTime : new Date(a.startTime);
        timeB = b.startTime instanceof Date ? b.startTime : new Date(b.startTime);
        return timeB - timeA;
      }
      
      return 0;
    });
    
    // 处理每条记录的时间显示
    const nutritionSettings = this.data.nutritionSettings || {};
    const processedRecords = feedingRecords.map(record => {
      console.log('处理记录:', record);
      
      // 格式化开始时间
      let formattedStartTime = '--:--';
      if (record.startTime && typeof record.startTime === 'string' && record.startTime.includes(':')) {
        formattedStartTime = record.startTime;
      } else if (record.startDateTime) {
        const date = record.startDateTime instanceof Date ? record.startDateTime : new Date(record.startDateTime);
        if (!isNaN(date.getTime())) {
          formattedStartTime = `${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`;
        }
      } else if (record.startTime) {
        const date = record.startTime instanceof Date ? record.startTime : new Date(record.startTime);
        if (!isNaN(date.getTime())) {
          formattedStartTime = `${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`;
        }
      }

      const nutrition = record?.isV2FeedingRecord && record.nutritionSummary
        ? calculateMilkNutrition(record, nutritionSettings)
        : calculateMilkNutrition({
            naturalMilkVolume: record.naturalMilkVolume,
            formulaPowderWeight: getFormulaMilkPowder(record, nutritionSettings),
            specialMilkVolume: feedingCalculator.getSpecialMilkVolume(record),
            specialMilkPowder: feedingCalculator.getSpecialMilkPowder(record, nutritionSettings),
            naturalMilkType: record.naturalMilkType || 'breast'
          }, nutritionSettings);

      return {
        ...record,
        naturalMilkType: record.naturalMilkType || 'breast',
        formattedStartTime: formattedStartTime,
        displayTime: formattedStartTime,
        nutritionDisplay: {
          calories: nutrition.calories || 0,
          carbs: nutrition.carbs || 0,
          fat: nutrition.fat || 0,
          naturalProtein: nutrition.naturalProtein || 0,
          specialProtein: nutrition.specialProtein || 0
        }
      };
    });

    const intakeOverview = calculateIntakeOverview(processedRecords, intakes, this.data.weight, this.data.nutritionSettings || {}, this.data.treatmentRecords || []);
    const proteinSummaryDisplay = this.computeProteinSummaryDisplay(intakeOverview);
    this.setData({
      noFeeding: false,
      feedingRecords: processedRecords,
      intakeOverview,
      proteinSummaryDisplay
    }, () => {
      this.calculateTotalMilk(processedRecords);
    });
  },

  buildFeedingDisplay(record) {
    if (!record) return null;
    const settings = this.data.nutritionSettings || {};
    const naturalMilkVolume = record.naturalMilkVolume || 0;
    const specialMilkVolume = feedingCalculator.getSpecialMilkVolume(record);
    const nutrition = calculateMilkNutrition({
      naturalMilkVolume,
      formulaPowderWeight: getFormulaMilkPowder(record, settings),
      specialMilkVolume,
      specialMilkPowder: feedingCalculator.getSpecialMilkPowder(record, settings),
      naturalMilkType: record.naturalMilkType || 'breast'
    }, settings);

    const formulaPowderWeight = record.naturalMilkType === 'formula'
      ? getFormulaMilkPowder(record, settings)
      : 0;
    const specialPowderWeight = feedingCalculator.getSpecialMilkPowder(record, settings)
      || calculateSpecialMilkPowder(specialMilkVolume, settings);

    return {
      ...record,
      startTime: record.startTime || record.formattedStartTime || '',
      normalProtein: nutrition.naturalProtein || 0,
      normalProteinText: formatProteinText(nutrition.naturalProtein),
      normalCalories: nutrition.naturalCalories || 0,
      specialProtein: nutrition.specialProtein || 0,
      specialProteinText: formatProteinText(nutrition.specialProtein),
      specialCalories: nutrition.specialCalories || 0,
      formulaPowderWeight,
      specialPowderWeight,
      specialMilkPowder: record.specialMilkPowder || specialPowderWeight
    };
  },

  updateFeedingDisplay(scope) {
    if (scope === 'new') {
      const display = this.buildFeedingDisplay(this.data.newFeeding);
      this.setData({ newFeedingDisplay: display });
      return;
    }
    if (scope === 'edit') {
      const display = this.buildFeedingDisplay(this.data.editingFeeding);
      this.setData({ editingFeedingDisplay: display });
    }
  },

  // 计算总奶量
  calculateTotalMilk: function(records) {
    let totalNaturalMilk = 0;
    let totalSpecialMilk = 0;
    
    records.forEach(record => {
      if (record?.isV2FeedingRecord && record.totalMilkVolume !== undefined) {
        totalNaturalMilk += parseFloat(record.totalMilkVolume || 0);
        return;
      }
      totalNaturalMilk += parseFloat(record.naturalMilkVolume || 0);
      totalSpecialMilk += parseFloat(record.specialMilkVolume || 0);
    });
    
    // 计算总奶量
    const totalMilk = totalNaturalMilk + totalSpecialMilk;
    const currentWeight = parseFloat(this.data.weight);
    
    const settings = this.data.nutritionSettings || {};
    const canComputeNatural = this.isBreastSettingsComplete(settings);
    const canComputeSpecial = this.isSpecialSettingsComplete(settings);
    let naturalProteinCoefficient = '';
    let specialProteinCoefficient = '';
    // 以摄入总览为准计算蛋白量，避免只按奶量估算
    const overview = this.data.intakeOverview || calculateIntakeOverview(records, this.data.intakes || [], this.data.weight, this.data.nutritionSettings || {}, this.data.treatmentRecords || []);
    const naturalProteinFromOverview = (overview?.milk?.normal?.protein || 0) + (overview?.food?.naturalProtein || 0);
    const specialProteinFromOverview = (overview?.milk?.special?.protein || 0) + (overview?.food?.specialProtein || 0);
    
    if (currentWeight && currentWeight > 0 && (canComputeNatural || canComputeSpecial || naturalProteinFromOverview || specialProteinFromOverview)) {
      const naturalProteinPer100ml = Number(settings.natural_milk_protein);
      const specialProteinPer100g = Number(settings.special_milk_protein);
      const specialRatioPowder = Number(settings.special_milk_ratio?.powder);
      const specialRatioWater = Number(settings.special_milk_ratio?.water);
      const specialPowderWeight = canComputeSpecial
        ? (totalSpecialMilk * specialRatioPowder) / specialRatioWater
        : 0;
      
      // 优先使用总览中的蛋白数，兜底按配方估算
      const naturalProteinIntake = naturalProteinFromOverview || (canComputeNatural ? ((totalNaturalMilk * naturalProteinPer100ml) / 100) : 0);
      const specialProteinIntake = specialProteinFromOverview || (canComputeSpecial ? ((specialPowderWeight * specialProteinPer100g) / 100) : 0);
      if (naturalProteinIntake) {
        naturalProteinCoefficient = Math.round((naturalProteinIntake / currentWeight) * 100) / 100;
      }
      if (specialProteinIntake) {
        specialProteinCoefficient = Math.round((specialProteinIntake / currentWeight) * 100) / 100;
      }
    }

    const calorieMetrics = this.computeCalorieMetrics({
      totalCalories: this.data.macroSummary?.calories || 0,
      weight: this.data.weight,
      dateStr: this.data.selectedDate
    });

    this.setData({
      totalNaturalMilk: Math.round(totalNaturalMilk),
      totalSpecialMilk: Math.round(totalSpecialMilk),
      totalMilk: Math.round(totalMilk),
      totalBreastMilkKcal: Math.round(totalNaturalMilk * BREAST_MILK_KCAL),
      totalSpecialMilkKcal: Math.round(totalSpecialMilk * SPECIAL_MILK_KCAL),
      naturalProteinCoefficient: naturalProteinCoefficient,
      specialProteinCoefficient: specialProteinCoefficient,
      goalKcalRange: calorieMetrics.goalKcalRange,
      calorieGoalPerKgRange: calorieMetrics.calorieGoalPerKgRange,
      caloriePerKg: calorieMetrics.caloriePerKg,
      dailyCaloriesTotal: calorieMetrics.dailyCaloriesTotal,
      summaryPreview: this.buildSummaryPreviewData({
        totalMilk: Math.round(totalMilk),
        dailyCaloriesTotal: calorieMetrics.dailyCaloriesTotal,
        caloriePerKg: calorieMetrics.caloriePerKg,
        calorieGoalPerKgRange: calorieMetrics.calorieGoalPerKgRange,
        naturalProteinCoefficient,
        specialProteinCoefficient
      })
    });

    this.refreshMacroSummary();
  },

  refreshMacroSummary() {
    const summary = calculateMacroSummary(this.data.intakes || [], this.data.feedings || [], this.data.nutritionSettings || {}, this.data.treatmentRecords || []);
    const calorieMetrics = this.computeCalorieMetrics({
      totalCalories: summary.calories,
      weight: this.data.weight,
      dateStr: this.data.selectedDate
    });
    this.setData({
      macroSummary: summary,
      macroRatios: this.computeMacroRatios(summary),
      goalKcalRange: calorieMetrics.goalKcalRange,
      calorieGoalPerKgRange: calorieMetrics.calorieGoalPerKgRange,
      caloriePerKg: calorieMetrics.caloriePerKg,
      dailyCaloriesTotal: calorieMetrics.dailyCaloriesTotal,
      summaryPreview: this.buildSummaryPreviewData({
        dailyCaloriesTotal: calorieMetrics.dailyCaloriesTotal,
        caloriePerKg: calorieMetrics.caloriePerKg,
        calorieGoalPerKgRange: calorieMetrics.calorieGoalPerKgRange,
        macroRatios: this.computeMacroRatios(summary)
      })
    });
  },

  // 下拉刷新
  onPullDownRefresh: async function() {
    require('../../utils/feedback').refreshUnreadSilently({ force: true });
    try {
      if (this.data.selectedDate) {
        await this.fetchDailyRecords(this.data.selectedDate);
      }
    } finally {
      wx.stopPullDownRefresh();
    }
  },

  // 获取最近的喂奶记录数据作为默认值
  async getLatestFeedingData() {
    try {
      // 首先检查当前选择日期的记录
      if (this.data.feedingRecords?.length > 0) {
        const lastFeeding = this.data.feedingRecords[this.data.feedingRecords.length - 1];
        return {
          naturalMilkVolume: lastFeeding.naturalMilkVolume || '',
          specialMilkVolume: lastFeeding.specialMilkVolume || '0',
          naturalMilkType: lastFeeding.naturalMilkType || 'breast'
        };
      }
      
      // 如果当前日期没有记录，查询最近的历史记录
      const db = wx.cloud.database();
      const app = getApp();
      const babyUid = app.globalData.babyUid || wx.getStorageSync('baby_uid');
      
      if (!babyUid) {
        console.warn('未找到宝宝UID，无法获取历史记录');
        return this.getCalculatedDefaultValues();
      }
      
      // 查询最近7天的记录
      const selectedDate = new Date(this.data.selectedDate);
      const sevenDaysAgo = new Date(selectedDate);
      sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
      
      const result = await db.collection('feeding_records')
        .where({
          babyUid: babyUid,
          date: db.command.gte(sevenDaysAgo).and(db.command.lt(selectedDate))
        })
        .orderBy('date', 'desc')
        .limit(5)
        .get();
      
      // 查找最新的喂奶记录
      for (const record of result.data) {
        if (record.feedings && record.feedings.length > 0) {
          // 获取该天最后一次喂奶记录
          const sortedFeedings = record.feedings.sort((a, b) => {
            const timeA = a.startDateTime ? new Date(a.startDateTime) : new Date(`2000-01-01 ${a.startTime || '00:00'}`);
            const timeB = b.startDateTime ? new Date(b.startDateTime) : new Date(`2000-01-01 ${b.startTime || '00:00'}`);
            return timeB - timeA;
          });
          
          const latestFeeding = sortedFeedings[0];
          return {
            naturalMilkVolume: latestFeeding.naturalMilkVolume || '',
            specialMilkVolume: latestFeeding.specialMilkVolume || '0',
            naturalMilkType: latestFeeding.naturalMilkType || 'breast'
          };
        }
      }
      
      // 如果没有找到历史记录，返回计算的默认值
      return this.getCalculatedDefaultValues();
      
    } catch (error) {
      console.error('获取最近喂奶记录失败:', error);
      return this.getCalculatedDefaultValues();
    }
  },

  // 基于体重计算的默认值
  getCalculatedDefaultValues() {
    if (this.data.babyInfo?.weight && this.isNutritionSettingsComplete(this.data.nutritionSettings)) {
      const weight = parseFloat(this.data.babyInfo.weight);
      const settings = this.data.nutritionSettings;
      
      // 计算每日所需天然蛋白量
      const dailyNaturalProtein = weight * (settings.natural_protein_coefficient || 1.2);
      
      // 计算每日所需天然奶量
      const naturalMilkNeeded = (dailyNaturalProtein * 100) / (settings.natural_milk_protein || 1.1);
      
      // 假设一天8顿，计算每顿的理想量
      const perFeedingNaturalMilk = naturalMilkNeeded / 8;
      
      if (perFeedingNaturalMilk > 0) {
        return {
          naturalMilkVolume: Math.round(perFeedingNaturalMilk).toString(),
          specialMilkVolume: '0',
          naturalMilkType: 'breast'
        };
      }
    }
    
    // 兜底默认值
    return {
      naturalMilkVolume: '',
      specialMilkVolume: '0',
      naturalMilkType: 'breast'
    };
  },

  // 显示补充喂奶记录弹窗
  async showAddFeedingModal() {
    // 默认设置当前时间
    const now = new Date();
    const hour = now.getHours().toString().padStart(2, '0');
    const minute = now.getMinutes().toString().padStart(2, '0');
    const currentTime = `${hour}:${minute}`;
    
    // 获取最近的喂奶数据作为默认值
    const defaultValues = await this.getLatestFeedingData();
    
    const naturalMilk = parseFloat(defaultValues.naturalMilkVolume) || 0;
    const specialMilk = parseFloat(defaultValues.specialMilkVolume) || 0;
    const totalVolume = naturalMilk + specialMilk;
    
    // 计算特奶粉重量
    let specialMilkPowder = 0;
    if (specialMilk > 0) {
      if (this.data.nutritionSettings && this.data.nutritionSettings.special_milk_ratio) {
        const ratio = this.data.nutritionSettings.special_milk_ratio;
        specialMilkPowder = Math.round((specialMilk * ratio.powder / ratio.water) * 10) / 10;
      } else {
        // 使用默认配比 13.5g/90ml
        specialMilkPowder = Math.round((specialMilk * 13.5 / 90) * 10) / 10;
      }
    }

    const newFeeding = {
      startTime: currentTime,
      naturalMilkVolume: defaultValues.naturalMilkVolume,
      naturalMilkType: defaultValues.naturalMilkType || 'breast',
      specialMilkVolume: defaultValues.specialMilkVolume,
      totalVolume: totalVolume.toString(),
      specialMilkPowder: specialMilkPowder
    };

    if (!this.ensureFeedingSettings('new', newFeeding)) {
      return;
    }

    this.setData({
      showAddFeedingModal: true,
      newFeeding: {
        ...newFeeding
      }
    }, () => {
      this.updateFeedingDisplay('new');
    });
  },

  // 隐藏补充喂奶记录弹窗
  hideAddFeedingModal() {
    console.log('隐藏喂奶记录弹窗');
    this.setData({
      showAddFeedingModal: false,
      newFeedingDisplay: null
    });
  },

  onNaturalMilkTypeChange(e) {
    const { scope, type } = e.currentTarget.dataset;
    const path = scope === 'new'
      ? 'newFeeding.naturalMilkType'
      : scope === 'edit'
        ? 'editingFeeding.naturalMilkType'
        : '';
    if (!path) return;
    if (type === 'formula' && !this.isFormulaSettingsComplete()) {
      this.promptNutritionSetup(true, '请先在“奶粉管理”中填写普奶冲配参数，再记录普奶数据。');
      return;
    }
    if (type === 'breast' && !this.isBreastSettingsComplete()) {
      this.promptNutritionSetup(true, '请先在“奶粉管理”中填写母乳蛋白浓度，再记录母乳数据。');
      return;
    }
    this.setData({
      [path]: type
    }, () => {
      if (scope === 'new' || scope === 'edit') {
        this.updateFeedingDisplay(scope);
      }
    });
  },

  // 显示补充用药记录弹窗
  async showAddMedicationModal() {
    console.log('显示用药记录弹窗', this.data.showAddMedicationModal);
    await this.loadMedications();
    const now = new Date();
    const currentTime = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`;
    
    this.setData({
      showAddMedicationModal: true
    }, () => {
      console.log('设置完成，弹窗状态:', this.data.showAddMedicationModal);
      this.setData({
        selectedMedicationIndex: 0,
        newMedication: {
          name: '',
          dosage: '',
          unit: '',
          time: currentTime,
          notes: ''
        }
      });
    });
  },

  goToMedicationManage() {
    this.setData({ showAddMedicationModal: false, showEditMedicationModal: false });
    wx.navigateTo({ url: '/pkg-misc/medications/index' });
  },

  // 隐藏补充用药记录弹窗
  hideAddMedicationModal() {
    console.log('隐藏用药记录弹窗');
    this.setData({
      showAddMedicationModal: false,
      selectedMedicationIndex: 0,
      newMedication: {
        name: '',
        dosage: '',
        unit: '',
        time: '',
        notes: ''
      }
    });
  },

  // 新喂奶记录输入处理
  onNewFeedingInput(e) {
    console.log('喂奶记录输入', e.currentTarget.dataset.field, e.detail.value);
    const { field } = e.currentTarget.dataset;
    const value = e.detail.value;
    const newFeeding = { ...this.data.newFeeding };
    
    newFeeding[field] = value;
    
    // 重新计算总奶量（天然奶量 + 特奶量）
    if (field === 'specialMilkVolume' || field === 'naturalMilkVolume') {
      const natural = parseFloat(newFeeding.naturalMilkVolume) || 0;
      const special = parseFloat(newFeeding.specialMilkVolume) || 0;
      newFeeding.totalVolume = (natural + special).toFixed(1);
      
      // 计算特奶奶粉重量（根据配比 13.5g/90ml）
      if (this.data.nutritionSettings && this.data.nutritionSettings.special_milk_ratio) {
        const ratio = this.data.nutritionSettings.special_milk_ratio;
        newFeeding.specialMilkPowder = Math.round((special * ratio.powder / ratio.water) * 10) / 10;
      } else {
        // 使用默认配比 13.5g/90ml
        newFeeding.specialMilkPowder = Math.round((special * 13.5 / 90) * 10) / 10;
      }
    }
    
    this.setData({ newFeeding }, () => {
      this.updateFeedingDisplay('new');
    });
  },

  // 新喂奶记录时间选择处理
  onNewFeedingTimeChange(e) {
    console.log('喂奶记录时间变更', e.currentTarget.dataset.field, e.detail.value);
    const { field } = e.currentTarget.dataset;
    const newFeeding = { ...this.data.newFeeding };
    newFeeding[field] = e.detail.value;
    this.setData({ newFeeding }, () => {
      this.updateFeedingDisplay('new');
    });
  },

  handleNewFeedingModalInputChange(e) {
    const { field, value } = e.detail || {};
    if (!field) return;
    this.onNewFeedingInput({
      currentTarget: { dataset: { field } },
      detail: { value }
    });
  },

  handleNewFeedingModalTimeChange(e) {
    this.onNewFeedingTimeChange({
      currentTarget: { dataset: { field: 'startTime' } },
      detail: { value: e.detail.value }
    });
  },

  handleNewFeedingModalTypeChange(e) {
    this.onNaturalMilkTypeChange({
      currentTarget: { dataset: { scope: 'new', type: e.detail.type } }
    });
  },

  handleNewFeedingModalAdjust(e) {
    const { field, action } = e.detail || {};
    if (!field) return;
    this.applyFeedingAdjust('new', field, action);
  },

  // 新用药记录输入处理
  onNewMedicationInput(e) {
    const field = (e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.field) || e.detail.field;
    console.log('用药记录输入', field, e.detail.value);
    if (!field) {
      return;
    }
    const newMedication = { ...this.data.newMedication };
    newMedication[field] = e.detail.value;
    this.setData({ newMedication });
  },

  // 新用药记录时间选择处理
  onNewMedicationTimeChange(e) {
    const field = (e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.field) || e.detail.field;
    console.log('用药记录时间变更', field, e.detail.value);
    if (!field) {
      return;
    }
    const newMedication = { ...this.data.newMedication };
    newMedication[field] = e.detail.value;
    this.setData({ newMedication });
  },

  // 保存新的喂奶记录
  async saveNewFeeding() {
    if (!this.ensureFeedingSettings('new')) {
      return;
    }
    console.log('保存喂奶记录', this.data.newFeeding);
    
    const { startTime } = this.data.newFeeding;
    const totalVolume = feedingCalculator.getTotalVolume(this.data.newFeeding);
    
    // 验证输入
    if (!startTime) {
      wx.showToast({
        title: '请选择喂奶时间',
        icon: 'none'
      });
      return;
    }
    
    if (totalVolume <= 0) {
      wx.showToast({
        title: '请输入奶量',
        icon: 'none'
      });
      return;
    }
    
    // 验证结束时间大于开始时间
    const selectedDate = this.data.selectedDate; // 格式: YYYY-MM-DD
    const [year, month, day] = selectedDate.split('-').map(Number);
    
    const [startHour, startMinute] = startTime.split(':').map(Number);
    const startDateTime = new Date(year, month - 1, day, startHour, startMinute, 0);
    
    wx.showLoading({ title: '保存中...' });
    
    try {
      const db = wx.cloud.database();
      const _ = db.command;
      
      // 获取当天的开始和结束时间
      const [year, month, day] = this.data.selectedDate.split('-').map(Number);
      const startOfDay = new Date(year, month - 1, day, 0, 0, 0);
      const endOfDay = new Date(year, month - 1, day, 23, 59, 59);
      
      // 获取宝宝UID
      const app = getApp();
      const babyUid = app.globalData.babyUid || wx.getStorageSync('baby_uid');

      if (!babyUid) {
        wx.hideLoading();
        wx.showToast({ title: '未找到宝宝信息', icon: 'none' });
        return;
      }

      // 查询当天的记录
      const query = {
        date: _.gte(startOfDay).and(_.lte(endOfDay)),
        babyUid: babyUid
      };

      const res = await db.collection('feeding_records').where(query).get();

      const feeding = {
        startTime: startTime,           // 字符串格式，用于显示
        endTime: '',                    // 保留字段，兼容旧数据
        startDateTime: startDateTime,   // Date对象，用于排序和比较
        endDateTime: null,
        naturalMilkVolume: parseFloat(this.data.newFeeding.naturalMilkVolume) || 0,
        naturalMilkType: this.data.newFeeding.naturalMilkType || 'breast',
        specialMilkVolume: parseFloat(this.data.newFeeding.specialMilkVolume) || 0,
        totalVolume: feedingCalculator.getTotalVolume(this.data.newFeeding),
        specialMilkPowder: parseFloat(this.data.newFeeding.specialMilkPowder) || 0,
        babyUid: babyUid,          // 添加宝宝UID关联
        createdAt: new Date()      // 添加创建时间戳
      };
      const existingRecord = pickPrimaryFeedingRecord(res.data || []);
      const targetId = existingRecord?._id || (await findOrCreateDailyRecord(this.data.selectedDate, babyUid, this.buildPersistedBasicInfoForDate({}, this.data.selectedDate))).recordId;
      await db.collection('feeding_records').doc(targetId).update({
        data: {
          feedings: _.push([feeding]),
          updatedAt: db.serverDate()
        }
      });
      invalidateSearchForBaby(babyUid, 'legacy_feeding_created');

      wx.hideLoading();
      wx.showToast({
        title: '保存成功',
        icon: 'success'
      });

      // 强制重新加载数据
      await this.forceRefreshData();
      this.hideAddFeedingModal();

    } catch (error) {
      console.error('保存喂奶记录失败:', error);
      wx.hideLoading();
      wx.showToast({
        title: '保存失败',
        icon: 'error'
      });
    }
  },

  // 保存新的用药记录
  async saveNewMedication() {
    console.log('保存用药记录', this.data.newMedication);
    
    const { name, dosage, unit, time } = this.data.newMedication;
    
    // 验证输入
    if (!name) {
      wx.showToast({
        title: '请选择药物',
        icon: 'none'
      });
      return;
    }
    
    if (!dosage || dosage.trim() === '') {
      wx.showToast({
        title: '请输入用药剂量',
        icon: 'none'
      });
      return;
    }

    // 验证剂量是否为有效正数
    const dosageNum = parseFloat(dosage);
    if (isNaN(dosageNum) || dosageNum <= 0) {
      wx.showToast({
        title: '请输入有效的剂量数值',
        icon: 'none'
      });
      return;
    }
    
    if (!time) {
      wx.showToast({
        title: '请选择用药时间',
        icon: 'none'
      });
      return;
    }
    
    wx.showLoading({ title: '保存中...' });
    
    try {
      // 获取宝宝UID
      const app = getApp();
      const babyUid = app.globalData.babyUid || wx.getStorageSync('baby_uid');
      
      // 获取当天的开始时间
      const [year, month, day] = this.data.selectedDate.split('-').map(Number);
      
      // 创建完整的用药时间对象
      const [hours, minutes] = time.split(':').map(Number);
      const medicationTime = new Date(year, month - 1, day, hours, minutes, 0);
      
      // 查找药物ID（如果需要的话）
      const selectedMed = this.data.medications.find(med => med.name === name);
      const medicationId = selectedMed ? selectedMed._id : '';
      
      // 使用新的药物记录模型创建记录
      const medicationNotes = (this.data.newMedication.notes || '').trim();
      const result = await MedicationRecordModel.create({
         babyUid: babyUid,
         date: this.data.selectedDate,
         medicationId: medicationId,
         medicationName: name,
         dosage: parseFloat(dosage),
         unit: unit,
         actualTime: time,
         actualDateTime: medicationTime,
         ...(medicationNotes ? { notes: medicationNotes } : {})
       });
      
      if (result.success) {
        wx.hideLoading();
        wx.showToast({
          title: '保存成功',
          icon: 'success'
        });
        
        // 强制重新加载数据
        await this.forceRefreshData();
        this.hideAddMedicationModal();
      } else {
        throw new Error(result.message || '保存失败');
      }
      
    } catch (error) {
      console.error('保存用药记录失败:', error);
      wx.hideLoading();
      wx.showToast({
        title: '保存失败',
        icon: 'error'
      });
    }
  },

  // 加载药物配置
  async loadMedications() {
    try {
      const medications = await MedicationModel.getMedications();
      this.setData({ medications });
    } catch (error) {
      console.error('加载药物配置失败:', error);
    }
  },

  // 选择药物处理
  onMedicationSelect(e) {
    const index = Number(e.detail.value) || 0;
    const medication = this.data.medications[index];
    if (!medication) {
      return;
    }
    const newMedication = {
      ...this.data.newMedication,
      name: medication.name || '',
      dosage: medication.dosage || '',
      unit: medication.unit || '',
      frequency: medication.frequency || ''
    };
    this.setData({ newMedication, selectedMedicationIndex: index });
  },

  // 显示删除喂奶记录确认对话框
  deleteFeeding(e) {
    const index = (e.detail && e.detail.index !== undefined) ? e.detail.index : e.currentTarget.dataset.index;
    const feeding = this.data.feedingRecords[index];
    if (!feeding) {
      wx.showToast({
        title: '未找到喂奶记录',
        icon: 'none'
      });
      return;
    }
    const message = `确认删除 ${feeding.formattedStartTime} 的喂奶记录吗？`;
    
    this.setData({
      showDeleteConfirm: true,
      deleteConfirmMessage: message,
      deleteType: 'feeding',
      deleteIndex: index,
      deleteRecordId: feeding._id || feeding.id || ''
    });
  },

  // 显示删除用药记录确认对话框
  deleteMedication(e) {
    const recordId = e.currentTarget.dataset.recordId;
    console.log('点击删除药物记录，recordId:', recordId);
    
    const medication = this.data.medicationRecords.find(record => record._id === recordId);
    console.log('找到的药物记录:', medication);
    
    if (!medication) {
      wx.showToast({
        title: '未找到药物记录',
        icon: 'none'
      });
      return;
    }
    
    const message = `确认删除 ${medication.medicationName} (${medication.actualTime}) 的用药记录吗？`;
    
    console.log('设置删除确认对话框数据:', {
      deleteType: 'medication',
      deleteRecordId: recordId
    });
    
    this.setData({
      showDeleteConfirm: true,
      deleteConfirmMessage: message,
      deleteType: 'medication',
      deleteRecordId: recordId // 使用recordId而不是index
    });
  },

  // 隐藏删除确认对话框
  hideDeleteConfirm() {
    this.setData({
      showDeleteConfirm: false,
      deleteConfirmMessage: '',
      deleteType: '',
      deleteIndex: -1,
      deleteRecordId: ''
    });
  },

  // 确认删除记录
  async confirmDelete() {
    const { deleteType, deleteIndex, deleteRecordId, selectedDate } = this.data;
    
    // 检查是否有有效的删除目标
    if (deleteType === 'feeding' && deleteIndex < 0) {
      this.hideDeleteConfirm();
      return;
    }
    
    if ((deleteType === 'medication' || deleteType === 'bowel') && !deleteRecordId) {
      this.hideDeleteConfirm();
      return;
    }

    wx.showLoading({
      title: '删除中...',
      mask: true
    });

    try {
      if (deleteType === 'feeding') {
        if (this.isV2RecordsSource()) {
          const feeding = (this.data.feedingRecords || [])[deleteIndex] || {};
          const v2RecordId = deleteRecordId || feeding._id || feeding.id;
          if (!v2RecordId) {
            throw new Error('未找到要删除的v2喂奶记录');
          }
          await FeedingRecordV2Model.deleteRecord(v2RecordId);
          await DailySummaryV2Model.markDirty(getBabyUid(), this.data.selectedDate);
        } else {
        // 处理喂奶记录删除 — 与 daily-feeding 保持一致
        const recordId = this.data.recordId;
        if (!recordId) {
          throw new Error('未找到当天记录');
        }

        const updatedFeedings = (this.data.feedingRecords || []).filter((_, i) => i !== deleteIndex);

        const mutationBabyUid = getBabyUid();
        const db = wx.cloud.database();
        await db.collection('feeding_records').doc(recordId).update({
          data: {
            feedings: updatedFeedings,
            updatedAt: db.serverDate()
          }
        });
        invalidateSearchForBaby(mutationBabyUid, 'legacy_feeding_deleted');
        }

      } else if (deleteType === 'medication') {
        // 删除用药记录 - 使用新的药物记录模型
        const recordId = this.data.deleteRecordId;
        console.log('准备删除药物记录，recordId:', recordId);
        
        if (recordId) {
          const result = await MedicationRecordModel.delete(recordId);
          console.log('删除药物记录结果:', result);
          
          if (!result.success) {
            throw new Error(result.message || '删除失败');
          }
        } else {
          throw new Error('无法找到要删除的药物记录');
        }
      } else if (deleteType === 'bowel') {
        // 删除排便记录
        const recordId = this.data.deleteRecordId;
        console.log('准备删除排便记录，recordId:', recordId);
        
        if (recordId) {
          const db = wx.cloud.database();
          const result = await db.collection('bowel_records').doc(recordId).remove();
          console.log('删除排便记录结果:', result);
          
          if (!result.stats || result.stats.removed === 0) {
            throw new Error('删除失败，记录可能不存在');
          }
          await DailySummaryV2Model.markDirty(getBabyUid(), this.data.selectedDate);
        } else {
          throw new Error('无法找到要删除的排便记录');
        }
      }

      // 强制刷新数据
      await this.forceRefreshData();
      
      wx.hideLoading();
      wx.showToast({
        title: '删除成功',
        icon: 'success'
      });
    } catch (error) {
      console.error('删除记录失败:', error);
      wx.hideLoading();
      wx.showToast({
        title: '删除失败',
        icon: 'error'
      });
    }

    this.hideDeleteConfirm();
  },

  // 获取宝宝基本信息（包括默认体重）
  async getBabyInfo() {
    try {
      const db = wx.cloud.database();
      const app = getApp();
      const babyUid = app.globalData.babyUid || wx.getStorageSync('baby_uid');
      
      if (!babyUid) return;

      const res = await db.collection('baby_info').where({ babyUid }).limit(1).get();
      if (res.data && res.data.length > 0) {
        const babyInfo = res.data[0];
        this.setData({
          babyInfo,
          fatRatioRangeText: this.getFatRatioRangeText(this.data.selectedDate, babyInfo.birthday)
        });

        const fallbackUpdates = {};
        if (this.isTodayDate(this.data.selectedDate)) {
          if ((this.data.weight === '--' || this.data.weight === '') && this.data.weightSource !== 'record') {
            fallbackUpdates.weight = babyInfo.weight || '--';
            fallbackUpdates.weightSource = babyInfo.weight ? 'global' : 'empty';
          }
          if ((this.data.height === '--' || this.data.height === '') && this.data.heightSource !== 'record') {
            fallbackUpdates.height = babyInfo.height || '--';
            fallbackUpdates.heightSource = babyInfo.height ? 'global' : 'empty';
          }
          if (
            (this.data.headCircumference === '--' || this.data.headCircumference === '')
            && this.data.headCircumferenceSource !== 'record'
          ) {
            fallbackUpdates.headCircumference = babyInfo.headCircumference || '--';
            fallbackUpdates.headCircumferenceSource = babyInfo.headCircumference ? 'global' : 'empty';
          }
        }

        // 生日加载后重算热量区间，确保「推荐系数范围」按当前宝宝年龄匹配，并同步刷新汇总概览
        const calorieMetrics = this.computeCalorieMetrics({
          totalCalories: this.data.macroSummary?.calories || 0,
          weight: fallbackUpdates.weight ?? this.data.weight,
          dateStr: this.data.selectedDate
        });
        this.setData({
          ...fallbackUpdates,
          goalKcalRange: calorieMetrics.goalKcalRange,
          calorieGoalPerKgRange: calorieMetrics.calorieGoalPerKgRange,
          caloriePerKg: calorieMetrics.caloriePerKg,
          dailyCaloriesTotal: calorieMetrics.dailyCaloriesTotal,
          summaryPreview: this.buildSummaryPreviewData({
            ...fallbackUpdates,
            calorieGoalPerKgRange: calorieMetrics.calorieGoalPerKgRange,
            caloriePerKg: calorieMetrics.caloriePerKg,
            dailyCaloriesTotal: calorieMetrics.dailyCaloriesTotal
          })
        });
      }
    } catch (error) {
      console.error('获取宝宝信息失败:', error);
    }
  },
  
  // 处理用药记录
  processMedicationData: function(medicationRecords) {
    if (!medicationRecords || medicationRecords.length === 0) {
      this.setData({
        medicationRecords: [],
        groupedMedicationRecords: [],
        medicationStats: []
      });
      return;
    }

    console.log('处理用药记录数据:', JSON.stringify(medicationRecords));
    
    const processedMedicationRecords = medicationRecords.map(record => {
      console.log('处理用药记录:', record);
      
      // 直接使用新数据结构的原始数据，WXML 已适配新字段
      return {
        ...record
      };
    });
    
    // 按时间排序
    processedMedicationRecords.sort((a, b) => {
      // 如果时间格式是无效的，则排在后面
      if (!a.actualTime && b.actualTime) return 1;
      if (a.actualTime && !b.actualTime) return -1;
      if (!a.actualTime && !b.actualTime) return 0;
      
      // 将时间转换为分钟数进行比较
      const getMinutes = (timeStr) => {
        const [hours, minutes] = timeStr.split(':').map(Number);
        return hours * 60 + minutes;
      };
      
      // 降序排列（最近的时间在前）
      return getMinutes(b.actualTime) - getMinutes(a.actualTime);
    });

    // 使用MedicationRecordModel的分组功能
    const groupedMedicationRecords = MedicationRecordModel.groupRecordsByMedication(processedMedicationRecords);
    const medicationStats = buildMedicationDayStats(processedMedicationRecords);

    this.setData({
      medicationRecords: processedMedicationRecords,
      groupedMedicationRecords: groupedMedicationRecords,
      medicationStats: medicationStats
    });
  },

  // 打开编辑喂奶记录弹窗
  openEditFeedingModal(e) {
    const index = (e.detail && e.detail.index !== undefined) ? e.detail.index : e.currentTarget.dataset.index;
    const feeding = this.data.feedingRecords[index];

    // 计算总奶量（如果没有的话）
    const totalVolume = feedingCalculator.getTotalVolume(feeding);
    
    const specialMilkPowder = feedingCalculator.getSpecialMilkPowder(
      feeding,
      this.data.nutritionSettings || {}
    );

    let formattedStartTime = feeding.formattedStartTime;
    if (!formattedStartTime) {
      if (feeding.startTime && typeof feeding.startTime === 'string' && feeding.startTime.includes(':')) {
        formattedStartTime = feeding.startTime;
      } else if (feeding.startDateTime) {
        const date = feeding.startDateTime instanceof Date ? feeding.startDateTime : new Date(feeding.startDateTime);
        if (!isNaN(date.getTime())) {
          formattedStartTime = `${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`;
        }
      }
    }

    this.setData({
      showEditFeedingModal: true,
      editingFeedingIndex: index,
      editingFeeding: { 
        ...feeding,
        naturalMilkType: feeding.naturalMilkType || 'breast',
        formattedStartTime: formattedStartTime || '',
        totalVolume: totalVolume,
        specialMilkPowder: specialMilkPowder
      }
    }, () => {
      this.updateFeedingDisplay('edit');
    });
  },
  
  // 隐藏编辑喂奶记录弹窗
  hideEditFeedingModal() {
    this.setData({
      showEditFeedingModal: false,
      editingFeedingIndex: -1,
      editingFeeding: null,
      editingFeedingDisplay: null
    });
  },
  
  // 编辑喂奶记录输入处理
  onEditFeedingInput(e) {
    const { field } = e.currentTarget.dataset;
    const value = e.detail.value;
    const editingFeeding = { ...this.data.editingFeeding };
    
    editingFeeding[field] = value;
    
    // 重新计算总奶量（天然奶量 + 特奶量）
    if (field === 'specialMilkVolume' || field === 'naturalMilkVolume') {
      const natural = parseFloat(editingFeeding.naturalMilkVolume) || 0;
      const special = parseFloat(editingFeeding.specialMilkVolume) || 0;
      editingFeeding.totalVolume = (natural + special).toFixed(1);
      
      if (field === 'specialMilkVolume') {
        if (this.data.nutritionSettings && this.data.nutritionSettings.special_milk_ratio) {
          const ratio = this.data.nutritionSettings.special_milk_ratio;
          editingFeeding.specialMilkPowder = Math.round((special * ratio.powder / ratio.water) * 10) / 10;
        } else {
          // 使用默认配比 13.5g/90ml
          editingFeeding.specialMilkPowder = Math.round((special * 13.5 / 90) * 10) / 10;
        }
      }
    }
    
    this.setData({ editingFeeding }, () => {
      this.updateFeedingDisplay('edit');
    });
  },
  
  // 编辑喂奶记录时间选择处理
  onEditFeedingTimeChange(e) {
    const { field } = e.currentTarget.dataset;
    const value = e.detail.value;
    const editingFeeding = { ...this.data.editingFeeding };
    
    editingFeeding[field] = value;
    this.setData({ editingFeeding }, () => {
      this.updateFeedingDisplay('edit');
    });
  },

  handleEditFeedingModalInputChange(e) {
    const { field, value } = e.detail || {};
    if (!field) return;
    this.onEditFeedingInput({
      currentTarget: { dataset: { field } },
      detail: { value }
    });
  },

  handleEditFeedingModalTimeChange(e) {
    this.onEditFeedingTimeChange({
      currentTarget: { dataset: { field: 'formattedStartTime' } },
      detail: { value: e.detail.value }
    });
  },

  handleEditFeedingModalTypeChange(e) {
    this.onNaturalMilkTypeChange({
      currentTarget: { dataset: { scope: 'edit', type: e.detail.type } }
    });
  },

  handleEditFeedingModalAdjust(e) {
    const { field, action } = e.detail || {};
    if (!field) return;
    this.applyFeedingAdjust('edit', field, action);
  },

  applyFeedingAdjust(scope, field, action) {
    const key = scope === 'edit' ? 'editingFeeding' : 'newFeeding';
    const target = this.data[key] || {};
    const currentValue = parseFloat(target[field]) || 0;
    const nextValue = action === 'increase'
      ? currentValue + 5
      : Math.max(0, currentValue - 5);
    if (scope === 'edit') {
      this.onEditFeedingInput({
        currentTarget: { dataset: { field } },
        detail: { value: nextValue.toString() }
      });
    } else {
      this.onNewFeedingInput({
        currentTarget: { dataset: { field } },
        detail: { value: nextValue.toString() }
      });
    }
  },
  
  // 保存编辑后的喂奶记录
  async saveEditedFeeding() {
    try {
      wx.showLoading({ title: '保存中...' });

      if (!this.ensureFeedingSettings('edit')) {
        wx.hideLoading();
        return;
      }
      
      const { editingFeeding, editingFeedingIndex, selectedDate } = this.data;
      
      // 验证输入
      if (!editingFeeding.formattedStartTime) {
        wx.showToast({
          title: '请选择喂奶时间',
          icon: 'none'
        });
        wx.hideLoading();
        return;
      }
      
      if (!editingFeeding.naturalMilkVolume && !editingFeeding.specialMilkVolume) {
        wx.showToast({
          title: '请输入奶量',
          icon: 'none'
        });
        wx.hideLoading();
        return;
      }
      
      // 准备更新的数据
      const db = wx.cloud.database();
      const _ = db.command;
      
      // 获取当天的开始和结束时间
      const [year, month, day] = selectedDate.split('-').map(Number);
      const startOfDay = new Date(year, month - 1, day, 0, 0, 0);
      const endOfDay = new Date(year, month - 1, day, 23, 59, 59);
      
      // 解析时间
      const [startHour, startMinute] = editingFeeding.formattedStartTime.split(':').map(Number);
      
      const startDateTime = new Date(year, month - 1, day, startHour, startMinute, 0);

      // 查询当天记录（添加babyUid条件）
      const app = getApp();
      const babyUid = app.globalData.babyUid || wx.getStorageSync('baby_uid');
      
      if (!babyUid) {
        wx.hideLoading();
        wx.showToast({ title: '未找到宝宝信息', icon: 'none' });
        return;
      }

      const whereQuery = {
        date: _.gte(startOfDay).and(_.lte(endOfDay)),
        babyUid: babyUid
      };
      
      const res = await db.collection('feeding_records')
        .where(whereQuery)
        .get();
      
      if (res.data.length === 0) {
        wx.hideLoading();
        wx.showToast({
          title: '未找到记录',
          icon: 'error'
        });
        return;
      }
      
      // 获取记录并更新
      const record = pickPrimaryFeedingRecord(res.data || []);
      if (!record) {
        wx.hideLoading();
        wx.showToast({
          title: '未找到记录',
          icon: 'error'
        });
        return;
      }
      const feedings = [...record.feedings];
      
      // 找到要编辑的记录（通过对比时间和奶量来确定）
      const originalFeeding = this.data.feedingRecords[editingFeedingIndex];
      let targetIndex = -1;
      
              // 尝试通过时间和奶量匹配找到对应的记录
        for (let i = 0; i < feedings.length; i++) {
          const feeding = feedings[i];
          let feedingStartTime = '';
          
          // 处理时间格式
          if (feeding.startTime && typeof feeding.startTime === 'string' && feeding.startTime.includes(':')) {
            feedingStartTime = feeding.startTime;
          } else if (feeding.startDateTime) {
            const date = new Date(feeding.startDateTime);
            if (!isNaN(date.getTime())) {
              feedingStartTime = `${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`;
            }
          }
          
          // 匹配条件：时间相同且天然奶量相同
          if (feedingStartTime === originalFeeding.formattedStartTime && 
              Math.abs(parseFloat(feeding.naturalMilkVolume || 0) - parseFloat(originalFeeding.naturalMilkVolume || 0)) < 0.1) {
            targetIndex = i;
            break;
          }
        }
      
      if (targetIndex >= 0) {
        // 更新记录，确保包含完整的時間字段
        feedings[targetIndex] = {
          ...feedings[targetIndex],
          startTime: editingFeeding.formattedStartTime,      // 字符串格式，用于显示
          startDateTime: startDateTime,                      // Date对象，用于排序和比较
          endTime: '',
          endDateTime: null,
          naturalMilkVolume: parseFloat(editingFeeding.naturalMilkVolume) || 0,
          naturalMilkType: editingFeeding.naturalMilkType || 'breast',
          specialMilkVolume: parseFloat(editingFeeding.specialMilkVolume) || 0,
          totalVolume: feedingCalculator.getTotalVolume(editingFeeding),
          formulaPowderWeight: editingFeeding.naturalMilkType === 'formula'
            ? feedingCalculator.getFormulaMilkPowder(editingFeeding, this.data.nutritionSettings || {})
            : 0,
          specialMilkPowder: feedingCalculator.getSpecialMilkPowder(editingFeeding, this.data.nutritionSettings || {}),
          babyUid: babyUid // 确保记录包含babyUid
        };
        
        // 更新数据库
        const updateResult = await db.collection('feeding_records').doc(record._id).update({
          data: {
            feedings: feedings,
            updatedAt: db.serverDate()
          }
        });
        invalidateSearchForBaby(babyUid, 'legacy_feeding_updated');
        
        console.log('编辑喂奶记录数据库更新结果:', updateResult);
        
        wx.hideLoading();
        wx.showToast({
          title: '保存成功',
          icon: 'success'
        });
        
        // 强制重新加载数据
        await this.forceRefreshData();
        this.hideEditFeedingModal();
      } else {
        console.error('编辑喂奶记录失败: 未找到匹配的记录', {
          targetIndex,
          originalFeeding,
          feedingsInDb: feedings.map(f => ({
            startTime: f.startTime,
            naturalMilkVolume: f.naturalMilkVolume
          }))
        });
        
        wx.hideLoading();
        wx.showToast({
          title: '未找到要编辑的记录',
          icon: 'none'
        });
      }
      
    } catch (error) {
      console.error('保存编辑记录失败:', error);
      wx.hideLoading();
      wx.showToast({
        title: '保存失败',
        icon: 'error'
      });
    }
  },

  // 打开编辑用药记录弹窗
  openEditMedicationModal(e) {
    const recordId = e.currentTarget.dataset.recordId;
    const medication = this.data.medicationRecords.find(record => record._id === recordId);
    
    if (!medication) {
      wx.showToast({
        title: '未找到药物记录',
        icon: 'none'
      });
      return;
    }
    
    this.setData({
      showEditMedicationModal: true,
      editingMedicationRecordId: recordId, // 使用recordId而不是index
      editingMedication: { ...medication }
    });
  },
  
  // 隐藏编辑用药记录弹窗
  hideEditMedicationModal() {
    this.setData({
      showEditMedicationModal: false,
      editingMedicationIndex: -1,
      editingMedicationRecordId: '',
      editingMedication: null
    });
  },
  
  // 编辑用药记录输入处理
  onEditMedicationInput(e) {
    const field = (e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.field) || e.detail.field;
    const value = e.detail.value;
    if (!field) {
      return;
    }
    const editingMedication = { ...this.data.editingMedication };
    
    editingMedication[field] = value;
    this.setData({ editingMedication });
  },

  // 编辑用药记录时间选择处理
  onEditMedicationTimeChange(e) {
    const rawField = (e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.field) || e.detail.field;
    const value = e.detail.value;
    if (!rawField) {
      return;
    }
    const editingMedication = { ...this.data.editingMedication };
    const field = rawField === 'time' ? 'actualTime' : rawField;
    editingMedication[field] = value;
    this.setData({ editingMedication });
  },
  
  // 保存编辑后的用药记录
  async saveEditedMedication() {
    try {
      wx.showLoading({ title: '保存中...' });
      
      const { editingMedication, selectedDate } = this.data;
      
      // 验证输入
      if (!editingMedication.actualTime) {
        wx.showToast({
          title: '请选择用药时间',
          icon: 'none'
        });
        wx.hideLoading();
        return;
      }

      const dosageValue = editingMedication.dosage;
      if (dosageValue === null || dosageValue === undefined || String(dosageValue).trim() === '') {
        wx.showToast({
          title: '请输入用药剂量',
          icon: 'none'
        });
        wx.hideLoading();
        return;
      }

      // 验证剂量是否为有效正数
      const dosage = parseFloat(dosageValue);
      if (isNaN(dosage) || dosage <= 0) {
        wx.showToast({
          title: '请输入有效的剂量数值',
          icon: 'none'
        });
        wx.hideLoading();
        return;
      }
      
      if (!editingMedication._id) {
        wx.showToast({
          title: '记录ID不存在',
          icon: 'error'
        });
        wx.hideLoading();
        return;
      }
      
      // 获取日期和时间
      const [year, month, day] = selectedDate.split('-').map(Number);
      const [hours, minutes] = editingMedication.actualTime.split(':').map(Number);
      const medicationTime = new Date(year, month - 1, day, hours, minutes, 0);
      
      // 使用新的药物记录模型更新
      const medicationNotes = (editingMedication.notes || '').trim();
      const result = await MedicationRecordModel.update(editingMedication._id, {
        actualTime: editingMedication.actualTime, // 保存为字符串格式
        actualDateTime: medicationTime, // 保存为Date对象
        dosage: parseFloat(editingMedication.dosage), // 确保是数字类型
        medicationName: editingMedication.medicationName,
        ...(medicationNotes ? { notes: medicationNotes } : { notes: '' })
      });
      
      if (result.success) {
        wx.hideLoading();
        wx.showToast({
          title: '保存成功',
          icon: 'success'
        });
        
        // 强制重新加载数据
        await this.forceRefreshData();
        this.hideEditMedicationModal();
      } else {
        throw new Error(result.message || '更新失败');
      }
      
    } catch (error) {
      console.error('保存编辑用药记录失败:', error);
      wx.hideLoading();
      wx.showToast({
        title: '保存失败',
        icon: 'error'
      });
    }
  },

  // 加载配奶参数设置
  async loadNutritionSettings() {
    try {
      // 获取宝宝UID
      const app = getApp();
      const babyUid = app.globalData.babyUid || wx.getStorageSync('baby_uid');
      
      const defaultSettings = NutritionModel.createDefaultSettings();
      
      if (!babyUid) {
        console.warn('未找到宝宝UID，无法加载配奶设置');
        this.setData({
          nutritionSettings: defaultSettings,
          needsNutritionSetup: true
        });
        this.promptNutritionSetup();
        return;
      }
      
      const settings = await NutritionModel.getNutritionSettings(babyUid);
      const mergedSettings = {
        ...defaultSettings,
        ...(settings || {}),
        special_milk_ratio: {
          ...defaultSettings.special_milk_ratio,
          ...(settings?.special_milk_ratio || {})
        },
        formula_milk_ratio: {
          ...defaultSettings.formula_milk_ratio,
          ...(settings?.formula_milk_ratio || {})
        }
      };
      
      const isComplete = this.isNutritionSettingsComplete(mergedSettings);
      this.setData({
        nutritionSettings: mergedSettings,
        needsNutritionSetup: !isComplete,
        hasShownNutritionPrompt: isComplete ? false : this.data.hasShownNutritionPrompt
      });
      
      if (!isComplete) {
        this.promptNutritionSetup();
      }
    } catch (error) {
      console.error('加载配奶参数设置失败:', error);
      this.setData({
        nutritionSettings: NutritionModel.createDefaultSettings(),
        needsNutritionSetup: true,
        hasShownNutritionPrompt: this.data.hasShownNutritionPrompt
      });
      this.promptNutritionSetup();
    }
  },

  // 阻止事件冒泡
  preventBubble() {
    // 阻止事件冒泡
  },

  // === 排便记录相关方法 ===
  
  // 处理排便记录数据
  processBowelData(bowelRecords) {
    if (!bowelRecords || bowelRecords.length === 0) {
      this.setData({
        bowelRecords: [],
        groupedBowelRecords: [],
        bowelStats: createEmptyBowelStats()
      });
      return;
    }

    // 处理记录，添加显示用的文本
    const processedRecords = bowelRecords.map(record => ({
      ...record,
      typeIcon: getBowelTypeIcon(record.type),
      consistencyIcon: getBowelConsistencyIcon(record.consistency),
      smellIcon: getBowelSmellIcon(record.smell),
      urineAmountText: getUrineAmountText(record.urineAmount),
      urineAmountIcon: getUrineAmountIcon(record.urineAmount),
      urineColorText: getUrineColorText(record.urineColor),
      urineColorIcon: getUrineColorIcon(record.urineColor),
      typeText: this.getBowelTypeText(record.type),
      consistencyText: record.consistency ? this.getConsistencyText(record.consistency) : '',
      colorText: record.color ? this.getColorText(record.color) : '',
      smellText: record.smell ? this.getSmellText(record.smell) : '',
      amountText: record.amount ? this.getAmountText(record.amount) : ''
    }));

    // 按类型分组
    const groupedRecords = this.groupBowelRecordsByType(processedRecords);

    this.setData({
      bowelRecords: processedRecords,
      groupedBowelRecords: groupedRecords,
      bowelStats: buildBowelStats(processedRecords)
    });
  },

  // 按类型分组排便记录
  groupBowelRecordsByType(records) {
    const groups = [];
    const typeOrder = ['stool', 'urine', 'mixed'];
    const typeLabels = {
      'stool': '大便',
      'urine': '小便', 
      'mixed': '混合'
    };
    
    typeOrder.forEach(type => {
      const typeRecords = records.filter(record => record.type === type);
      if (typeRecords.length > 0) {
        groups.push({
          type: type,
          typeText: typeLabels[type],
          records: typeRecords,
          count: typeRecords.length
        });
      }
    });
    
    return groups;
  },

  // 删除排便记录
  deleteBowelRecord(e) {
    const { recordId } = e.currentTarget.dataset;
    
    // 找到要删除的记录
    const record = this.data.bowelRecords.find(r => r._id === recordId);
    
    if (!record) {
      wx.showToast({
        title: '未找到记录',
        icon: 'none'
      });
      return;
    }
    
    this.setData({
      showDeleteConfirm: true,
      deleteConfirmMessage: `确定要删除 ${record.timeString} 的${record.typeText}记录吗？`,
      deleteType: 'bowel',
      deleteRecordId: recordId
    });
  },

  // 获取类型显示文本
  getBowelTypeText(type) {
    const typeMap = {
      'stool': '大便',
      'urine': '小便',
      'mixed': '混合'
    };
    return typeMap[type] || type;
  },

  // 获取性状显示文本
  getConsistencyText(consistency) {
    const consistencyMap = {
      'liquid': '水样',
      'loose': '稀便',
      'soft': '糊状',
      'normal': '正常',
      'hard': '干硬'
    };
    return consistencyMap[consistency] || consistency;
  },

  // 获取颜色显示文本
  getColorText(color) {
    const colorMap = {
      'yellow': '黄色',
      'green': '绿色',
      'brown': '褐色',
      'white': '白色',
      'red': '红色',
      'black': '黑色'
    };
    return colorMap[color] || color;
  },

  // 获取气味显示文本
  getSmellText(smell) {
    const smellMap = {
      'normal': '正常',
      'sour': '酸臭',
      'fishy': '腥臭',
      'odorless': '无味'
    };
    return smellMap[smell] || smell;
  },

  // 获取分量显示文本
  getAmountText(amount) {
    const amountMap = {
      'small': '少量',
      'medium': '适量',
      'large': '大量'
    };
    return amountMap[amount] || amount;
  },

  // 体重输入处理
  onWeightInput(e) {
    const value = e.detail.value;
    this.setData({ weight: value });
  },

  // 身高输入处理
  onHeightInput(e) {
    const value = e.detail.value;
    this.setData({ height: value });
  },

  onNaturalCoefficientInput(e) {
    this.setData({ naturalProteinCoefficientInput: e.detail.value });
  },

  onSpecialCoefficientInput(e) {
    this.setData({ specialProteinCoefficientInput: e.detail.value });
  },

  async onNaturalCoefficientBlur(e) {
    await this.handleCoefficientBlur('natural', e.detail.value);
  },

  async onSpecialCoefficientBlur(e) {
    await this.handleCoefficientBlur('special', e.detail.value);
  },

  // 体重输入失焦时保存
  async onWeightBlur(e) {
    const value = (e.detail.value || '').trim();
    if (!value) {
      wx.showToast({ title: '请输入有效体重', icon: 'none' });
      return;
    }
    const weight = parseFloat(value);
    if (isNaN(weight) || weight <= 0) {
      wx.showToast({ title: '请输入有效体重', icon: 'none' });
      return;
    }
    this.setData({ weight });
    try {
      await this.saveBasicInfoFields({ weight });
      wx.showToast({ title: '体重已保存', icon: 'success' });
      this.calculateTotalMilk(this.data.feedingRecords);
    } catch (err) {
      wx.showToast({ title: '保存失败', icon: 'error' });
      console.error('保存体重失败', err);
    }
  },

  // 身高输入失焦时保存
  async onHeightBlur(e) {
    const value = (e.detail.value || '').trim();
    if (!value) {
      wx.showToast({ title: '请输入有效身高', icon: 'none' });
      return;
    }
    const height = parseFloat(value);
    if (isNaN(height) || height <= 0) {
      wx.showToast({ title: '请输入有效身高', icon: 'none' });
      return;
    }
    this.setData({ height });
    try {
      await this.saveBasicInfoFields({ height });
      wx.showToast({ title: '身高已保存', icon: 'success' });
    } catch (err) {
      wx.showToast({ title: '保存失败', icon: 'error' });
      console.error('保存身高失败', err);
    }
  },

  computeCalorieMetrics({ totalCalories = 0, weight = this.data.weight, dateStr = this.data.selectedDate } = {}) {
    const parsedWeight = parseFloat(weight);
    const total = roundCalories(totalCalories || 0);
    const perKg = parsedWeight && parsedWeight > 0 ? roundNumber(total / parsedWeight, 1) : '';
    const goalPerKgRange = this.getCalorieGoalPerKgRange(dateStr);
    const goalKcalRange = {
      min: parsedWeight > 0 ? Math.round(parsedWeight * goalPerKgRange.min) : 0,
      max: parsedWeight > 0 ? Math.round(parsedWeight * goalPerKgRange.max) : 0
    };

    return {
      dailyCaloriesTotal: total,
      caloriePerKg: perKg,
      goalKcalRange,
      calorieGoalPerKgRange: goalPerKgRange
    };
  },

  getCalorieGoalPerKgRange(dateStr = this.data.selectedDate) {
    const ageMonths = calculateAgeInMonths(this.data.babyInfo?.birthday, dateStr);
    const range = CALORIE_RANGE_BY_AGE.find(item => typeof ageMonths === 'number' ? ageMonths < item.maxMonths : false);
    if (range) {
      return { min: range.min, max: range.max, label: range.label };
    }
    return { min: 72, max: 109, label: '默认参考' };
  },

  getCalorieGoalPerKgRangeLines() {
    return CALORIE_RANGE_BY_AGE.map(item => (
      `${item.label} ${item.min}~${item.max}`
    ));
  },

  isTodayDate(dateStr = this.data.selectedDate) {
    return !!dateStr && dateStr === this.formatDate(new Date());
  },

  pickHistoricalBasicInfoSnapshot(feedingSnapshot = {}, growthSnapshot = {}) {
    const pickField = (feedingCandidate, growthCandidate, fallbackField) => {
      if (!feedingCandidate && !growthCandidate) {
        return { value: '', source: 'empty', timestamp: 0 };
      }
      if (!feedingCandidate) {
        return growthCandidate;
      }
      if (!growthCandidate) {
        return feedingCandidate;
      }
      if ((growthCandidate.timestamp || 0) >= (feedingCandidate.timestamp || 0)) {
        return growthCandidate;
      }
      return feedingCandidate;
    };

    const weightCandidate = pickField(
      feedingSnapshot.weight ? {
        value: feedingSnapshot.weight,
        source: feedingSnapshot.weightSource || 'history-feeding',
        timestamp: feedingSnapshot.weightTimestamp || 0
      } : null,
      growthSnapshot.weight ? {
        value: growthSnapshot.weight,
        source: growthSnapshot.weightSource || 'history-growth',
        timestamp: growthSnapshot.weightTimestamp || 0
      } : null
    );

    const heightCandidate = pickField(
      feedingSnapshot.height ? {
        value: feedingSnapshot.height,
        source: feedingSnapshot.heightSource || 'history-feeding',
        timestamp: feedingSnapshot.heightTimestamp || 0
      } : null,
      growthSnapshot.height ? {
        value: growthSnapshot.height,
        source: growthSnapshot.heightSource || 'history-growth',
        timestamp: growthSnapshot.heightTimestamp || 0
      } : null
    );

    return {
      weight: weightCandidate.value,
      height: heightCandidate.value,
      weightSource: weightCandidate.source,
      heightSource: heightCandidate.source,
      weightTimestamp: weightCandidate.timestamp,
      heightTimestamp: heightCandidate.timestamp
    };
  },

  async loadHistoricalBasicInfoSnapshot(dateStr = this.data.selectedDate, babyUid) {
    if (!babyUid || !dateStr) {
      return this.pickHistoricalBasicInfoSnapshot();
    }

    const db = wx.cloud.database();
    const _ = db.command;
    const [year, month, day] = dateStr.split('-').map(Number);
    const endOfDay = new Date(year, month - 1, day, 23, 59, 59);
    const pageSize = 100;

    const feedingSnapshot = {};
    let feedingSkip = 0;
    let moreFeedings = true;
    while (moreFeedings && (!feedingSnapshot.weight || !feedingSnapshot.height)) {
      const res = await db.collection('feeding_records')
        .where({
          babyUid,
          date: _.lte(endOfDay)
        })
        .orderBy('date', 'desc')
        .skip(feedingSkip)
        .limit(pageSize)
        .get();

      const batch = (res.data || []).sort((a, b) => {
        const dateDiff = getDateTimestamp(b?.date) - getDateTimestamp(a?.date);
        if (dateDiff !== 0) return dateDiff;
        return getDateTimestamp(b?.updatedAt) - getDateTimestamp(a?.updatedAt);
      });

      batch.forEach((record) => {
        const basicInfo = record?.basicInfo || {};
        if (!feedingSnapshot.weight && basicInfo.weight !== '' && basicInfo.weight !== null && basicInfo.weight !== undefined) {
          feedingSnapshot.weight = basicInfo.weight;
          feedingSnapshot.weightSource = 'history-feeding';
          feedingSnapshot.weightTimestamp = getDateTimestamp(record?.date);
        }
        if (!feedingSnapshot.height && basicInfo.height !== '' && basicInfo.height !== null && basicInfo.height !== undefined) {
          feedingSnapshot.height = basicInfo.height;
          feedingSnapshot.heightSource = 'history-feeding';
          feedingSnapshot.heightTimestamp = getDateTimestamp(record?.date);
        }
      });

      moreFeedings = batch.length === pageSize;
      feedingSkip += pageSize;
    }

    const growthSnapshot = {};
    let growthSkip = 0;
    let moreGrowth = true;
    while (moreGrowth && (!growthSnapshot.weight || !growthSnapshot.height)) {
      const res = await db.collection('growth_records')
        .where({
          babyUid,
          recordDate: _.lte(endOfDay)
        })
        .orderBy('recordDate', 'desc')
        .skip(growthSkip)
        .limit(pageSize)
        .get();

      const batch = (res.data || []).sort((a, b) => {
        const dateDiff = getDateTimestamp(b?.recordDate) - getDateTimestamp(a?.recordDate);
        if (dateDiff !== 0) return dateDiff;
        return getDateTimestamp(b?.updatedAt) - getDateTimestamp(a?.updatedAt);
      });

      batch.forEach((record) => {
        if (!growthSnapshot.weight && record?.weight !== '' && record?.weight !== null && record?.weight !== undefined) {
          growthSnapshot.weight = record.weight;
          growthSnapshot.weightSource = 'history-growth';
          growthSnapshot.weightTimestamp = getDateTimestamp(record?.recordDate);
        }
        if (!growthSnapshot.height && record?.length !== '' && record?.length !== null && record?.length !== undefined) {
          growthSnapshot.height = record.length;
          growthSnapshot.heightSource = 'history-growth';
          growthSnapshot.heightTimestamp = getDateTimestamp(record?.recordDate);
        }
      });

      moreGrowth = batch.length === pageSize;
      growthSkip += pageSize;
    }

    return this.pickHistoricalBasicInfoSnapshot(feedingSnapshot, growthSnapshot);
  },

  resolveBasicInfoSnapshot(record = {}, dateStr = this.data.selectedDate, historicalSnapshot = {}) {
    const basicInfo = record?.basicInfo || {};
    const recordWeight = basicInfo.weight !== undefined ? basicInfo.weight : record?.weight;
    const recordHeight = basicInfo.height !== undefined ? basicInfo.height : record?.height;
    const recordHeadCircumference = basicInfo.headCircumference !== undefined
      ? basicInfo.headCircumference
      : record?.headCircumference;
    const globalWeight = this.data.babyInfo?.weight ?? '';
    const globalHeight = this.data.babyInfo?.height ?? '';
    const globalHeadCircumference = this.data.babyInfo?.headCircumference ?? '';
    const allowGlobalFallback = this.isTodayDate(dateStr);

    const hasRecordWeight = recordWeight !== undefined && recordWeight !== null && recordWeight !== '';
    const hasRecordHeight = recordHeight !== undefined && recordHeight !== null && recordHeight !== '';
    const hasRecordHeadCircumference = recordHeadCircumference !== undefined
      && recordHeadCircumference !== null
      && recordHeadCircumference !== '';
    const hasGlobalWeight = globalWeight !== undefined && globalWeight !== null && globalWeight !== '';
    const hasGlobalHeight = globalHeight !== undefined && globalHeight !== null && globalHeight !== '';
    const hasGlobalHeadCircumference = globalHeadCircumference !== undefined
      && globalHeadCircumference !== null
      && globalHeadCircumference !== '';

    const pickFallback = (hasRecord, recordValue, historicalValue, historicalSource, hasGlobal, globalValue) => {
      if (hasRecord) {
        return { value: recordValue, source: 'record' };
      }
      if (historicalValue !== '' && historicalValue !== undefined && historicalValue !== null) {
        return { value: historicalValue, source: historicalSource || 'empty' };
      }
      if (allowGlobalFallback && hasGlobal) {
        return { value: globalValue, source: 'global' };
      }
      return { value: '', source: 'empty' };
    };

    const weightResolved = pickFallback(
      hasRecordWeight,
      recordWeight,
      historicalSnapshot.weight,
      historicalSnapshot.weightSource,
      hasGlobalWeight,
      globalWeight
    );
    const heightResolved = pickFallback(
      hasRecordHeight,
      recordHeight,
      historicalSnapshot.height,
      historicalSnapshot.heightSource,
      hasGlobalHeight,
      globalHeight
    );
    const headResolved = pickFallback(
      hasRecordHeadCircumference,
      recordHeadCircumference,
      historicalSnapshot.headCircumference,
      historicalSnapshot.headCircumferenceSource,
      hasGlobalHeadCircumference,
      globalHeadCircumference
    );

    return {
      weight: weightResolved.value,
      height: heightResolved.value,
      headCircumference: headResolved.value,
      weightSource: weightResolved.source,
      heightSource: heightResolved.source,
      headCircumferenceSource: headResolved.source
    };
  },

  buildPersistedBasicInfoForDate(updates = {}, dateStr = this.data.selectedDate) {
    const weightValue = Object.prototype.hasOwnProperty.call(updates, 'weight')
      ? updates.weight
      : (this.data.weightSource === 'record' && this.isNumberValue(this.data.weight) ? Number(this.data.weight) : '');
    const heightValue = Object.prototype.hasOwnProperty.call(updates, 'height')
      ? updates.height
      : (this.data.heightSource === 'record' && this.isNumberValue(this.data.height) ? Number(this.data.height) : '');
    const headCircumferenceValue = Object.prototype.hasOwnProperty.call(updates, 'headCircumference')
      ? updates.headCircumference
      : (this.data.headCircumferenceSource === 'record' && this.isNumberValue(this.data.headCircumference)
        ? Number(this.data.headCircumference)
        : '');

    return {
      weight: weightValue,
      height: heightValue,
      headCircumference: headCircumferenceValue,
      naturalProteinCoefficient: this.data.naturalProteinCoefficientInput || '',
      specialProteinCoefficient: this.data.specialProteinCoefficientInput || '',
      ...updates
    };
  },

  buildV2PersistedBasicInfoForDate(updates = {}) {
    const pickNumberLike = (key) => {
      if (Object.prototype.hasOwnProperty.call(updates, key)) {
        return updates[key];
      }
      const value = this.data[key];
      if (value === '--' || value === null || value === undefined || value === '') {
        return '';
      }
      return this.isNumberValue(value) ? Number(value) : value;
    };

    return {
      weight: pickNumberLike('weight'),
      height: pickNumberLike('height'),
      headCircumference: pickNumberLike('headCircumference'),
      naturalProteinCoefficient: Object.prototype.hasOwnProperty.call(updates, 'naturalProteinCoefficient')
        ? updates.naturalProteinCoefficient
        : (this.data.naturalProteinCoefficientInput || ''),
      specialProteinCoefficient: Object.prototype.hasOwnProperty.call(updates, 'specialProteinCoefficient')
        ? updates.specialProteinCoefficient
        : (this.data.specialProteinCoefficientInput || ''),
      calorieCoefficient: Object.prototype.hasOwnProperty.call(updates, 'calorieCoefficient')
        ? updates.calorieCoefficient
        : (this.data.calorieCoefficient || ''),
      ...updates
    };
  },

  inferNaturalMilkType(feedings = this.data.feedings || []) {
    if (!Array.isArray(feedings) || feedings.length === 0) {
      return 'formula';
    }
    return feedings.some(item => item?.naturalMilkType === 'breast') ? 'breast' : 'formula';
  },

  buildSummaryPreviewData(overrides = {}) {
    const resolvedWeight = overrides.weight ?? this.data.weight;
    const resolvedProteinSummary = overrides.proteinSummaryDisplay ?? this.data.proteinSummaryDisplay;
    // 汇总系数只反映“当天真实摄入 / 体重”的实时计算结果：没摄入就显示空。
    // 调用方显式传了系数（哪怕空串）就直接用；没传时按实际摄入现算，
    // 绝不回退到 this.data 里上一个日期残留的系数，否则切日期会把前一天系数串过来。
    const actualCoefficient = (intake) => {
      const weightNum = Number(resolvedWeight) || 0;
      const intakeNum = Number(intake) || 0;
      return weightNum > 0 && intakeNum > 0 ? roundNumber(intakeNum / weightNum, 2) : '';
    };
    const snapshot = {
      formattedSelectedDate: overrides.formattedSelectedDate ?? this.data.formattedSelectedDate,
      weight: overrides.weight ?? this.data.weight,
      height: overrides.height ?? this.data.height,
      headCircumference: overrides.headCircumference ?? this.data.headCircumference,
      totalMilk: overrides.totalMilk ?? this.data.totalMilk,
      dailyCaloriesTotal: overrides.dailyCaloriesTotal ?? this.data.dailyCaloriesTotal,
      caloriePerKg: overrides.caloriePerKg ?? this.data.caloriePerKg,
      proteinSummaryDisplay: overrides.proteinSummaryDisplay ?? this.data.proteinSummaryDisplay,
      naturalProteinCoefficient: Object.prototype.hasOwnProperty.call(overrides, 'naturalProteinCoefficient')
        ? overrides.naturalProteinCoefficient
        : actualCoefficient(resolvedProteinSummary?.natural),
      specialProteinCoefficient: Object.prototype.hasOwnProperty.call(overrides, 'specialProteinCoefficient')
        ? overrides.specialProteinCoefficient
        : actualCoefficient(resolvedProteinSummary?.special),
      calorieGoalPerKgRange: overrides.calorieGoalPerKgRange ?? this.data.calorieGoalPerKgRange,
      calorieGoalPerKgRangeLines: overrides.calorieGoalPerKgRangeLines ?? this.getCalorieGoalPerKgRangeLines(),
      macroRatios: overrides.macroRatios ?? this.data.macroRatios,
      fatRatioPopupLines: overrides.fatRatioPopupLines ?? this.data.fatRatioPopupLines,
      intakeOverview: overrides.intakeOverview ?? this.data.intakeOverview,
      feedings: overrides.feedings ?? this.data.feedings,
      isV2RecordsPage: overrides.isV2RecordsPage ?? this.data.isV2RecordsPage,
      naturalMilkType: overrides.naturalMilkType ?? this.inferNaturalMilkType(overrides.feedings ?? this.data.feedings)
    };
    return buildDataRecordsSummaryPreview(snapshot);
  },

  updateSummaryPreview(overrides = {}) {
    this.setData({
      summaryPreview: this.buildSummaryPreviewData(overrides)
    });
  },

  computeProteinSummaryDisplay(intakeOverview = this.data.intakeOverview) {
    const milkNormalProtein = intakeOverview?.milk?.normal?.protein || 0;
    const milkSpecialProtein = intakeOverview?.milk?.special?.protein || 0;
    const foodNaturalProtein = intakeOverview?.food?.naturalProtein || 0;
    const foodSpecialProtein = intakeOverview?.food?.specialProtein || 0;
    const foodPremiumProtein = intakeOverview?.food?.premiumProtein || 0;
    const foodRegularProtein = intakeOverview?.food?.regularProtein || 0;
    const treatmentProtein = intakeOverview?.treatment?.protein || 0;

    const natural = (milkNormalProtein + foodNaturalProtein).toFixed(2);
    const special = (milkSpecialProtein + foodSpecialProtein).toFixed(2);
    const total = (milkNormalProtein + milkSpecialProtein + foodNaturalProtein + foodSpecialProtein + treatmentProtein).toFixed(2);

    // 优质蛋白 = 奶类天然蛋白（奶均为优质）+ 食物中标记为 premium 的天然蛋白
    const premium = (milkNormalProtein + foodPremiumProtein).toFixed(2);
    const regular = foodRegularProtein.toFixed(2);
    const naturalNum = Number(natural);
    const premiumRatio = naturalNum > 0 ? Math.round((Number(premium) / naturalNum) * 100) : 0;

    return { natural, special, total, premium, regular, premiumRatio, premiumProteinEstimated: !!intakeOverview?.food?.premiumProteinEstimated };
  },

  buildProteinSummaryDisplayFromMacroSummary(macroSummary = {}, intakeOverview = this.data.intakeOverview) {
    const natural = (Number(macroSummary.naturalProtein) || 0).toFixed(2);
    const special = (Number(macroSummary.specialProtein) || 0).toFixed(2);
    const total = (Number(macroSummary.protein) || 0).toFixed(2);
    const milkNormalProtein = intakeOverview?.milk?.normal?.protein || 0;
    const foodPremiumProtein = intakeOverview?.food?.premiumProtein || 0;
    const foodRegularProtein = intakeOverview?.food?.regularProtein || 0;
    const premium = (milkNormalProtein + foodPremiumProtein).toFixed(2);
    const regular = foodRegularProtein.toFixed(2);
    const naturalNum = Number(natural);
    const premiumRatio = naturalNum > 0 ? Math.round((Number(premium) / naturalNum) * 100) : 0;

    return { natural, special, total, premium, regular, premiumRatio, premiumProteinEstimated: !!intakeOverview?.food?.premiumProteinEstimated };
  },

  computeMacroRatios(summary = this.data.macroSummary) {
    const protein = Number(summary?.protein) || 0;
    const carbs = Number(summary?.carbs) || 0;
    const fat = Number(summary?.fat) || 0;
    const proteinEnergy = protein * 4;
    const carbsEnergy = carbs * 4;
    const fatEnergy = fat * 9;
    const total = proteinEnergy + carbsEnergy + fatEnergy;
    if (!total) {
      return { protein: 0, carbs: 0, fat: 0 };
    }
    return {
      protein: roundNumber((proteinEnergy / total) * 100, 1),
      carbs: roundNumber((carbsEnergy / total) * 100, 1),
      fat: roundNumber((fatEnergy / total) * 100, 1)
    };
  },

  getFatRatioRangeText(dateStr = this.data.selectedDate, birthday = this.data.babyInfo?.birthday) {
    const ageMonths = calculateAgeInMonths(birthday, dateStr);
    if (ageMonths === null) return '';
    if (ageMonths <= 6) return '45%-50%';
    if (ageMonths >= 72) return '25%-30%';
    if (ageMonths >= 12 && ageMonths < 24) return '30%-35%';
    return '35%-40%';
  },

  showFatRatioPopup() {
    this.setData({ showFatRatioPopup: true });
  },

  hideFatRatioPopup() {
    this.setData({ showFatRatioPopup: false });
  },

  toggleMetricInfo(e) {
    const { label = '', title = '', lines = [] } = e.currentTarget.dataset || {};
    if (!label || !lines.length) return;
    if (this.data.activeMetricInfoLabel === label) {
      this.setData({
        activeMetricInfoLabel: '',
        activeMetricInfoTitle: '',
        activeMetricInfoLines: []
      });
      return;
    }
    this.setData({
      activeMetricInfoLabel: label,
      activeMetricInfoTitle: title,
      activeMetricInfoLines: lines
    });
  },

  hideMetricInfo() {
    this.setData({
      activeMetricInfoLabel: '',
      activeMetricInfoTitle: '',
      activeMetricInfoLines: []
    });
  },

  stopBubble() {},

  openBasicInfoEditor(e) {
    const { field = '', label = '', unit = '' } = e.currentTarget.dataset || {};
    if (!field) return;
    if (this.data.isSelectedFuture) {
      wx.showToast({ title: '未来日期不可编辑体格数据', icon: 'none' });
      return;
    }
    const currentValue = this.data[field];
    this.setData({
      showBasicInfoModal: true,
      editingField: field,
      editingLabel: label,
      editingUnit: unit,
      editBasicInfoValue: currentValue === '--' ? '' : String(currentValue || '')
    });
  },

  closeBasicInfoModal() {
    if (this.data.isSavingBasicInfo) return;
    this.setData({
      showBasicInfoModal: false,
      editingField: '',
      editingLabel: '',
      editingUnit: '',
      editBasicInfoValue: ''
    });
  },

  onBasicInfoModalInput(e) {
    this.setData({
      editBasicInfoValue: e.detail.value || ''
    });
  },

  async confirmBasicInfoEdit() {
    const { editingField, editingLabel, editBasicInfoValue, selectedDate } = this.data;
    if (this.data.isSavingBasicInfo) return;
    const rawValue = String(editBasicInfoValue || '').trim();
    if (!editingField) return;
    if (!rawValue) {
      wx.showToast({ title: `请输入有效${editingLabel}`, icon: 'none' });
      return;
    }
    const parsed = parseFloat(rawValue);
    if (Number.isNaN(parsed) || parsed <= 0) {
      wx.showToast({ title: `请输入有效${editingLabel}`, icon: 'none' });
      return;
    }

    const nextValue = roundNumber(parsed, 2);
    const sourceField = editingField === 'weight'
      ? 'weightSource'
      : (editingField === 'height' ? 'heightSource' : 'headCircumferenceSource');
    const nextState = {
      [editingField]: nextValue,
      [sourceField]: 'record'
    };

    if (editingField === 'weight') {
      const nextOverview = this.isV2RecordsSource()
        ? (this.data.intakeOverview || createEmptyIntakeOverview())
        : calculateIntakeOverview(
          this.data.feedings || [],
          this.data.intakes || [],
          nextValue,
          this.data.nutritionSettings || {},
          this.data.treatmentRecords || []
        );
      const nextProteinSummary = this.isV2RecordsSource()
        ? this.buildProteinSummaryDisplayFromMacroSummary(this.data.macroSummary || {}, nextOverview)
        : this.computeProteinSummaryDisplay(nextOverview);
      const calorieMetrics = this.computeCalorieMetrics({
        totalCalories: this.data.macroSummary?.calories || 0,
        weight: nextValue,
        dateStr: selectedDate
      });
      const naturalProteinIntakeNum = Number(nextProteinSummary?.natural) || 0;
      const specialProteinIntakeNum = Number(nextProteinSummary?.special) || 0;
      Object.assign(nextState, {
        intakeOverview: nextOverview,
        proteinSummaryDisplay: nextProteinSummary,
        naturalProteinCoefficient: nextValue > 0 && naturalProteinIntakeNum > 0
          ? roundNumber(naturalProteinIntakeNum / nextValue, 2)
          : '',
        specialProteinCoefficient: nextValue > 0 && specialProteinIntakeNum > 0
          ? roundNumber(specialProteinIntakeNum / nextValue, 2)
          : '',
        caloriePerKg: calorieMetrics.caloriePerKg,
        dailyCaloriesTotal: calorieMetrics.dailyCaloriesTotal,
        goalKcalRange: calorieMetrics.goalKcalRange,
        calorieGoalPerKgRange: calorieMetrics.calorieGoalPerKgRange,
        macroRatios: this.computeMacroRatios(this.data.macroSummary || {})
      });
    }

    try {
      this.setData({ isSavingBasicInfo: true });
      wx.showLoading({ title: '保存中...', mask: true });
      await this.saveBasicInfoFields({ [editingField]: nextValue });
      this.setData({
        ...nextState,
        showBasicInfoModal: false,
        isSavingBasicInfo: false,
        editingField: '',
        editingLabel: '',
        editingUnit: '',
        editBasicInfoValue: '',
        summaryPreview: this.buildSummaryPreviewData(nextState)
      });

      if (editingField === 'weight') {
        if (!this.isV2RecordsSource()) {
          this.calculateTotalMilk(this.data.feedingRecords || []);
        }
      } else {
        this.updateSummaryPreview({ [editingField]: nextValue });
      }
      wx.hideLoading();
      wx.showToast({ title: `${editingLabel}已保存`, icon: 'success' });
    } catch (err) {
      console.error(`保存${editingLabel}失败`, err);
      this.setData({ isSavingBasicInfo: false });
      wx.hideLoading();
      wx.showToast({ title: err?.userMessage || '保存失败', icon: 'none' });
    }
  },

  async handleCoefficientBlur(type, rawValue) {
    const value = (rawValue || '').trim();
    const dataKey = type === 'natural'
      ? 'naturalProteinCoefficientInput'
      : 'specialProteinCoefficientInput';
    const fieldKey = type === 'natural'
      ? 'naturalProteinCoefficient'
      : 'specialProteinCoefficient';

    if (value && (isNaN(parseFloat(value)) || Number(value) < 0)) {
      wx.showToast({ title: '请输入有效数值', icon: 'none' });
      return;
    }

    this.setData({ [dataKey]: value });

    try {
      await this.saveBasicInfoFields({ [fieldKey]: value });
      wx.showToast({ title: '已保存', icon: 'success' });
    } catch (error) {
      console.error('保存蛋白系数失败:', error);
      wx.showToast({ title: error?.userMessage || '保存失败', icon: 'none' });
    }
  },

  async saveBasicInfoFields(updates = {}) {
    if (!updates || Object.keys(updates).length === 0) {
      return;
    }
    const selectedDate = this.data.selectedDate;
    if (!selectedDate) return;

    const appInstance = getApp();
    const babyUid = appInstance.globalData.babyUid || wx.getStorageSync('baby_uid');
    if (!babyUid) return;

    const db = wx.cloud.database();
    if (this.isV2RecordsSource()) {
      const basicInfo = this.buildV2PersistedBasicInfoForDate(updates);
      const result = await FeedingRecordV2Model.upsertGrowthRecordForDate(babyUid, selectedDate, basicInfo);
      if (result?.recordId && !this.data.growthRecordId) {
        this.setData({ growthRecordId: result.recordId });
      }
      if (
        Object.prototype.hasOwnProperty.call(updates, 'weight')
        || Object.prototype.hasOwnProperty.call(updates, 'height')
        || Object.prototype.hasOwnProperty.call(updates, 'headCircumference')
      ) {
        await this.markFuturePrerecordSummariesDirty(babyUid, selectedDate);
      }
      return;
    }

    const payload = Object.keys(updates).reduce((acc, key) => {
      acc[`basicInfo.${key}`] = updates[key];
      return acc;
    }, { updatedAt: db.serverDate() });

    const basicInfo = this.buildPersistedBasicInfoForDate(updates, selectedDate);
    const { recordId } = await findOrCreateDailyRecord(selectedDate, babyUid, basicInfo);
    if (!this.data.recordId) {
      this.setData({ recordId });
    }
    await db.collection('feeding_records').doc(recordId).update({
      data: payload
    });
    // 直接写库的 legacy 分支也要让当天汇总失效（v2 分支由模型层自动失效）。
    await DailySummaryV2Model.markDirty(babyUid, selectedDate);
    if (Object.prototype.hasOwnProperty.call(updates, 'weight') || Object.prototype.hasOwnProperty.call(updates, 'height')) {
      await this.markFuturePrerecordSummariesDirty(babyUid, selectedDate);
    }
  },

  async markFuturePrerecordSummariesDirty(babyUid, startDateStr) {
    if (!babyUid || !startDateStr) return;
    const today = toDateKey(new Date());
    const startDate = startDateStr < today ? today : startDateStr;
    const endDate = getFuturePrerecordEndDateKey(today);
    for (let offset = 0; offset <= FUTURE_PRERECORD_DAYS; offset += 1) {
      const targetDateStr = addDaysToDateKey(startDate, offset);
      if (targetDateStr > endDate) break;
      await DailySummaryV2Model.markDirty(babyUid, targetDateStr);
    }
  },

  isNumberValue(value) {
    if (value === null || value === undefined || value === '') {
      return false;
    }
    const parsed = Number(value);
    return !isNaN(parsed);
  },

  navigateToNutritionSettings() {
    wx.navigateTo({
      url: '/pkg-milk/powder-management/index'
    });
  },

  isNutritionSettingsComplete(settings) {
    if (!settings) return false;
    return this.isBreastSettingsComplete(settings) ||
      this.isFormulaSettingsComplete(settings) ||
      this.isSpecialSettingsComplete(settings);
  },

  isFormulaSettingsComplete(settings = this.data.nutritionSettings) {
    if (!settings) return false;
    return Number(settings.formula_milk_protein) > 0 &&
           Number(settings.formula_milk_calories) > 0 &&
           this.isValidRatio(settings.formula_milk_ratio);
  },

  isBreastSettingsComplete(settings = this.data.nutritionSettings) {
    if (!settings) return false;
    return Number(settings.natural_milk_protein) > 0;
  },

  isSpecialSettingsComplete(settings = this.data.nutritionSettings) {
    if (!settings) return false;
    return Number(settings.special_milk_protein) > 0 &&
      this.isValidRatio(settings.special_milk_ratio);
  },

  isValidRatio(ratio) {
    if (!ratio) return false;
    const powder = Number(ratio.powder);
    const water = Number(ratio.water);
    return !isNaN(powder) && powder > 0 && !isNaN(water) && water > 0;
  },

  getFeedingDataByScope(scope) {
    const dataMap = {
      new: this.data.newFeeding,
      edit: this.data.editingFeeding
    };
    return dataMap[scope] || {};
  },

  getSpecialMilkVolumeFromFeeding(feeding) {
    return feedingCalculator.getSpecialMilkVolume(feeding);
  },

  ensureFeedingSettings(scope, feedingOverride) {
    const settings = this.data.nutritionSettings;
    const feeding = feedingOverride || this.getFeedingDataByScope(scope);
    const naturalMilkType = feeding?.naturalMilkType || 'breast';

    if (naturalMilkType === 'formula') {
      if (!this.isFormulaSettingsComplete(settings)) {
        this.promptNutritionSetup(true, '请先在“奶粉管理”中填写普奶冲配参数，再记录普奶数据。');
        return false;
      }
    } else if (!this.isBreastSettingsComplete(settings)) {
      this.promptNutritionSetup(true, '请先在“奶粉管理”中填写母乳蛋白浓度，再记录母乳数据。');
      return false;
    }

    const specialMilkVolume = this.getSpecialMilkVolumeFromFeeding(feeding);
    if (specialMilkVolume > 0 && !this.isSpecialSettingsComplete(settings)) {
      this.promptNutritionSetup(true, '请先在“奶粉管理”中填写特奶冲配参数，再记录特奶数据。');
      return false;
    }

    return true;
  },

  promptNutritionSetup(force = false, customMessage) {
    if (this.data.promptingNutrition) return;
    if (!force && this.data.hasShownNutritionPrompt) {
      return;
    }
    this.setData({ promptingNutrition: true, hasShownNutritionPrompt: true });
    wx.showModal({
      title: '完善奶粉设置',
      content: customMessage || '请先在“奶粉管理”中补充配奶参数，再记录喂奶数据。',
      confirmText: '去设置',
      cancelText: '稍后再说',
      success: (res) => {
        if (res.confirm) {
          this.navigateToNutritionSettings();
        }
      },
      complete: () => {
        this.setData({ promptingNutrition: false });
      }
    });
  }
  };
}

Page(createDataRecordsPageConfig({ recordSource: 'v2' }));
