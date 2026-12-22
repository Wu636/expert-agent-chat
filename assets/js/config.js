export const DEFAULT_CONFIG = {
  assistantNid: '8nowUt7f6U',
  expertNid: '',
  terminal: 'TEACHER',
  bizCode: 'hike_teach_center',
};

export const DEFAULT_API_BASE = 'https://cloudapi.polymas.com';

// 模型下拉：参数是否真的生效无法验证（传不存在的模型名也照常回复），默认不显示。
export const FEATURES = Object.freeze({ modelPicker: false });

/*
 * 断线续接：只有“连续且没收到任何事件”的尝试才计入 delaysMs 的次数；
 * 收到过事件（含心跳）就清零并续接。自动续接总时长超过 maxTotalMs 后改为手动。
 */
export const RESUME_POLICY = Object.freeze({
  delaysMs: [2000, 4000, 8000, 16000, 30000],
  minGapMs: 2000,
  stableMs: 5000,
  maxTotalMs: 60 * 60 * 1000,
});

// 这么久没有实质内容时提示“仍在处理”，只提示，不判定失败。
export const LONG_WAIT_HINT_MS = 30000;

const SAFE_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;

export function isValidId(value) {
  return typeof value === 'string' && SAFE_ID_RE.test(value.trim());
}

function sanitizeApiBase(rawBase) {
  const val = typeof rawBase === 'string' ? rawBase.trim() : '';
  if (!val) return DEFAULT_API_BASE;
  const isLocalHost =
    window.location.hostname === '127.0.0.1' ||
    window.location.hostname === 'localhost';
  if (isLocalHost && (val.startsWith('./') || val.startsWith('/'))) {
    return val.replace(/\/+$/, '') || DEFAULT_API_BASE;
  }
  return DEFAULT_API_BASE;
}

export function resolveConfigFromLocation(search = window.location.search) {
  const params = new URLSearchParams(search || '');
  const assistantParam = (params.get('assistantNid') || '').trim();
  const expertParam = (params.get('expertNid') || '').trim();
  const terminalParam = (params.get('terminal') || '').trim().toUpperCase();
  const bizParam = (params.get('bizCode') || '').trim();
  const apiBase = sanitizeApiBase(params.get('apiBase'));

  const assistantNid = assistantParam || DEFAULT_CONFIG.assistantNid;
  if (!isValidId(assistantNid)) {
    throw new Error('URL 参数中的 assistantNid 格式无效');
  }

  if (expertParam && !isValidId(expertParam)) {
    throw new Error('URL 参数中的 expertNid 格式无效');
  }

  const terminal =
    terminalParam === 'STUDENT' || terminalParam === 'TEACHER'
      ? terminalParam
      : DEFAULT_CONFIG.terminal;

  const bizCode =
    bizParam && isValidId(bizParam) ? bizParam : DEFAULT_CONFIG.bizCode;

  return {
    assistantNid,
    expertNid: expertParam,
    terminal,
    bizCode,
    apiBase,
  };
}

export function buildQueryUrl({ assistantNid, expertNid, terminal }) {
  const url = new URL(window.location.href);

  if (assistantNid && assistantNid !== DEFAULT_CONFIG.assistantNid) {
    url.searchParams.set('assistantNid', assistantNid);
  } else {
    url.searchParams.delete('assistantNid');
  }

  if (expertNid) {
    url.searchParams.set('expertNid', expertNid);
  } else {
    url.searchParams.delete('expertNid');
  }

  if (terminal && terminal !== DEFAULT_CONFIG.terminal) {
    url.searchParams.set('terminal', terminal);
  } else {
    url.searchParams.delete('terminal');
  }

  return url.toString();
}
