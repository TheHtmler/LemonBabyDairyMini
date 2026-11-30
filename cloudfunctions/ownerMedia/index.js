const crypto = require('crypto');
const cloud = require('wx-server-sdk');
const cloudbase = require('@cloudbase/node-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const TTL_SECONDS = 600;
const UID = /^[A-Za-z0-9_-]{1,128}$/;
const IMAGE = /^(jpg|jpeg|png|gif|webp|bmp|heic|heif)$/;
const VIDEO = /^(mp4|mov|m4v|webm|avi|3gp|mkv)$/;
const PRODUCTION_ENV = 'prod-7g5lap9xcf106dbf';
const PRODUCTION_BUCKET = '7072-prod-7g5lap9xcf106dbf-1354414001';

function filePrefix(env) {
  const bucket = process.env.OWNER_MEDIA_BUCKET || (env === PRODUCTION_ENV ? PRODUCTION_BUCKET : '');
  if (!env || !bucket) throw new Error('请配置本环境的私有附件存储桶');
  return 'cloud://' + env + '.' + bucket + '/';
}

function validExtension(kind, extension) {
  if (kind === 'report-original') return extension === 'jpg';
  return ['avatar', 'food', 'recipe', 'diary'].includes(kind) &&
    (IMAGE.test(extension) || (kind === 'diary' && VIDEO.test(extension)));
}

function parseMediaPath(path) {
  const segments = path.split('/');
  if (!segments.every(segment => /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(segment))) return null;
  const [folder, babyUid, third, fourth] = segments;
  if (folder === 'baby_avatars' && segments.length === 2) {
    const match = /^([A-Za-z0-9_-]{1,128})_[0-9]+\.[A-Za-z0-9]+$/.exec(babyUid);
    return match ? { babyUid: match[1], kind: 'avatar' } : null;
  }
  if (folder === 'food_images' && segments.length === 2) return { legacyFood: true, kind: 'food' };
  if (!UID.test(babyUid) || segments.length !== 4) return null;
  if (folder === 'growth-diary') return { babyUid, kind: 'diary' };
  if (folder === 'recipe_covers') return { babyUid, kind: 'recipe' };
  if (folder !== 'creator-media') return null;
  const match = /^[0-9a-f]{32}\.([a-z0-9]+)$/.exec(fourth);
  return match && validExtension(third, match[1]) ? { babyUid, kind: third } : null;
}

async function ownsBaby(openid, babyUid) {
  if (!UID.test(babyUid)) return false;
  const result = await db.collection('baby_owners').where({ _id: babyUid, openid }).limit(1).get();
  return !!result.data.length;
}

async function legacyFoodOwner(fileID) {
  const key = crypto.createHash('sha256').update(fileID).digest('hex');
  // 该索引只从切换前的快照建立。用户可编辑的资料引用不能证明文件归属。
  const result = await db.collection('baby_legacy_media_owners').where({ _id: key, fileID }).limit(1).get();
  return result.data[0]?.babyUid;
}

async function resolveAuthorizedFiles(openid, prefix, fileIDs, deleting) {
  const checks = new Map();
  const results = await Promise.all(fileIDs.map(async fileID => {
    if (typeof fileID !== 'string' || fileID.length > 1024 || !fileID.startsWith(prefix)) return null;
    const media = parseMediaPath(fileID.slice(prefix.length));
    if (!media || media.kind === 'report-original' || (deleting && !['diary', 'avatar'].includes(media.kind))) return null;
    const uid = media.legacyFood ? await legacyFoodOwner(fileID) : media.babyUid;
    if (!uid) return null;
    if (!checks.has(uid)) checks.set(uid, ownsBaby(openid, uid));
    return await checks.get(uid) ? fileID : null;
  }));
  return results.filter(Boolean);
}

exports.main = async (event = {}) => {
  const context = cloud.getWXContext();
  const openid = context.OPENID;
  const env = context.ENV || process.env.TCB_ENV || process.env.SCF_NAMESPACE;
  if (!openid) return { ok: false, message: '请先登录' };
  const prefix = filePrefix(env);

  if (event.action === 'prepareUpload') {
    const { babyUid, kind, extension } = event;
    if (typeof babyUid !== 'string' || !UID.test(babyUid) ||
        typeof extension !== 'string' || !validExtension(kind, extension) || !await ownsBaby(openid, babyUid)) {
      return { ok: false, message: '无法上传到该宝宝档案' };
    }
    const path = 'creator-media/' + babyUid + '/' + kind + '/' + crypto.randomBytes(16).toString('hex') + '.' + extension;
    const result = await cloudbase.init({ env }).getUploadMetadata({ cloudPath: path });
    const meta = result.data;
    if (meta?.fileId !== prefix + path || !meta.authorization || !meta.token || !meta.cosFileId || !/^https:\/\//.test(meta.url)) {
      throw new Error('附件上传地址配置异常');
    }
    return { ok: true, fileID: meta.fileId, url: meta.url, header: {
      key: encodeURIComponent(path), Signature: meta.authorization, authorization: meta.authorization,
      'x-cos-security-token': meta.token, 'x-cos-meta-fileid': meta.cosFileId
    } };
  }

  if (!['resolve', 'delete'].includes(event.action) || !Array.isArray(event.fileIDs) ||
      !event.fileIDs.length || event.fileIDs.length > 50) return { ok: false, message: '附件参数无效' };
  const requested = [...new Set(event.fileIDs)];
  const deleting = event.action === 'delete';
  const files = await resolveAuthorizedFiles(openid, prefix, requested, deleting);
  if (deleting) {
    if (files.length !== requested.length) return { ok: false, message: '无权删除附件' };
    const result = await cloud.deleteFile({ fileList: files });
    return { ok: result.fileList?.length === files.length && result.fileList.every(item => item.status === 0) };
  }
  if (!files.length) return { ok: true, files: [] };
  const result = await cloud.getTempFileURL({ fileList: files.map(fileID => ({ fileID, maxAge: TTL_SECONDS })) });
  return { ok: true, files: result.fileList.filter(item => item.status === 0 && item.tempFileURL)
    .map(item => ({ fileID: item.fileID, url: item.tempFileURL })) };
};
