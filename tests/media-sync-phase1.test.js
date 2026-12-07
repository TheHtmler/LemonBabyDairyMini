const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

const env = 'test-env';
const babyUid = 'baby_a';
const prefix = 'cloud://test-env.123-test-env-1/';
const food = prefix + 'creator-media/baby_a/food/' + 'f'.repeat(32) + '.jpg';
const oldOriginal = prefix + 'report_originals/baby_a/openid/' + 'a'.repeat(32) + '.jpg';
const h5Original = prefix + 'creator-media/baby_a/report-original/' + 'b'.repeat(32) + '.jpg';
const missingOriginal = prefix + 'creator-media/baby_a/report-original/' + 'c'.repeat(32) + '.jpg';

test('私有食物走与 H5 共用的宝宝路径，旧客户端和系统路径仍可用', async t => {
  const paths = [];
  const previousWx = global.wx;
  t.after(() => { global.wx = previousWx; });
  global.wx = { cloud: { async uploadFile({ cloudPath }) {
    paths.push(cloudPath);
    return { fileID: prefix + cloudPath };
  } } };
  const { uploadFoodImages } = require('../miniprogram/utils/nutritionRecognition');
  const [first, second, previous] = await uploadFoodImages(['/tmp/a.JPG', '/tmp/b.png', food], env, {}, { babyUid });
  assert.match(first, /\/creator-media\/baby_a\/food\/[a-f0-9]{32}\.jpg$/);
  assert.match(second, /\/creator-media\/baby_a\/food\/[a-f0-9]{32}\.png$/);
  assert.notEqual(first.split('/').pop().slice(0, 32), second.split('/').pop().slice(0, 32));
  assert.equal(previous, food);
  await uploadFoodImages(['/tmp/a.jpg'], env);
  await uploadFoodImages(['/tmp/a.jpg'], env, {}, { system: true, babyUid });
  assert.match(paths[2], /^food_images\/nutrition_/);
  assert.match(paths[3], /^food_images\/system_food_nutrition_/);
});

function mediaDb(failure) {
  const records = new Map();
  const revisions = [];
  let clock = 0;
  return { records, revisions, command: { inc: amount => ({ amount }) }, serverDate: () => ++clock,
    collection(name) {
      return {
        where(filter) {
          return {
            async update({ data }) {
              if (name === 'baby_info') { revisions.push({ filter, data }); return { stats: { updated: 1 } }; }
              if (failure) throw failure;
              const record = records.get(filter._id);
              const match = record && Object.entries(filter).every(([key, value]) => record[key] === value);
              if (match) Object.assign(record, data);
              return { stats: { updated: Number(!!match) } };
            }
          };
        },
        async add({ data }) {
          if (records.has(data._id)) throw Object.assign(new Error('duplicate key'), { code: 'DATABASE_DUPLICATE_KEY' });
          records.set(data._id, data);
        }
      };
    }
  };
}

test('媒体登记按原始 fileID 哈希去重，保留创建时间和归属', async () => {
  const { registerMediaAssetBestEffort } = require('../packages/media-sync-core');
  const db = mediaDb();
  const fields = { fileID: food, env, bizType: 'food_private', scope: 'family', babyUid };
  const id = createHash('sha256').update(food).digest('hex');
  await registerMediaAssetBestEffort(db, fields);
  const first = { ...db.records.get(id) };
  await registerMediaAssetBestEffort(db, fields);
  await registerMediaAssetBestEffort(db, { ...fields, babyUid: 'baby_b' });
  assert.deepEqual(db.records.get(id), {
    _id: id, provider: 'cloudbase', legacyFileId: food, legacyFileIdHash: id,
    storageKey: 'creator-media/baby_a/food/' + 'f'.repeat(32) + '.jpg',
    bizType: 'food_private', scope: 'family', babyUid, status: 'active',
    createdAt: first.createdAt, updatedAt: 2
  });
});

test('登记集合缺失或网络波动时，业务完成后的食物媒体版本仍原子递增', async () => {
  const { syncSavedFoodMedia } = require('../cloudfunctions/confirmNutritionRecognition/saveRepository');
  for (const code of ['DATABASE_COLLECTION_NOT_EXIST', 'NETWORK_ERROR']) {
    const db = mediaDb(Object.assign(new Error('失败'), { code }));
    await syncSavedFoodMedia(db, env, { babyUid, image: food }, []);
    assert.deepEqual(db.revisions, [{ filter: { babyUid }, data: { mediaRevision: { amount: 1 } } }]);
  }
});

test('报告原图支持双路径，跳过异环境、跨宝宝、无效和签发失败单项', async () => {
  const { handleOriginalImages } = require('../cloudfunctions/recognizeReportCustom/originalImages');
  const files = [oldOriginal, 'bad', h5Original.replace('baby_a', 'baby_b'), h5Original, missingOriginal];
  const db = { collection: name => name === 'baby_reports_v2'
    ? { doc: () => ({ get: async () => ({ data: [{ babyUid, originalImages: files }] }) }) }
    : { where: () => ({ limit: () => ({ get: async () => ({ data: [{}] }) }) }) } };
  const cloud = { async getTempFileURL({ fileList }) {
    assert.deepEqual(fileList.map(item => item.fileID), [oldOriginal, h5Original, missingOriginal]);
    return { fileList: [
      { fileID: h5Original, status: 0, tempFileURL: 'https://h5' },
      { fileID: missingOriginal, status: -1 },
      { fileID: oldOriginal, status: 0, tempFileURL: 'https://mini' }
    ] };
  } };
  const event = { action: 'getOriginals', collection: 'baby_reports_v2', reportId: 'report1', babyUid };
  assert.deepEqual(await handleOriginalImages({ event, cloud, db, openid: 'openid', env }),
    { ok: true, urls: ['https://mini', 'https://h5'] });
});

test('目录戳识别版本、修改时间和删除，图片缓存仅淘汰被替换的文件', async () => {
  const { catalogStamp, removedMediaReferences } = require('../miniprogram/utils/catalogMediaRefresh');
  const old = { _id: '1', version: 1, updatedAt: new Date(100), image: food, images: [oldOriginal] };
  const other = { _id: '2', image: oldOriginal };
  assert.notEqual(catalogStamp([old], 2), catalogStamp([old], 1));
  assert.notEqual(catalogStamp([old]), catalogStamp([{ ...old, updatedAt: new Date(200) }]));
  assert.notEqual(catalogStamp([old, other]), catalogStamp([old]));
  assert.deepEqual(removedMediaReferences([old, other], [{ ...old, image: h5Original }, other]), [food]);
});

test('同一宝宝媒体版本改变会同步，头像变更只淘汰该宝宝的旧签名', async t => {
  const previous = { wx: global.wx, App: global.App };
  t.after(() => Object.assign(global, previous));
  const cache = new Map([['baby_avatar_cache_baby_a', { fileId: food, url: 'old', expiresAt: Infinity }],
    ['baby_avatar_cache_baby_b', { url: 'other' }]]);
  let app;
  let row = { babyUid, mediaRevision: 2, avatarFileId: food };
  let signed = 0;
  global.App = value => { app = value; };
  global.wx = {
    getStorageSync: key => cache.get(key), setStorageSync: (key, value) => cache.set(key, value),
    removeStorageSync: key => cache.delete(key),
    cloud: { database: () => ({ collection: () => ({ where: () => ({ field: () => ({ limit: () => ({
      get: async () => ({ data: [row] })
    }) }) }) }) }), async getTempFileURL() { signed++; return { fileList: [{ tempFileURL: 'new' }] }; } }
  };
  require('../miniprogram/app');
  app.globalData.babyUid = babyUid;
  app.globalData.openid = 'openid';
  app.globalData.babyInfo = { babyUid, mediaRevision: 1, avatarFileId: food, avatarUrl: 'old' };
  assert.equal((await app.refreshBabyMedia()).mediaRevision, 2);
  assert.equal(signed, 0);
  row = { ...row, avatarFileId: h5Original };
  assert.equal((await app.refreshBabyMedia()).avatarUrl, 'new');
  assert.equal(cache.get('baby_avatar_cache_baby_a').fileId, h5Original);
  assert.equal(cache.get('baby_avatar_cache_baby_b').url, 'other');
});

test('报告签发整批失败时，逐张保留能读取的新旧原图', async () => {
  const { handleOriginalImages } = require('../cloudfunctions/recognizeReportCustom/originalImages');
  const event = { action: 'getOriginals', collection: 'baby_reports_v2', reportId: 'report1', babyUid };
  const report = { babyUid, originalImages: [oldOriginal, missingOriginal, h5Original] };
  const db = { collection: name => name === 'baby_reports_v2'
    ? { doc: () => ({ get: async () => ({ data: [report] }) }) }
    : { where: () => ({ limit: () => ({ get: async () => ({ data: [{}] }) }) }) } };
  const cloud = { async getTempFileURL({ fileList }) {
    if (fileList.length > 1 || fileList[0].fileID === missingOriginal) throw new Error('文件不存在');
    return { fileList: [{ fileID: fileList[0].fileID, status: 0, tempFileURL: 'url:' + fileList[0].fileID }] };
  } };
  assert.deepEqual((await handleOriginalImages({ event, cloud, db, openid: 'openid', env })).urls,
    ['url:' + oldOriginal, 'url:' + h5Original]);
});

test('报告只登记已保存且同宝宝的原图，登记失败时仍递增版本', async () => {
  const { handleOriginalImages } = require('../cloudfunctions/recognizeReportCustom/originalImages');
  const event = { action: 'registerOriginals', collection: 'baby_reports_v2', reportId: 'report1', babyUid,
    fileIDs: [oldOriginal, missingOriginal, h5Original.replace('baby_a', 'baby_b')] };
  const db = { collection: name => name === 'baby_reports_v2'
    ? { doc: () => ({ get: async () => ({ data: [{ babyUid, originalImages: [oldOriginal, h5Original] }] }) }) }
    : { where: () => ({ limit: () => ({ get: async () => ({ data: [{}] }) }) }) } };
  const media = mediaDb();
  assert.deepEqual(await handleOriginalImages({ event, db, mediaDb: media, openid: 'openid', env }), { ok: true });
  assert.deepEqual([...media.records.values()].map(row => [row.bizType, row.legacyFileId]), [['report_original', oldOriginal]]);
  assert.equal(media.revisions.length, 1);
  const unavailable = mediaDb(Object.assign(new Error(), { code: 'DATABASE_COLLECTION_NOT_EXIST' }));
  assert.deepEqual(await handleOriginalImages({ event, db, mediaDb: unavailable, openid: 'openid', env }), { ok: true });
  assert.equal(unavailable.revisions.length, 1);
});

test('切回食谱列表只在云版本变化时刷新缓存和封面，保留加载状态', async t => {
  const previous = { wx: global.wx, Page: global.Page, getApp: global.getApp };
  t.after(() => Object.assign(global, previous));
  const storage = new Map([['cloud_temp_url_cache_v1', { [food]: { url: 'stale' }, [oldOriginal]: { url: 'other' } }]]);
  const row = { _id: 'recipe1', babyUid, name: '食谱', status: 'active', updatedAt: new Date(100), coverImageFileId: food };
  let fullReads = 0;
  let showedLoading = false;
  let page;
  global.getApp = () => ({ globalData: { babyUid, openid: 'openid', cloudEnvId: env } });
  global.Page = config => { page = config; };
  global.wx = {
    getStorageSync: key => storage.get(key), setStorageSync: (key, value) => storage.set(key, value),
    setNavigationBarTitle() {},
    cloud: { database: () => ({ command: { eq: value => value }, collection() {
      const query = {
        where: () => query, orderBy: () => query, field: () => query, skip: () => query,
        limit(size) { query.size = size; return query; },
        async get() {
          if (query.size > 1) fullReads++;
          return { data: [{ ...row }] };
        },
        async count() { return { total: 1 }; }
      };
      return query;
    } }) }
  };
  require('../miniprogram/pkg-records/recipe-management/index');
  page.setData = (data, done) => {
    if (data.loading) showedLoading = true;
    Object.assign(page.data, data);
    if (done) done();
  };
  await page.loadRecipes();
  assert.equal(fullReads, 1);
  showedLoading = false;
  await page.onShow();
  assert.equal(fullReads, 1);
  Object.assign(row, { updatedAt: new Date(200), coverImageFileId: h5Original });
  await page.onShow();
  assert.equal(fullReads, 2);
  assert.equal(page.data.recipes[0].coverImageFileId, h5Original);
  assert.equal(storage.get('recipe_catalog_cache_baby_a')[0].coverImageFileId, h5Original);
  assert.equal(storage.get('cloud_temp_url_cache_v1')[food], undefined);
  assert.equal(storage.get('cloud_temp_url_cache_v1')[oldOriginal].url, 'other');
  assert.equal(showedLoading, false);
});

test('奶粉切回只查系统版本，版本变化才静默替换系统粉图片', async t => {
  const previous = { wx: global.wx, Page: global.Page, getApp: global.getApp };
  t.after(() => Object.assign(global, previous));
  const oldImage = prefix + 'powder_catalog_images/powder_10.jpg';
  const nextImage = prefix + 'powder_catalog_images/powder_20.jpg';
  let media = { version: 'v1', image: oldImage };
  const storage = new Map();
  const signed = [];
  let catalogReads = 0;
  let showedLoading = false;
  let page;
  global.getApp = () => ({ globalData: { babyUid, openid: 'openid', isInitialized: true, cloudEnvId: env } });
  global.Page = config => { page = config; };
  global.wx = {
    getStorageSync: key => storage.get(key), setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: key => storage.delete(key),
    cloud: {
      database: () => ({ collection(name) {
        const query = { where: () => query, orderBy: () => query, field: () => query, limit: () => query,
          async get() {
            return { data: name === 'system_powder_catalog_meta' ? [{ version: media.version, total: 1 }] : [] };
          },
          async count() { return { total: 0 }; }
        };
        return query;
      } }),
      async callFunction({ name }) {
        assert.equal(name, 'getSystemPowderIndex');
        catalogReads++;
        return { result: { ok: true, index: [{ _id: 'powder', powderCode: 'powder', name: '系统奶粉', image: media.image }] } };
      },
      async getTempFileURL({ fileList }) {
        signed.push(...fileList.map(item => item.fileID));
        return { fileList: fileList.map(({ fileID }) => ({ fileID, tempFileURL: 'url:' + fileID })) };
      }
    }
  };
  require('../miniprogram/pkg-milk/powder-management/index');
  page.setData = data => {
    if (data.loading) showedLoading = true;
    Object.assign(page.data, data);
  };
  // 配奶档案已建档，这里只验证目录与图片读取。
  page.ensureBoundNutritionProfile = async () => ({});
  await page.loadPowders();
  assert.equal(catalogReads, 1);
  showedLoading = false;
  await page.onShow();
  assert.equal(catalogReads, 1);
  media = { version: 'v2', image: nextImage };
  await page.onShow();
  assert.equal(catalogReads, 2);
  assert.deepEqual(signed, [oldImage, nextImage]);
  assert.equal(page.data.powders.find(item => item.powderCode === 'powder').imageUrl, 'url:' + nextImage);
  assert.equal(storage.get('cloud_temp_url_cache_v1')[oldImage], undefined);
  assert.equal(showedLoading, false);
});

test('食物缩略图、模型和搜索展示接受带宝宝作用域的云文件 ID', t => {
  const previousWx = global.wx;
  t.after(() => { global.wx = previousWx; });
  global.wx = { cloud: { database: () => ({ collection: () => ({}) }) } };
  const { getFoodIllustration, isRemoteImage } = require('../miniprogram/utils/foodIllustrations');
  const { displayItem } = require('../miniprogram/utils/searchPresentation');
  const foodModel = require('../miniprogram/models/food');
  const item = { type: 'food', name: '食物', image: food, images: [food, oldOriginal] };
  assert.equal(getFoodIllustration(item).source, food);
  assert.equal(isRemoteImage(food), true);
  assert.deepEqual(foodModel._normalizeFoodImages(item), [food, oldOriginal]);
  assert.equal(displayItem(item).thumbnailUrl, food);
});

test('手工食物保存后的登记校验持久化记录与宝宝范围', async () => {
  const { createConfirmationHandler } = require('../cloudfunctions/confirmNutritionRecognition');
  const foreign = food.replace('baby_a', 'baby_b');
  const notSaved = food.replace('f'.repeat(32), 'e'.repeat(32));
  const db = { collection: name => name === 'food_catalog'
    ? { doc: () => ({ get: async () => ({ data: [{ babyUid, images: [food, foreign] }] }) }) }
    : { where: () => ({ limit: () => ({ get: async () => ({ data: [{}] }) }) }) } };
  const media = mediaDb();
  const handler = createConfirmationHandler({ db, context: { OPENID: 'openid' }, env, mediaDb: media });
  assert.deepEqual(await handler({ action: 'syncFoodMedia', babyUid, foodId: 'food1',
    fileIDs: [foreign, notSaved, food] }), { ok: true });
  assert.deepEqual([...media.records.values()].map(row => [row.bizType, row.legacyFileId]), [['food_private', food]]);
  assert.equal(media.revisions.length, 1);
  assert.equal((await handler({ action: 'syncFoodMedia', babyUid: 'baby_b', foodId: 'food1',
    fileIDs: [foreign] })).code, 'FORBIDDEN');
});

test('头像云函数先完成原字段保存，再容错登记并递增媒体版本', async t => {
  const Module = require('node:module');
  const originalLoad = Module._load;
  t.after(() => { Module._load = originalLoad; });
  const media = mediaDb(Object.assign(new Error(), { code: 'DATABASE_COLLECTION_NOT_EXIST' }));
  const { collection } = media;
  const avatarFileId = prefix + 'baby_avatars/baby_a_1000.jpg';
  const avatarUrl = 'https://cdn.example/avatar.jpg';
  const profile = { _id: 'info1', babyUid, name: '宝宝' };
  media.collection = name => {
    if (name === 'media_assets') return collection(name);
    if (name === 'baby_creators') return { where: () => ({ limit: () => ({ get: async () => ({ data: [{}] }) }) }) };
    return {
      where: filter => ({
        limit: () => ({ get: async () => ({ data: [profile] }) }),
        update: update => {
          assert.equal(profile.avatarFileId, avatarFileId);
          return collection(name).where(filter).update(update);
        }
      }),
      doc: () => ({ async update({ data }) { Object.assign(profile, data); } })
    };
  };
  Module._load = function (request, ...args) {
    if (request === 'wx-server-sdk') {
      return { init() {}, database: () => media, getWXContext: () => ({ OPENID: 'openid', ENV: env }) };
    }
    return originalLoad.call(this, request, ...args);
  };
  const avatar = require('../cloudfunctions/updateBabyAvatar');
  assert.deepEqual(await avatar.main({ babyUid, avatarFileId, avatarUrl }), { ok: true });
  assert.equal(profile.avatarUrl, avatarUrl);
  assert.equal(profile.name, '宝宝');
  assert.equal(media.revisions.length, 1);
});
