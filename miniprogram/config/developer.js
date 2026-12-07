const ADMIN_MENUS = [
  {
    id: 'feedback',
    name: '反馈列表',
    description: '查看用户反馈、回复并记录处理结果',
    path: '/pkg-misc/feedback-list/index'
  },
  {
    id: 'ai-model',
    name: '引擎参数配置',
    description: '管理服务通道的调用顺序、免费额度和有效期',
    path: '/pkg-misc/service-engine-settings/index'
  },
  {
    id: 'nutrition-quota',
    name: '每日配额配置',
    description: '设置食物估算、包装查询与报告上传的每日配额',
    path: '/pkg-misc/daily-quota-settings/index'
  },
  {
    id: 'notice',
    name: '首页公告配置',
    description: '设置消息中心公告与更新的显示和内容',
    path: '/pkg-misc/notice-settings/index'
  },
  {
    id: 'ocr-access',
    name: '功能白名单',
    description: '设置报告扩展录入的开放范围和账号名单',
    path: '/pkg-misc/feature-whitelist-settings/index'
  },
  {
    id: 'group-qrcode',
    name: '群二维码配置',
    description: '上传并更新加群讨论页展示的用户群二维码',
    path: '/pkg-misc/group-qrcode-settings/index'
  },
  {
    id: 'system-powder',
    name: '系统奶粉库管理',
    description: '新增、编辑或下架所有用户可见的系统奶粉',
    path: '/pkg-misc/system-powder-settings/index'
  },
  {
    id: 'system-food',
    name: '系统食物库管理',
    description: '新增、编辑、下架或恢复所有用户可见的系统食物',
    path: '/pkg-misc/system-food-settings/index'
  }
];

module.exports = { ADMIN_MENUS };
