import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.document = { cookie: 'ai-poly=test-token' };
const api = await import('../assets/js/expert-api.js');

const calls = [];
function stubFetch(responder) {
  calls.length = 0;
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options, body: options.body ? JSON.parse(options.body) : null });
    return responder(url, options);
  };
}
const sse = (text) => new Response(text, { headers: { 'content-type': 'text/event-stream' } });
const json = (payload, status = 200) => new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });

test('stream 带非空 sessionId 与 modelName，表单后 EOF 不算终止事件', async () => {
  stubFetch(() => sse('event: FUNCTION_EVENT\ndata: {}\n\n'));
  const frames = [];
  const result = await api.streamExpertChat('/api', {
    userNid: 'u', assistantNid: 'a', prompt: 'hi', sessionId: 'abcDEF1234', onFrame: (f) => { frames.push(f.event); },
  });
  assert.equal(calls[0].body.metaData.sessionId, 'abcDEF1234');
  assert.equal(calls[0].body.metaData.clearSession, false);
  assert.equal(calls[0].body.modelName, 'Auto');
  assert.equal(result.terminalEvent, 'EOF');
  assert.equal(result.sessionId, 'abcDEF1234');
  assert.deepEqual(frames, ['FUNCTION_EVENT']);
});

test('stream 缺少 sessionId 时拒绝发送', async () => {
  stubFetch(() => sse(''));
  await assert.rejects(api.streamExpertChat('/api', { userNid: 'u', assistantNid: 'a', prompt: 'hi' }), /sessionId/);
  assert.equal(calls.length, 0);
});

test('confirm 打开事件流后回调 onOpen，有事件 id 才带 Last-Event-ID', async () => {
  stubFetch(() => sse('id: 9\nevent: ALL_FINISHED\ndata: {}\n\n'));
  let opened = 0;
  const payload = { formId: 'F', traceId: 't', autoFill: false, fields: [] };
  const result = await api.confirmExpertForm('/api', payload, { onOpen: () => { opened += 1; } });
  assert.equal(calls[0].url, '/api/ai-agent/assistant/v1/chat/confirm');
  assert.deepEqual(calls[0].body, payload);
  assert.equal(calls[0].options.headers.Authorization, 'test-token');
  assert.equal('Last-Event-ID' in calls[0].options.headers, false);
  assert.equal(opened, 1);
  assert.deepEqual([result.terminalEvent, result.lastEventId], ['ALL_FINISHED', '9']);
  await api.confirmExpertForm('/api', payload, { lastEventId: '9' });
  assert.equal(calls[1].options.headers['Last-Event-ID'], '9');
});

test('confirm 在事件流打开前失败会抛错且不回调 onOpen', async () => {
  for (const responder of [() => json({ code: 500, msg: '表单处理失败' }, 500), () => json({ code: 400, msg: '表单处理失败' })]) {
    stubFetch(responder);
    let opened = false;
    await assert.rejects(api.confirmExpertForm('/api', {}, { onOpen: () => { opened = true; } }), /表单处理失败/);
    assert.equal(opened, false);
  }
});

test('读取中途断开返回 DROPPED 而不是抛错', async () => {
  stubFetch(() => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('event: ANSWER\ndata: {"text":"半"}\n\n')); },
    pull(controller) { controller.error(new TypeError('network')); },
  }), { headers: { 'content-type': 'text/event-stream' } }));
  const result = await api.confirmExpertForm('/api', {}, {});
  assert.equal(result.terminalEvent, 'DROPPED');
});

test('onFrame 返回 stop 时停止读取（TIMEOUT）', async () => {
  stubFetch(() => sse('event: TIMEOUT\ndata: {}\n\nevent: ANSWER\ndata: {}\n\n'));
  const seen = [];
  const result = await api.confirmExpertForm('/api', {}, { onFrame: (f) => { seen.push(f.event); return f.event === 'TIMEOUT' ? 'stop' : undefined; } });
  assert.deepEqual(seen, ['TIMEOUT']);
  assert.equal(result.terminalEvent, 'TIMEOUT');
});

test('resume：202 或非事件流表示没有可续接内容', async () => {
  for (const responder of [() => new Response(null, { status: 202 }), () => json({ code: 200 })]) {
    stubFetch(responder);
    assert.deepEqual(await api.resumeExpertChat('/api', { traceId: 't9' }), { resumed: false });
  }
  assert.equal(calls[0].url, '/api/ai-agent/assistant/v1/chat/resume');
  assert.deepEqual(calls[0].body, { traceId: 't9' });
  stubFetch(() => sse('event: ALL_FINISHED\ndata: {}\n\n'));
  const result = await api.resumeExpertChat('/api', { traceId: 't9' });
  assert.deepEqual([result.resumed, result.terminalEvent], [true, 'ALL_FINISHED']);
});

test('暂停倒计时发送 reset:false，只有 code 200 且 data 为 true 才算成功', async () => {
  stubFetch(() => json({ code: 200, data: true }));
  await api.pauseConfirmTimer('/api', 'F1');
  assert.equal(calls[0].url, '/api/ai-agent/assistant/v1/confirm/timereset');
  assert.deepEqual(calls[0].body, { formId: 'F1', reset: false });
  for (const payload of [{ code: 200, data: false }, { code: 200 }, { code: 500, msg: 'no' }]) {
    stubFetch(() => json(payload));
    await assert.rejects(api.pauseConfirmTimer('/api', 'F1'));
  }
});

test('停止任务调用 chat/abandoned，业务失败会抛错', async () => {
  stubFetch(() => json({ code: 200, data: false }));
  await api.abandonChat('/api', 't7');
  assert.equal(calls[0].url, '/api/ai-agent/assistant/v1/chat/abandoned');
  assert.deepEqual(calls[0].body, { traceId: 't7' });
  stubFetch(() => json({ code: 500, msg: 'no' }));
  await assert.rejects(api.abandonChat('/api', 't7'));
});

test('resume 遇到网关 5xx 视为暂时失败而不是无内容；不带 Last-Event-ID', async () => {
  stubFetch(() => new Response('bad gateway', { status: 502 }));
  await assert.rejects(api.resumeExpertChat('/api', { traceId: 't9' }));
  assert.equal('Last-Event-ID' in calls[0].options.headers, false);
});

test('历史查询带同一 sessionId', async () => {
  stubFetch(() => json({ code: 200, data: { list: [{ nid: 'x' }] } }));
  const rows = await api.fetchRecentHistory('/api', { fromUserNid: 'u', toUserNid: 'a', sessionId: 'S123456789' });
  assert.equal(calls[0].body.sessionId, 'S123456789');
  assert.deepEqual(rows, [{ nid: 'x' }]);
  await assert.rejects(api.fetchRecentHistory('/api', { fromUserNid: 'u', toUserNid: 'a' }), /sessionId/);
});

test('模型清单只返回可见模型', async () => {
  stubFetch(() => json({ code: 200, data: { models: [
    { modelName: 'm1', alias: '模型一', visible: true }, { modelName: 'm2', visible: false }, { alias: '无名' },
  ] } }));
  const list = await api.fetchModelList('/api', 'a1');
  assert.equal(calls[0].url, '/api/chatim/v1/robot/model/properties?version=v5&appCode=a1');
  assert.deepEqual(list, [{ value: 'm1', label: '模型一' }]);
});
