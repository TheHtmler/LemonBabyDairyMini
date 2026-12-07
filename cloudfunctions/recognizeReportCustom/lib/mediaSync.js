'use strict';

const { createHash } = require('crypto');
const SYNC_TIMEOUT_MS = 1200;

async function runMediaSyncBestEffort(task, label, fields = {}) {
  let timer;
  try {
    await Promise.race([
      task(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject({ code: 'SYNC_TIMEOUT' }), SYNC_TIMEOUT_MS);
      })
    ]);
  } catch (error) {
    console.warn('[media-assets] ' + label, { ...fields, code: error?.code || error?.errCode || 'WRITE_FAILED' });
  } finally { clearTimeout(timer); }
}

function cloudStorageKey(fileID, env) {
  if (typeof fileID !== 'string' || fileID.length > 1024 || !env || /[\u0000-\u001f\u007f]/.test(fileID)) return '';
  const match = /^cloud:\/\/([a-z0-9-]+)(?:\.[a-z0-9-]+)?\/([^?#%\\\s]+)$/.exec(fileID);
  if (!match || match[1] !== env || match[2].split('/').some(part => !part || part === '.' || part === '..')) return '';
  return match[2];
}

async function registerMediaAssetBestEffort(db, { fileID, env, bizType, scope, babyUid = '' }) {
  const storageKey = cloudStorageKey(fileID, env);
  if (!storageKey) return;
  const id = createHash('sha256').update(fileID).digest('hex');
  await runMediaSyncBestEffort(async () => {
    const collection = db.collection('media_assets');
    const now = db.serverDate();
    const identity = { _id: id, legacyFileId: fileID, bizType, scope, babyUid };
    const data = { provider: 'cloudbase', legacyFileIdHash: id, storageKey, status: 'active', updatedAt: now };
    // 相同文件重复登记保留创建时间，跨宝宝或跨业务引用不能改写原归属。
    const existing = await collection.where(identity).update({ data });
    if (!existing.stats?.updated) await collection.add({ data: { ...identity, ...data, createdAt: now } });
  }, '登记未完成', { bizType });
}

async function bumpBabyMediaRevisionBestEffort(db, babyUid) {
  if (!babyUid) return;
  await runMediaSyncBestEffort(() => db.collection('baby_info').where({ babyUid })
    .update({ data: { mediaRevision: db.command.inc(1) } }), '宝宝版本更新未完成');
}

module.exports = { cloudStorageKey, registerMediaAssetBestEffort, bumpBabyMediaRevisionBestEffort };
