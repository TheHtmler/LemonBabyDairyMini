const { normalizeProteinComposition } = require('../utils/search-core/proteinComposition');
const { invalidateSearchForBaby } = require('../utils/searchSession');
const db = wx.cloud.database();
const foodIntakeCollection = db.collection('food_intake_records');
const DB_READ_BATCH_SIZE = 20;
const DEFAULT_RECENT_FOOD_DAYS = 14;
const DEFAULT_RECENT_FOOD_FETCH_LIMIT = 120;
const {
  buildCreateAuditFields,
  buildUpdateAuditFields,
  resolveOperatorOpenid,
  stripProtectedAuditFields
} = require('../utils/auditFields');
const { recordHardDelete } = require('./auditLog');
const { copyRecognitionMetaForSnapshot, normalizeFoodNutritionValues } = require('../utils/nutritionProvenance');

function serverDate() {
  return db.serverDate();
}

function toNumber(value, fallback = 0) {
  if (value === '' || value === undefined || value === null) {
    return fallback;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function hasOwn(record = {}, key) {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function normalizeNutrition(nutrition = {}) {
  const values = normalizeFoodNutritionValues(nutrition);
  return {
    calories: values.calories,
    protein: values.protein,
    naturalProtein: toNumber(values.naturalProtein),
    specialProtein: toNumber(values.specialProtein),
    fat: values.fat,
    carbs: values.carbs,
    fiber: values.fiber,
    sodium: values.sodium
  };
}

function normalizePlannedNutrition(nutrition = {}) {
  return normalizeNutrition(nutrition);
}

function normalizeNutritionPerBasis(nutrition = {}) {
  return normalizeNutrition(nutrition);
}

function normalizeNutritionBasis(basis = {}) {
  return {
    quantity: toNumber(basis.quantity, 100) || 100,
    unit: basis.unit || 'g'
  };
}

function normalizeFoodSnapshot(foodSnapshot = {}, fallbackName = '') {
  const nutritionBasis = normalizeNutritionBasis(foodSnapshot.nutritionBasis || {
    quantity: foodSnapshot.baseQuantity,
    unit: foodSnapshot.baseUnit
  });
  const rawNutrition = foodSnapshot.nutritionPerBasis || foodSnapshot.nutritionPer100g || foodSnapshot.nutritionPerUnit;
  const hasNutrition = rawNutrition && ['calories', 'protein', 'fat', 'carbs', 'fiber', 'sodium']
    .some(field => hasOwn(rawNutrition, field));
  const nutritionPerBasis = hasNutrition
    ? normalizeNutritionPerBasis(rawNutrition) : null;
  const recognitionMeta = copyRecognitionMetaForSnapshot(foodSnapshot.recognitionMeta);

  return {
    name: foodSnapshot.name || fallbackName || '',
    category: foodSnapshot.category || '',
    categoryLevel1: foodSnapshot.categoryLevel1 || foodSnapshot.category || '',
    categoryLevel2: foodSnapshot.categoryLevel2 || '',
    ...(recognitionMeta ? { recognitionMeta } : {}),
    ...(typeof foodSnapshot.isPhotoAiRecognized === 'boolean' ? { isPhotoAiRecognized: foodSnapshot.isPhotoAiRecognized } : {}),
    ...(foodSnapshot.nutrientStates ? { nutrientStates: JSON.parse(JSON.stringify(foodSnapshot.nutrientStates)) } : {}),
    nutritionBasis,
    proteinSource: foodSnapshot.proteinSource || 'natural',
    proteinQuality: foodSnapshot.proteinQuality || '',
    proteinComposition: normalizeProteinComposition(foodSnapshot.proteinComposition),
    proteinSplit: foodSnapshot.proteinSplit || null,
    ...(nutritionPerBasis ? { nutritionPerBasis } : {}),
    sourceType: foodSnapshot.sourceType || '',
    libraryScope: foodSnapshot.libraryScope || (foodSnapshot.sourceType === 'system' ? 'system' : ''),
    sourceSystemFoodId: foodSnapshot.sourceSystemFoodId || '',
    sourceFoodCode: foodSnapshot.sourceFoodCode || ''
  };
}

function normalizeRecipeSource(source = {}) {
  if (!source || typeof source !== 'object') return null;
  const recipeId = String(source.recipeId || '').trim();
  const recipeName = String(source.recipeName || '').trim();
  if (!recipeId && !recipeName) return null;
  const batchWeightG = Number(source.batchWeightG || source.yieldWeightG) || 0;
  return {
    recipeId,
    recipeName,
    yieldWeightG: batchWeightG,
    batchWeightG,
    intakeMode: ['percent', 'finishedGrams'].includes(source.intakeMode) ? source.intakeMode : 'grams',
    intakePercent: Number(source.intakePercent) || 0,
    ...(source.measurement ? { measurement: source.measurement } : {}),
    ingredientsSnapshot: Array.isArray(source.ingredientsSnapshot)
      ? source.ingredientsSnapshot
      : []
  };
}

function normalizeFoodIntakeRecord(record = {}) {
  const foodName = record.foodName || record.foodSnapshot?.name || '';
  const recipeSource = normalizeRecipeSource(record.recipeSource);
  const foodSnapshot = normalizeFoodSnapshot(record.foodSnapshot, foodName);
  if (record.sourceType === 'recipe' || recipeSource) {
    delete foodSnapshot.sourceType;
  }

  const normalizedRecord = {
    ...record,
    schemaVersion: record.schemaVersion || 1,
    recordType: record.recordType || 'food_intake',
    source: record.source || 'meal_editor_v2',
    status: record.status || 'active',
    babyUid: record.babyUid || '',
    date: record.date || '',
    mealBatchId: record.mealBatchId || '',
    recordedAt: record.recordedAt || null,
    time: record.time || '',
    foodId: record.foodId || '',
    foodName,
    foodSnapshot,
    recipeSource,
    quantity: toNumber(record.quantity),
    unit: record.unit || 'g',
    nutrition: normalizeNutrition(record.nutrition),
    completionPercent: toNumber(record.completionPercent, 100),
    legacySource: record.legacySource || {
      collection: '',
      recordId: '',
      intakeId: ''
    },
    deletedAt: record.deletedAt === undefined ? null : record.deletedAt
  };

  if (hasOwn(record, 'plannedQuantity')) {
    normalizedRecord.plannedQuantity = toNumber(record.plannedQuantity);
  }
  if (hasOwn(record, 'plannedNutrition')) {
    normalizedRecord.plannedNutrition = normalizePlannedNutrition(record.plannedNutrition);
  }

  return normalizedRecord;
}

function buildFoodIntakeWriteFields(data) {
  const fields = stripProtectedAuditFields(data);
  delete fields.notes;
  delete fields.mealNote;
  return fields;
}

function normalizeFoodIntakeUpdate(data = {}) {
  const updateData = buildFoodIntakeWriteFields(data);

  if (Object.prototype.hasOwnProperty.call(updateData, 'quantity')) {
    updateData.quantity = toNumber(updateData.quantity);
  }
  if (Object.prototype.hasOwnProperty.call(updateData, 'nutrition')) {
    updateData.nutrition = normalizeNutrition(updateData.nutrition);
  }
  if (Object.prototype.hasOwnProperty.call(updateData, 'foodSnapshot')) {
    updateData.foodSnapshot = normalizeFoodSnapshot(updateData.foodSnapshot, updateData.foodName);
  }
  if (Object.prototype.hasOwnProperty.call(updateData, 'recipeSource')) {
    updateData.recipeSource = normalizeRecipeSource(updateData.recipeSource);
  }
  if (
    updateData.foodSnapshot
    && (updateData.sourceType === 'recipe' || updateData.recipeSource)
  ) {
    delete updateData.foodSnapshot.sourceType;
  }
  if (Object.prototype.hasOwnProperty.call(updateData, 'plannedQuantity')) {
    updateData.plannedQuantity = toNumber(updateData.plannedQuantity);
  }
  if (Object.prototype.hasOwnProperty.call(updateData, 'plannedNutrition')) {
    updateData.plannedNutrition = normalizePlannedNutrition(updateData.plannedNutrition);
  }
  if (Object.prototype.hasOwnProperty.call(updateData, 'completionPercent')) {
    updateData.completionPercent = toNumber(updateData.completionPercent, 100);
  }

  return updateData;
}

function normalizeSortOrder(value, index = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? num : index;
}

function isTimeOnly(value = '') {
  return /^\d{1,2}:\d{2}(:\d{2})?$/.test(String(value || '').trim());
}

function normalizeTimeOnly(value = '') {
  const parts = String(value || '').trim().split(':');
  const hours = String(Number(parts[0]) || 0).padStart(2, '0');
  const minutes = String(Number(parts[1]) || 0).padStart(2, '0');
  const seconds = String(Number(parts[2]) || 0).padStart(2, '0');
  return `${hours}:${minutes}:${seconds}`;
}

function formatDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function resolveRecentStartDate(days = DEFAULT_RECENT_FOOD_DAYS, now = new Date()) {
  const windowDays = Math.max(1, Number(days) || DEFAULT_RECENT_FOOD_DAYS);
  const date = now instanceof Date ? new Date(now.getTime()) : new Date(now);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  date.setDate(date.getDate() - (windowDays - 1));
  return formatDateKey(date);
}

function recordUpdatedTimestamp(record = {}) {
  const auditTimestamp = record.updatedAt || record.createdAt;
  if (auditTimestamp) return auditTimestamp;

  const date = record.date || '';
  const recordTime = record.recordedAt || record.time || '';
  if (date && isTimeOnly(recordTime)) {
    return `${date}T${normalizeTimeOnly(recordTime)}`;
  }
  if (recordTime) return recordTime;
  return date;
}

function recentFoodKey(record = {}) {
  return record.foodId || record.foodSnapshot?.sourceFoodCode || record.foodName || record.foodSnapshot?.name || '';
}

async function loadAllFoodIntakes({ where = {}, orderBy = null, batchSize = DB_READ_BATCH_SIZE } = {}) {
  const records = [];
  let offset = 0;

  while (true) {
    let query = foodIntakeCollection.where(where);
    if (orderBy?.field) {
      query = query.orderBy(orderBy.field, orderBy.direction || 'asc');
    }
    const res = await query
      .skip(offset)
      .limit(batchSize)
      .get();
    const batch = res.data || [];
    records.push(...batch);
    if (batch.length < batchSize) break;
    offset += batch.length;
  }

  return records;
}

async function createFoodIntake(data = {}) {
  const timestamp = serverDate();
  const operatorOpenid = resolveOperatorOpenid(data);
  const normalized = normalizeFoodIntakeRecord(buildFoodIntakeWriteFields(data));
  const res = await foodIntakeCollection.add({
    data: {
      ...normalized,
      ...buildCreateAuditFields({
        timestamp,
        operatorOpenid,
        recordType: 'food_intake',
        schemaVersion: normalized.schemaVersion
      })
    }
  });
  invalidateSearchForBaby(data.babyUid);
  return res;
}

async function updateFoodIntake(recordId, data = {}) {
  const operatorOpenid = resolveOperatorOpenid(data);
  await foodIntakeCollection.doc(recordId).update({
    data: {
      ...normalizeFoodIntakeUpdate(data),
      ...buildUpdateAuditFields({
        timestamp: serverDate(),
        operatorOpenid
      })
    }
  });
  invalidateSearchForBaby(data.babyUid);
  return true;
}

async function deleteFoodIntake(recordId, options = {}) {
  await foodIntakeCollection.doc(recordId).remove();
  invalidateSearchForBaby(options.babyUid);
  await recordHardDelete({
    db,
    collectionName: 'food_intake_records',
    recordId,
    babyUid: options.babyUid || '',
    operatorOpenid: resolveOperatorOpenid(options)
  });
  return true;
}

async function softDeleteFoodIntake(recordId, options = {}) {
  const timestamp = serverDate();
  const operatorOpenid = resolveOperatorOpenid(options);
  await foodIntakeCollection.doc(recordId).update({
    data: {
      status: 'deleted',
      deletedAt: timestamp,
      ...(operatorOpenid ? { deletedBy: operatorOpenid } : {}),
      ...buildUpdateAuditFields({
        timestamp,
        operatorOpenid
      })
    }
  });
  invalidateSearchForBaby(options.babyUid);
  return true;
}

async function findByMealBatch(babyUid, date, mealBatchId) {
  const records = await loadAllFoodIntakes({
    where: {
      babyUid,
      date,
      mealBatchId,
      status: 'active'
    },
    orderBy: { field: 'sortOrder', direction: 'asc' }
  });

  return records
    .filter((record) => record.status === 'active')
    .sort((left, right) => {
      const sortDiff = normalizeSortOrder(left.sortOrder) - normalizeSortOrder(right.sortOrder);
      if (sortDiff !== 0) return sortDiff;
      return String(left.recordedAt || '').localeCompare(String(right.recordedAt || ''));
    })
    .map((record) => normalizeFoodIntakeRecord(record));
}

async function deleteMealBatch(babyUid, date, mealBatchId, options = {}) {
  const records = await findByMealBatch(babyUid, date, mealBatchId);
  await Promise.all(records.map(record => softDeleteFoodIntake(record._id, {
    ...options,
    babyUid
  })));
  return {
    deletedCount: records.length,
    deletedIds: records.map(record => record._id).filter(Boolean)
  };
}

async function createFoodIntakes(records = [], defaults = {}) {
  const payloads = (records || []).map((record, index) => ({
    ...defaults,
    ...record,
    sortOrder: normalizeSortOrder(record.sortOrder, index)
  }));
  // 并行写入，避免多食物时串行等云开发往返
  const results = await Promise.all(payloads.map((payload) => createFoodIntake(payload)));
  return results.map((result) => result._id);
}

async function replaceMealBatch(options = {}) {
  const {
    babyUid = '',
    date = '',
    mealBatchId = '',
    records = [],
    operatorOpenid = ''
  } = options;
  const existing = await findByMealBatch(babyUid, date, mealBatchId);
  const existingIds = new Set(existing.map(record => record._id).filter(Boolean));
  const defaults = {
    babyUid,
    date,
    mealBatchId,
    source: options.source || 'meal_editor_v2',
    operatorOpenid
  };
  // 同一条记录原位更新，编辑数量或时间时保留该条历史备注。
  const saved = await Promise.all(records.map(async (record, index) => {
    const payload = { ...record, ...defaults, sortOrder: normalizeSortOrder(record.sortOrder, index) };
    if (existingIds.has(record._id)) {
      await updateFoodIntake(record._id, payload);
      return { id: record._id, created: false };
    }
    const result = await createFoodIntake(payload);
    return { id: result._id, created: true };
  }));
  const recordIds = saved.map(result => result.id);
  const retainedIds = new Set(recordIds);
  const deletedIds = [...existingIds].filter(id => !retainedIds.has(id));
  await Promise.all(deletedIds.map(id => softDeleteFoodIntake(id, { babyUid, operatorOpenid })));

  return {
    deletedCount: deletedIds.length,
    deletedIds,
    createdIds: saved.filter(result => result.created).map(result => result.id),
    recordIds
  };
}

async function findMigratedLegacyIntake(options = {}) {
  const {
    babyUid = '',
    recordId = '',
    intakeId = '',
    migrationVersion = '',
    collection = 'feeding_records'
  } = options;
  const res = await foodIntakeCollection
    .where({
      babyUid,
      status: 'active',
      source: 'legacy_migration',
      migrationVersion,
      'legacySource.collection': collection,
      'legacySource.recordId': recordId,
      'legacySource.intakeId': intakeId
    })
    .limit(1)
    .get();
  const record = (res.data || [])[0];
  return record ? normalizeFoodIntakeRecord(record) : null;
}

async function findRecentFoodIntakes(babyUid, options = {}) {
  const recentDays = Number(options.days) || DEFAULT_RECENT_FOOD_DAYS;
  const fetchLimit = Number(options.fetchLimit) || Math.max(Number(options.limit) || DEFAULT_RECENT_FOOD_FETCH_LIMIT, 20);
  const outputLimit = Number(options.limit) || 20;
  const startDate = options.startDate || resolveRecentStartDate(recentDays, options.now || new Date());
  const where = {
    babyUid
  };
  if (startDate && db.command?.gte) {
    where.date = db.command.gte(startDate);
  }
  const res = await foodIntakeCollection
    .where(where)
    .orderBy('date', 'desc')
    .limit(fetchLimit)
    .get();
  const seen = new Set();
  const recent = [];
  (res.data || [])
    .filter((record) => record.status !== 'deleted')
    .filter((record) => !startDate || !record.date || record.date >= startDate)
    .sort((left, right) => String(recordUpdatedTimestamp(right)).localeCompare(String(recordUpdatedTimestamp(left))))
    .forEach((record) => {
      const key = recentFoodKey(record);
      if (!key || seen.has(key)) return;
      seen.add(key);
      recent.push(normalizeFoodIntakeRecord(record));
    });
  return recent.slice(0, outputLimit);
}

async function findByDate(babyUid, date) {
  const records = await loadAllFoodIntakes({
    where: {
      babyUid,
      date,
      status: 'active'
    },
    orderBy: { field: 'recordedAt', direction: 'asc' }
  });

  return records
    .filter((record) => record.status === 'active')
    .map((record) => normalizeFoodIntakeRecord(record));
}

module.exports = {
  createFoodIntake,
  createFoodIntakes,
  updateFoodIntake,
  deleteFoodIntake,
  softDeleteFoodIntake,
  deleteMealBatch,
  replaceMealBatch,
  findByMealBatch,
  findMigratedLegacyIntake,
  findRecentFoodIntakes,
  findByDate,
  normalizeFoodIntakeRecord,
  normalizeFoodSnapshot,
  normalizeRecipeSource
};
