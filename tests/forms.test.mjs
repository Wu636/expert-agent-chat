import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FORM_TIMEOUT_POLICY,
  applySuggestion,
  buildConfirmPayload,
  createForm,
  fieldError,
  firstInvalidField,
  formAnswer,
  formatCountdown,
  isExpired,
  parseServerTime,
  remainingMs,
} from '../assets/js/forms.js';

const CREATED = '2026-12-22 13:20:43';
const CREATED_MS = Date.UTC(2026, 11, 22, 5, 20, 43);

const params = () => ({
  formId: 'F1',
  traceId: '123',
  title: '配置',
  createdAt: CREATED,
  extra: 'keep',
  fields: [
    { question: '单选', type: 'RADIO', options: ['甲', '乙'], hasOtherOption: true, defaultValue: '甲' },
    { question: '多选', type: 'CHECKBOX', options: ['a', 'b, c', 'd'], hasOtherOption: true, defaultValue: 'b, c' },
    { question: '文字', type: 'TEXT', options: null, hasOtherOption: false, defaultValue: '默认文字' },
  ],
});

const live = () => createForm(params(), { receivedAt: CREATED_MS + 500, live: true });

test('createdAt 按北京时间（+08:00）解析，与浏览器时区无关', () => {
  assert.equal(parseServerTime(CREATED), CREATED_MS);
  assert.equal(parseServerTime('2026-12-22T13:20:43+08:00'), CREATED_MS);
  assert.equal(parseServerTime('乱码'), null);
  assert.equal(parseServerTime(undefined), null);
});

test('答案序列化：单选其他、多选按选项顺序用 ", " 连接、文字去首尾空格', () => {
  const form = live();
  const [radio, box, text] = form.drafts;
  radio.otherOn = true;
  radio.other = ' 自定义 ';
  box.selected = ['d', 'a'];
  box.otherOn = true;
  box.other = '其它内容';
  text.text = '  补充  ';
  assert.deepEqual(
    form.fields.map((f, i) => formAnswer(f, form.drafts[i])),
    ['自定义', 'a, d, 其它内容', '补充'],
  );
});

test('必填校验：单选与多选必填，其他需填内容，文字选填', () => {
  const form = live();
  assert.equal(firstInvalidField(form).index, 0);
  form.drafts[0].selected = ['甲'];
  assert.equal(firstInvalidField(form).index, 1);
  form.drafts[1].otherOn = true;
  assert.match(fieldError(form.fields[1], form.drafts[1]), /其他/);
  form.drafts[1].other = 'x';
  assert.equal(firstInvalidField(form), null);
});

test('采用建议：匹配选项（含逗号的选项整项匹配）、无匹配时落到其他', () => {
  const form = live();
  form.fields.forEach((f, i) => applySuggestion(f, form.drafts[i]));
  assert.deepEqual(form.fields.map((f, i) => formAnswer(f, form.drafts[i])), ['甲', 'b, c', '默认文字']);
  const odd = createForm(
    { ...params(), fields: [{ question: 'q', type: 'RADIO', options: ['甲'], hasOtherOption: true, defaultValue: '丙' }] },
    { receivedAt: CREATED_MS, live: true },
  );
  applySuggestion(odd.fields[0], odd.drafts[0]);
  assert.equal(formAnswer(odd.fields[0], odd.drafts[0]), '丙');
});

test('confirm 请求体保留原 parameters，autoFill 恒为 false', () => {
  const form = live();
  form.drafts[0].selected = ['乙'];
  form.drafts[1].selected = ['a'];
  const body = buildConfirmPayload(form);
  assert.equal(body.formId, 'F1');
  assert.equal(body.traceId, '123');
  assert.equal(body.title, '配置');
  assert.equal(body.createdAt, CREATED);
  assert.equal(body.extra, 'keep');
  assert.equal(body.autoFill, false);
  assert.deepEqual(body.fields, [
    { question: '单选', type: 'RADIO', answer: '乙' },
    { question: '多选', type: 'CHECKBOX', answer: 'a' },
    { question: '文字', type: 'TEXT', answer: '' },
  ]);
});

test('所有字段都带 answer 键才算已提交，空字符串也算', () => {
  const answered = params();
  answered.fields = answered.fields.map((f) => ({ ...f, answer: '' }));
  const form = createForm(answered, { receivedAt: CREATED_MS, live: false });
  assert.equal(form.status, 'submitted');
  assert.deepEqual(form.answers, ['', '', '']);
  assert.equal(live().status, 'pending');
});

test('倒计时 120 秒；暂停中或已暂停不算超时', () => {
  assert.equal(FORM_TIMEOUT_POLICY.countdownMs, 120000);
  const form = live();
  assert.equal(remainingMs(form, CREATED_MS + 30000), 90000);
  assert.equal(isExpired(form, CREATED_MS + 119999), false);
  assert.equal(isExpired(form, CREATED_MS + 120000), true);
  for (const pause of ['pausing', 'paused']) {
    form.pause = pause;
    assert.equal(isExpired(form, CREATED_MS + 500000), false);
  }
  form.pause = 'failed';
  assert.equal(isExpired(form, CREATED_MS + 500000), true);
  form.status = 'submitting';
  assert.equal(isExpired(form, CREATED_MS + 500000), false);
});

test('实时收到时若本机时钟明显偏差则按接收时刻计时；历史还原只信 createdAt', () => {
  const skewedNow = CREATED_MS + 3600000;
  const fresh = createForm(params(), { receivedAt: skewedNow, live: true });
  assert.equal(remainingMs(fresh, skewedNow), 120000);
  const restored = createForm(params(), { receivedAt: skewedNow, live: false });
  assert.equal(isExpired(restored, skewedNow), true);
  const noTime = createForm({ ...params(), createdAt: '' }, { receivedAt: skewedNow, live: false });
  assert.equal(remainingMs(noTime, skewedNow), null);
  assert.equal(isExpired(noTime, skewedNow), false);
});

test('倒计时显示为 m:ss', () => {
  assert.equal(formatCountdown(120000), '2:00');
  assert.equal(formatCountdown(61001), '1:02');
  assert.equal(formatCountdown(-5), '0:00');
});
