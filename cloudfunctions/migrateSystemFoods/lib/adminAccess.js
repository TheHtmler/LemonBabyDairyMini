'use strict';

const ADMIN_COLLECTION = 'system_admins';
const SUPER_ADMIN_OPENID = 'oYCao7fijm22dyl6C-tcYJo_G69A';
const ADMIN_PERMISSIONS = Object.freeze([
  'feedback',
  'ai-model',
  'nutrition-quota',
  'notice',
  'ocr-access',
  'group-qrcode',
  'system-powder',
  'system-food'
]);

function isSuperAdmin(openid) {
  return openid === SUPER_ADMIN_OPENID;
}

function isAdminOpenid(openid) {
  return typeof openid === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(openid);
}

function normalizePermissions(permissions) {
  if (!Array.isArray(permissions)) return [];
  return ADMIN_PERMISSIONS.filter(permission => permissions.includes(permission));
}

function isMissingAdminCollection(error) {
  const codes = [error?.code, error?.errCode];
  const message = error?.message || error?.errMsg || '';
  return codes.some(code => String(code) === '-502005' || /COLLECTION_NOT_EXIST/.test(String(code))) ||
    /collection.*not exist|集合.*(?:不存在|未找到)/i.test(message);
}

function isMissingAdminDocument(error) {
  const codes = [error?.code, error?.errCode];
  const message = error?.message || error?.errMsg || '';
  return codes.some(code => /DOCUMENT_NOT_(FOUND|EXIST)/.test(String(code))) ||
    /\bdocument\b[^:]*\bnot (?:exist|found)/i.test(message);
}

async function readAdminRecord(database, openid) {
  try {
    const { data } = await database.collection(ADMIN_COLLECTION).doc(openid).get();
    const record = Array.isArray(data) ? data[0] : data;
    return record?._id === openid ? record : null;
  } catch (error) {
    if (!isMissingAdminCollection(error) && isMissingAdminDocument(error)) return null;
    throw error;
  }
}

async function getAdminAccess(database, openid) {
  if (isSuperAdmin(openid)) {
    return { isSuperAdmin: true, permissions: [...ADMIN_PERMISSIONS] };
  }

  let permissions = [];
  if (isAdminOpenid(openid)) {
    try {
      const record = await readAdminRecord(database, openid);
      permissions = normalizePermissions(record?.permissions);
    } catch (error) {
      if (!isMissingAdminCollection(error)) throw error;
    }
  }
  return { isSuperAdmin: false, permissions };
}

async function hasAdminPermission(database, openid, permission) {
  const access = await getAdminAccess(database, openid);
  return access.permissions.includes(permission);
}

module.exports = {
  ADMIN_COLLECTION,
  ADMIN_PERMISSIONS,
  isSuperAdmin,
  isAdminOpenid,
  normalizePermissions,
  isMissingAdminCollection,
  readAdminRecord,
  getAdminAccess,
  hasAdminPermission
};
