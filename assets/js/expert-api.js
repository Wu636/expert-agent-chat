import { FORM_TIMEOUT_POLICY } from './forms.js';
import { createSessionId as randomId } from './session.js';
import { createSseParser } from './sse.js';

const TOKEN_COOKIE_NAME = 'ai-poly';
const CHAT = '/ai-agent/assistant/v1';
const TERMINAL_EVENTS = new Set(['ALL_FINISHED', 'ERROR', 'INTERRUPTED']);

export class ExpertApiError extends Error {
  constructor(message, { code = null, httpStatus = null, isAuthError = false } = {}) {
    super(message);
    this.name = 'ExpertApiError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.isAuthError = isAuthError;
  }
}

export function readCookie(name) {
  if (!document.cookie) return '';
  const parts = document.cookie.split(';');
  for (const part of parts) {
    const trimmed = part.trim();
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    if (key === name) {
      try {
        return decodeURIComponent(trimmed.slice(eqIdx + 1));
      } catch {
        return trimmed.slice(eqIdx + 1);
      }
    }
  }
  return '';
}

function buildHeaders(extra = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...extra,
  };
  const token = readCookie(TOKEN_COOKIE_NAME);
  if (token) {
    headers.Authorization = token;
  }
  return headers;
}

export async function requestJson(apiBase, path, { method = 'GET', body = null, signal } = {}) {
  const options = {
    method,
    credentials: 'include',
    headers: buildHeaders(),
    signal,
  };
  if (body !== null) {
    if (body instanceof FormData) {
      delete options.headers['Content-Type']; // 浏览器自动生成 multipart boundary
      options.body = body;
    } else {
      options.body = JSON.stringify(body);
    }
  }

  let response;
  try {
    response = await fetch(`${apiBase}${path}`, options);
  } catch (err) {
    throw new ExpertApiError(`网络请求失败：${err?.message || '无法连接服务端'}`);
  }

  if (response.status === 401 || response.status === 403) {
    throw new ExpertApiError('尚未登录 Polymas，或登录态已过期', {
      httpStatus: response.status,
      code: response.status,
      isAuthError: true,
    });
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new ExpertApiError(`服务返回格式异常（HTTP ${response.status}）`, {
      httpStatus: response.status,
    });
  }

  const code = String(payload?.code ?? response.status);
  if (code === '401' || code === '403') {
    throw new ExpertApiError('尚未登录 Polymas，或登录态已过期', {
      code: Number(code),
      httpStatus: response.status,
      isAuthError: true,
    });
  }

  if (!response.ok || (code !== '200' && payload?.success !== true)) {
    throw new ExpertApiError(payload?.msg || `接口调用失败（code=${code}）`, {
      code,
      httpStatus: response.status,
    });
  }

  return payload.data;
}

export async function fetchCurrentUser(apiBase) {
  const data = await requestJson(apiBase, '/console/v1/get-current-user-detail', {
    method: 'POST',
    body: {},
  });

  const userNid = data?.userNid || data?.nid || '';
  if (!userNid || typeof userNid !== 'string') {
    throw new ExpertApiError('未能读取当前登录账号标识，请重新登录 Polymas', {
      isAuthError: true,
    });
  }

  return {
    userNid,
    isTeacher: Array.isArray(data.roleList) && data.roleList.some(role =>
      role === 'school_teacher' || role?.roleCode === 'school_teacher' || role?.code === 'school_teacher'
    ),
    realName: data.realName || data.nickName || data.userName || '已登录用户',
    userName: data.userName || '',
    schoolName: data.schoolInfo?.name || data.schoolName || '',
  };
}

export async function fetchAssistantConfig(apiBase, assistantNid) {
  const data = await requestJson(
    apiBase,
    `/llmOps/mdTemplate/v1/agentFullConfig?agentNid=${encodeURIComponent(assistantNid)}`,
    { method: 'GET' }
  );

  if (!data || typeof data !== 'object') {
    throw new ExpertApiError('未获取到助教配置数据');
  }

  const basic = data.basicInfo || {};
  const rawSubs = Array.isArray(data.subAgentVOS) ? data.subAgentVOS : [];

  // Keep only safe public display metadata; omit agentMd / personaMd / soulMd / planMd / expertMd.
  const assistant = {
    nid: basic.nid || assistantNid,
    name: basic.appName || basic.agentName || '专家助教',
    avatar: typeof basic.avatar === 'string' ? basic.avatar : '',
    categoryName: basic.categoryName || basic.appLabel || 'V5 助教',
    intro: basic.intro || '',
  };

  const experts = rawSubs
    .filter((item) => item && item.enabled !== false && item.agentNid)
    .map((item) => ({
      agentNid: String(item.agentNid),
      teacherEnabled: basic.nid === assistantNid && item.enabled === true &&
        String(item.permission || '').split(',').includes('TEACHER'),
      name: item.name || item.agentNid,
      avatar: typeof item.avatar === 'string' ? item.avatar : '',
      description: item.description || '',
      version: item.version ? String(item.version) : '',
    }));

  return { assistant, experts };
}

export async function fetchRecentHistory(
  apiBase,
  { fromUserNid, toUserNid, sessionId, pageSize = 20 }
) {
  if (!sessionId) throw new ExpertApiError('缺少 sessionId，无法查询本会话历史');
  const data = await requestJson(apiBase, '/chatim/v1/robot/chat/history', {
    method: 'POST',
    body: { page: 1, pageSize, fromUserNid, toUserNid, sessionId },
  });
  return Array.isArray(data?.list) ? data.list : [];
}

export async function fetchModelList(apiBase, assistantNid) {
  const data = await requestJson(
    apiBase,
    `/chatim/v1/robot/model/properties?version=v5&appCode=${encodeURIComponent(assistantNid)}`
  );
  return (Array.isArray(data?.models) ? data.models : [])
    .filter((m) => m?.modelName && m.visible !== false && m.visible !== 0)
    .map((m) => ({ value: String(m.modelName), label: String(m.alias || m.modelName) }));
}

/** 暂停服务端表单倒计时。只有 code 200 且 data 为 true 才算暂停成功。 */
export async function pauseConfirmTimer(apiBase, formId) {
  const data = await requestJson(apiBase, `${CHAT}/confirm/timereset`, {
    method: 'POST',
    body: { formId, reset: false },
    signal: AbortSignal.timeout(FORM_TIMEOUT_POLICY.pauseTimeoutMs),
  });
  if (data !== true) throw new ExpertApiError('平台未确认暂停倒计时');
}

/** 请求平台结束本轮任务（仅中断本地连接并不会停止后台任务）。 */
export async function abandonChat(apiBase, traceId) {
  await requestJson(apiBase, `${CHAT}/chat/abandoned`, {
    method: 'POST',
    body: { traceId },
    signal: AbortSignal.timeout(10000),
  });
}

export function createTraceId() {
  const rand = Math.floor(Math.random() * 9000000000);
  return String(1000000000 + rand);
}

function generateMsgKeys() {
  const rand = BigInt(Math.floor(Math.random() * 900000));
  const msgKeyNum = BigInt(Date.now()) * 1000000n + rand;
  return {
    msgKey: msgKeyNum.toString(),
    msgId: (msgKeyNum + 1n).toString(),
  };
}

const authExpired = (httpStatus, code = httpStatus) =>
  new ExpertApiError('当前登录态已失效，请重新登录 Polymas 后重试', {
    httpStatus,
    code,
    isAuthError: true,
  });

async function postSse(apiBase, path, body, { signal, lastEventId } = {}) {
  const extra = { Accept: 'text/event-stream' };
  if (lastEventId) extra['Last-Event-ID'] = lastEventId;
  let response;
  try {
    response = await fetch(`${apiBase}${path}`, {
      method: 'POST',
      credentials: 'include',
      headers: buildHeaders(extra),
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new ExpertApiError(`流式请求发送失败：${err?.message || '网络异常'}`);
  }
  if (response.status === 401 || response.status === 403) throw authExpired(response.status);
  return response;
}

async function readJsonError(response) {
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  const code = String(payload?.code ?? response.status);
  if (code === '401' || code === '403') return authExpired(response.status, Number(code));
  return new ExpertApiError(
    payload?.msg || payload?.message || `专家响应失败（HTTP ${response.status}）`,
    { code, httpStatus: response.status }
  );
}

async function assertStreamOpened(response) {
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json') || !response.ok) throw await readJsonError(response);
  if (!response.body) throw new ExpertApiError('浏览器不支持流式读取响应');
}

/** 课程素材页用到的归纳事件。 */
function emitEvidenceEvents({ event, data, raw }, onEvent) {
  if (event === 'ANSWER' && data && typeof data === 'object') {
    onEvent({
      type: 'answer',
      text: typeof data.text === 'string' ? data.text : '',
      isAdditional: data.isAdditional !== false,
      agentName: typeof data.agentName === 'string' ? data.agentName : '',
      agentNid: typeof data.agentNid === 'string' ? data.agentNid : '',
    });
    return;
  }
  if (event !== 'TOOL_REQUEST') return;
  if (raw.includes('course-knowledge-search') && raw.includes('course_lookup.py') && raw.includes('python3')) {
    onEvent({ type: 'courseTool' });
  }
  if (/external-knowledge-search|get_kbids\.py|web_search\.py|router\.py/.test(raw)) {
    onEvent({ type: 'otherSearch' });
  }
}

/**
 * 读取事件流直到终止事件、流结束或断开。
 * terminalEvent: ALL_FINISHED / ERROR / INTERRUPTED / TIMEOUT / EOF / DROPPED
 * onFrame 返回 'stop' 时提前停止读取。
 */
async function readSse(response, { onFrame, onEvent } = {}) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let terminalEvent = null;
  let lastEventId = '';

  const parser = createSseParser((frame) => {
    if (terminalEvent) return;
    if (frame.id) lastEventId = frame.id;
    if (onEvent) emitEvidenceEvents(frame, onEvent);
    if (onFrame?.(frame) === 'stop') terminalEvent = frame.event;
    else if (TERMINAL_EVENTS.has(frame.event)) terminalEvent = frame.event;
  });

  try {
    while (!terminalEvent) {
      let chunk;
      try {
        chunk = await reader.read();
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        terminalEvent = 'DROPPED';
        break;
      }
      if (chunk.done) {
        parser.push(decoder.decode());
        parser.end();
        break;
      }
      parser.push(decoder.decode(chunk.value, { stream: true }));
    }
  } finally {
    reader.cancel().catch(() => {});
  }

  return { terminalEvent: terminalEvent || 'EOF', lastEventId };
}

export async function uploadChatFile(apiBase, assistantNid, file, signal) {
  const body = new FormData();
  body.append('file', file);
  body.append('agentNid', assistantNid);
  body.append('appCode', assistantNid);
  const data = await requestJson(apiBase, '/basic-resource/file/easy/upload', {
    method: 'POST', body, signal,
  });
  const fileUrl = data?.ossUrl || data?.fileUrl;
  const fileNid = data?.fileId || data?.fileNid || data?.nid;
  if (!fileNid || !/^https:\/\//i.test(fileUrl) || !URL.canParse(fileUrl)) {
    throw new ExpertApiError('平台未返回有效的文件标识或地址');
  }
  return { fileNid: String(fileNid), fileUrl, fileName: file.name };
}

export async function streamExpertChat(
  apiBase,
  {
    userNid,
    assistantNid,
    expertNid = '',
    prompt,
    fileInfos = [],
    sessionId,
    traceId = createTraceId(),
    modelName = 'Auto',
    terminal = 'TEACHER',
    bizCode = 'hike_teach_center',
    signal,
    onFrame,
    onEvent,
  }
) {
  if (!sessionId) throw new ExpertApiError('缺少 sessionId，已停止发送');
  const inputChatNid = randomId(10);
  const answerChatNid = randomId(10);
  const { msgKey, msgId } = generateMsgKeys();

  const body = {
    fromNid: userNid,
    terminal,
    metaData: {
      traceId,
      optPlatform: 'Web',
      abilityConfigs: [],
      bizCode,
      msgId,
      sessionId,
      clearSession: false,
      skillName: '',
      subAgentNIds: expertNid ? [expertNid] : [],
      answerChatNid,
      msgKey,
      inputChatNid,
      ...(fileInfos.length ? { fileInfos } : {}),
    },
    userInput: prompt,
    traceId,
    chatMode: 'COMMON',
    actMode: 'AUTO',
    toNid: assistantNid,
    modelName,
  };

  const response = await postSse(apiBase, `${CHAT}/chat/stream`, body, { signal });
  await assertStreamOpened(response);
  const result = await readSse(response, { onFrame, onEvent });
  return { answerChatNid, traceId, sessionId, ...result };
}

/** 提交表单。onOpen 表示服务端已接受并开始回传，此后不可再次提交。 */
export async function confirmExpertForm(apiBase, payload, { signal, lastEventId, onOpen, onFrame } = {}) {
  const response = await postSse(apiBase, `${CHAT}/chat/confirm`, payload, { signal, lastEventId });
  await assertStreamOpened(response);
  onOpen?.();
  return readSse(response, { onFrame });
}

/**
 * 断线续接。不带 Last-Event-ID，服务端会重播最近一段事件再接续新事件。
 * HTTP 202 或非事件流返回 { resumed:false }；网关 5xx 抛错以便重试。
 */
export async function resumeExpertChat(apiBase, { traceId }, { signal, onOpen, onFrame } = {}) {
  const response = await postSse(apiBase, `${CHAT}/chat/resume`, { traceId }, { signal });
  if (response.status >= 500) {
    throw new ExpertApiError(`续接暂时失败（HTTP ${response.status}）`, { httpStatus: response.status });
  }
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    const error = await readJsonError(response);
    if (error.isAuthError) throw error;
  }
  if (response.status === 202 || !response.ok || !contentType.includes('text/event-stream') || !response.body) {
    return { resumed: false };
  }
  onOpen?.();
  return { resumed: true, ...(await readSse(response, { onFrame })) };
}
