const crypto = require('crypto');
const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const validUid = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);

async function first(collection, criteria) {
  const result = await db.collection(collection).where(criteria).limit(1).get();
  return result.data[0];
}

async function readDocument(ref) {
  try {
    return (await ref.get()).data || null;
  } catch (error) {
    if (/DOCUMENT_NOT_FOUND|DOCUMENT_NOT_EXIST/.test(String(error.code || error.errCode)) ||
        /document.*(?:not.*exist|not.*found)/i.test(error.errMsg || error.message)) return null;
    throw error;
  }
}

// 有明确创建者关系时以该关系为准。最早的档案只有建档人的 _openid。
async function legacyProof(openid, babyUid) {
  const others = db.command.neq(openid);
  if (await first('baby_creators', { babyUid, _openid: others })) return null;
  const creator = await first('baby_creators', { babyUid, _openid: openid });
  if (creator) return { collection: 'baby_creators', id: creator._id };
  const profile = await first('baby_info', { babyUid, _openid: openid });
  if (!profile || await first('baby_info', { babyUid, _openid: others })) return null;
  // 只有历史参与者身份时，曾经写入档案也不能升级为创建者。
  try {
    if (await first('baby_participants', { babyUid, _openid: openid })) return null;
  } catch (error) {
    // 部分早期环境从未建过参与者集合；连接或权限异常仍需向上抛出。
    if (error.errCode !== -502005 && !/collection.*(?:not exist|not found)/i.test(error.message)) throw error;
  }
  return { collection: 'baby_info', id: profile._id };
}

async function listLegacy(openid) {
  const uids = new Set();
  const profiles = db.collection('baby_info').where({ _openid: openid });
  const batchSize = 100;
  for (let offset = 0; ; offset += batchSize) {
    const page = await profiles.orderBy('_id', 'asc').skip(offset).limit(batchSize).field({ babyUid: true }).get();
    for (const profile of page.data) {
      if (validUid(profile.babyUid)) uids.add(profile.babyUid);
    }
    if (page.data.length < batchSize) break;
  }
  const babyUids = [];
  for (const uid of uids) {
    const owner = await readDocument(db.collection('baby_owners').doc(uid));
    if (owner ? owner.openid === openid : await legacyProof(openid, uid)) babyUids.push(uid);
  }
  return { ok: true, babyUids };
}

exports.main = async (event = {}) => {
  const openid = cloud.getWXContext().OPENID;
  const denied = { ok: false, message: '仅宝宝档案创建者可访问' };
  if (!openid) return denied;
  if (event.action === 'listLegacy') return listLegacy(openid);
  if (!validUid(event.babyUid)) return denied;

  // 新建时客户端传入的只是重试标识，实际档案 ID 按微信身份隔离。
  const create = event.create === true;
  const babyUid = create
    ? 'baby_' + crypto.createHash('sha256').update(openid + ':' + event.babyUid).digest('hex').slice(0, 26)
    : event.babyUid;
  const ownerRef = db.collection('baby_owners').doc(babyUid);
  const owner = await readDocument(ownerRef);
  if (owner) return owner.openid === openid ? { ok: true, babyUid } : denied;

  const proof = create ? null : await legacyProof(openid, babyUid);
  if (!create && !proof) return denied;
  if (create && (await first('baby_creators', { babyUid }) || await first('baby_info', { babyUid }))) {
    // 同一建档请求可能刚在另一事务中提交。
    const concurrent = await readDocument(ownerRef);
    return concurrent?.openid === openid ? { ok: true, babyUid } : denied;
  }

  return db.runTransaction(async transaction => {
    const ownerRef = transaction.collection('baby_owners').doc(babyUid);
    const existing = await readDocument(ownerRef);
    if (existing) return existing.openid === openid ? { ok: true, babyUid } : denied;
    if (proof) {
      const record = await readDocument(transaction.collection(proof.collection).doc(proof.id));
      if (record?._openid !== openid || record.babyUid !== babyUid) return denied;
    }
    if (!proof || proof.collection !== 'baby_creators') {
      await transaction.collection('baby_creators').doc(babyUid).set({
        data: { _openid: openid, babyUid, createdAt: db.serverDate(), updatedAt: db.serverDate() }
      });
    }
    await ownerRef.set({ data: { openid, babyUid } });
    return { ok: true, babyUid };
  });
};
