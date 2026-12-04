const ADMIN_MENUS = [
  {
    id: 'feedback',
    name: '反馈列表',
    description: '查看用户反馈、回复并记录处理结果',
    path: '/pkg-misc/feedback-list/index'
  },
  {
    id: 'ai-model',
    name: 'AI 模型配置',
    description: '管理模型轮换顺序、免费额度和有效期',
    path: '/pkg-misc/ai-model-settings/index'
  },
  {
    id: 'nutrition-quota',
    name: '识别次数配置',
    description: '配置食物、包装与报告的每日识别上限',
    path: '/pkg-misc/nutrition-quota-settings/index'
  },
  {
    id: 'notice',
    name: '首页公告配置',
    description: '设置消息中心公告与更新的显示和内容',
    path: '/pkg-misc/notice-settings/index'
  },
  {
    id: 'ocr-access',
    name: 'OCR 白名单配置',
    description: '配置拍照识别白名单或全量开放',
    path: '/pkg-misc/ocr-access-settings/index'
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
