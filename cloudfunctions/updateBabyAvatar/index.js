const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();

function avatarBabyUid(fileId, env) {
  if (typeof fileId !== 'string' || !env) return '';
  const match = /^cloud:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)?)\/creator-media\/([A-Za-z0-9_-]{1,128})\/avatar\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,160}$/.exec(fileId);
  if (!match || (match[1] !== env && !match[1].startsWith(env + '.'))) return '';
  return match[2];
}

exports.main = async (event = {}) => {
  const { OPENID, ENV } = cloud.getWXContext();
  const { babyUid, avatarFileId } = event || {};

  if (!OPENID) {
    return { ok: false, message: '缺少用户身份' };
  }
  const fileBabyUid = avatarBabyUid(avatarFileId, ENV || process.env.TCB_ENV || process.env.SCF_NAMESPACE);
  if (!fileBabyUid || fileBabyUid !== babyUid) {
    return { ok: false, message: '头像不属于当前宝宝或云环境' };
  }

  const creatorRes = await db.collection('baby_owners').where({
    _id: babyUid,
    openid: OPENID
  }).limit(1).get();

  if (!creatorRes.data?.length) {
    return { ok: false, message: '无权限更新头像' };
  }

  const babyRes = await db.collection('baby_info').where({ babyUid }).limit(1).get();
  if (babyRes.data && babyRes.data.length > 0) {
    await db.collection('baby_info').doc(babyRes.data[0]._id).update({
      data: {
        avatarUrl: avatarFileId,
        avatarFileId,
        updatedAt: db.serverDate()
      }
    });
  } else {
    await db.collection('baby_info').add({
      data: {
        babyUid,
        avatarUrl: avatarFileId,
        avatarFileId,
        createdAt: db.serverDate(),
        updatedAt: db.serverDate()
      }
    });
  }

  return { ok: true };
};
