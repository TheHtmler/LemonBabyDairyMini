'use strict';
const { fail } = require('./lib/search');
const crypto = require('crypto');
function hash(value) { return crypto.createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex'); }
async function getDocument(db, collection, id) {
  try { const r = await db.collection(collection).doc(id).get(); return Array.isArray(r.data) ? r.data[0] || null : r.data || null; }
  catch (e) { if (/DOCUMENT_NOT_FOUND|DOCUMENT_NOT_EXIST/.test(String(e.code)) || /document.*not.*exist|document.*not.*found/i.test(e.message || '')) return null; throw e; }
}
async function transaction(db, action) { return db.runTransaction(action); }
async function assertSearchAccess(db, openid, babyUid) {
  if (!openid || typeof babyUid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(babyUid)) fail('FORBIDDEN', '请先选择有权限访问的宝宝');
  const result = await db.collection('baby_owners').where({ _id: babyUid, openid }).limit(1).get();
  if (!result.data?.length) fail('FORBIDDEN', '仅宝宝档案创建者可以访问');
  return { openid, babyUid, role: 'creator' };
}
function visibleFood(doc, babyUid) { return doc.sourceType === 'system' || doc.ownerType === 'system' || doc.isSystem === true || doc.babyUid === babyUid; }
function active(doc) { return !!doc && (!doc.status || doc.status === 'active') && !doc.deletedAt; }
module.exports = { hash, getDocument, transaction, assertSearchAccess, visibleFood, active };
