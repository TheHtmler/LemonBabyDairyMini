const cloud = require('wx-server-sdk');
const {
  ADMIN_COLLECTION,
  ADMIN_PERMISSIONS,
  isSuperAdmin,
  isAdminOpenid,
  normalizePermissions,
  isMissingAdminCollection,
  readAdminRecord,
  getAdminAccess
} = require('./lib/adminAccess');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database({ throwOnNotFound: false });
const PAGE_SIZE = 100;

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

function getTargetOpenid(event) {
  const openid = typeof event.openid === 'string' ? event.openid.trim() : '';
  if (!isAdminOpenid(openid)) fail('INVALID_INPUT', '请输入有效的 OpenID');
  if (isSuperAdmin(openid)) fail('NO_PERMISSION', '系统超级管理员的配置不可修改');
  return openid;
}

function readAdminRemark(record) {
  return typeof record?.remark === 'string' ? record.remark : '';
}

async function listAdmins() {
  const admins = [];
  const collection = db.collection(ADMIN_COLLECTION);
  let cursor = '';
  while (true) {
    const query = cursor ? collection.where({ _id: db.command.gt(cursor) }) : collection;
    const { data } = await query.orderBy('_id', 'asc').limit(PAGE_SIZE).get();
    for (const record of data) {
      if (isAdminOpenid(record._id) && !isSuperAdmin(record._id)) {
        admins.push({
          openid: record._id,
          permissions: normalizePermissions(record.permissions),
          remark: readAdminRemark(record)
        });
      }
    }
    if (data.length < PAGE_SIZE) return { admins };
    cursor = data[data.length - 1]._id;
  }
}

async function saveAdmin(event, operator) {
  const openid = getTargetOpenid(event);
  const { permissions, createOnly, remark } = event;
  if (!Array.isArray(permissions) || permissions.some(permission => !ADMIN_PERMISSIONS.includes(permission))) {
    fail('INVALID_INPUT', '菜单权限无效');
  }
  if (createOnly !== undefined && typeof createOnly !== 'boolean') {
    fail('INVALID_INPUT', '管理员保存方式无效');
  }
  if (remark !== undefined && typeof remark !== 'string') fail('INVALID_INPUT', '管理员备注须为文本');
  const nextRemark = remark?.trim();
  if (nextRemark?.length > 50) fail('INVALID_INPUT', '管理员备注最多 50 个字符');

  const normalized = normalizePermissions(permissions);
  return db.runTransaction(async transaction => {
    const existing = await readAdminRecord(transaction, openid);
    if (createOnly === true && existing) fail('ALREADY_EXISTS', '这个 OpenID 已配置为管理员');
    if (createOnly === false && !existing) fail('NOT_FOUND', '该管理员已被移除，请刷新列表');
    const savedRemark = nextRemark ?? readAdminRemark(existing);
    await transaction.collection(ADMIN_COLLECTION).doc(openid).set({
      data: { permissions: normalized, remark: savedRemark, updatedAt: db.serverDate(), updatedBy: operator }
    });
    return { admin: { openid, permissions: normalized, remark: savedRemark } };
  });
}

async function removeAdmin(event) {
  const openid = getTargetOpenid(event);
  await db.runTransaction(async transaction => {
    const existing = await readAdminRecord(transaction, openid);
    if (existing) await transaction.collection(ADMIN_COLLECTION).doc(openid).remove();
  });
  return { openid };
}

exports.main = async (event = {}) => {
  const { OPENID } = cloud.getWXContext();
  if (!OPENID) return { ok: false, code: 'MISSING_OPENID', message: '缺少用户身份' };

  try {
    const action = event?.action || 'getMyAccess';
    if (action === 'getMyAccess') return { ok: true, data: await getAdminAccess(db, OPENID) };
    if (!isSuperAdmin(OPENID)) fail('NO_PERMISSION', '只有系统超级管理员可以管理授权');

    switch (action) {
      case 'listAdmins': return { ok: true, data: await listAdmins() };
      case 'saveAdmin': return { ok: true, data: await saveAdmin(event, OPENID) };
      case 'removeAdmin': return { ok: true, data: await removeAdmin(event) };
      default: return { ok: false, code: 'UNKNOWN_ACTION', message: '不支持的管理员操作' };
    }
  } catch (error) {
    if (['INVALID_INPUT', 'NO_PERMISSION', 'ALREADY_EXISTS', 'NOT_FOUND'].includes(error.code)) {
      return { ok: false, code: error.code, message: error.message };
    }
    if (isMissingAdminCollection(error)) {
      return { ok: false, code: 'ADMIN_COLLECTION_MISSING', message: '云环境尚未配置管理员集合' };
    }
    console.error('[adminManager] 管理员操作失败', error);
    return { ok: false, code: 'ADMIN_MANAGER_FAILED', message: '管理员操作失败，请稍后重试' };
  }
};
