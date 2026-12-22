import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearActiveTurn,
  conversationKey,
  createSessionId,
  getActiveTurn,
  getSessionId,
  isFormPaused,
  recallForm,
  rememberForm,
  rememberPaused,
  renewSessionId,
  saveActiveTurn,
} from '../assets/js/session.js';

function memoryStorage() {
  const map = new Map();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), map };
}

test('sessionId 为 10 位英数', () => {
  for (let i = 0; i < 50; i += 1) assert.match(createSessionId(), /^[A-Za-z0-9]{10}$/);
});

test('按账号+助教+专家隔离，换新只影响当前组合', () => {
  const storage = memoryStorage();
  const a = conversationKey({ userNid: 'u', assistantNid: 'as', expertNid: 'e1' });
  const b = conversationKey({ userNid: 'u', assistantNid: 'as', expertNid: 'e2' });
  const auto = conversationKey({ userNid: 'u', assistantNid: 'as', expertNid: '' });
  const other = conversationKey({ userNid: 'u2', assistantNid: 'as', expertNid: 'e1' });
  assert.equal(new Set([a, b, auto, other]).size, 4);
  const first = getSessionId(a, storage);
  const second = getSessionId(b, storage);
  assert.equal(getSessionId(a, storage), first);
  assert.notEqual(first, second);
  const renewed = renewSessionId(a, storage);
  assert.notEqual(renewed, first);
  assert.equal(getSessionId(a, storage), renewed);
  assert.equal(getSessionId(b, storage), second);
});

test('sessionStorage 不可用时退回内存，仍然稳定', () => {
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  const id = getSessionId('k', broken);
  assert.match(id, /^[A-Za-z0-9]{10}$/);
  assert.equal(getSessionId('k', broken), id);
});

test('记住已处理的表单答案与已暂停的表单', () => {
  const storage = memoryStorage();
  assert.equal(recallForm('F1', storage), null);
  rememberForm('F1', ['甲'], storage);
  rememberForm('F2', null, storage);
  assert.deepEqual(recallForm('F1', storage), { answers: ['甲'] });
  assert.deepEqual(recallForm('F2', storage), { answers: null });
  assert.equal(isFormPaused('F3', storage), false);
  rememberPaused('F3', storage);
  assert.equal(isFormPaused('F3', storage), true);
});

test('进行中的轮次按会话保存，可清除', () => {
  const storage = memoryStorage();
  assert.equal(getActiveTurn('k1', storage), null);
  saveActiveTurn('k1', { traceId: '123', prompt: '问' }, storage);
  assert.deepEqual(getActiveTurn('k1', storage), { traceId: '123', prompt: '问' });
  assert.equal(getActiveTurn('k2', storage), null);
  clearActiveTurn('k1', storage);
  assert.equal(getActiveTurn('k1', storage), null);
});
