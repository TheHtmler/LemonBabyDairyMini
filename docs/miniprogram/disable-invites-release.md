# 停用邀请码和记录备注的上线说明

已有成员继续使用原微信账号登录，并按原有权限查看和记录。新版关闭新邀请和旧邀请码加入，停止记奶、食物和整餐备注的录入、保存、展示及搜索。保留已有成员关系和历史备注数据。

## 云端配置

1. 在当前环境 `baby_participants` 的安全规则中合并 `"create": false`。保留存量成员的读取和原有操作。若允许客户端更新成员资料，把下方条件与原有 `update` 条件用 `&&` 合并。这样旧包也无法通过邀请码添加成员或把现有绑定改到另一份档案。[CloudBase 数据库安全规则](https://docs.cloudbase.net/database/security-rules)

   ```js
   (request.data.babyUid == undefined || request.data.babyUid == doc.babyUid)
     && (request.data._openid == undefined || request.data._openid == doc._openid)
   ```

2. 部署本分支的 `searchManager`，停止旧备注进入搜索结果。若目标环境曾部署仅创建者版，对照现网版本检查 `manageParticipants`、`accountCleanup`、`feedbackManager`、营养识别、报告识别、头像和提醒相关函数，确认它们与本分支客户端的接口和成员授权相符。数据库仍采用仅创建者规则时，按原有业务权限恢复存量成员的访问，同时保持上一条的新增限制。
3. 上传小程序版本提审。上线说明中可描述邀请码已关闭、老成员保留原权限，以及记奶和食物记录已停用备注。
