'use strict';

// 原图和 OCR 临时图只接受当前环境的原始云路径，不解析 URL 转义或路径跳转。
function reportFilePath(fileID, env) {
  if (typeof fileID !== 'string' || !env) return '';
  const match = /^cloud:\/\/([a-z0-9-]+)(?:\.([a-z0-9-]+))?\/([A-Za-z0-9_./-]+)$/.exec(fileID);
  if (!match || match[1] !== env) return '';
  const bucket = process.env.OWNER_MEDIA_BUCKET || (env === 'prod-7g5lap9xcf106dbf' ? '7072-prod-7g5lap9xcf106dbf-1354414001' : '');
  if (bucket && match[2] && match[2] !== bucket) return '';
  return match[3];
}

module.exports = { reportFilePath };
