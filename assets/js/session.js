/**
 * 会话隔离与刷新恢复所需的本标签页状态。实测：同账号不同 sessionId 互不可见，
 * 空 sessionId 会串台，因此每个 账号+助教+专家 组合都使用独立的非空 sessionId。
 */
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const PREFIX = 'ewb.';
const memory = new Map();

function defaultStorage() {
  try {
    return globalThis.sessionStorage || null;
  } catch {
    return null;
  }
}

function read(key, storage) {
  try {
    const value = storage?.getItem(PREFIX + key);
    if (value !== null && value !== undefined) return JSON.parse(value);
  } catch {
    /* 存储不可用时退回内存 */
  }
  return memory.get(PREFIX + key) ?? null;
}

function write(key, value, storage) {
  try {
    if (!storage) throw new Error('no storage');
    storage.setItem(PREFIX + key, JSON.stringify(value));
    memory.delete(PREFIX + key);
  } catch {
    memory.set(PREFIX + key, value);
  }
}

export function createSessionId(length = 10) {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => ALNUM[b % ALNUM.length]).join('');
}

/** 会话策略集中在这里：换隔离粒度只改这一处。 */
export function conversationKey({ userNid, assistantNid, expertNid }) {
  return `${userNid}:${assistantNid}:${expertNid || 'auto'}`;
}

export function renewSessionId(key, storage = defaultStorage()) {
  const id = createSessionId();
  write(`session.${key}`, id, storage);
  return id;
}

export function getSessionId(key, storage = defaultStorage()) {
  return read(`session.${key}`, storage) || renewSessionId(key, storage);
}

export function saveActiveTurn(key, record, storage = defaultStorage()) {
  write(`turn.${key}`, record, storage);
}

export function getActiveTurn(key, storage = defaultStorage()) {
  return read(`turn.${key}`, storage);
}

export function clearActiveTurn(key, storage = defaultStorage()) {
  write(`turn.${key}`, null, storage);
}

export function rememberForm(formId, answers, storage = defaultStorage()) {
  write(`form.${formId}`, { answers }, storage);
}

export function recallForm(formId, storage = defaultStorage()) {
  return read(`form.${formId}`, storage);
}

export function rememberPaused(formId, storage = defaultStorage()) {
  write(`paused.${formId}`, true, storage);
}

export function isFormPaused(formId, storage = defaultStorage()) {
  return read(`paused.${formId}`, storage) === true;
}
