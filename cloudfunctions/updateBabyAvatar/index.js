const cloud = require('wx-server-sdk');
const { cloudStorageKey, registerMediaAssetBestEffort, bumpBabyMediaRevisionBestEffort } = require('./lib/mediaSync');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();

exports.main = async (event = {}, context) => {
  const { OPENID, ENV } = cloud.getWXContext();
  const env = ENV || process.env.TCB_ENV || process.env.SCF_NAMESPACE;
  const { babyUid, avatarFileId, avatarUrl, action } = event || {};
  const registerOnly = action === 'registerAvatar';

  if (!OPENID) {
    return { ok: false, message: '缺少用户身份' };
  }
  if (!babyUid || !avatarFileId || (!registerOnly && !avatarUrl)) {
    return { ok: false, message: '参数缺失' };
  }

  const creatorRes = await db.collection('baby_creators').where({
    _openid: OPENID,
    babyUid
  }).limit(1).get();

  const participantRes = creatorRes.data && creatorRes.data.length > 0
    ? { data: [] }
    : await db.collection('baby_participants').where({
      _openid: OPENID,
      babyUid
    }).limit(1).get();

  const hasPermission =
    (creatorRes.data && creatorRes.data.length > 0) ||
    (participantRes.data && participantRes.data.length > 0);

  if (!hasPermission) {
    return { ok: false, message: '无权限更新头像' };
  }

  const babyRes = await db.collection('baby_info').where({ babyUid }).limit(1).get();
  if (registerOnly) {
    if (babyRes.data?.[0]?.avatarFileId !== avatarFileId) return { ok: false, message: '头像已变更' };
  } else if (babyRes.data && babyRes.data.length > 0) {
    await db.collection('baby_info').doc(babyRes.data[0]._id).update({
      data: {
        avatarUrl,
        avatarFileId,
        updatedAt: db.serverDate()
      }
    });
  } else {
    await db.collection('baby_info').add({
      data: {
        babyUid,
        avatarUrl,
        avatarFileId,
        createdAt: db.serverDate(),
        updatedAt: db.serverDate()
      }
    });
  }

  const storageKey = cloudStorageKey(avatarFileId, env);
  const scopedAvatar = storageKey.startsWith('creator-media/' + babyUid + '/avatar/');
  const legacyName = storageKey.slice(('baby_avatars/' + babyUid + '_').length);
  const legacyAvatar = storageKey.startsWith('baby_avatars/' + babyUid + '_') && /^\d+\.[a-z0-9]+$/i.test(legacyName);
  await Promise.all([
    bumpBabyMediaRevisionBestEffort(db, babyUid),
    (scopedAvatar || legacyAvatar) && registerMediaAssetBestEffort(db, {
      cloud, fileID: avatarFileId, env, bizType: 'baby_avatar', babyUid, ownerAccountId: OPENID
    })
  ]);
  return { ok: true };
};
