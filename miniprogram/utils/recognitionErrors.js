'use strict';

const MODEL_QUOTA_EXHAUSTED_MESSAGE = '自动识别暂不可用，服务额度已用完，请给管理员发送反馈申请';
const CLOUD_QUOTA_EXHAUSTED_MESSAGE = '识别失败，模型额度用完，请给管理员发送反馈申请';
const QUOTA_CODES = new Set(['free_quota_exhausted', 'model_quota_exhausted',
  'allocationquota.freetieronly', 'insufficient_quota']);

// 依据服务错误码判断额度，不能把所有403权限错误或个人每日次数上限当作模型耗尽。
function isModelQuotaExhausted(value) {
  const source = typeof value === 'string' ? { message: value } : value || {};
  return [source.code, source.nativeCode, source.reasonCode, source.policyReason, source.error?.code]
    .some(code => typeof code === 'string' && QUOTA_CODES.has(code.toLowerCase()))
    || source.message === MODEL_QUOTA_EXHAUSTED_MESSAGE
    || source.message === CLOUD_QUOTA_EXHAUSTED_MESSAGE;
}

// 云端仍使用原协议，只有页面展示时转换提示。
function formatRecognitionMessage(message) {
  if (typeof message !== 'string') return '';
  if (message === CLOUD_QUOTA_EXHAUSTED_MESSAGE) return MODEL_QUOTA_EXHAUSTED_MESSAGE;
  return message
    .replace(/\bAI\b\s*估算/gi, '参考估算')
    .replace(/\bAI\b\s*建议/gi, '参考提示')
    .replace(/\bAI\b\s*识别/gi, '自动识别')
    .replace(/智能解析次数/g, '每日查询次数')
    .replace(/智能调用次数/g, '查询配额')
    .replace(/智能解析|智能服务|\bOCR\s*服务/gi, '解析服务')
    .replace(/智能查询|智能请求/g, '快捷查询')
    .replace(/\bAI\b\s*服务/gi, '解析服务')
    .replace(/报告\s*OCR\s*模型/gi, '报告解析通道')
    .replace(/(?:千问|\bqwen)[\w.-]*/gi, '解析引擎')
    .replace(/百炼|\bdashscope\b/gi, '服务平台')
    .replace(/模型估算/g, '参考估算')
    .replace(/模型未提供可采用的参考估算/g, '估算服务未提供可采用的参考估算')
    .replace(/(?:大)?模型|\bLLM\b/gi, '解析引擎')
    .replace(/\bOCR(?:_[A-Z_]+)?\b/gi, '自动识别')
    .replace(/\bAI(?:_[A-Z_]+)?\b[ \t]*/gi, '自动识别');
}

module.exports = { MODEL_QUOTA_EXHAUSTED_MESSAGE, isModelQuotaExhausted, formatRecognitionMessage };
