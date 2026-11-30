const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();

const BABY_SCOPED_COLLECTIONS = [
  'feeding_records',
  'feeding_records_v2',
  'food_intake_records',
  'food_catalog',
  'food_categories',
  'medication_records',
  'treatment_records',
  'bowel_records',
  'water_records',
  'sleep_records',
  'growth_records',
  'growth_records_v2',
  'growth_milestones',
  'growth_diary',
  'medications',
  'nutrition_settings',
  'milk_nutrition_profiles',
  'recipe_catalog',
  'daily_summary_v2',
  'day_calendar_marks',
  'participant_unbind_logs',
  'audit_logs'
];

function ok(extra = {}) {
  return { ok: true, ...extra };
}

function fail(message, extra = {}) {
  return { ok: false, message, ...extra };
}

function isMissingCollectionError(error) {
  const message = String(error?.message || error?.errMsg || '');
  return error?.errCode === -502005
    || /collection.*(not exist|does not exist)|集合.*(不存在|未找到)/i.test(message);
}

async function getCreator(openid, babyUid) {
  if (!openid || !babyUid) return null;
  const res = await db.collection('baby_owners').where({ _id: babyUid, openid }).limit(1).get();
  return (res.data && res.data[0]) || null;
}

async function getBabyInfo(babyUid) {
  const res = await db.collection('baby_info').where({ babyUid }).limit(1).get();
  return (res.data && res.data[0]) || null;
}

async function removeByBabyUid(collectionName, babyUid) {
  try {
    const res = await db.collection(collectionName).where({ babyUid }).remove();
    return {
      collectionName,
      removed: res?.stats?.removed || 0
    };
  } catch (error) {
    if (isMissingCollectionError(error)) {
      return {
        collectionName,
        removed: 0,
        skipped: true
      };
    }
    throw error;
  }
}

async function deleteAvatarFile(babyInfo, babyUid) {
  const fileId = babyInfo && babyInfo.avatarFileId;
  const env = cloud.getWXContext().ENV || process.env.TCB_ENV || process.env.SCF_NAMESPACE;
  if (!env || typeof fileId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(babyUid)) return null;
  const match = /^cloud:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)?)\/(.+)$/.exec(fileId);
  if (!match || (match[1] !== env && !match[1].startsWith(env + '.'))) return null;
  // 旧档案的附件字段可编辑，只删除路径能独立证明属于本宝宝的头像。
  const newAvatar = new RegExp('^creator-media/' + babyUid + '/avatar/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,160}$');
  const legacyAvatar = new RegExp('^baby_avatars/' + babyUid + '_[0-9]{13}\\.[a-zA-Z0-9]+$');
  if (!newAvatar.test(match[2]) && !legacyAvatar.test(match[2])) return null;

  try {
    await cloud.deleteFile({ fileList: [fileId] });
    return fileId;
  } catch (error) {
    console.error('删除宝宝头像文件失败:', error);
    return null;
  }
}

async function cancelCreatorAccount(openid, babyUid) {
  const creator = await getCreator(openid, babyUid);
  if (!creator) {
    return fail('只有创建者可以注销账号');
  }

  const babyInfo = await getBabyInfo(babyUid);
  const deletedAvatarFileId = await deleteAvatarFile(babyInfo, babyUid);
  const removals = [];

  for (const collectionName of BABY_SCOPED_COLLECTIONS) {
    removals.push(await removeByBabyUid(collectionName, babyUid));
  }

  removals.push(await removeByBabyUid('baby_participants', babyUid));
  removals.push(await removeByBabyUid('baby_creators', babyUid));
  removals.push(await removeByBabyUid('baby_info', babyUid));
  // 最后撤销归属，清理中途失败时创建者仍能重试。
  await db.collection('baby_owners').where({ _id: babyUid, openid }).remove();

  return ok({
    action: 'cancelCreatorAccount',
    babyUid,
    deletedAvatarFileId,
    removals
  });
}

exports.main = async (event = {}) => {
  const { OPENID } = cloud.getWXContext();
  const action = event.action || '';
  const babyUid = event.babyUid || '';

  if (!OPENID) {
    return fail('缺少用户身份');
  }
  if (typeof babyUid !== 'string' || !babyUid) {
    return fail('缺少宝宝标识');
  }

  try {
    if (action === 'cancelCreatorAccount') {
      return await cancelCreatorAccount(OPENID, babyUid);
    }
    return fail('不支持的账号操作');
  } catch (error) {
    console.error('账号清理失败:', error);
    return fail(error.message || '账号清理失败');
  }
};

exports._internal = {
  BABY_SCOPED_COLLECTIONS,
  isMissingCollectionError
};
