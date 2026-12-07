'use strict';

const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'packages/media-sync-core/index.js'));
const check = process.argv.includes('--check');
const functions = ['updateBabyAvatar', 'confirmNutritionRecognition', 'systemFoodManager',
  'systemPowderManager', 'appConfigManager', 'recognizeReportCustom'];

for (const name of functions) {
  const target = path.join(root, 'cloudfunctions', name, 'lib/mediaSync.js');
  if (check) {
    if (!fs.existsSync(target) || !source.equals(fs.readFileSync(target))) {
      throw new Error('媒体公共模块需要重新构建：' + name);
    }
  } else {
    // 微信云函数分别上传，部署产物需随各自目录携带公共模块。
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, source);
  }
}
console.log('媒体云函数公共模块' + (check ? '校验通过' : '已构建'));
