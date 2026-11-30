'use strict';
const { reportFilePath } = require('./reportFilePath');
const COLLECTIONS = ['baby_reports_v2', 'baby_reports'];
const MAX_PHOTOS = 6;

function fail(code, message) { throw Object.assign(new Error(message), { code }); }

async function assertBabyAccess(db, openid, babyUid) {
  if (!openid || typeof babyUid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(babyUid)) fail('FORBIDDEN', '请先登录并选择宝宝');
  const result = await db.collection('baby_owners').where({ _id: babyUid, openid }).limit(1).get();
  if (!result.data?.length) fail('FORBIDDEN', '仅宝宝档案创建者可以访问检测报告');
}

function validOriginal(fileID, babyUid, env, allowLegacy = true) {
  const path = reportFilePath(fileID, env);
  const current = new RegExp('^creator-media/' + babyUid + '/report-original/[a-f0-9]{32}\\.jpg$');
  const legacy = new RegExp('^report_originals/' + babyUid + '/[A-Za-z0-9_-]{1,128}/[a-f0-9]{32}\\.jpg$');
  return current.test(path) || (allowLegacy && legacy.test(path));
}

async function deleteOriginals(cloud, fileList) {
  if (!fileList.length) return;
  const result = await cloud.deleteFile({ fileList });
  if (result.fileList?.length !== fileList.length || result.fileList.some(file => file.status !== 0)) {
    fail('DELETE_FAILED', '部分原报告尚未删除，请重试');
  }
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
async function handleOriginalImages({ event, cloud, db, openid, env }) {
  await assertBabyAccess(db, openid, event.babyUid);
  const enabled = process.env.REPORT_ORIGINALS_ENABLED === 'true';
  if (event.action === 'originalsCapabilities') return { ok: true, enabled };
  if (event.action === 'discardOriginalUploads') {
    const files = event.fileIDs;
    if (!Array.isArray(files) || !files.length || files.length > MAX_PHOTOS ||
      files.some(id => !validOriginal(id, event.babyUid, env, false))) fail('INVALID_INPUT', '待清理的上传文件无效');
    const fileList = [...new Set(files)];
    for (const name of COLLECTIONS) {
      try {
        const attached = await db.collection(name).where({ babyUid: event.babyUid, originalImages: db.command.in(fileList) }).limit(1).get();
        if (attached.data?.length) fail('INVALID_INPUT', '附件已保存到报告');
      } catch (error) {
        if (!(error.errCode === -502005 || /collection.*(?:not exist|not found)/i.test(error.message))) throw error;
      }
    }
    await deleteOriginals(cloud, fileList);
    return { ok: true };
  }
  const report = await storedReport(db, event);
  const files = report.originalImages || [];
  if (!Array.isArray(files) || files.length > MAX_PHOTOS || files.some(id => !validOriginal(id, event.babyUid, env))) {
    fail('INVALID_INPUT', '原报告附件信息异常，请联系管理员');
  }
  const fileList = [...new Set(files)];
  if (event.action === 'getOriginals') {
    if (!fileList.length) return { ok: true, urls: [] };
    const result = await cloud.getTempFileURL({ fileList: fileList.map(fileID => ({ fileID, maxAge: 600 })) });
    if (result.fileList?.length !== fileList.length || result.fileList.some(file => file.status !== 0 || !file.tempFileURL)) {
      fail('DOWNLOAD_FAILED', '部分原报告暂时无法读取，请稍后重试');
    }
    return { ok: true, urls: result.fileList.map(file => file.tempFileURL) };
  }
  if (event.action === 'deleteReportWithOriginals') {
    // 先检查全部删除结果，再移除记录；失败仍有报告引用可再次重试，避免留下无人管理的原图。
    await deleteOriginals(cloud, fileList);
    await db.collection(event.collection).doc(event.reportId).remove();
    return { ok: true };
  }
  fail('INVALID_INPUT', '不支持的原报告操作');
}

module.exports = { assertBabyAccess, handleOriginalImages };
