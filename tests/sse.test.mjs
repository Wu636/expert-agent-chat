import test from 'node:test';
import assert from 'node:assert/strict';
import { createSseParser } from '../assets/js/sse.js';

function parse(chunks) {
  const out = [];
  const parser = createSseParser((frame) => out.push(frame));
  chunks.forEach((chunk) => parser.push(chunk));
  parser.end();
  return out;
}

const chunked = (text, size) =>
  Array.from({ length: Math.ceil(text.length / size) }, (_, i) => text.slice(i * size, (i + 1) * size));

test('任意切分位置下都能解析事件、数据与 id', () => {
  const text =
    'id: 7\r\nevent: ANSWER\r\ndata: {"text":"你好"}\r\n\r\n: ping\n\nevent:ALL_FINISHED\rdata:{}\r\r';
  for (let size = 1; size <= text.length; size += 1) {
    const frames = parse(chunked(text, size));
    assert.deepEqual(frames.map((f) => [f.event, f.id]), [['ANSWER', '7'], ['ALL_FINISHED', '']], `size=${size}`);
    assert.equal(frames[0].data.text, '你好');
  }
});

test('多行 data 拼接，流尾没有空行也会派发', () => {
  const frames = parse(['event: ANSWER\ndata: {"text":\ndata: "a"}']);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].data.text, 'a');
});

test('[DONE] 视为完成，非 JSON 数据保留为文本，缺省事件名取 data.event', () => {
  const frames = parse(['data: {"event":"REASONING","text":"x"}\n\ndata: oops\n\ndata: [DONE]\n\n']);
  assert.deepEqual(frames.map((f) => f.event), ['REASONING', 'message', 'ALL_FINISHED']);
  assert.equal(frames[1].data.text, 'oops');
});
