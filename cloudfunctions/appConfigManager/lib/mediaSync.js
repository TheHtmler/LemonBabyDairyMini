'use strict';

const { createHash } = require('crypto');
const SYNC_TIMEOUT_MS = 1200;
const MIB = 1024 ** 2;
const MEDIA_RULES = {
  baby_avatar: { scope: 'family', limit: 64 * 1024 },
  food_private: { scope: 'family', limit: 8 * MIB },
  food_system: { scope: 'public', limit: 8 * MIB },
  powder_system: { scope: 'public', limit: 8 * MIB },
  report_original: { scope: 'family', limit: 4 * MIB },
  group_qrcode: { scope: 'family', limit: 64 * 1024 }
};
const JPEG = Buffer.from([255, 216, 255]);
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function mediaHash(value) {
  return createHash('sha256').update(value).digest('hex');
}

async function runMediaSyncBestEffort(task, label, fields = {}) {
  let timer;
  try {
    const deadline = Date.now() + SYNC_TIMEOUT_MS;
    await Promise.race([
      task(deadline),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject({ code: 'SYNC_TIMEOUT' }), SYNC_TIMEOUT_MS);
      })
    ]);
  } catch (error) {
    console.warn('[media-assets] ' + label, { ...fields, code: error?.code || error?.errCode || 'WRITE_FAILED' });
  } finally { clearTimeout(timer); }
}

function cloudStorageKey(fileID, env) {
  if (typeof fileID !== 'string' || !env) return '';
  const match = /^cloud:\/\/([a-z0-9-]+)(?:\.([a-z0-9-]+))?\/([A-Za-z0-9_./-]{1,900})$/.exec(fileID);
  if (!match || match[1] !== env) return '';
  const [, , bucket, key] = match;
  const expectedBucket = process.env.OWNER_MEDIA_BUCKET;
  if (bucket && (expectedBucket ? bucket !== expectedBucket : !new RegExp(`^[0-9]+-${env}-[0-9]+$`).test(bucket))) return '';
  return key.split('/').some(part => !part || part === '.' || part === '..') ? '' : key;
}

// 与 H5 media-format.ts 的图片魔数及 HEIC/HEIF 品牌判定保持一致。
function detectImageMime(bytes) {
  const ascii = (start, end) => bytes.toString('latin1', start, end);
  if (bytes.subarray(0, 3).equals(JPEG)) return 'image/jpeg';
  if (bytes.subarray(0, 8).equals(PNG)) return 'image/png';
  if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a') return 'image/gif';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (ascii(0, 2) === 'BM') return 'image/bmp';
  if (bytes.length < 16 || ascii(4, 8) !== 'ftyp') return '';
  const size = bytes.readUInt32BE(0);
  const major = size === 1 ? 16 : 8;
  if (bytes.length < major + 8) return '';
  const end = size === 1 ? bytes.readBigUInt64BE(8) : BigInt(size);
  if (end < BigInt(major + 8)) return '';
  const brands = [ascii(major, major + 4)];
  for (let i = major + 8; i + 4 <= bytes.length && BigInt(i + 4) <= end; i += 4) brands.push(ascii(i, i + 4));
  if (brands.some(brand => /^(heic|heix|hevc|hevx)$/.test(brand))) return 'image/heic';
  return brands.includes('mif1') || brands.includes('msf1') ? 'image/heif' : '';
}

async function registerMediaAssetBestEffort(db, { cloud, fileID, env, bizType, babyUid = '', ownerAccountId = '', binding }) {
  const storageKey = cloudStorageKey(fileID, env);
  const isGroup = bizType === 'group_qrcode';
  if (!storageKey || !Object.prototype.hasOwnProperty.call(MEDIA_RULES, bizType) ||
      (isGroup && !/^group:[\w-]{1,128}$/.test(binding || ''))) return;
  const id = mediaHash(fileID);
  const { scope, limit } = MEDIA_RULES[bizType];
  await runMediaSyncBestEffort(async deadline => {
    const collection = db.collection('media_assets');
    const { data: existing = [] } = await collection.where({ legacyFileIdHash: id }).limit(2).get();
    // H5 上传的资产可能使用独立主键，避免重复建档或改写其他宝宝的归属。
    if (existing.some(row => row.legacyFileId !== fileID || row.bizType !== bizType || row.babyUid !== babyUid ||
        (row.scope !== scope && !(isGroup && row.scope === 'public')))) return;
    const active = existing.filter(row => row.status === 'active' || (isGroup && row.status === 'deleted'));
    if (existing.length && !active.length) return;
    const { fileContent: bytes } = await cloud.downloadFile({ fileID });
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > limit) throw { code: 'INVALID_MEDIA_SIZE' };
    const mime = detectImageMime(bytes.subarray(0, 64));
    if (!mime) throw { code: 'INVALID_MEDIA_FORMAT' };
    if (Date.now() >= deadline) return;

    const now = db.serverDate();
    const identity = { legacyFileId: fileID, legacyFileIdHash: id, bizType, babyUid };
    const data = { provider: 'cloudbase', storageKey, sha256: mediaHash(bytes), mime, size: bytes.length,
      scope, status: 'active', updatedAt: now, deletedAt: null };
    if (!existing.length) {
      await collection.add({ data: { _id: id, ...identity, ...data, ownerAccountId, createdAt: now,
        ...(binding ? { bindings: [binding] } : {}) } });
      return;
    }
    await Promise.all(active.map(row => collection.where({ ...identity, _id: row._id, scope: row.scope, status: row.status })
      .update({ data: { ...data, ownerAccountId: row.ownerAccountId ?? ownerAccountId,
        ...(binding ? { bindings: [...new Set([...(row.bindings || []), binding])] } : {}) } })));
  }, '登记未完成', { bizType });
}

async function bumpBabyMediaRevisionBestEffort(db, babyUid) {
  if (!babyUid) return;
  await runMediaSyncBestEffort(() => db.collection('baby_info').where({ babyUid })
    .update({ data: { mediaRevision: db.command.inc(1) } }), '宝宝版本更新未完成');
}

module.exports = { cloudStorageKey, registerMediaAssetBestEffort, bumpBabyMediaRevisionBestEffort, runMediaSyncBestEffort };
