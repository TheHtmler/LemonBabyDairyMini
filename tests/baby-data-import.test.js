const test = require('node:test');
const assert = require('node:assert/strict');

// 宝宝数据导入（utils/babyDataImport.js）测试：
// 一次性把来源宝宝的库数据复制到目标宝宝，复制后两边隔离；
// 按业务 key 幂等去重，重复执行不产生重复数据。

function installWxMock(seed = {}) {
  const previousWx = global.wx;
  const previousGetApp = global.getApp;
  const stores = {
    food_catalog: [...(seed.food_catalog || [])],
    recipe_catalog: [...(seed.recipe_catalog || [])],
    food_categories: [...(seed.food_categories || [])],
    milk_nutrition_profiles: [...(seed.milk_nutrition_profiles || [])],
    baby_info: [...(seed.baby_info || [])],
    baby_creators: [...(seed.baby_creators || [])],
    baby_participants: [...(seed.baby_participants || [])]
  };
  const storage = {};
  let idSeq = 0;

  const command = {
    eq: (value) => ({ $eq: value }),
    in: (value) => ({ $in: value }),
    or: (...conditions) => ({ $or: conditions.flat() }),
    exists: (value) => ({ $exists: value }),
    addToSet: (value) => ({ $addToSet: value }),
    set: (value) => ({ $set: value }),
    remove: () => ({ $remove: true })
  };

  function matchesCondition(doc, condition = {}) {
    return Object.entries(condition).every(([key, expected]) => {
      const actual = doc[key];
      if (expected && Object.prototype.hasOwnProperty.call(expected, '$or')) {
        return expected.$or.some(item => matchesCondition(doc, { [key]: item }));
      }
      if (expected && Object.prototype.hasOwnProperty.call(expected, '$exists')) {
        return (actual !== undefined) === expected.$exists;
      }
      if (expected && Object.prototype.hasOwnProperty.call(expected, '$eq')) {
        return actual === expected.$eq;
      }
      if (expected && Object.prototype.hasOwnProperty.call(expected, '$in')) {
        return Array.isArray(actual)
          ? expected.$in.some((value) => actual.includes(value))
          : expected.$in.includes(actual);
      }
      return actual === expected;
    });
  }

  function applyQuery(docs, query) {
    if (!query) return docs;
    if (query.$or) {
      return docs.filter((doc) => query.$or.some((condition) => matchesCondition(doc, condition)));
    }
    return docs.filter((doc) => matchesCondition(doc, query));
  }

  function applyUpdateData(doc, data) {
    Object.entries(data || {}).forEach(([key, value]) => {
      if (value && Object.prototype.hasOwnProperty.call(value, '$addToSet')) {
        const list = Array.isArray(doc[key]) ? [...doc[key]] : [];
        const additions = Array.isArray(value.$addToSet) ? value.$addToSet : [value.$addToSet];
        additions.forEach((item) => {
          if (!list.includes(item)) list.push(item);
        });
        doc[key] = list;
        return;
      }
      if (value && Object.prototype.hasOwnProperty.call(value, '$set')) {
        doc[key] = value.$set;
        return;
      }
      if (value && Object.prototype.hasOwnProperty.call(value, '$remove')) {
        delete doc[key];
        return;
      }
      doc[key] = value;
    });
  }

  function createQuery(docs, initialQuery) {
    let query = initialQuery || null;
    let offset = 0;
    let limitCount = 20;
    let sortField = '';
    let sortOrder = 'asc';
    const api = {
      where(nextQuery) { query = nextQuery; return api; },
      skip(nextOffset) { offset = nextOffset; return api; },
      limit(nextLimit) { limitCount = nextLimit; return api; },
      orderBy(field, order) { sortField = field; sortOrder = order; return api; },
      async get() {
        let matched = applyQuery(docs, query);
        if (sortField) {
          matched = [...matched].sort((a, b) => {
            const left = String(a[sortField] || '');
            const right = String(b[sortField] || '');
            return sortOrder === 'desc' ? right.localeCompare(left) : left.localeCompare(right);
          });
        }
        return { data: matched.slice(offset, offset + limitCount) };
      },
      async update({ data }) {
        const matched = applyQuery(docs, query);
        matched.forEach((doc) => applyUpdateData(doc, data));
        return { stats: { updated: matched.length } };
      },
      async remove() {
        const matched = applyQuery(docs, query);
        matched.forEach((doc) => docs.splice(docs.indexOf(doc), 1));
        return { stats: { removed: matched.length } };
      }
    };
    return api;
  }

  global.wx = {
    getStorageSync(key) { return storage[key]; },
    setStorageSync(key, value) { storage[key] = value; },
    removeStorageSync(key) { delete storage[key]; },
    cloud: {
      database() {
        return {
          command,
          serverDate: () => 'SERVER_DATE',
          collection(name) {
            const docs = stores[name] || (stores[name] = []);
            return {
              where: (query) => createQuery(docs, query),
              doc(id) {
                return {
                  async get() {
                    return { data: docs.find((doc) => doc._id === id) || null };
                  },
                  async update({ data }) {
                    const doc = docs.find((item) => item._id === id);
                    if (doc) applyUpdateData(doc, data);
                    return { stats: { updated: doc ? 1 : 0 } };
                  }
                };
              },
              async add({ data }) {
                idSeq += 1;
                const doc = { ...data, _id: data._id || `new-id-${idSeq}` };
                docs.push(doc);
                return { _id: doc._id };
              }
            };
          }
        };
      }
    }
  };
  global.getApp = () => ({ globalData: { openid: 'openid-1', cloudEnvId: '' } });

  return {
    stores,
    storage,
    restore() {
      global.wx = previousWx;
      global.getApp = previousGetApp;
    }
  };
}

function loadImportModule(mock) {
  const paths = [
    '../miniprogram/utils/babyDataImport.js',
    '../miniprogram/models/food.js',
    '../miniprogram/models/nutritionProfile.js',
    '../miniprogram/models/recipe.js',
    '../miniprogram/models/foodCategory.js'
  ].map((id) => require.resolve(id));
  paths.forEach((modulePath) => delete require.cache[modulePath]);
  return require('../miniprogram/utils/babyDataImport.js');
}

const SOURCE_FOODS = [
  {
    _id: 'food-1',
    babyUid: 'baby-a',
    sharedBabyUids: ['baby-a'],
    name: '蛋黄泥',
    category: '蛋类',
    nutritionBasis: { quantity: 100, unit: 'g' },
    nutritionPerBasis: { calories: 300, protein: 13, fat: 26, carbs: 2, fiber: 0, sodium: 100 }
  },
  {
    _id: 'food-2',
    babyUid: 'baby-a',
    sharedBabyUids: ['baby-a'],
    name: '小麦-家庭修订',
    category: '谷类及制品',
    isSystemSnapshot: true,
    sourceSystemFoodId: 'sys-1',
    nutritionBasis: { quantity: 100, unit: 'g' },
    nutritionPerBasis: { calories: 340, protein: 12, fat: 1.3, carbs: 75, fiber: 10, sodium: 1 }
  }
];

test('import copies foods, recipes, categories, powders and nutrition into an empty baby', async () => {
  const mock = installWxMock({
    food_catalog: SOURCE_FOODS.map((food) => ({ ...food })),
    recipe_catalog: [
      {
        _id: 'recipe-1',
        babyUid: 'baby-a',
        recordType: 'recipe',
        status: 'active',
        name: '蛋黄小麦糊',
        usageCount: 5,
        lastUsedAt: '2026-09-01T00:00:00.000Z',
        ingredients: [
          { foodId: 'food-1', foodName: '蛋黄泥', quantity: 30, unit: 'g', foodSnapshot: { name: '蛋黄泥' } },
          { foodId: 'food-2', foodName: '小麦-家庭修订', quantity: 20, unit: 'g', foodSnapshot: { name: '小麦-家庭修订' } }
        ]
      },
      {
        _id: 'recipe-archived',
        babyUid: 'baby-a',
        recordType: 'recipe',
        status: 'archived',
        name: '已归档食谱',
        ingredients: []
      }
    ],
    food_categories: [
      { _id: 'cat-1', babyUid: 'baby-a', name: '自制辅食', normalizedName: '自制辅食' }
    ],
    milk_nutrition_profiles: [
      {
        _id: 'profile-a',
        babyUid: 'baby-a',
        breastMilk: { nutritionPer100ml: { protein: 1.3, calories: 70, fat: 4.2, carbs: 7, fiber: 0 } },
        formulaPowders: [
          { id: 'powder-1', name: '纽迪希亚一段', category: 'special_formula', status: 'active', sourceSystemPowderId: 'SYS_P1' },
          { id: 'powder-2', name: '旧奶粉', category: 'regular_formula', status: 'archived' }
        ]
      }
    ]
  });
  const { importBabyData } = loadImportModule(mock);

  try {
    const summary = await importBabyData('baby-a', 'baby-b', {
      foods: true, recipes: true, powders: true, categories: true, nutrition: true
    });

    assert.deepEqual(summary.foods, { imported: 2, updated: 0, skipped: 0, failed: 0 });
    assert.deepEqual(summary.recipes, { imported: 1, updated: 0, skipped: 1, failed: 0 }, '归档食谱不导入');
    assert.deepEqual(summary.categories, { imported: 1, updated: 0, skipped: 0, failed: 0 });
    assert.deepEqual(summary.powders, { imported: 1, updated: 0, skipped: 0, failed: 0 }, '归档奶粉不导入');
    assert.deepEqual(summary.nutrition, { imported: 1, updated: 0 });

    // 食物归属目标宝宝且相互隔离
    const targetFoods = mock.stores.food_catalog.filter((food) => food.babyUid === 'baby-b');
    assert.equal(targetFoods.length, 2);
    assert.ok(targetFoods.every((food) => (food.sharedBabyUids || []).join() === 'baby-b'));
    assert.ok(targetFoods.every((food) => !SOURCE_FOODS.some((source) => source._id === food._id)), '新文档必须有新 _id');
    // 系统快照食物的业务 key 保留，供幂等去重
    assert.ok(targetFoods.find((food) => food.sourceSystemFoodId === 'sys-1'));

    // 食谱复制且原料 foodId 重连到目标宝宝的新食物
    const targetRecipes = mock.stores.recipe_catalog.filter((recipe) => recipe.babyUid === 'baby-b');
    assert.equal(targetRecipes.length, 1);
    const copied = targetRecipes[0];
    assert.equal(copied.name, '蛋黄小麦糊');
    assert.equal(copied.usageCount || 0, 0, '使用统计属于来源宝宝的喂养历史，导入后必须清零');
    assert.ok(!copied.lastUsedAt, 'lastUsedAt 不应带到新宝宝');
    const targetFoodIds = targetFoods.map((food) => food._id);
    assert.ok(copied.ingredients.every((ingredient) => targetFoodIds.includes(ingredient.foodId)),
      '原料 foodId 应重连到目标宝宝的新食物，而不是残留来源宝宝的 _id');

    // 奶粉与营养参数写入目标宝宝的配奶档案
    const targetProfile = mock.stores.milk_nutrition_profiles.find((profile) => profile.babyUid === 'baby-b');
    assert.ok(targetProfile);
    assert.equal(targetProfile.formulaPowders.length, 1);
    assert.equal(targetProfile.formulaPowders[0].name, '纽迪希亚一段');
    assert.notEqual(targetProfile.formulaPowders[0].id, 'powder-1', '导入的奶粉使用新 id 避免主键冲突');
    assert.equal(targetProfile.breastMilk.nutritionPer100ml.protein, 1.3);

    // 来源宝宝数据未被改动
    assert.equal(mock.stores.food_catalog.filter((food) => food.babyUid === 'baby-a').length, 2);
    assert.equal(mock.stores.recipe_catalog.filter((recipe) => recipe.babyUid === 'baby-a').length, 2);
  } finally {
    mock.restore();
  }
});

test('import is idempotent: a second run skips everything already imported', async () => {
  const mock = installWxMock({
    food_catalog: SOURCE_FOODS.map((food) => ({ ...food })),
    recipe_catalog: [
      {
        _id: 'recipe-1',
        babyUid: 'baby-a',
        recordType: 'recipe',
        status: 'active',
        name: '蛋黄小麦糊',
        ingredients: [
          { foodId: 'food-1', foodName: '蛋黄泥', quantity: 30, unit: 'g', foodSnapshot: { name: '蛋黄泥' } }
        ]
      }
    ],
    food_categories: [
      { _id: 'cat-1', babyUid: 'baby-a', name: '自制辅食', normalizedName: '自制辅食' }
    ],
    milk_nutrition_profiles: [
      {
        _id: 'profile-a',
        babyUid: 'baby-a',
        breastMilk: { nutritionPer100ml: { protein: 1.3 } },
        formulaPowders: [
          { id: 'powder-1', name: '纽迪希亚一段', status: 'active', sourceSystemPowderId: 'SYS_P1' }
        ]
      }
    ]
  });
  const { importBabyData } = loadImportModule(mock);

  try {
    const types = { foods: true, recipes: true, powders: true, categories: true, nutrition: true };
    await importBabyData('baby-a', 'baby-b', types);
    const second = await importBabyData('baby-a', 'baby-b', types);

    assert.equal(second.foods.imported, 0);
    assert.equal(second.foods.skipped, 2);
    assert.equal(second.recipes.imported, 0);
    assert.equal(second.recipes.skipped, 1);
    assert.equal(second.categories.imported, 0);
    assert.equal(second.categories.skipped, 1);
    assert.equal(second.powders.imported, 0);
    assert.equal(second.powders.skipped, 1, '按 sourceSystemPowderId 命中已导入奶粉');

    assert.equal(mock.stores.food_catalog.filter((food) => food.babyUid === 'baby-b').length, 2);
    assert.equal(mock.stores.recipe_catalog.filter((recipe) => recipe.babyUid === 'baby-b').length, 1);
    assert.equal(mock.stores.food_categories.filter((cat) => cat.babyUid === 'baby-b').length, 1);
    const targetProfile = mock.stores.milk_nutrition_profiles.find((profile) => profile.babyUid === 'baby-b');
    assert.equal(targetProfile.formulaPowders.length, 1);
  } finally {
    mock.restore();
  }
});

test('import only runs the selected data types', async () => {
  const mock = installWxMock({
    food_catalog: SOURCE_FOODS.map((food) => ({ ...food })),
    recipe_catalog: [
      {
        _id: 'recipe-1',
        babyUid: 'baby-a',
        recordType: 'recipe',
        status: 'active',
        name: '蛋黄小麦糊',
        ingredients: [
          { foodId: 'food-1', foodName: '蛋黄泥', quantity: 30, unit: 'g', foodSnapshot: { name: '蛋黄泥' } }
        ]
      }
    ]
  });
  const { importBabyData } = loadImportModule(mock);

  try {
    const summary = await importBabyData('baby-a', 'baby-b', {
      foods: false, recipes: true, powders: false, categories: false, nutrition: false
    });

    assert.equal(summary.foods, undefined);
    assert.equal(summary.recipes.imported, 1);
    assert.equal(mock.stores.food_catalog.filter((food) => food.babyUid === 'baby-b').length, 0);
  } finally {
    mock.restore();
  }
});

test('import rejects invalid source/target combinations', async () => {
  const mock = installWxMock({});
  const { importBabyData } = loadImportModule(mock);

  try {
    await assert.rejects(() => importBabyData('baby-a', 'baby-a', {}), /无效/);
    await assert.rejects(() => importBabyData('', 'baby-b', {}), /无效/);
  } finally {
    mock.restore();
  }
});

test('overwrite strategy updates existing items in place and keeps target ids', async () => {
  const mock = installWxMock({
    food_catalog: [
      ...SOURCE_FOODS.map((food) => ({ ...food })),
      // 目标宝宝已有同 key 食物（内容旧一些），覆盖时应原地更新且保留 _id
      {
        _id: 'target-food-1',
        babyUid: 'baby-b',
        sharedBabyUids: ['baby-b'],
        name: '蛋黄泥',
        category: '蛋类',
        nutritionBasis: { quantity: 100, unit: 'g' },
        nutritionPerBasis: { calories: 111, protein: 1, fat: 1, carbs: 1, fiber: 0, sodium: 1 }
      }
    ],
    recipe_catalog: [
      {
        _id: 'recipe-1',
        babyUid: 'baby-a',
        recordType: 'recipe',
        status: 'active',
        name: '蛋黄小麦糊',
        notes: '新版做法',
        ingredients: [
          { foodId: 'food-1', foodName: '蛋黄泥', quantity: 50, unit: 'g', foodSnapshot: { name: '蛋黄泥' } }
        ]
      },
      {
        _id: 'target-recipe-1',
        babyUid: 'baby-b',
        recordType: 'recipe',
        status: 'active',
        name: '蛋黄小麦糊',
        notes: '旧版做法',
        usageCount: 7,
        ingredients: [
          { foodId: 'target-food-1', foodName: '蛋黄泥', quantity: 30, unit: 'g', foodSnapshot: { name: '蛋黄泥' } }
        ]
      }
    ],
    milk_nutrition_profiles: [
      {
        _id: 'profile-a',
        babyUid: 'baby-a',
        breastMilk: { nutritionPer100ml: { protein: 1.3 } },
        formulaPowders: [
          { id: 'powder-a1', name: '纽迪希亚一段', status: 'active', sourceSystemPowderId: 'SYS_P1', nutritionPer100g: { protein: 13.5 } }
        ]
      },
      {
        _id: 'profile-b',
        babyUid: 'baby-b',
        breastMilk: { nutritionPer100ml: { protein: 1.1 } },
        formulaPowders: [
          { id: 'powder-b1', name: '纽迪希亚一段', status: 'active', sourceSystemPowderId: 'SYS_P1', nutritionPer100g: { protein: 13.1 } }
        ]
      }
    ]
  });
  const { importBabyData } = loadImportModule(mock);

  try {
    const summary = await importBabyData('baby-a', 'baby-b', {
      foods: true, recipes: true, powders: true, categories: false, nutrition: false
    }, { conflictStrategy: 'overwrite' });

    assert.equal(summary.foods.imported, 1, '小麦快照是新增');
    assert.equal(summary.foods.updated, 1, '蛋黄泥命中同 key 被更新');
    const targetFood = mock.stores.food_catalog.find((food) => food._id === 'target-food-1');
    assert.equal(targetFood.nutritionPerBasis.protein, 13, '内容已更新为来源版本');
    assert.equal(targetFood._id, 'target-food-1', '目标食物 _id 不变，已有引用不断链');
    assert.equal(targetFood.babyUid, 'baby-b');

    assert.equal(summary.recipes.updated, 1);
    const targetRecipe = mock.stores.recipe_catalog.find((recipe) => recipe._id === 'target-recipe-1');
    assert.equal(targetRecipe.notes, '新版做法', '食谱内容已更新');
    assert.equal(targetRecipe.usageCount, 7, '使用统计保留');
    assert.equal(targetRecipe.ingredients[0].foodId, 'target-food-1', '原料重连到目标宝宝食物');

    assert.equal(summary.powders.updated, 1);
    const targetProfile = mock.stores.milk_nutrition_profiles.find((profile) => profile._id === 'profile-b');
    assert.equal(targetProfile.formulaPowders.length, 1, '覆盖不产生重复奶粉');
    assert.equal(targetProfile.formulaPowders[0].id, 'powder-b1', '奶粉 id 保留');
    assert.equal(targetProfile.formulaPowders[0].nutritionPer100g.protein, 13.5, '奶粉营养数据已更新');
  } finally {
    mock.restore();
  }
});

test('library update hints only appear for previously imported sources with newer changes', async () => {
  const seed = {
    baby_info: [
      { babyUid: 'baby-a', name: '柠檬' },
      { babyUid: 'baby-b', name: '弟弟' },
      { babyUid: 'baby-c', name: '邻居宝宝' }
    ],
    baby_creators: [{ _openid: 'openid-1', babyUid: 'baby-b' }],
    baby_participants: [
      { _openid: 'openid-1', babyUid: 'baby-a' },
      { _openid: 'openid-1', babyUid: 'baby-c' }
    ],
    food_catalog: [
      { _id: 'f-a', babyUid: 'baby-a', name: '蛋黄泥', updatedAt: '2026-09-10T00:00:00.000Z' },
      { _id: 'f-c', babyUid: 'baby-c', name: '米糊', updatedAt: '2026-09-10T00:00:00.000Z' }
    ]
  };

  // 情况 1：从 baby-a 导入过且 baby-a 之后有更新 → 提示；baby-c 从未导入过 → 不提示
  let mock = installWxMock(seed);
  let module1 = loadImportModule(mock);
  try {
    mock.storage['baby_import_log_baby-b'] = { 'baby-a': new Date('2026-09-01T00:00:00.000Z').getTime() };
    const hints = await module1.getLibraryUpdateHints('baby-b', 'food_catalog');
    assert.equal(hints.length, 1);
    assert.equal(hints[0].babyUid, 'baby-a');
    assert.equal(hints[0].name, '柠檬');
  } finally {
    mock.restore();
  }

  // 情况 2：导入时间晚于来源最新更新 → 不提示
  mock = installWxMock(seed);
  module1 = loadImportModule(mock);
  try {
    mock.storage['baby_import_log_baby-b'] = { 'baby-a': new Date('2026-09-20T00:00:00.000Z').getTime() };
    const hints = await module1.getLibraryUpdateHints('baby-b', 'food_catalog');
    assert.equal(hints.length, 0);
  } finally {
    mock.restore();
  }

  // 情况 3：从未导入过任何来源 → 完全不打扰
  mock = installWxMock(seed);
  module1 = loadImportModule(mock);
  try {
    const hints = await module1.getLibraryUpdateHints('baby-b', 'food_catalog');
    assert.equal(hints.length, 0);
  } finally {
    mock.restore();
  }
});

test('importBabyData records last-import time for update hints', async () => {
  const mock = installWxMock({
    food_catalog: SOURCE_FOODS.map((food) => ({ ...food }))
  });
  const { importBabyData } = loadImportModule(mock);

  try {
    await importBabyData('baby-a', 'baby-b', { foods: true, recipes: false, powders: false, categories: false, nutrition: false });
    const log = mock.storage['baby_import_log_baby-b'];
    assert.ok(log && log['baby-a'] > 0, '导入完成后应记录来源宝宝的上次导入时间');
  } finally {
    mock.restore();
  }
});

test('formatImportSummary renders per-type counts', async () => {
  const mock = installWxMock({});
  const { formatImportSummary } = loadImportModule(mock);

  try {
    const text = formatImportSummary({
      foods: { imported: 3, updated: 2, skipped: 1, failed: 0 },
      recipes: { imported: 0, updated: 0, skipped: 2, failed: 1 },
      nutrition: { imported: 1 }
    });
    assert.match(text, /食物库：新增 3，更新 2，跳过重复 1/);
    assert.match(text, /食谱：跳过重复 2，失败 1/);
    assert.match(text, /母乳成分参数已导入/);
    assert.equal(formatImportSummary({}), '没有需要导入的数据');
  } finally {
    mock.restore();
  }
});

// 回归：recipe/foodCategory 模型必须在主包 models/ 目录——
// 主包（utils/babyDataImport）同步 require 分包模块在真机报 module is not defined
test('recipe and foodCategory models live in the main package', () => {
  const fs = require('fs');
  const path = require('path');
  const root = path.join(__dirname, '..', 'miniprogram');
  assert.ok(fs.existsSync(path.join(root, 'models/recipe.js')), 'models/recipe.js 应在主包');
  assert.ok(fs.existsSync(path.join(root, 'models/foodCategory.js')), 'models/foodCategory.js 应在主包');
  assert.ok(!fs.existsSync(path.join(root, 'pkg-records/models/recipe.js')), '分包内不应再有 recipe.js');
  assert.ok(!fs.existsSync(path.join(root, 'pkg-milk/models/foodCategory.js')), '分包内不应再有 foodCategory.js');
});

test('跨宝宝导入过滤旧私图、新私图和食谱私有封面，保留公共食物图和插画编码', async () => {
  const previous = 'cloud://env/food_images/nutrition_1_photo.jpg';
  const current = 'cloud://env/creator-media/source/food/0123456789abcdef0123456789abcdef.jpg';
  const publicImage = 'cloud://env/food_images/system_food_product.jpg';
  const mock = installWxMock({
    food_catalog: [{ _id: 'source-food', babyUid: 'source', name: '食物照片', category: '食品',
      image: previous, images: [previous, current, publicImage], illustrationKey: 'apple', sourceFoodCode: '123' }],
    recipe_catalog: [
      { _id: 'source-recipe', babyUid: 'source', name: '食谱照片', status: 'active',
        coverImageFileId: 'cloud://env/recipe_covers/source/openid/cover.jpg',
        ingredients: [{ foodId: 'source-food', foodName: '食物照片', unit: 'g', foodSnapshot: { name: '食物照片' } }], yieldWeightG: 100 },
      { _id: 'source-public', babyUid: 'source', name: '公共封面', status: 'active',
        coverImageFileId: 'cloud://env/recipe_wall_covers/public.jpg',
        ingredients: [{ foodId: 'source-food', foodName: '食物照片', unit: 'g', foodSnapshot: { name: '食物照片' } }], yieldWeightG: 100 }
    ]
  });
  try {
    const { importBabyData } = loadImportModule(mock);
    const types = { foods: true, recipes: true, categories: false, powders: false };
    await importBabyData('source', 'target', types);
    const food = mock.stores.food_catalog.find(row => row.babyUid === 'target');
    assert.equal(food.image, publicImage);
    assert.deepEqual(food.images, [publicImage]);
    assert.equal(food.illustrationKey, 'apple');
    assert.equal(food.sourceFoodCode, '123');
    const recipe = mock.stores.recipe_catalog.find(row => row.babyUid === 'target' && row.name === '食谱照片');
    assert.equal(recipe.coverImageFileId, '');
    assert.equal(mock.stores.recipe_catalog.find(row => row.babyUid === 'target' && row.name === '公共封面').coverImageFileId,
      'cloud://env/recipe_wall_covers/public.jpg');
    const sourceFood = mock.stores.food_catalog.find(row => row.babyUid === 'source');
    sourceFood.image = current;
    sourceFood.images = [current, previous];
    await importBabyData('source', 'target', types, { conflictStrategy: 'overwrite' });
    assert.equal(food.image, publicImage);
    assert.deepEqual(food.images, [publicImage]);
    assert.deepEqual(sourceFood.images, [current, previous]);
  } finally { mock.restore(); }
});

test('覆盖导入清理来源已换掉的私图和封面，并保留能确认归属目标宝宝的图片', async () => {
  const sourceFood = 'cloud://env/creator-media/source/food/0123456789abcdef0123456789abcdef.jpg';
  const formerSourceFood = 'cloud://env/creator-media/source/food/1123456789abcdef0123456789abcdef.jpg';
  const targetFood = 'cloud://env/creator-media/target/food/2123456789abcdef0123456789abcdef.png';
  const legacyFood = 'cloud://env/food_images/nutrition_1_untagged.jpg';
  const unrecognizedPath = 'cloud://env/food_images/system_food_untagged/private.jpg';
  const foreignUrl = 'https://example.test/private.jpg?token=signed';
  const sourceCover = 'cloud://env/recipe_covers/source/owner/current.jpg';
  const formerSourceCover = 'cloud://env/recipe_covers/source/owner/old.jpg';
  const targetCover = 'cloud://env/recipe_covers/target/owner/current.jpg';
  const recipeFields = { status: 'active', ingredients: [{ foodId: 'source-food', foodName: '蛋黄泥',
    unit: 'g', foodSnapshot: { name: '蛋黄泥' } }], yieldWeightG: 100 };
  const mock = installWxMock({
    food_catalog: [
      { ...SOURCE_FOODS[0], _id: 'source-food', babyUid: 'source', image: sourceFood, images: [sourceFood],
        imageMediaIds: ['a'.repeat(32)], imageMediaId: 'a'.repeat(32), illustrationKey: 'apple' },
      { ...SOURCE_FOODS[0], _id: 'target-food', babyUid: 'target', image: formerSourceFood,
        images: [formerSourceFood, targetFood, legacyFood, foreignUrl, unrecognizedPath], imageMediaIds: ['b'.repeat(32), 'c'.repeat(32)],
        imageMediaId: 'b'.repeat(32) }
    ],
    recipe_catalog: [
      { ...recipeFields, _id: 'source-recipe', babyUid: 'source', name: '曾误导入封面', coverImageFileId: sourceCover },
      { ...recipeFields, _id: 'target-recipe', babyUid: 'target', name: '曾误导入封面', coverImageFileId: formerSourceCover,
        coverMediaId: 'd'.repeat(32) },
      { ...recipeFields, _id: 'source-owned', babyUid: 'source', name: '已有正确封面', coverImageFileId: sourceCover },
      { ...recipeFields, _id: 'target-owned', babyUid: 'target', name: '已有正确封面', coverImageFileId: targetCover,
        coverMediaId: 'e'.repeat(32) }
    ]
  });
  try {
    const { importBabyData } = loadImportModule(mock);
    const summary = await importBabyData('source', 'target', { foods: true, recipes: true, categories: false, powders: false },
      { conflictStrategy: 'overwrite' });
    assert.equal(summary.foods.updated, 1);
    assert.equal(summary.recipes.updated, 2);
    const food = mock.stores.food_catalog.find(row => row._id === 'target-food');
    assert.equal(food.image, targetFood);
    assert.deepEqual(food.images, [targetFood]);
    assert.equal(food.illustrationKey, 'apple');
    assert.equal(food.imageMediaId, 'c'.repeat(32));
    assert.deepEqual(food.imageMediaIds, ['c'.repeat(32)]);
    const removedCover = mock.stores.recipe_catalog.find(row => row._id === 'target-recipe');
    assert.equal(removedCover.coverImageFileId, '');
    assert.equal(removedCover.coverMediaId, '');
    const keptCover = mock.stores.recipe_catalog.find(row => row._id === 'target-owned');
    assert.equal(keptCover.coverImageFileId, targetCover);
    assert.equal(keptCover.coverMediaId, 'e'.repeat(32));
  } finally { mock.restore(); }
});
