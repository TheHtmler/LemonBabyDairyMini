const { createHash, randomBytes } = require('crypto');
const cloud = require('wx-server-sdk');
const { invalidInput, readText, toItem, normalizeDraft, buildFoodPatch } = require('./food');
const { cloudStorageKey, registerMediaAssetBestEffort } = require('./lib/mediaSync');
const { hasAdminPermission } = require('./lib/adminAccess');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database({ throwOnNotFound: false });
const _ = db.command;
const FOOD_COLLECTION = 'food_catalog';
const CATEGORY_COLLECTION = 'food_categories';
const META_COLLECTION = 'system_food_catalog_meta';
const META_KEY = 'system_food_index';
const PAGE_SIZE = 30;
const CATEGORY_PAGE_SIZE = 100;
const MAP_FIELDS = ['nutritionBasis', 'nutritionPerBasis', 'nutrientStates', 'missingNutrition', 'recognitionMeta'];

function canManage(food) {
  return food?.sourceType === 'system' && food.ownerType !== 'baby' && food.isSystem !== false &&
    !food.babyUid && !food.isSystemSnapshot && !food.sharedBabyUids?.length;
}

function readId(id) {
  if (typeof id !== 'string' || !/^[^/\x00-\x1f]{1,128}$/.test(id)) throw invalidInput('食物标识无效');
  return id;
}

function conflict() {
  return Object.assign(new Error('食物已发生变更，请重新读取后再保存'), { code: 'CONFIG_CONFLICT' });
}

function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

async function readDocument(database, collection, id) {
  try {
    const { data } = await database.collection(collection).doc(id).get();
    return Array.isArray(data) ? data[0] || null : data || null;
  } catch (error) {
    if (/DOCUMENT_NOT_FOUND|DOCUMENT_NOT_EXIST/.test(String(error.code || error.errCode)) ||
      /document.*not.*(?:exist|found)/i.test(error.message || error.errMsg || '')) return null;
    throw error;
  }
}

async function listFoods(event) {
  const offset = event.offset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000) throw invalidInput('列表分页参数无效');
  const keyword = readText(event.keyword, 120, '搜索关键词');
  const ownership = { sourceType: 'system' };
  let condition = ownership;
  if (keyword) {
    const regexp = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const fields = ['name', 'category', 'categoryLevel1', 'categoryLevel2', 'tags', 'alias', 'aliasText', 'sourceFoodCode'];
    condition = _.and([ownership, _.or(fields.map(field => ({ [field]: db.RegExp({ regexp, options: 'i' }) })))]);
  }
  const { data = [] } = await db.collection(FOOD_COLLECTION).where(condition)
    .orderBy('_id', 'asc').skip(offset).limit(PAGE_SIZE + 1).get();
  return {
    items: data.slice(0, PAGE_SIZE).filter(canManage).map(toItem),
    nextOffset: data.length > PAGE_SIZE ? offset + PAGE_SIZE : null
  };
}

async function getFood(event) {
  const food = await readDocument(db, FOOD_COLLECTION, readId(event.id));
  if (!canManage(food)) throw Object.assign(new Error('未找到该系统食物'), { code: 'NOT_FOUND' });
  return { item: toItem(food) };
}

function isMissingCollection(error) {
  const code = String(error?.code || error?.errCode || '');
  const message = error?.message || error?.errMsg || '';
  return code === '-502005' || /COLLECTION_NOT_EXIST/.test(code) ||
    /collection.*not exist|集合.*(?:不存在|未找到)/i.test(message);
}

function includeCategory(categories, name, child = '') {
  const children = categories.get(name) || new Set();
  if (child) children.add(child);
  categories.set(name, children);
}

async function includeSavedCategories(categories) {
  let offset = 0;
  try {
    for (;;) {
      const { data = [] } = await db.collection(CATEGORY_COLLECTION)
        .where({ scope: 'system', babyUid: _.exists(false) })
        .field({ name: true, parent: true })
        .orderBy('_id', 'asc').skip(offset).limit(CATEGORY_PAGE_SIZE).get();
      for (const row of data) {
        const name = typeof row.name === 'string' ? row.name.trim() : '';
        if (!name) continue;
        const parent = typeof row.parent === 'string' ? row.parent.trim() : '';
        includeCategory(categories, parent || name, parent ? name : '');
      }
      if (data.length < CATEGORY_PAGE_SIZE) return;
      offset += data.length;
    }
  } catch (error) {
    if (!isMissingCollection(error)) throw error;
  }
}

async function listCategories() {
  const categories = new Map();
  await includeSavedCategories(categories);
  let offset = 0;
  for (;;) {
    // 合并公共库现有条目，已录入的分类无需额外登记。
    const { list } = await db.collection(FOOD_COLLECTION).aggregate()
      .match(_.and([
        { sourceType: 'system', ownerType: _.neq('baby'), isSystem: _.neq(false), isSystemSnapshot: _.neq(true) },
        _.or([{ babyUid: '' }, { babyUid: null }, { babyUid: _.exists(false) }]),
        _.or([{ sharedBabyUids: _.size(0) }, { sharedBabyUids: null }, { sharedBabyUids: _.exists(false) }])
      ]))
      .group({ _id: { primary: '$categoryLevel1', legacy: '$category', secondary: '$categoryLevel2' } })
      .sort({ '_id.primary': 1, '_id.legacy': 1, '_id.secondary': 1 })
      .skip(offset)
      .limit(CATEGORY_PAGE_SIZE)
      .end();
    for (const { _id: category } of list) {
      const name = [category.primary, category.legacy].find(value => typeof value === 'string' && value.trim())?.trim();
      if (!name) continue;
      const child = typeof category.secondary === 'string' ? category.secondary.trim() : '';
      includeCategory(categories, name, child);
    }
    if (list.length < CATEGORY_PAGE_SIZE) break;
    offset += list.length;
  }

  const byName = (left, right) => left.localeCompare(right, 'zh-CN');
  return {
    categories: Array.from(categories.keys()).sort(byName).map(name => ({
      name, children: Array.from(categories.get(name)).sort(byName)
    }))
  };
}

async function addCategory(event, openid) {
  const name = readText(event.name, 80, '分类名称', true);
  const parent = readText(event.parent, 80, '一级分类');
  const normalizedName = name.toLowerCase();
  const id = fingerprint(['system-food-category', parent.toLowerCase(), normalizedName]).slice(0, 32);
  try {
    return await db.runTransaction(async transaction => {
      const existing = await readDocument(transaction, CATEGORY_COLLECTION, id);
      if (existing) {
        if (existing.scope !== 'system' || existing.babyUid != null) throw conflict();
        return { category: { name: existing.name, parent: existing.parent } };
      }
      const timestamp = db.serverDate();
      await transaction.collection(CATEGORY_COLLECTION).doc(id).set({
        data: { scope: 'system', name, parent, normalizedName, createdBy: openid, createdAt: timestamp, updatedAt: timestamp }
      });
      return { category: { name, parent } };
    });
  } catch (error) {
    if (isMissingCollection(error)) {
      throw Object.assign(new Error('云环境尚未建立食物分类集合，暂时无法保存新分类'), { code: 'CATEGORY_STORE_MISSING' });
    }
    throw error;
  }
}

async function getMetadata() {
  const { data = [] } = await db.collection(META_COLLECTION)
    .where({ key: META_KEY, status: 'active' }).limit(1).get();
  return data[0] || await readDocument(db, META_COLLECTION, META_KEY) || { _id: META_KEY };
}

function visibleInIndex(food) {
  return food?.sourceType === 'system' && (!food.status || food.status === 'active') && !food.deletedAt;
}

async function commitFood({ id, operation, creation, expectedRevision, change, openid }) {
  const version = randomBytes(16).toString('hex');
  for (let attempt = 0; attempt < 3; attempt++) {
    const meta = await getMetadata();
    const { total } = await db.collection(FOOD_COLLECTION).where(_.and([
      { sourceType: 'system' },
      _.or([{ status: 'active' }, { status: '' }, { status: null }, { status: _.exists(false) }]),
      _.or([{ deletedAt: null }, { deletedAt: _.exists(false) }])
    ])).count();
    const result = await db.runTransaction(async transaction => {
      const current = await readDocument(transaction, FOOD_COLLECTION, id);
      if (current && !canManage(current)) throw conflict();
      if (creation && current) {
        if (current.systemFoodCreateFingerprint === operation) return { id };
        throw conflict();
      }
      if (!creation && (!current || (current.systemFoodRevision || 0) !== expectedRevision)) {
        if (current?.systemFoodLastOperation === operation) return { id };
        throw conflict();
      }

      const currentMeta = await readDocument(transaction, META_COLLECTION, meta._id);
      // 索引版本变化表示统计期间已有其他写入，此时重新统计再提交。
      if (currentMeta?.version !== meta.version) return null;
      const changed = change(current);
      if (!changed) return { id };
      const timestamp = db.serverDate();
      const data = {
        ...changed,
        systemFoodRevision: (current?.systemFoodRevision || 0) + 1,
        systemFoodLastOperation: operation,
        updatedBy: openid,
        updatedAt: timestamp
      };
      const doc = transaction.collection(FOOD_COLLECTION).doc(id);
      const metaDoc = transaction.collection(META_COLLECTION).doc(meta._id);
      const updatedMeta = {
        key: META_KEY, status: 'active', version, updatedAt: timestamp,
        total: total + Number(visibleInIndex({ ...current, ...data })) - Number(visibleInIndex(current))
      };

      if (current) {
        for (const field of MAP_FIELDS) {
          if (data[field]) data[field] = _.set(data[field]);
        }
        await doc.update({ data });
      } else {
        await doc.set({
          data: { ...data, systemFoodCreateFingerprint: operation, createdBy: openid, createdAt: timestamp }
        });
      }
      if (currentMeta) await metaDoc.update({ data: updatedMeta });
      else await metaDoc.set({ data: updatedMeta });
      return { id };
    });
    if (result) return result;
  }
  throw conflict();
}

function expectedRevision(event) {
  if (!Number.isSafeInteger(event.expectedRevision) || event.expectedRevision < 0) {
    throw invalidInput('食物版本无效，请重新读取后再保存');
  }
  return event.expectedRevision;
}

function saveFood(event, openid, env) {
  const draft = normalizeDraft(event.food);
  if (event.id) {
    const id = readId(event.id);
    const revision = expectedRevision(event);
    return commitFood({
      id, openid, expectedRevision: revision, operation: fingerprint(['save', id, revision, draft]),
      change: current => buildFoodPatch(draft, current, env)
    });
  }

  if (typeof event.requestId !== 'string' || !/^[a-zA-Z0-9_-]{8,64}$/.test(event.requestId)) {
    throw invalidInput('新增操作标识无效，请重新打开表单');
  }
  const id = fingerprint(['system-food', openid, event.requestId]).slice(0, 32);
  const sourceFoodCode = 'admin_' + id;
  return commitFood({
    id, openid, creation: true, operation: fingerprint(['create', id, draft]),
    change: () => ({
      ...buildFoodPatch(draft, null, env), isSystem: true, sourceType: 'system', ownerType: 'system',
      status: 'active', schemaVersion: 2, foodType: 'food', recordType: 'food_catalog_item',
      babyUid: '', sharedBabyUids: [], nutritionSource: 'system', sourceFoodCode,
      origin: { source: 'manual', foodCode: sourceFoodCode }
    })
  });
}

function setStatus(event, openid) {
  const id = readId(event.id);
  const revision = expectedRevision(event);
  const { status } = event;
  if (!['active', 'archived'].includes(status)) throw invalidInput('食物状态无效');
  return commitFood({
    id, openid, expectedRevision: revision, operation: fingerprint(['setStatus', id, revision, status]),
    change: current => {
      const restoringDeleted = status === 'active' && current.deletedAt;
      if ((current.status || 'active') === status && !restoringDeleted) return null;
      return { status, ...(restoringDeleted ? { deletedAt: null } : {}) };
    }
  });
}

exports.main = async (event = {}) => {
  const { OPENID, ENV } = cloud.getWXContext();
  const env = ENV || process.env.TCB_ENV || process.env.SCF_NAMESPACE;
  try {
    if (!OPENID || !await hasAdminPermission(db, OPENID, 'system-food')) {
      return { ok: false, code: 'NO_PERMISSION', message: '无权限管理系统食物库' };
    }
    switch (event?.action) {
      case 'list': return { ok: true, ...await listFoods(event) };
      case 'listCategories': return { ok: true, ...await listCategories() };
      case 'addCategory': return { ok: true, ...await addCategory(event, OPENID) };
      case 'get': return { ok: true, ...await getFood(event) };
      case 'save': {
        const saved = await saveFood(event, OPENID, env);
        const images = Array.isArray(event.food?.images) ? event.food.images : [];
        await Promise.all([...new Set(images.map(fileID => fileID.trim()))]
          .filter(fileID => /^food_images\/system_food_[A-Za-z0-9_.-]+\.(?:jpe?g|png|gif|webp)$/i.test(cloudStorageKey(fileID, env)))
          .map(fileID => registerMediaAssetBestEffort(db, { cloud, fileID, env, bizType: 'food_system', ownerAccountId: OPENID })));
        return { ok: true, ...saved };
      }
      case 'setStatus': return { ok: true, ...await setStatus(event, OPENID) };
      default: return { ok: false, code: 'UNKNOWN_ACTION', message: '不支持的操作' };
    }
  } catch (error) {
    if (['INVALID_INPUT', 'CONFIG_CONFLICT', 'NOT_FOUND', 'CATEGORY_STORE_MISSING'].includes(error.code)) {
      return { ok: false, code: error.code, message: error.message };
    }
    console.error('[systemFoodManager] 操作失败', error);
    return { ok: false, code: 'SYSTEM_FOOD_MANAGER_FAILED', message: '系统食物库操作失败，请稍后重试' };
  }
};
