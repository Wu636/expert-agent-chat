import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyFrame,
  businessProgressForTool,
  buildBlocks,
  currentBusinessProgress,
  createReply,
  createResumeMerger,
  mapHistoryRows,
  pendingForm,
  reconcileAnswer,
  replyText,
} from '../assets/js/turn.js';

const NOW = Date.UTC(2026, 11, 22, 5, 20, 50);
const CREATED = '2026-12-22 13:20:43';

const frame = (event, extra = {}) => ({ event, id: '', data: { event, agentName: '网页专家', ...extra } });
const reason = (text) => frame('REASONING', { text });
const answer = (text, isAdditional, extra) => frame('ANSWER', { text, isAdditional, ...extra });
const tool = (id, name = `工具${id}`, isAdditional = false) =>
  frame('TOOL_REQUEST', { isAdditional, data: { id, name, input: { command: 'cat /app/secret' }, content: '{"path":"/app/secret"}' } });
const formParams = (extra = {}) => ({
  formId: 'F1', traceId: 't1', title: '表单', createdAt: CREATED,
  fields: [{ question: '对象', type: 'RADIO', options: ['老师', '学生'], hasOtherOption: false, defaultValue: '老师' }],
  ...extra,
});
const confirmEvent = (parameters) => frame('FUNCTION_EVENT', { data: { functionName: 'user_confirm', parameters, signallingType: 'CARD' } });

const feed = (msg, frames, extra = {}) => {
  frames.forEach((f) => applyFrame(msg, f, { receivedAt: NOW, live: true, ...extra }));
  return msg;
};
const run = (frames) => feed(createReply({ id: 'a1', senderName: '占位' }), frames);
const shape = (msg) => buildBlocks(msg).map((b) => b.kind);
const items = (msg) => buildBlocks(msg).flatMap((b) => b.items || []);
const toolIds = (msg) => items(msg).map((i) => i.id);

/* ---------- 实时归并 ---------- */

test('ANSWER 仅在 isAdditional=true 时追加，否则新增一段，绝不覆盖前文', () => {
  const msg = run([answer('第一', false), answer('段', true), answer('第二段', false)]);
  assert.deepEqual(buildBlocks(msg).map((b) => [b.kind, b.text]), [['answer', '第一段'], ['answer', '第二段']]);
  assert.equal(replyText(msg), '第一段\n\n第二段');
});

test('同一段过程内的思考与工具分别归并；其后的 ANSWER 另起一段', () => {
  const msg = run([reason('甲'), tool('1'), reason('乙'), tool('2'), answer('答', true), reason('丙')]);
  assert.deepEqual(shape(msg), ['reason', 'tools', 'answer', 'reason']);
  assert.equal(buildBlocks(msg)[0].text, '甲\n乙');
  assert.deepEqual(toolIds(msg), ['1', '2']);
});

test('工具行只保留名称与状态，不保存参数；隐藏「询问用户」；按 id 去重', () => {
  const msg = run([tool('1', '执行命令'), tool('2', '写入文件', true), tool('2', '写入文件', true)]);
  assert.deepEqual(items(msg).map((i) => [i.name, i.state]), [['执行命令', 'running'], ['写入文件', 'running']]);
  feed(msg, [reason('ok'), tool('3', '询问用户')]);
  assert.deepEqual(items(msg).map((i) => i.state), ['done', 'done']);
  assert.doesNotMatch(JSON.stringify(msg.log), /secret|command/);
});

test('工具名称只映射为业务进度，不把命令参数或技术路径带到界面模型', () => {
  assert.equal(businessProgressForTool('技能文件理解中'), '正在核对任务要求');
  assert.equal(businessProgressForTool('读取文件'), '正在阅读相关材料');
  assert.equal(businessProgressForTool('写入文件'), '正在整理交付文件');
  assert.equal(businessProgressForTool('publish_task'), '正在发布训练任务');
  assert.equal(businessProgressForTool('执行命令'), '正在处理当前任务');
  assert.equal(businessProgressForTool('查询发布状态'), '正在处理当前任务');
  assert.equal(businessProgressForTool('cat /app/secret'), '正在处理当前任务');
  assert.doesNotMatch(JSON.stringify(run([tool('x', '执行命令')])), /app\/secret/);
});

test('统一的执行命令按已知脚本名映射业务阶段，未知脚本不猜测', () => {
  const script = (command) => frame('TOOL_REQUEST', {
    data: { id: 'script-1', name: '执行命令', input: { command } },
  });
  const injected = run([script('python3 scripts/inject_basic.py course task')]);
  assert.equal(injected.log[0].progress, '正在写入训练阶段');
  assert.doesNotMatch(JSON.stringify(injected.log), /inject_basic|course task|python3/);
  const unknown = run([script('python3 scripts/unknown.py --config config.md')]);
  assert.equal(unknown.log[0].progress, '正在处理当前任务');
});

test('制作网页时的常见命令也能看出进展，参数里的同名文字不会误判', () => {
  const progress = (command) => businessProgressForTool('执行命令', command);
  const lookup = `echo '{"course_name":"数据法学","keyword":"个人信息"}' | python3 scripts/course_lookup.py`;
  assert.equal(progress(lookup), '正在查找课程资料');
  assert.equal(progress(`cd /app/skills/course-knowledge-search && ${lookup}`), '正在查找课程资料');
  assert.equal(progress(`printf '%s' '{}' | python3 scripts/course_lookup.py 2>&1 | head -40`), '正在查找课程资料');
  assert.equal(progress('python3 scripts/__main__.py --action generate_multimodal_image --prompt "夜晚的办公室"'), '正在生成网页配图');
  assert.equal(progress('cd output/demo-1 && python3 checks2.py'), '正在检查网页效果');
  assert.equal(progress('cd /app && python3 -c "\nfrom tools.out_service.workspace import import_local_file\nprint(1)"'), '正在准备演示链接');
  assert.equal(businessProgressForTool('编辑文件'), '正在整理交付文件');
  for (const command of [`echo 'python3 scripts/course_lookup.py'`, `echo x | cat scripts/course_lookup.py`,
    'python3 scripts/__main__.py --action other --prompt "generate_multimodal_image"', 'cat checks.py',
    `echo 'a' | python3 scripts/publish_pro.py course task --dry-run`]) {
    assert.equal(progress(command), '正在处理当前任务', command);
  }
});

test('认不出的步骤带上序号，长任务里能看出还在推进；已经动手后不再说在分析需求', () => {
  const msg = run([reason('想')]);
  assert.equal(currentBusinessProgress(msg), '正在分析任务需求');
  feed(msg, [tool('1', '读取文件')]);
  assert.equal(currentBusinessProgress(msg), '正在阅读相关材料');
  feed(msg, [tool('2'), tool('3')]);
  assert.equal(currentBusinessProgress(msg), '正在处理当前任务（第 3 步）');
  feed(msg, [reason('再想')]);
  assert.equal(currentBusinessProgress(msg), '正在考虑下一步');
});

test('脚本引用、状态查询和预演不显示为发布，明确执行时只表示进行中', () => {
  for (const command of ['cat scripts/publish_basic.py', 'python3 unknown.py --file publish_pro.py',
    'python3 scripts/publish_pro.py course task --dry-run', 'python3 scripts/publish_basic.py status',
    'echo python3 scripts/publish_pro.py course task']) {
    assert.equal(businessProgressForTool('执行命令', command), '正在处理当前任务', command);
  }
  assert.equal(businessProgressForTool('执行命令', 'python3 scripts/publish_basic.py course task'), '正在发布训练任务');
  assert.equal(businessProgressForTool('执行命令', 'python3 scripts/planner.py init design.json'), '正在规划训练流程');
  assert.equal(businessProgressForTool('执行命令', 'python3 scripts/planner.py check design.json plan.json'), '正在核对训练方案');
});

test('仅最新一批工具显示进行中；停止与断线时如实标注', () => {
  const msg = run([tool('1'), tool('2')]);
  assert.deepEqual(items(msg).map((i) => i.state), ['done', 'running']);
  msg.status = 'stopped';
  assert.equal(items(msg)[1].state, 'stopped');
  msg.status = 'disconnected';
  assert.equal(items(msg)[1].state, 'unknown');
});

test('user_confirm 生成待答表单，重复 formId 忽略，其他 functionName 忽略', () => {
  const msg = run([
    frame('FUNCTION_EVENT', { data: { functionName: 'OPEN_SIDEBAR', parameters: {} } }),
    confirmEvent(formParams()),
    confirmEvent(formParams()),
  ]);
  assert.equal(shape(msg).filter((k) => k === 'form').length, 1);
  assert.equal(pendingForm(msg).formId, 'F1');
});

test('HEALTH_CHECK、REASON_REFERENCE 与坏帧不算实质事件，也不决定专家身份', () => {
  const msg = createReply({ id: 'a1' });
  const bad = { event: 'ANSWER', id: '', data: { text: '{"te', malformed: true } };
  for (const f of [frame('HEALTH_CHECK'), frame('REASON_REFERENCE', { agentName: 'AGI比特君', data: { type: 'AGENT', data: [] } }), bad]) {
    assert.equal(applyFrame(msg, f, { receivedAt: NOW, live: true }).substantive, false);
  }
  assert.equal(msg.agentName, '');
  feed(msg, [answer('x', false, { agentAvatar: 'https://example.com/a.png' })]);
  assert.equal(msg.agentName, '网页专家');
  assert.equal(msg.agentAvatar, 'https://example.com/a.png');
});

test('头像地址只接受 http(s)', () => {
  assert.equal(run([answer('x', false, { agentAvatar: 'javascript:alert(1)' })]).agentAvatar, '');
});

test('参考资料取自 refResources，只保留安全链接', () => {
  const msg = run([frame('ALL_FINISHED', { data: { refResources: [
    { title: '教材', previewUrl: 'https://example.com/a' },
    { title: '坏链接', previewUrl: 'javascript:alert(1)' },
  ] } })]);
  assert.deepEqual(msg.refs, [{ title: '教材', url: 'https://example.com/a' }, { title: '坏链接', url: '' }]);
});

/* ---------- 续接：回放是尾部窗口 ---------- */

const resume = (msg, frames) => {
  const merger = createResumeMerger(msg);
  frames.forEach((f) => merger.apply(f, { receivedAt: NOW, live: false }));
  return msg;
};

const LONG_A = '第一段思考内容，先梳理课程目标与学生基础情况。';
const LONG_B = '第二段思考内容，确定四个场景与两处分支选择。';

test('完整回放：内容不重复', () => {
  const frames = [reason('想一想'), tool('1'), answer('前半', false)];
  const msg = resume(run(frames), [...frames, answer('后半', true)]);
  assert.equal(replyText(msg), '前半后半');
  assert.deepEqual(toolIds(msg), ['1']);
  assert.deepEqual(shape(msg), ['reason', 'tools', 'answer']);
});

test('窗口回放以工具为锚点：早先的回答与工具保留', () => {
  const msg = run([reason(LONG_A), answer('输入文件路径没对上，重新生成。', false), tool('1'), tool('2'), reason(LONG_B)]);
  resume(msg, [tool('2'), reason(LONG_B), answer('生成完成', false)]);
  assert.equal(replyText(msg), '输入文件路径没对上，重新生成。\n\n生成完成');
  assert.deepEqual(toolIds(msg), ['1', '2']);
  assert.ok(!shape(msg).includes('gap'));
});

test('窗口从一段文字中间开始时按文字重叠拼接', () => {
  const msg = run([tool('1'), reason(LONG_A + LONG_B)]);
  resume(msg, [reason(LONG_B.slice(3) + '然后生成配图。'), tool('2')]);
  assert.equal(buildBlocks(msg).find((b) => b.kind === 'reason').text, LONG_A + LONG_B + '然后生成配图。');
  assert.deepEqual(toolIds(msg), ['1', '2']);
});

test('重叠很短（少于 8 字）也能接上', () => {
  const msg = run([answer('这是已经收到的回答开头部分', false)]);
  resume(msg, [answer('开头部分，以及续接得到的后半部分。', true)]);
  assert.equal(replyText(msg), '这是已经收到的回答开头部分，以及续接得到的后半部分。');
});

test('窗口与已有内容完全不重叠时保留全部并标记缺口', () => {
  const msg = run([reason(LONG_A), tool('1')]);
  resume(msg, [reason('很久之后的另一段思考，已经进入校验阶段。'), tool('9'), answer('完成', false)]);
  assert.deepEqual(shape(msg), ['reason', 'tools', 'gap', 'reason', 'tools', 'answer']);
  assert.deepEqual(toolIds(msg), ['1', '9']);
});

test('重播尚未追上时不改动已显示内容', () => {
  const msg = run([reason(LONG_A), tool('1'), reason(LONG_B), tool('2'), answer('已经显示的回答', false)]);
  const before = JSON.stringify(msg.log);
  const merger = createResumeMerger(msg);
  for (const f of [reason(LONG_A.slice(5)), tool('1'), reason(LONG_B), tool('2'), answer('已经显示', false)]) {
    merger.apply(f, { receivedAt: NOW, live: false });
    assert.equal(JSON.stringify(msg.log), before);
  }
  merger.apply(answer('的回答', true), { receivedAt: NOW, live: false });
  assert.equal(replyText(msg), '已经显示的回答');
});

test('连续两次续接、窗口向后滑动，仍然不丢不重', () => {
  const msg = run([tool('1'), reason(LONG_A), answer('阶段一结论', false), tool('2')]);
  resume(msg, [reason(LONG_A.slice(6)), answer('阶段一结论', false), tool('2'), reason(LONG_B), tool('3')]);
  resume(msg, [tool('3'), answer('最终结果', false)]);
  assert.equal(replyText(msg), '阶段一结论\n\n最终结果');
  assert.deepEqual(toolIds(msg), ['1', '2', '3']);
});

test('续接保留表单作答状态，重播同一 formId 不会变回待答', () => {
  const msg = run([answer('先问一下你的选择', false), confirmEvent(formParams())]);
  Object.assign(pendingForm(msg), { status: 'submitted', answers: ['学生'] });
  resume(msg, [answer('先问一下你的选择', false), confirmEvent(formParams()), answer('收到，开始生成', false)]);
  assert.deepEqual(shape(msg), ['answer', 'form', 'answer']);
  const { form } = buildBlocks(msg)[1];
  assert.deepEqual([form.status, form.answers], ['submitted', ['学生']]);
});

test('表单之后还有内容，说明平台已继续，表单不可再答', () => {
  const late = createReply({ id: 'a2' });
  const opts = { receivedAt: NOW + 600000, live: false };
  applyFrame(late, confirmEvent(formParams()), opts);
  applyFrame(late, answer('按默认继续', false), opts);
  assert.equal(buildBlocks(late)[0].form.status, 'expired');
  assert.equal(pendingForm(late), null);
});

test('缺少 id 的工具事件不会让续接合并卡住', () => {
  const noId = () => frame('TOOL_REQUEST', { data: { name: '执行命令' } });
  const msg = run([answer('先说明一下。', false), reason(LONG_A), noId(), reason(LONG_B)]);
  // 回放窗口从中途开始，按位置生成的序号会与原流不同
  resume(msg, [reason(LONG_A.slice(4)), noId(), reason(LONG_B), answer('新的结果', false)]);
  assert.equal(replyText(msg), '先说明一下。\n\n新的结果');
  assert.equal(items(msg).length, 1);
});

test('重复出现的长句不会造成错位拼接', () => {
  const line = '接下来检查页面在手机上的排版是否正常，并确认按钮大小与间距都符合预期效果。';
  const whole = `开头。${line}中段内容一。${line}中段内容二。`;
  const msg = run([reason(whole)]);
  resume(msg, [reason(`${line}中段内容一。${line}中段内容二。继续处理图片。`)]);
  assert.equal(buildBlocks(msg)[0].text, `${whole}继续处理图片。`);
});

test('回放以很短的残句开头时不会错配并丢掉全部续接内容', () => {
  const msg = run([reason(LONG_A), tool('1')]);
  resume(msg, [reason('。'), tool('9'), answer('完成', false)]);
  assert.equal(replyText(msg), '完成');
  assert.deepEqual(toolIds(msg), ['1', '9']);
  assert.ok(shape(msg).includes('gap'));
});

test('很短的残句且没有任何锚点时先不改动，连接结束后补上新回答', () => {
  const msg = run([reason(LONG_A), tool('1')]);
  const merger = createResumeMerger(msg);
  for (const f of [reason('。'), answer('最后的结论', false)]) {
    merger.apply(f, { receivedAt: NOW, live: false });
  }
  assert.equal(replyText(msg), '');
  merger.finish();
  assert.equal(replyText(msg), '最后的结论');
  assert.deepEqual(toolIds(msg), ['1']);
  assert.deepEqual(shape(msg), ['reason', 'tools', 'gap', 'answer']);
});

test('连接结束时回放没有新内容则 finish 不改动', () => {
  const msg = run([reason(LONG_A), tool('1'), answer('已有回答', false)]);
  const before = JSON.stringify(msg.log);
  const merger = createResumeMerger(msg);
  merger.apply(answer('已有回答', false), { receivedAt: NOW, live: false });
  merger.finish();
  assert.equal(JSON.stringify(msg.log), before);
});

test('历史行缺少 traceId 时取表单里的 traceId', () => {
  const [msg] = history([{ ...formRow(), traceId: undefined }]);
  assert.equal(msg.traceId, 't1');
});

test('历史正文是超集时用它补全被截掉的部分，否则不动', () => {
  const msg = run([answer('的后半部分', false)]);
  assert.equal(reconcileAnswer(msg, '无关内容无关内容'), false);
  assert.equal(reconcileAnswer(msg, '完整回答的后半部分'), true);
  assert.equal(replyText(msg), '完整回答的后半部分');
  assert.equal(reconcileAnswer(msg, '完整回答的后半部分'), false);
});

/* ---------- 历史还原 ---------- */

const resource = (kind, sortOrder, event, field = 'agentMsgType') => ({
  [field]: kind, sortOrder, agentExtraData: JSON.stringify(event.data),
});
const robotRow = (resources, extra = {}) => ({
  nid: 'r1', msgType: 'ROBOT_ANSWER', fromUserNid: 'as', msgText: '', createTime: '2026-12-22 13:20:44', traceId: 't1', resources, ...extra,
});
const userRow = { nid: 'u1', msgType: 'TEXT', fromUserNid: 'me', msgText: '问题', createTime: '2026-12-22 13:20:40' };
const history = (rows, extra) => mapHistoryRows(rows, { fromUserNid: 'me', now: NOW, ...extra });
const formRow = () => robotRow([resource('FUNCTION_EVENT', 1, confirmEvent(formParams()))]);

test('历史还原：msgText 为空的未提交表单保留且可作答（两种资源类型字段都认）', () => {
  for (const field of ['agentMsgType', 'resourceType']) {
    const list = history([robotRow([resource('FUNCTION_EVENT', 1, confirmEvent(formParams()), field)]), userRow]);
    assert.deepEqual(list.map((m) => m.role), ['user', 'assistant']);
    const form = pendingForm(list[1]);
    assert.equal(form.status, 'pending');
    assert.equal(form.restored, true);
    assert.equal(list[1].traceId, 't1');
  }
});

test('历史还原：超过 120 秒的未提交表单标为已超时，已暂停过的除外', () => {
  const [late] = history([formRow()], { now: NOW + 600000 });
  assert.equal(buildBlocks(late)[0].form.status, 'expired');
  assert.equal(pendingForm(late), null);
  const [paused] = history([formRow()], { now: NOW + 600000, restoreForm: (form) => { form.pause = 'paused'; } });
  assert.equal(pendingForm(paused).status, 'pending');
});

test('历史还原：之后已有回答、或本页处理过的表单不可再答', () => {
  const [msg] = history([robotRow([
    resource('ANSWER', 2, answer('后续', false)),
    resource('FUNCTION_EVENT', 1, confirmEvent(formParams())),
  ], { msgText: '后续' })]);
  assert.deepEqual(shape(msg), ['form', 'answer']);
  assert.equal(buildBlocks(msg)[0].form.status, 'closed');
  const [handled] = history([formRow()], { restoreForm: (form) => { form.status = 'submitted'; form.answers = ['学生']; } });
  assert.equal(buildBlocks(handled)[0].form.status, 'submitted');
});

test('历史还原：只有 msgText 的普通记录照旧显示，空行丢弃', () => {
  const list = history([robotRow([], { msgText: '旧回答' }), robotRow([], { nid: 'r2' })]);
  assert.equal(list.length, 1);
  assert.equal(replyText(list[0]), '旧回答');
});
