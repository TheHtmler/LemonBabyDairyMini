# 系统管理员授权部署

1. 在目标云环境创建 `system_admins` 集合，应用同目录的 `system-admins.rules.json`。权限记录以 OpenID 为文档 `_id`，使用默认索引。超级管理员由服务端固定身份识别，无需创建对应记录。
2. 在小程序项目目录执行 `npm run build:search`，同步共享授权模块到各云函数的上传目录。部署 `adminManager`、`feedbackManager`、`featureFlagManager`、`appConfigManager`、`systemPowderManager`、`systemFoodManager`。如果云环境中部署了 `recipeWallManager`、`migrateSystemFoods`、`migrateSystemPowders`、`migrateFoodType` 或 `migrateProteinQuality`，同时更新这些函数。
3. 发布小程序后，使用固定超级管理员账号进入「我的 → 系统管理 → 管理员管理」，输入小程序内的 OpenID 并选择所需菜单。已有通过 `DEVELOPER_OPENIDS` 环境变量授权的账号需在此重新分配权限。

数据库记录变更后，下一次管理请求使用最新权限。移除普通管理员可撤销其全部授权。旧迁移函数需要由超级管理员的微信调用上下文发起。
