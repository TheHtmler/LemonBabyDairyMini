# 仅创建者版本上线说明

这次切换按宝宝档案确定权限。创建者能查看和维护该宝宝的历史记录，包括原参与者填写的内容。原参与者可以为自己新建档案。

## 云端切换顺序

1. 在小程序使用的云环境创建 `baby_owners` 和 `baby_legacy_media_owners` 两个集合，均设为仅管理端可读写。保留原有 `baby_creators`、`baby_participants` 和业务记录。在旧客户端仍可写入的环境，先锁定创建者绑定的增删和变更归属、关闭参与者集合，再启用归属初始化函数。
2. 将数据库规则清单中每组的 `rule` 应用到其 `collections` 所列的各个现用集合。保留环境中已有的更严格的业务校验。规则以宝宝的归属索引授权，旧记录的作者可以是家人。系统食物目录维持公开读取已发布条目的能力。[数据库规则清单](./creator-only-database-rules.json) · [腾讯云数据库规则说明](https://docs.cloudbase.net/database/security-rules)
3. 在同一环境部署本分支的新云函数 `ensureBabyOwner`、`ownerMedia` 及下列已有云函数，选择云端安装依赖，保留原有环境变量、定时触发器和订阅消息配置。

   - 账号和提醒使用 `accountCleanup`、`manageParticipants`、`sendFeedingReminders`。
   - 搜索、反馈和附件使用 `searchManager`、`feedbackManager`、`checkAvatarSecurity`、`updateBabyAvatar`、`recipeWallManager`。
   - 营养和报告使用 `recognizeNutritionLabel`、`confirmNutritionRecognition`、`lookupNutritionReference`、`recognizeReportCustom`。
   - 历史维护入口使用 `cleanFeedingRecords`、`migrateFoodType`、`migrateProteinQuality` 和 `rebuildDailySummaryV2`。本次只更新函数版本。

4. 对照存储规则清单收紧各目录的客户端权限，保留线上对公共素材已有的管理员写入限制。在微信公众平台将本环境 COS 返回的 HTTPS 主机加入 `request` 合法域名，用于上传已授权的文件。私有附件由 `ownerMedia` 校验归属并签发临时地址。跨环境部署时，按目标环境的实际桶名设置 `OWNER_MEDIA_BUCKET`。已发出的临时 URL 可能持续有效至原签名到期，用户已下载的文件无法远程收回。[附件存储规则](./creator-only-storage-rules.json)
5. 上传本分支的小程序并提审。云端切换后，旧版本会受新权限限制；升级后的创建者首次打开时会自动确认归属。若一个宝宝存在互相冲突的创建者绑定，需要依据原建档资料人工核实。

## 历史食物图片

日记、头像、食谱封面和报告原图的旧存储路径带有宝宝标识。早期的 `food_images/` 只有随机文件名，需要根据切换前的可信快照恢复归属。在切换窗口冻结旧目录写入及食物图片引用更新，使用同一时间点导出的 `food_catalog` 和 `milk_nutrition_profiles` 云数据库 JSON Lines 文件。将命令中的桶地址和文件名替换为实际值。

```sh
node scripts/build-legacy-food-media-owners.js \
  "cloud://环境ID.存储桶名" "food_catalog.jsonl" "milk_nutrition_profiles.jsonl" \
  > "legacy-food-media-owners.jsonl"
```

核对生成的文件后，将其导入 `baby_legacy_media_owners`。脚本仅输出图片引用和归属。被多个宝宝引用的图片会按哈希报告，待人工核实，原文件和原记录保留。没有使用过该旧目录的环境可跳过导入。

## 提审说明

已关闭家庭邀请、邀请码加入及多人共同记录。当前版本仅允许宝宝档案创建者查看和填写该宝宝的数据，既有参与者无法继续访问。
