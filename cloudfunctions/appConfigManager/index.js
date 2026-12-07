const cloud = require('wx-server-sdk');
const { cloudStorageKey, registerMediaAssetBestEffort, runMediaSyncBestEffort } = require('./lib/mediaSync');
const { hasAdminPermission } = require('./lib/adminAccess');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();
const APP_CONFIG_COLLECTION = 'app_config';
const GROUP_QRCODE_KEY = 'group_qrcode';
function normalizeGroupQrcodeConfig(config = {}) {
  return {
    key: GROUP_QRCODE_KEY,
    fileId: String(config.fileId || '').trim()
  };
}

async function getGroupQrcodeConfig() {
  const res = await db.collection(APP_CONFIG_COLLECTION)
    .where({ key: GROUP_QRCODE_KEY })
    .limit(1)
    .get();
  const doc = res.data && res.data[0];
  return {
    ...normalizeGroupQrcodeConfig(doc || {}),
    _id: doc?._id || '',
    mediaId: doc?.mediaId || '',
    updatedAt: doc?.updatedAt || null,
    updatedBy: doc?.updatedBy || ''
  };
}

async function restrictPreviousPublicGroupAsset(fileId) {
  if (!fileId) return;
  await runMediaSyncBestEffort(() => db.collection('media_assets')
    .where({ legacyFileId: fileId, bizType: 'group_qrcode', babyUid: '', scope: 'public' })
    .update({ data: { scope: 'family', updatedAt: db.serverDate() } }), '旧群二维码范围更新未完成');
}

async function updateGroupQrcodeConfig(event = {}, operatorOpenid = '', env) {
  const nextConfig = normalizeGroupQrcodeConfig({
    fileId: event.fileId
  });
  if (!nextConfig.fileId) {
    throw new Error('缺少群二维码文件');
  }
  const storageKey = cloudStorageKey(nextConfig.fileId, env);
  if (!storageKey.startsWith('app_config_images/') || !/\.(?:jpe?g|png|webp|gif|bmp|heic|heif)$/i.test(storageKey)) {
    throw new Error('群二维码须为当前云环境配置目录内的图片');
  }

  const existing = await getGroupQrcodeConfig();
  const data = {
    ...nextConfig,
    mediaId: existing.fileId === nextConfig.fileId ? existing.mediaId : '',
    updatedAt: db.serverDate(),
    updatedBy: operatorOpenid
  };

  if (existing._id) {
    await db.collection(APP_CONFIG_COLLECTION).doc(existing._id).update({ data });
  } else {
    await db.collection(APP_CONFIG_COLLECTION).add({ data });
  }

  const current = await getGroupQrcodeConfig();
  await Promise.all([
    existing.fileId !== current.fileId && restrictPreviousPublicGroupAsset(existing.fileId),
    current.fileId === nextConfig.fileId && registerMediaAssetBestEffort(db, {
      cloud, fileID: current.fileId, env, bizType: 'group_qrcode', ownerAccountId: operatorOpenid,
      binding: 'group:' + current._id
    })
  ]);
  return current;
}

async function clearGroupQrcodeConfig(operatorOpenid = '') {
  const existing = await getGroupQrcodeConfig();
  if (!existing._id) {
    return await getGroupQrcodeConfig();
  }

  await db.collection(APP_CONFIG_COLLECTION).doc(existing._id).update({
    data: {
      key: GROUP_QRCODE_KEY,
      fileId: '',
      mediaId: '',
      updatedAt: db.serverDate(),
      updatedBy: operatorOpenid
    }
  });

  await restrictPreviousPublicGroupAsset(existing.fileId);
  return await getGroupQrcodeConfig();
}

exports.main = async (event = {}) => {
  const { OPENID, ENV } = cloud.getWXContext();
  const action = event.action || 'getGroupQrcode';

  if (!OPENID) {
    return { ok: false, code: 'MISSING_OPENID', message: '缺少用户身份' };
  }

  try {
    if (action === 'getGroupQrcode') {
      const config = await getGroupQrcodeConfig();
      return {
        ok: true,
        config: {
          fileId: config.fileId
        }
      };
    }

    if (!await hasAdminPermission(db, OPENID, 'group-qrcode')) {
      return { ok: false, code: 'NO_PERMISSION', message: '无权限配置公共参数' };
    }

    if (action === 'getGroupQrcodeConfig') {
      return {
        ok: true,
        config: await getGroupQrcodeConfig()
      };
    }
    if (action === 'updateGroupQrcode') {
      return {
        ok: true,
        config: await updateGroupQrcodeConfig(event, OPENID, ENV || process.env.TCB_ENV || process.env.SCF_NAMESPACE)
      };
    }
    if (action === 'clearGroupQrcode') {
      return {
        ok: true,
        config: await clearGroupQrcodeConfig(OPENID)
      };
    }

    return { ok: false, code: 'UNKNOWN_ACTION', message: '不支持的配置操作' };
  } catch (error) {
    console.error('[appConfigManager] failed', error);
    return {
      ok: false,
      code: 'APP_CONFIG_FAILED',
      message: error?.message || '配置更新失败'
    };
  }
};
