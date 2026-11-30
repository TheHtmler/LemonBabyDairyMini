// 多宝宝账号工具：列举当前账号可访问的宝宝、切换当前宝宝、校验写入权限。
// 数据隔离原则：每个宝宝的食物/食谱/奶粉等数据完全独立，
// 跨宝宝迁移数据请使用 utils/babyDataImport.js 的一次性导入。
const { conditionLabel } = require('./babyBindings');
const { formatBabyAgeText } = require('./babyAgeDisplay');
const { readAllQuery } = require('./readAllQuery');

const verifiedOwners = new Map();

function clearOwnerVerifications() {
  verifiedOwners.clear();
}

function getAppSafe() {
  return typeof getApp === 'function' ? getApp() : null;
}

function getDb() {
  const app = getAppSafe();
  if (app?.globalData?.cloudEnvId && wx.cloud?.database) {
    return wx.cloud.database({ env: app.globalData.cloudEnvId });
  }
  return wx.cloud.database();
}

function getOpenid() {
  const app = getAppSafe();
  return app?.globalData?.openid || '';
}

function getCurrentBabyUid() {
  const app = getAppSafe();
  const babyUid = app?.globalData?.babyUid;
  return babyUid && app.verifiedBabyUid === babyUid ? babyUid : '';
}

async function findBabyInfo(db, babyUid) {
  if (!babyUid) return null;
  const res = await db.collection('baby_info').where({ babyUid }).limit(1).get();
  return (res.data && res.data[0]) || null;
}

// 云端核对微信身份及原始创建关系，并为旧档案补齐按宝宝查询的所有权标记。
async function ensureBabyOwner(babyUid) {
  const openid = getOpenid();
  if (!openid || !babyUid) return false;
  const key = JSON.stringify([openid, babyUid]);
  if (verifiedOwners.has(key)) return verifiedOwners.get(key);
  const verification = wx.cloud.callFunction({
    name: 'ensureBabyOwner',
    data: { babyUid }
  }).then(({ result }) => result?.ok === true);
  verifiedOwners.set(key, verification);
  try {
    const allowed = await verification;
    if (!allowed) verifiedOwners.delete(key);
    return allowed;
  } catch (error) {
    verifiedOwners.delete(key);
    throw error;
  }
}

async function canWriteBaby(babyUid) {
  try {
    return await ensureBabyOwner(babyUid);
  } catch (error) {
    console.warn('检查宝宝归属失败:', error);
    return false;
  }
}

// 少量早期档案只有 baby_info 的原始创建人，由云端排除冲突后补入候选。
async function listCreatorBindings() {
  const openid = getOpenid();
  if (!openid) return [];
  const db = getDb();
  const [creatorRows, legacy] = await Promise.all([
    readAllQuery(db.collection('baby_creators').where({ _openid: openid })),
    wx.cloud.callFunction({ name: 'ensureBabyOwner', data: { action: 'listLegacy' } })
  ]);
  if (!legacy.result?.ok || !Array.isArray(legacy.result.babyUids)) {
    throw new Error('读取宝宝档案失败，请重试');
  }
  const bindings = new Map();
  for (const row of creatorRows.data) {
    if (row.babyUid) bindings.set(row.babyUid, row);
  }
  for (const babyUid of legacy.result.babyUids) {
    if (babyUid && !bindings.has(babyUid)) bindings.set(babyUid, { babyUid });
  }
  return Array.from(bindings.values());
}

async function listAccessibleBabies() {
  const db = getDb();
  const bindings = await listCreatorBindings();
  const babies = [];
  for (const { babyUid } of bindings) {
    if (!await ensureBabyOwner(babyUid)) continue;
    const info = await findBabyInfo(db, babyUid);
    if (!info) continue;
    const ageText = info.birthday ? formatBabyAgeText(info.birthday) : '';
    babies.push({
      babyUid: info.babyUid,
      name: info.name || '宝宝',
      condition: info.condition || 'MMA',
      conditionText: conditionLabel(info.condition || 'MMA'),
      birthday: info.birthday || '',
      ageText,
      gender: info.gender || '',
      avatarUrl: info.avatarUrl || '',
      avatarFileId: info.avatarFileId || '',
      role: 'creator'
    });
  }
  return babies;
}

async function switchToBaby(baby = {}) {
  const app = getAppSafe();
  const babyUid = baby.babyUid;
  if (!app || !babyUid || baby.role === 'participant' || !await canWriteBaby(babyUid)) return false;
  app.activateCreatorBaby(babyUid);
  return true;
}

module.exports = {
  clearOwnerVerifications,
  getCurrentBabyUid,
  canWriteBaby,
  ensureBabyOwner,
  listCreatorBindings,
  listAccessibleBabies,
  switchToBaby
};
