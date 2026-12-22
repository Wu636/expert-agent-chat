// 用真实录制事件核对解析器与归并逻辑；录制目录只读，不存在时跳过。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createSseParser } from '../assets/js/sse.js';
import { applyFrame, buildBlocks, createReply, createResumeMerger, pendingForm, replyText } from '../assets/js/turn.js';

const DIR = process.env.SSE_RECORDINGS ||
  fileURLToPath(new URL('../../../polymas_v5/online_e2e/reports/html-expert-boundary-20261222/', import.meta.url));
const files = fs.existsSync(DIR) ? fs.readdirSync(DIR).filter((f) => f.endsWith('.jsonl')).sort() : [];

function load(file) {
  const lines = fs.readFileSync(`${DIR.replace(/\/$/, '')}/${file}`, 'utf8').split('\n').filter((l) => l.trim());
  const records = [];
  for (const line of lines.slice(1)) {
    try { records.push(JSON.parse(line)); } catch { /* 正在写入的半行 */ }
  }
  return records;
}

function replay(file) {
  const records = load(file);
  const text = records
    .map((r) => `${r.id ? `id: ${r.id}\n` : ''}event: ${r.event}\ndata: ${typeof r.data === 'string' ? r.data : JSON.stringify(r.data)}\n\n`)
    .join('');
  const msg = createReply({ id: 'x', senderName: '', avatarUrl: '' });
  let substantive = 0;
  const parser = createSseParser((frame) => {
    if (applyFrame(msg, frame, { receivedAt: Date.now(), live: true }).substantive) substantive += 1;
  });
  for (let i = 0; i < text.length; i += 997) parser.push(text.slice(i, i + 997));
  parser.end();
  return { msg, substantive, records };
}

test('全部录制都能回放，工具参数与服务器路径不进入消息状态', { skip: !files.length }, () => {
  for (const file of files) {
    const { msg } = replay(file);
    const tools = msg.log.filter((item) => item.t === 'tool');
    assert.doesNotMatch(JSON.stringify(tools), /\/app\/working|"command"|"input"/, file);
    assert.ok(tools.every((i) => i.name !== '询问用户'), file);
  }
});

const has = (name) => files.includes(name);

test('录制：触发表单后处于待答状态', { skip: !has('form-触发表单.jsonl') }, () => {
  const { msg } = replay('form-触发表单.jsonl');
  assert.equal(pendingForm(msg).fields[0].question, '演示对象是谁？');
});

test('录制：提交后返回正常回答', { skip: !has('form-31秒后提交.jsonl') }, () => {
  assert.equal(replyText(replay('form-31秒后提交.jsonl').msg), '你选的是：学生。');
});

test('录制：重复或迟到提交只有心跳，没有任何实质事件', { skip: !has('form-重复提交.jsonl') }, () => {
  const { msg, substantive } = replay('form-重复提交.jsonl');
  assert.equal(substantive, 0);
  assert.equal(buildBlocks(msg).length, 0);
});

// 续接录制文件会被覆盖，只断言不变量：不重复、已见内容不丢、重播里的回答都在。
for (const file of files.filter((f) => f.endsWith('-续接.jsonl'))) {
  const origin = file.replace('-续接', '');
  test(`录制续接：${file} 合并后不重复、不丢已见内容`, { skip: !has(origin) }, () => {
    const { msg } = replay(origin);
    const toolIds = (m) => m.log.filter((i) => i.t === 'tool').map((i) => i.id);
    const squash = (t) => t.replace(/\s/g, '');
    const before = { tools: toolIds(msg), answers: msg.log.filter((i) => i.t === 'answer').map((i) => squash(i.text)) };
    const merger = createResumeMerger(msg);
    for (const record of load(file)) {
      const data = typeof record.data === 'string' ? JSON.parse(record.data) : record.data;
      merger.apply({ event: record.event, data, id: record.id || '' }, { receivedAt: Date.now(), live: false });
    }
    const after = toolIds(msg);
    assert.equal(new Set(after).size, after.length, '工具不重复');
    assert.ok(before.tools.every((id) => after.includes(id)), '已见工具保留');
    const text = squash(replyText(msg));
    assert.ok(before.answers.every((a) => text.includes(a)), '已见回答保留');
    const replayed = load(file)
      .filter((r) => r.event === 'ANSWER')
      .map((r) => (typeof r.data === 'string' ? JSON.parse(r.data) : r.data).text || '')
      .join('');
    assert.ok(text.includes(squash(replayed).slice(-200)), '重播的回答结尾存在');
  });
}
