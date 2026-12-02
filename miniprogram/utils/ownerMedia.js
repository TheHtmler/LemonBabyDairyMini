const { getCurrentBabyUid } = require('./babyAccount');

const privatePath = /^cloud:\/\/[^/]+\/(creator-media|baby_avatars|growth-diary|recipe_covers|food_images)\//;
const legacyFoodPath = /^cloud:\/\/([^.\/]+)\.[^/]+\/food_images\/[\w-]+(?:\.[\w-]+)*$/;
const urlCache = new Map();
const CACHE_TTL_MS = 9 * 60 * 1000;

function isOwnerMedia(fileID, options) {
  if (typeof fileID !== 'string' || !privatePath.test(fileID)) return false;
  if (!options?.readLegacyFoodFromStorage) return true;
  const legacyFood = fileID.match(legacyFoodPath);
  return !legacyFood || legacyFood[1] !== getApp()?.globalData?.cloudEnvId;
}

function getOwnerMediaScope() {
  const app = getApp();
  const babyUid = getCurrentBabyUid();
  return babyUid && app.globalData.openid ? app.globalData.openid + ':' + babyUid : '';
}

function cachedOwnerUrl(fileID) {
  const current = getOwnerMediaScope();
  const item = urlCache.get(fileID);
  return current && item?.scope === current && item.expiresAt > Date.now() ? item.url : '';
}

async function callOwnerMedia(data) {
  const response = await wx.cloud.callFunction({ name: 'ownerMedia', data });
  if (!response.result?.ok) throw new Error(response.result?.message || '无法访问宝宝附件');
  return response.result;
}

async function resolveOwnerUrls(fileIDs, forceRefresh = false) {
  const current = getOwnerMediaScope();
  const urls = new Map();
  if (!current) return urls;
  const missing = [];
  for (const fileID of fileIDs) {
    const cached = !forceRefresh && cachedOwnerUrl(fileID);
    if (cached) urls.set(fileID, cached);
    else missing.push(fileID);
  }
  for (let i = 0; i < missing.length; i += 50) {
    const response = await callOwnerMedia({ action: 'resolve', fileIDs: missing.slice(i, i + 50) });
    if (getOwnerMediaScope() !== current) return new Map();
    for (const { fileID, url } of response.files) {
      urls.set(fileID, url);
      if (urlCache.size >= 500) urlCache.delete(urlCache.keys().next().value);
      urlCache.set(fileID, { scope: current, url, expiresAt: Date.now() + CACHE_TTL_MS });
    }
  }
  return urls;
}

async function uploadOwnerMedia(babyUid, kind, filePath, extension) {
  const upload = await callOwnerMedia({ action: 'prepareUpload', babyUid, kind, extension: extension.toLowerCase() });
  // 当前 CloudBase SDK 签发单对象 PUT。直接传 ArrayBuffer，避免视频转成 Base64 再复制。
  const { data } = await new Promise((resolve, reject) => wx.getFileSystemManager().readFile({
    filePath, success: resolve, fail: reject
  }));
  await new Promise((resolve, reject) => wx.request({
    method: 'PUT', url: upload.url, data, header: upload.header, timeout: 120000,
    success: res => res.statusCode >= 200 && res.statusCode < 300 ? resolve() : reject(new Error('附件上传失败')),
    fail: reject
  }));
  return { fileID: upload.fileID };
}

// 新建档案的头像可能先于活动宝宝切换完成，上传、审核和首次预览均以云端归属为准。
async function uploadCheckedAvatar(babyUid, path, verify) {
  const extension = (path.match(/\.([a-z0-9]+)$/i) || [null, 'jpg'])[1];
  const { fileID } = await uploadOwnerMedia(babyUid, 'avatar', path, extension);
  try {
    await verify(fileID, babyUid);
  } catch (error) {
    await deleteOwnerMedia([fileID]).catch(() => {});
    throw error;
  }
  const result = await callOwnerMedia({ action: 'resolve', fileIDs: [fileID] });
  const avatarUrl = result.files?.find(file => file.fileID === fileID)?.url;
  if (!avatarUrl) throw new Error('头像预览地址获取失败');
  return { avatarFileId: fileID, avatarUrl };
}

async function deleteOwnerMedia(fileIDs) {
  if (!fileIDs.length) return;
  await callOwnerMedia({ action: 'delete', fileIDs });
  fileIDs.forEach(id => urlCache.delete(id));
}

module.exports = {
  isOwnerMedia, getOwnerMediaScope, cachedOwnerUrl, resolveOwnerUrls, uploadOwnerMedia, uploadCheckedAvatar, deleteOwnerMedia,
  invalidateOwnerUrl: id => urlCache.delete(id)
};
