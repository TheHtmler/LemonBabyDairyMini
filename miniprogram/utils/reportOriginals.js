const { REPORT_MAX_PHOTOS } = require('../constants/reportTypes');
const { currentContext } = require('./searchSession');
const { uploadOwnerMedia } = require('./ownerMedia');

function cloudConfig() {
  const env = getApp()?.globalData?.cloudEnvId || '';
  return env ? { config: { env } } : {};
}

async function callOriginals(data) {
  const response = await wx.cloud.callFunction({ name: 'recognizeReportCustom', data, ...cloudConfig() });
  if (!response.result?.ok) throw new Error(response.result?.message || '原报告服务暂不可用，请稍后重试');
  return response.result;
}

function sameContext(context) {
  const current = currentContext();
  return !!context?.accountKey && !!context.babyUid && current.accountKey === context.accountKey && current.babyUid === context.babyUid
    && getApp().globalData.babyInfo?.babyUid === context.babyUid;
}

async function uploadReportOriginals(photos, context, isCurrent = () => true) {
  if (!photos.length) return [];
  if (photos.length > REPORT_MAX_PHOTOS) throw new Error('原报告最多保存6张');
  const active = () => sameContext(context) && isCurrent();
  if (!active()) throw new Error('宝宝或账号已切换，请重新打开报告');
  const capability = await callOriginals({ action: 'originalsCapabilities', babyUid: context.babyUid });
  if (!capability.enabled) throw new Error('原报告保存暂未开放');
  const uploaded = [];
  try {
    for (const photo of photos) {
      if (!active()) throw new Error('宝宝或账号已切换，请重新打开报告');
      const result = await uploadOwnerMedia(context.babyUid, 'report-original', photo, 'jpg');
      if (!result.fileID) throw new Error('原报告上传失败，请重试');
      uploaded.push(result.fileID);
    }
    if (!active()) throw new Error('宝宝或账号已切换，请重新打开报告');
    return uploaded;
  } catch (error) {
    // 仅回收本次尚未写入报告的新附件；上传途中退出仍需发布后的孤立文件巡检处理。
    if (uploaded.length) {
      try {
        await callOriginals({ action: 'discardOriginalUploads', babyUid: context.babyUid, fileIDs: uploaded });
      } catch (_) { console.warn('[report-original-upload-cleanup]', { code: 'DELETE_FAILED' }); }
    }
    throw error;
  }
}

module.exports = { callOriginals, sameContext, uploadReportOriginals };
