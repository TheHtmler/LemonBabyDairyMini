'use strict';
const crypto = require('crypto');
const { cloudStorageKey, registerMediaAssetBestEffort, bumpBabyMediaRevisionBestEffort } = require('./lib/mediaSync');
const COLLECTIONS = ['baby_reports_v2', 'baby_reports'];
const MAX_PHOTOS = 6;

function fail(code, message) { throw Object.assign(new Error(message), { code }); }

async function assertBabyAccess(db, openid, babyUid) {
  if (!openid || !/^[A-Za-z0-9_-]{1,128}$/.test(babyUid || '')) fail('FORBIDDEN', '请先登录并选择宝宝');
  for (const name of ['baby_creators', 'baby_participants']) {
    const result = await db.collection(name).where({ _openid: openid, babyUid }).limit(1).get();
    if (result.data?.length) return;
  }
  fail('FORBIDDEN', '无权访问该宝宝的原报告');
}

function validOriginal(fileID, babyUid, env) {
  const key = cloudStorageKey(fileID, env);
  const [directory, ownerBabyUid, actorOrType, filename, ...nested] = key.split('/');
  if (ownerBabyUid !== babyUid || nested.length || !/^[a-f0-9]{32}\.(?:jpe?g|png|webp|gif|bmp|heic|heif)$/i.test(filename || '')) return false;
  return directory === 'report_originals' && /^[A-Za-z0-9_-]{1,128}$/.test(actorOrType) ||
    directory === 'creator-media' && actorOrType === 'report-original';
}

async function storedReport(db, event) {
  if (!COLLECTIONS.includes(event.collection) || !/^[A-Za-z0-9_-]{1,128}$/.test(event.reportId || '')) {
    fail('INVALID_INPUT', '报告标识无效');
  }
  const result = await db.collection(event.collection).doc(event.reportId).get();
  const report = Array.isArray(result.data) ? result.data[0] : result.data;
  if (!report || report.babyUid !== event.babyUid) fail('FORBIDDEN', '无法访问这份报告');
  return report;
}

// 原图操作只校验资料权限，不消耗识别次数，也不依赖 OCR 模型状态。
async function handleOriginalImages({ event, cloud, db, openid, env, mediaDb = db }) {
  await assertBabyAccess(db, openid, event.babyUid);
  const enabled = process.env.REPORT_ORIGINALS_ENABLED === 'true';
  if (event.action === 'originalsCapabilities') return { ok: true, enabled };
  if (event.action === 'prepareOriginals') {
    if (!enabled) fail('SERVICE_UNAVAILABLE', '原报告保存暂未开放');
    if (!Number.isInteger(event.count) || event.count < 1 || event.count > MAX_PHOTOS) fail('INVALID_INPUT', '原报告最多保存6张');
    return { ok: true, paths: Array.from({ length: event.count }, () =>
      `report_originals/${event.babyUid}/${openid}/${crypto.randomBytes(16).toString('hex')}.jpg`) };
  }
  const report = await storedReport(db, event);
  const files = Array.isArray(report.originalImages) ? report.originalImages : [];
  const validFiles = files.filter(id => validOriginal(id, event.babyUid, env));
  if (validFiles.length !== files.length || (!Array.isArray(report.originalImages) && report.originalImages)) {
    console.warn('[report-originals] 跳过无效附件');
  }
  const fileList = [...new Set(validFiles)];
  if (event.action === 'registerOriginals') {
    // 只登记已经上传且写入本宝宝报告的引用，准备路径时文件尚不存在。
    const supplied = Array.isArray(event.fileIDs) ? event.fileIDs.slice(0, MAX_PHOTOS) : [];
    const saved = fileList.filter(fileID => supplied.includes(fileID));
    if (saved.length) await Promise.all([
      bumpBabyMediaRevisionBestEffort(mediaDb, event.babyUid),
      ...saved.map(fileID => registerMediaAssetBestEffort(mediaDb, {
        cloud, fileID, env, bizType: 'report_original', babyUid: event.babyUid, ownerAccountId: openid
      }))
    ]);
    return { ok: true };
  }
  if (event.action === 'getOriginals') {
    const urls = [];
    // 历史数据可能超出原图上限，按批签发，按原始顺序保留成功条目。
    for (let offset = 0; offset < fileList.length; offset += MAX_PHOTOS) {
      const batch = fileList.slice(offset, offset + MAX_PHOTOS);
      const request = fileIDs => cloud.getTempFileURL({ fileList: fileIDs.map(fileID => ({ fileID, maxAge: 600 })) });
      let signedFiles;
      try {
        signedFiles = (await request(batch)).fileList || [];
      } catch (_) {
        // 云存储也可能拒绝整批，逐项重试才能保留其余可用原图。
        const retried = await Promise.allSettled(batch.map(fileID => request([fileID])));
        signedFiles = retried.flatMap(result => result.status === 'fulfilled' ? (result.value.fileList || []) : []);
      }
      const signed = new Map(signedFiles.filter(file => file.status === 0 && file.tempFileURL)
        .map(file => [file.fileID, file.tempFileURL]));
      if (signed.size < batch.length) console.warn('[report-originals] 跳过无法签发的附件');
      for (const fileID of batch) if (signed.has(fileID)) urls.push(signed.get(fileID));
    }
    return { ok: true, urls };
  }
  if (event.action === 'deleteReportWithOriginals') {
    if ((report.originalImages && !Array.isArray(report.originalImages)) ||
        files.length > MAX_PHOTOS || validFiles.length !== files.length) {
      fail('INVALID_INPUT', '原报告附件信息异常，请联系管理员');
    }
    // 先检查全部删除结果，再移除记录；失败仍有报告引用可再次重试，避免留下无人管理的原图。
    if (fileList.length) {
      const result = await cloud.deleteFile({ fileList });
      if (result.fileList?.length !== fileList.length || result.fileList.some(file => file.status !== 0)) {
        fail('DELETE_FAILED', '部分原报告尚未删除，请重试');
      }
    }
    await db.collection(event.collection).doc(event.reportId).remove();
    return { ok: true };
  }
  fail('INVALID_INPUT', '不支持的原报告操作');
}

module.exports = { handleOriginalImages };
