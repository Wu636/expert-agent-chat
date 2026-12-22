import { DEFAULT_API_BASE as api } from './config.js';
import { fetchAssistantConfig, fetchCurrentUser, streamExpertChat } from './expert-api.js';
import { FIXED, prepareQuestion, resolveCourse, readEvidence, verifyIdentity } from './course.js';
import { conversationKey, getSessionId } from './session.js';

const el = id => document.getElementById(id);
let course = null;
let account = '';
let busy = false;
let invalid = false;
let controller;
let revision = 0;

function update() {
  const locked = busy || invalid || !account;
  el('course').disabled = locked;
  el('lookup').querySelector('button').disabled = locked;
  el('ask').disabled = locked || !course;
  el('send').disabled = el('ask').disabled || !el('ask').value.trim();
}
function notice(text, error = false) {
  el('status').classList.toggle('error', error);
  el('status').textContent = text;
}
function resetReview() {
  el('review').hidden = true;
  el('answer').replaceChildren();
  el('refs').replaceChildren();
}
function resetCourse() {
  course = null;
  el('ask').value = '';
  resetReview();
  el('summary').textContent = '';
  update();
}
function lock() {
  invalid = true;
  controller?.abort();
  resetCourse();
  el('course').value = '';
  el('identity').textContent = '请刷新后重新核对身份';
  notice('账号、教师权限或连接已变化，旧内容已清空。请刷新页面。', true);
  document.querySelector('main').hidden = false;
}
async function checkAccount() {
  try {
    const user = await fetchCurrentUser(api);
    verifyIdentity(user, account);
    if (invalid) return false;
    account = user.userNid;
    el('identity').textContent = user.realName;
    return true;
  } catch {
    lock();
    return false;
  }
}
async function run(action) {
  if (busy || invalid) return;
  busy = true;
  update();
  try {
    if (await checkAccount()) await action();
  } catch (e) {
    if (await checkAccount()) {
      resetCourse();
      notice(e.message || '连接中断，请核对账号和课程。',true);
    }
  } finally {
    busy = false;
    update();
  }
}

const main = document.querySelector('main');
function conceal() {
  revision++;
  main.hidden = true;
}
async function restore() {
  const now = ++revision;
  main.hidden = true;
  const previous = course;
  if (!invalid && await checkAccount() && previous && !invalid) {
    try {
      const fresh = await resolveCourse(previous.courseId, undefined, account);
      if (['term','role','kb','courseAssistant','courseName'].some(k => fresh[k] !== previous[k]))
        throw new Error('课程状态已变化');
    } catch {
      if (course === previous && !invalid) {
        resetCourse();
        controller?.abort();
        notice('无法重新确认本课权限，已清空材料。',true);
      }
    }
  }
  if (now === revision && !document.hidden) main.hidden = false;
}
window.addEventListener('pagehide',conceal);
window.addEventListener('pageshow',e => { if (e.persisted) restore(); });
window.addEventListener('focus',() => { if (account && !document.hidden) restore(); });
document.addEventListener('visibilitychange',() => document.hidden ? conceal() : restore());

el('course').addEventListener('input', () => {
  resetCourse();
  notice('请核对新课程。');
});
el('ask').addEventListener('input', update);
el('lookup').addEventListener('submit', e => {
  e.preventDefault();
  run(async () => {
    resetCourse();
    notice('正在校验身份、课程和库的对应关系…');
    const value = await resolveCourse(el('course').value, undefined, account);
    if (invalid) return;
    course = value;
    el('summary').textContent = [course.courseName,course.term && '学期 ' + course.term,course.count + ' 条库内资源'].filter(Boolean).join('　·　');
    notice('已核对课程角色和知识库。将由固定专家按本课权限检索。');
  });
});
el('question').addEventListener('submit', e => {
  e.preventDefault();
  if (!course || el('send').disabled) return;
  const selected = course;
  const started = revision;
  const text = el('ask').value;
  run(async () => {
    resetReview();
    notice('正在重新核对登录账号与目标课程…');
    const request = await prepareQuestion(selected, text);
    if (invalid || document.hidden || course !== selected || revision !== started)
      throw new Error('页面或课程权限已变化，未发送提问。请重新核对课程。');
    controller = new AbortController();
    notice('正在等待固定专家检索并核对引用…');
    const proof = {skillRequested:false, otherSearch:false, foreignAgent:false, streamText:''};
    const sessionId = getSessionId(conversationKey(request));
    const result = await streamExpertChat(api, {...request, sessionId, signal:controller.signal, onEvent(ev) {
      if (ev.type === 'courseTool') proof.skillRequested = true;
      if (ev.type === 'otherSearch') proof.otherSearch = true;
      if (ev.type === 'answer') {
        if (ev.agentNid && ev.agentNid !== FIXED.expertNid) proof.foreignAgent = true;
        proof.streamText = (ev.isAdditional ? proof.streamText : '') + ev.text;
      }
    }});
    Object.assign(result,proof);
    if (!await checkAccount()) return;
    const after = await resolveCourse(course.courseId, undefined, account);
    if (invalid || after.kb !== course.kb || after.role !== course.role ||
        after.courseAssistant !== course.courseAssistant || after.term !== course.term)
      throw new Error('目标课程或权限已变化，未展示材料。');
    let verified;
    try {
      verified = await readEvidence(course,result);
    } catch {
      notice(result.terminalEvent === 'ALL_FINISHED'
        ? '未能确认本轮回答与本课引用的一致性，未展示材料。请在固定助教会话中核对。'
        : '本轮未完成，请查看固定助教的历史记录。不会自动重发。',true);
      return;
    }
    const final = await resolveCourse(course.courseId, undefined, account);
    if (invalid || final.role !== course.role || final.kb !== course.kb ||
        final.courseAssistant !== course.courseAssistant || final.term !== course.term)
      throw new Error('目标课程或绑定范围已变化，未展示材料。');
    el('answer').textContent = verified.answer;
    for (const ref of verified.refs) {
      const link = document.createElement('a');
      link.href = ref.link;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = (ref.title || '课程引用') + ' ↗';
      el('refs').append(link);
      if (ref.advice) {
        const idea = document.createElement('p');
        idea.textContent = 'AI 设计建议　' + ref.advice;
        el('refs').append(idea);
      }
    }
    el('review').hidden = false;
    notice('引用已对应本课。选用前请对照原页核实摘录和页码。');
  });
});
run(async () => {
  const host = await fetchAssistantConfig(api,FIXED.assistantNid);
  const expert = host.experts.find(x => x.agentNid === FIXED.expertNid && x.teacherEnabled);
  if (!expert) throw new Error('当前固定助教未启用目标专家。');
  el('route').textContent = host.assistant.name + ' / ' + expert.name + '　·　换课时不切换助教或专家';
});
