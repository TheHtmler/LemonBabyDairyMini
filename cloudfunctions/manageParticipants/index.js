// 保留旧版客户端的调用地址，关闭成员管理并保留历史绑定。
exports.main = async () => ({
  ok: false,
  code: 'FAMILY_COLLABORATION_DISABLED',
  message: '家庭协作已关闭，仅创建者可以查看和填写宝宝记录'
});
