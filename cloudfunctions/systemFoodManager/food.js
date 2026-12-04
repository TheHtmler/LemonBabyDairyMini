const NUTRIENT_UNITS = { calories: 'kcal', protein: 'g', carbs: 'g', fat: 'g', fiber: 'g', sodium: 'mg' };
const NUTRIENT_FIELDS = Object.keys(NUTRIENT_UNITS);
const KNOWN_STATES = ['known', 'present'];
const CONFIRMED_SOURCES = ['label', 'reference', 'manual', 'model_estimate'];
const KILOJOULES_PER_KILOCALORIE = 4.184;
const MAX_IMAGES = 3;
const MAX_TAGS = 12;
const SYSTEM_IMAGE_PATH = /^cloud:\/\/([^/]+)\/food_images\/system_food_nutrition_\d+_[a-z0-9]+\.(jpg|jpeg|png|webp)$/i;

function invalidInput(message) {
  return Object.assign(new Error(message), { code: 'INVALID_INPUT' });
}

function readText(value, limit, label, required = false) {
  const text = typeof value === 'string' ? value.trim() : '';
  if ((value != null && typeof value !== 'string') || text.length > limit || (required && !text)) {
    throw invalidInput(`请填写有效的${label}（最多 ${limit} 字）`);
  }
  return text;
}

function readNumber(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' ||
    !/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()))) return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function foodBasis(food) {
  const basis = food.nutritionBasis || food.servingBasis || {};
  const quantity = readNumber(basis.quantity ?? food.baseQuantity);
  return { quantity: quantity > 0 ? quantity : 100, unit: basis.unit || food.baseUnit || 'g' };
}

function rawNutrition(food) {
  return food.nutritionPerBasis || food.nutritionPer100g || food.nutritionPerUnit || {};
}

function readNutrient(food, raw, field) {
  const entry = raw[field] && typeof raw[field] === 'object' ? raw[field] : { value: raw[field] };
  const previous = food.nutrientStates?.[field];
  const proof = typeof previous === 'string' ? { state: previous } : previous || {};
  const state = proof.state || entry.state;
  const source = food.recognitionMeta?.fieldSources?.[field];
  const missing = [food.missingFields, food.recognitionMeta?.missingFields, raw.missingFields]
    .some(fields => Array.isArray(fields) && fields.includes(field));
  if (missing || (state && !KNOWN_STATES.includes(state)) ||
    (food.missingNutrition?.[field] && !KNOWN_STATES.includes(state))) return null;
  const value = readNumber(entry.value ?? proof.value);
  if (value === 0 && !KNOWN_STATES.includes(state) && proof.explicit !== true && !CONFIRMED_SOURCES.includes(source)) return null;
  const unit = entry.unit || proof.unit || NUTRIENT_UNITS[field];
  if (value === null || unit === NUTRIENT_UNITS[field]) return value;
  if (field === 'calories' && String(unit).toLowerCase() === 'kj') return value / KILOJOULES_PER_KILOCALORIE;
  if (NUTRIENT_UNITS[field] === 'g' && unit === 'mg') return value / 1000;
  if (field === 'sodium' && unit === 'g') return value * 1000;
  return null;
}

function existingImages(food) {
  const images = Array.isArray(food.images) ? food.images : [];
  return [...new Set([food.image, ...images].filter(value => typeof value === 'string' && value))];
}

function readImages(value) {
  if (!Array.isArray(value) || value.some(image => typeof image !== 'string' || !image.trim() || image.length > 1024)) {
    throw invalidInput('图片引用无效，请重新选择图片');
  }
  return [...new Set(value.map(image => image.trim()))];
}

function readTags(value) {
  if (!Array.isArray(value) || value.length > MAX_TAGS) throw invalidInput(`最多添加 ${MAX_TAGS} 个标签`);
  const terms = value.map(tag => readText(tag, 24, '标签', true));
  const tags = new Map();
  terms.forEach(tag => {
    const key = tag.toLowerCase();
    if (!tags.has(key)) tags.set(key, tag);
  });
  return Array.from(tags.values());
}

function toItem(food) {
  const raw = rawNutrition(food);
  return {
    _id: food._id,
    revision: food.systemFoodRevision || 0,
    name: food.name || '',
    category: food.categoryLevel1 || food.category || '',
    categoryLevel2: food.categoryLevel2 || '',
    aliasText: food.aliasText || (Array.isArray(food.alias) ? food.alias.join(' / ') : food.alias || ''),
    images: existingImages(food),
    tags: Array.isArray(food.tags) ? food.tags.filter(tag => typeof tag === 'string' && tag.trim()) : [],
    sourceFoodCode: food.sourceFoodCode || food.origin?.foodCode || '',
    status: food.deletedAt || (food.status && food.status !== 'active') ? 'archived' : 'active',
    proteinSource: food.proteinSource || 'natural',
    proteinQuality: food.proteinQuality || '',
    nutritionBasis: foodBasis(food),
    nutritionPerBasis: Object.fromEntries(NUTRIENT_FIELDS.map(field => [field, readNutrient(food, raw, field)]))
  };
}

function normalizeDraft(food) {
  if (!food || typeof food !== 'object' || Array.isArray(food)) throw invalidInput('食物资料格式无效');
  const quantity = readNumber(food.nutritionBasis?.quantity);
  if (!(quantity > 0) || quantity > 1e7) throw invalidInput('营养基准数量须大于零且不超过 1000 万');
  const energyUnit = readText(food.energyUnit ?? 'kcal', 4, '能量单位', true).toLowerCase();
  if (!['kcal', 'kj'].includes(energyUnit)) throw invalidInput('能量单位请选择千卡或千焦');
  const raw = food.nutritionPerBasis || {};
  const nutritionPerBasis = Object.fromEntries(NUTRIENT_FIELDS.map(field => {
    const value = raw[field];
    const number = readNumber(value);
    if (number !== null ? number > 1e7 : value != null && !(typeof value === 'string' && !value.trim())) {
      throw invalidInput('营养数值须为 0 至 1000 万之间的有效数字');
    }
    // 目录与下游计算统一使用千卡，换算时保留精度。
    return [field, field === 'calories' && energyUnit === 'kj' && number !== null
      ? number / KILOJOULES_PER_KILOCALORIE : number];
  }));
  return {
    name: readText(food.name, 120, '食物名称', true),
    category: readText(food.category, 80, '一级分类', true),
    categoryLevel2: readText(food.categoryLevel2, 80, '二级分类'),
    aliasText: readText(food.aliasText, 250, '别名'),
    ...(food.images === undefined ? {} : { images: readImages(food.images) }),
    ...(food.tags === undefined ? {} : { tags: readTags(food.tags) }),
    proteinSource: readText(food.proteinSource, 20, '蛋白来源', true),
    proteinQuality: readText(food.proteinQuality, 20, '蛋白质量'),
    nutritionBasis: { quantity, unit: readText(food.nutritionBasis?.unit, 20, '营养基准单位', true) },
    nutritionPerBasis
  };
}

function buildFoodPatch(draft, current, env) {
  const before = toItem(current || {});
  const { nutritionBasis, nutritionPerBasis, proteinSource, category, categoryLevel2 } = draft;
  const { unit, quantity } = nutritionBasis;
  const basisChanged = !current || before.nutritionBasis.unit !== unit || before.nutritionBasis.quantity !== quantity;
  if (basisChanged && !['g', 'ml', 'portion'].includes(unit)) throw invalidInput('营养基准单位请选择克、毫升或份');
  if (!['natural', 'special'].includes(proteinSource) && !(current && before.proteinSource === proteinSource)) {
    throw invalidInput('请选择天然蛋白或特殊蛋白');
  }
  const proteinQuality = proteinSource === 'natural'
    ? draft.proteinQuality || (current && before.proteinSource === 'natural' ? before.proteinQuality : 'regular')
    : proteinSource === 'special' ? '' : before.proteinQuality;
  if (!['', 'regular', 'premium'].includes(proteinQuality) && !(current && proteinQuality === before.proteinQuality)) {
    throw invalidInput('请选择普通蛋白或优质蛋白');
  }

  const raw = rawNutrition(current || {});
  const meta = current?.recognitionMeta;
  const oldBasis = current?.nutritionBasis || current?.servingBasis;
  const proteinDetails = current?.proteinComposition || current?.proteinSplit ||
    raw.naturalProtein != null || raw.specialProtein != null;
  if (proteinDetails && (basisChanged || proteinSource !== before.proteinSource ||
    proteinQuality !== before.proteinQuality || nutritionPerBasis.protein !== before.nutritionPerBasis.protein)) {
    throw invalidInput('此食物已有蛋白组成，修改蛋白来源、含量或基准会使原组成失效');
  }
  const extraNutrients = Object.keys(raw).some(field => field !== 'missingFields' && !NUTRIENT_FIELDS.includes(field)) ||
    Object.keys(current?.nutritionExtra || {}).length > 0;
  if (basisChanged && current && (extraNutrients || oldBasis?.portionIdentity || oldBasis?.weightGrams)) {
    throw invalidInput('此食物已有额外营养或份量资料，无法同时修改营养基准');
  }

  const patch = {
    name: draft.name, category, categoryLevel1: category, categoryLevel2, proteinSource, proteinQuality
  };
  if (draft.images && JSON.stringify(draft.images) !== JSON.stringify(before.images)) {
    if (draft.images.length > MAX_IMAGES) throw invalidInput(`最多上传 ${MAX_IMAGES} 张图片`);
    for (const image of draft.images) {
      if (before.images.includes(image)) continue;
      const location = SYSTEM_IMAGE_PATH.exec(image);
      if (!env || !location || (location[1] !== env && !location[1].startsWith(env + '.'))) {
        throw invalidInput('请使用当前环境上传的系统食物图片');
      }
    }
    patch.images = draft.images;
    patch.image = draft.images[0] || '';
  }
  if (draft.tags) patch.tags = draft.tags;
  if (!current || before.aliasText !== draft.aliasText) {
    const alias = [...new Set(draft.aliasText.split(/[、,/，；;]+/).map(text => text.trim()).filter(Boolean))];
    Object.assign(patch, { alias, aliasText: alias.join(' / ') });
    if (current?.aliases) patch.aliases = alias;
  }
  if (current && before.category !== category) {
    patch.categoryLevel1Code = '';
    if (current.origin) patch['origin.categoryLevel1Code'] = '';
  }
  if (current && (before.categoryLevel2 !== categoryLevel2 || before.category !== category)) {
    patch.categoryLevel2Code = '';
    if (current.origin) patch['origin.categoryLevel2Code'] = '';
  }

  const changed = NUTRIENT_FIELDS.filter(field => basisChanged || nutritionPerBasis[field] !== before.nutritionPerBasis[field]);
  if (basisChanged) Object.assign(patch, { nutritionBasis, isLiquid: unit === 'ml', defaultQuantity: quantity });
  if (!changed.length) return patch;

  // 仅更新手工变更的营养字段，保留未编辑项目的精度、微量状态和来源证据。
  const values = { ...raw };
  delete values.missingFields;
  const states = { ...current?.nutrientStates };
  const fieldSources = { ...meta?.fieldSources };
  const missingFields = new Set([
    ...NUTRIENT_FIELDS.filter(field => before.nutritionPerBasis[field] === null),
    ...(current?.missingFields || []), ...(meta?.missingFields || [])
  ]);
  for (const field of changed) {
    const value = nutritionPerBasis[field];
    values[field] = value;
    states[field] = { state: value === null ? 'missing' : 'known', value, rawValue: value,
      unit: NUTRIENT_UNITS[field], source: 'manual', ...(value === null ? { reason: 'missing' } : { explicit: true }) };
    if (value === null) {
      missingFields.add(field);
      delete fieldSources[field];
    } else {
      missingFields.delete(field);
      fieldSources[field] = 'manual';
    }
  }
  patch.nutritionPerBasis = values;
  patch.nutrientStates = states;
  patch.missingFields = [...missingFields];
  patch.missingNutrition = { ...current?.missingNutrition,
    ...Object.fromEntries(NUTRIENT_FIELDS.map(field => [field, missingFields.has(field)])) };
  if (meta) {
    patch.recognitionMeta = { ...meta, fieldSources, missingFields: patch.missingFields };
    if (basisChanged) Object.assign(patch.recognitionMeta, {
      finalBasis: { ...nutritionBasis, material: 'food' }, comparisonStatus: 'stale'
    });
  }
  return patch;
}

module.exports = { invalidInput, readText, toItem, normalizeDraft, buildFoodPatch };
