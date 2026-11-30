const { getCurrentBabyUid } = require('../../utils/babyAccount');

// 选择器在页面间传递食物、食谱和营养目标；仅在已验证的同一宝宝档案下恢复。
function storageKey(name) {
  const babyUid = getCurrentBabyUid();
  return babyUid ? `${name}:${babyUid}` : '';
}

function read(name) {
  const key = storageKey(name);
  return key ? wx.getStorageSync(key) : null;
}

function write(name, value) {
  const key = storageKey(name);
  if (key) wx.setStorageSync(key, value);
}

function remove(name) {
  const key = storageKey(name);
  if (key) wx.removeStorageSync(key);
}

module.exports = { read, write, remove };
