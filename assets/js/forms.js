/**
 * ask_user_question 表单的纯逻辑：字段、校验、答案序列化与倒计时。
 */

/*
 * 超时策略集中在这里。实测：表单创建 120 秒内未提交，平台按 defaultValue 自动继续，
 * 之后再提交会被静默丢弃。用户开始作答即调用 timereset {reset:false} 暂停倒数。
 * 本页任何情况下都不代替用户提交（不发送 autoFill:true）。
 */
export const FORM_TIMEOUT_POLICY = Object.freeze({
  countdownMs: 120000,
  urgentMs: 45000,
  pauseTimeoutMs: 5000,
  pauseRetryGapMs: 3000,
  resumeAfterExpiryMs: 2000,
  clockSkewMs: 30000,
});

/** createdAt 是不带时区的北京时间字符串，固定按 +08:00 解析。 */
export function parseServerTime(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (/(?:Z|[+-]\d{2}:?\d{2})$/.test(text)) {
    const parsed = Date.parse(text);
    return Number.isNaN(parsed) ? null : parsed;
  }
  const m = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 8, +m[5], +(m[6] || 0));
}

function normalizeField(raw) {
  const type = raw?.type === 'CHECKBOX' || raw?.type === 'RADIO' ? raw.type : 'TEXT';
  const options = type !== 'TEXT' && Array.isArray(raw?.options) ? raw.options.map(String) : [];
  const fallback = raw?.defaultValue;
  return {
    question: String(raw?.question ?? ''),
    type,
    options,
    hasOtherOption: type !== 'TEXT' && Boolean(raw?.hasOtherOption),
    suggestion: Array.isArray(fallback) ? fallback.join(', ') : String(fallback ?? ''),
  };
}

export function createForm(params, { receivedAt = Date.now(), live = true } = {}) {
  const rawFields = Array.isArray(params?.fields) ? params.fields : [];
  const fields = rawFields.map(normalizeField);
  const answered = rawFields.length > 0 && rawFields.every((f) => f && 'answer' in f);

  let createdAt = parseServerTime(params?.createdAt);
  // 实时收到的表单应当刚刚创建；偏差过大说明本机时钟不准，改按接收时刻计时。
  if (live && (createdAt === null || Math.abs(receivedAt - createdAt) > FORM_TIMEOUT_POLICY.clockSkewMs)) {
    createdAt = receivedAt;
  }

  return {
    formId: String(params?.formId ?? ''),
    traceId: String(params?.traceId ?? ''),
    title: String(params?.title || '请补充信息'),
    params,
    fields,
    drafts: fields.map(() => ({ selected: [], otherOn: false, other: '', text: '' })),
    answers: answered ? rawFields.map((f) => String(f.answer ?? '')) : null,
    status: answered ? 'submitted' : 'pending',
    deadline: createdAt === null ? null : createdAt + FORM_TIMEOUT_POLICY.countdownMs,
    pause: 'none',
    lastPauseAt: 0,
    step: 0,
    error: '',
    closedReason: '',
    restored: !live,
  };
}

export function formAnswer(field, draft) {
  if (field.type === 'TEXT') return draft.text.trim();
  const picked = field.options.filter((option) => draft.selected.includes(option));
  const other = draft.otherOn ? draft.other.trim() : '';
  if (field.type === 'RADIO') return draft.otherOn ? other : picked[0] || '';
  return [...picked, other].filter(Boolean).join(', ');
}

export function fieldError(field, draft) {
  if (field.type === 'TEXT') return '';
  if (draft.otherOn && !draft.other.trim()) return '请填写“其他”的具体内容';
  if (!draft.otherOn && !draft.selected.some((v) => field.options.includes(v))) {
    return field.type === 'CHECKBOX' ? '请至少选择一项' : '请选择一项';
  }
  return '';
}

export function firstInvalidField(form) {
  for (let index = 0; index < form.fields.length; index += 1) {
    const message = fieldError(form.fields[index], form.drafts[index]);
    if (message) return { index, message };
  }
  return null;
}

/** 把建议值拆成匹配到的选项与剩余文本；含逗号的选项优先按整项匹配。 */
export function suggestionChoices(field) {
  const value = field.suggestion.trim();
  if (!value || field.type === 'TEXT') return { matched: [], rest: value };
  if (field.options.includes(value)) return { matched: [value], rest: '' };
  if (field.type === 'RADIO') return { matched: [], rest: value };
  const parts = value.split(',').map((p) => p.trim()).filter(Boolean);
  return {
    matched: field.options.filter((o) => parts.includes(o)),
    rest: parts.filter((p) => !field.options.includes(p)).join(', '),
  };
}

export function applySuggestion(field, draft) {
  if (field.type === 'TEXT') {
    draft.text = field.suggestion;
    return;
  }
  const { matched, rest } = suggestionChoices(field);
  draft.selected = matched;
  draft.otherOn = Boolean(rest) && field.hasOtherOption;
  if (draft.otherOn) draft.other = rest;
}

export function buildConfirmPayload(form) {
  return {
    ...form.params,
    formId: form.params.formId,
    traceId: form.params.traceId,
    title: form.params.title,
    autoFill: false,
    fields: form.fields.map((field, i) => ({
      question: field.question,
      type: form.params.fields[i]?.type ?? field.type,
      answer: formAnswer(field, form.drafts[i]),
    })),
  };
}

export function remainingMs(form, now = Date.now()) {
  return form.deadline === null ? null : form.deadline - now;
}

/** 倒计时归零且未暂停（也不在暂停请求途中）的待答表单视为已超时。 */
export function isExpired(form, now = Date.now()) {
  if (form.status !== 'pending' || form.pause === 'paused' || form.pause === 'pausing') return false;
  const left = remainingMs(form, now);
  return left !== null && left <= 0;
}

export function formatCountdown(ms) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
