const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ADMIN_MENUS } = require('../miniprogram/config/developer');
const { buildSettingsPresentation } = require('../miniprogram/utils/aiModelSettingsPresentation');

test('featureFlagManager stores report OCR access with whitelist and all scopes', () => {
  const js = fs.readFileSync(
    path.resolve(__dirname, '../cloudfunctions/featureFlagManager/index.js'),
    'utf8'
  );

  assert.match(js, /FEATURE_FLAG_COLLECTION\s*=\s*'feature_flags'/);
  assert.match(js, /REPORT_OCR_ACCESS_KEY\s*=\s*'report_ocr_access'/);
  assert.match(js, /updateReportOcrAccessConfig/);
  assert.match(js, /scope === 'all'/);
  assert.match(js, /allowOpenids/);
  assert.match(js, /isDeveloperOpenid/);
});

test('featureFlagManager stores home release notice config', () => {
  const js = fs.readFileSync(
    path.resolve(__dirname, '../cloudfunctions/featureFlagManager/index.js'),
    'utf8'
  );

  assert.match(js, /HOME_RELEASE_NOTICE_KEY\s*=\s*'home_release_notice'/);
  assert.match(js, /getHomeReleaseNotice/);
  assert.match(js, /updateHomeReleaseNotice/);
  assert.match(js, /action === 'getHomeReleaseNotice'/);
  assert.match(js, /action === 'updateHomeReleaseNotice'/);
});

test('recognizeReportCustom checks OCR access before recognition', () => {
  const js = fs.readFileSync(
    path.resolve(__dirname, '../cloudfunctions/recognizeReportCustom/index.js'),
    'utf8'
  );

  assert.match(js, /action === 'checkAccess'/);
  assert.match(js, /resolveReportOcrAccess/);
  assert.match(js, /scope === 'all'/);
  assert.match(js, /OCR_NOT_ALLOWED/);
  assert.match(js, /feature_flags/);
});

test('功能白名单页面保留权限校验和云函数调用', () => {
  const js = fs.readFileSync(
    path.resolve(__dirname, '../miniprogram/pkg-misc/feature-whitelist-settings/index.js'),
    'utf8'
  );
  const wxml = fs.readFileSync(
    path.resolve(__dirname, '../miniprogram/pkg-misc/feature-whitelist-settings/index.wxml'),
    'utf8'
  );

  assert.match(js, /featureFlagManager/);
  assert.match(js, /require\('\.\.\/\.\.\/utils\/index'\)/);
  assert.match(js, /registerAdminPage\('ocr-access'/);
  assert.doesNotMatch(js, /require\('\.\.\/\.\.\/\.\.\//);
  assert.match(js, /getReportOcrAccessConfig/);
  assert.match(js, /updateReportOcrAccessConfig/);
  assert.match(wxml, /data-scope="whitelist"/);
  assert.match(wxml, /data-scope="all"/);
  assert.match(wxml, /allowOpenidsText/);
  assert.match(wxml, /扩展录入/);
});

test('notice settings page is wired to featureFlagManager', () => {
  const js = fs.readFileSync(
    path.resolve(__dirname, '../miniprogram/pkg-misc/notice-settings/index.js'),
    'utf8'
  );
  const wxml = fs.readFileSync(
    path.resolve(__dirname, '../miniprogram/pkg-misc/notice-settings/index.wxml'),
    'utf8'
  );

  assert.match(js, /featureFlagManager/);
  assert.match(js, /require\('\.\.\/\.\.\/config\/developer'\)/);
  assert.match(js, /getHomeReleaseNoticeConfig/);
  assert.match(js, /updateHomeReleaseNotice/);
  assert.match(wxml, /公告内容/);
  assert.match(wxml, /显示公告/);
});

test('系统配置入口使用新路由和鉴权后的标题', () => {
  const js = fs.readFileSync(
    path.resolve(__dirname, '../miniprogram/pkg-misc/developer-config/index.js'),
    'utf8'
  );
  const wxml = fs.readFileSync(
    path.resolve(__dirname, '../miniprogram/pkg-misc/developer-config/index.wxml'),
    'utf8'
  );

  assert.match(js, /require\('\.\.\/\.\.\/config\/developer'\)/);
  assert.match(wxml, /configItems/);
  assert.ok(ADMIN_MENUS.some(menu => menu.path === '/pkg-misc/notice-settings/index'));

  const config = require('../miniprogram/app.json');
  const miscPages = config.subPackages.find(item => item.root === 'pkg-misc').pages;
  for (const [id, name, route] of [
    ['ai-model', '引擎参数配置', 'service-engine-settings/index'],
    ['nutrition-quota', '每日配额配置', 'daily-quota-settings/index'],
    ['ocr-access', '功能白名单', 'feature-whitelist-settings/index']
  ]) {
    const menu = ADMIN_MENUS.find(item => item.id === id);
    assert.equal(menu.name, name);
    assert.equal(menu.path, '/pkg-misc/' + route);
    assert.ok(miscPages.includes(route));
    const base = path.resolve(__dirname, '../miniprogram/pkg-misc', route);
    assert.equal(require(base + '.json').navigationBarTitleText, '系统配置');
    const source = fs.readFileSync(base + '.js', 'utf8');
    assert.ok(source.includes("registerAdminPage('" + id + "'"));
    assert.ok(source.includes("adminTitle: '" + name + "'"));
  }

  const model = 'qwen3.5-ocr';
  const pools = { search: [], scan: [], report: [{ model, enabled: true, verified: true }] };
  const view = { pools, config: { configured: true }, quota: {}, catalog: { checkedAt: 1 } };
  const presentation = buildSettingsPresentation(view, { enabled: true, pools }, 'report', 1, false);
  assert.equal(presentation.rows[0].model, model);
  assert.equal(presentation.rows[0].engineCode, '引擎3.5-文字提取');
  assert.equal(presentation.summary.title, '引擎3.5-文字提取');
});

test('daily feeding page loads release notice from cloud', () => {
  const js = fs.readFileSync(
    path.resolve(__dirname, '../miniprogram/pages/daily-feeding/index.js'),
    'utf8'
  );

  assert.match(js, /loadReleaseNotice/);
  assert.match(js, /getHomeReleaseNotice/);
  assert.match(js, /releaseNoticeVisible/);
  assert.match(js, /releaseNoticeText/);
});
