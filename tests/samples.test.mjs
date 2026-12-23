import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { firstBlank, normalizeLibrary, samplePrompt } from '../assets/js/samples.js';

const raw = JSON.parse(readFileSync(new URL('../assets/data/samples.json', import.meta.url), 'utf8'));

test('正式样例库可以完整读入，缩略图都在', () => {
  const library = normalizeLibrary(raw);
  assert.equal(library.expertNid, raw.expertNid);
  assert.equal(library.samples.length, raw.samples.length);
  assert.equal(library.prompts.length, raw.prompts.length);
  library.samples.forEach((s) => readFileSync(new URL(`../${s.thumb}`, import.meta.url)));
});

test('参考样例的提示词写明样例名和玩法，并留出要填的空', () => {
  const text = samplePrompt({ title: '夜雨', play: '沉浸叙事' });
  assert.match(text, /参考样例《夜雨》的沉浸叙事玩法/);
  assert.match(text, /课程：____/);
  assert.match(text, /知识点：____/);
});

test('提示词按课程名称找课，不要求填写课程 ID', () => {
  const texts = [samplePrompt({ title: '夜雨', play: '沉浸叙事' }), ...raw.prompts.map((p) => p.text)];
  texts.forEach((text) => assert.doesNotMatch(text, /课程\s*ID/i));
  assert.ok(raw.prompts.some((p) => p.text.includes('课程名称：____')));
});

test('定位第一个要填的空，没有空时返回末尾', () => {
  assert.deepEqual(firstBlank('课程：____\n知识点：____'), [3, 7]);
  assert.deepEqual(firstBlank('没有空'), [3, 3]);
});

test('丢弃链接不在 apps.polymas.com 或编号不合法的条目', () => {
  const ok = raw.samples[0];
  const library = normalizeLibrary({
    ...raw,
    samples: [
      ok,
      { ...ok, link: 'https://evil.example/x' },
      { ...ok, link: 'javascript:alert(1)' },
      { ...ok, id: '../../secret' },
    ],
  });
  assert.deepEqual(library.samples.map((s) => s.id), [ok.id]);
});

test('结构不对时返回空，页面沿用通用快捷问题', () => {
  assert.equal(normalizeLibrary(null), null);
  assert.equal(normalizeLibrary({ expertNid: 'x' }), null);
});
