import {
  DEFAULT_CONFIG,
  FEATURES,
  LONG_WAIT_HINT_MS,
  RESUME_POLICY,
  buildQueryUrl,
  isValidId,
  resolveConfigFromLocation,
} from './config.js';
import {
  ExpertApiError,
  abandonChat,
  confirmExpertForm,
  createTraceId,
  fetchAssistantConfig,
  fetchCurrentUser,
  fetchModelList,
  fetchRecentHistory,
  pauseConfirmTimer,
  resumeExpertChat,
  streamExpertChat,
} from './expert-api.js';
import { FIXED } from './course.js';
import { createAttachments } from './attachments.js';
import { FORM_TIMEOUT_POLICY, buildConfirmPayload, firstInvalidField, isExpired } from './forms.js';
import { clockLabel, createReplyView, makeEl, renderAvatarInto } from './reply-view.js';
import {
  clearActiveTurn,
  conversationKey,
  getActiveTurn,
  getSessionId,
  isFormPaused,
  recallForm,
  rememberForm,
  rememberPaused,
  renewSessionId,
  saveActiveTurn,
} from './session.js';
import { firstBlank, loadLibrary, samplePrompt } from './samples.js';
import {
  applyFrame,
  currentBusinessProgress,
  createReply,
  createResumeMerger,
  mapHistoryRows,
  pendingForm,
  reconcileAnswer,
  replyText,
} from './turn.js';

const DEFAULT_STARTER_LABEL = '快捷试探问题（只读，不修改线上配置）';
const DEFAULT_STARTER_PROMPTS = [
  '请简单介绍一下你的职责、适用对象以及你可以提供哪些帮助。',
  '在没有课程材料时，你有哪些明确不做的边界？',
  '如果我想让你针对某个具体问题展开分析，我需要提供哪些信息？',
];
const TRAINING_COMMON = [
  {
    label: '根据学校和课程的知识库，设计一份能力训练需求文档。',
    text: '请根据____（学校）《____》课程的知识库，围绕“____”设计一份能力训练需求文档，写清角色、训练环节和评分标准，导出 Word 供我确认。先不搭建训练。',
  },
  {
    label: '按确认的需求文档搭建能力训练，核验后发布到教师课库。',
    text: '请根据我已确认的这份需求文档，在____（学校）《____》课程中搭建能力训练。先核对课程、学期和确认稿；如缺少文档，请先向我索取。核验通过后保存并发布到教师课程库，不向班级发放。',
  },
];
const TRAINING_STARTERS = new Map([
  ['TejRMCbYQw', [...TRAINING_COMMON, {
    label: '围绕一个真实场景，设计一份简短的口语训练方案。',
    text: '请根据____（学校）《____》课程的知识库，围绕“____”设计一份简短的口语训练方案，列出对话角色、各环节开场白和重点词汇。只看方案，先不搭建。',
  }]],
  ['CH0Mnvas2S', [...TRAINING_COMMON, {
    label: '根据学生的不同回答，设计带分支的能力训练流程。',
    text: '请根据____（学校）《____》课程的知识库，围绕“____”设计一份带分支的基础版能力训练流程，说明学生回答达标、遗漏要点或判断错误时分别如何引导、转入哪一关。只看方案，先不搭建。',
  }]],
]);
const TERMINAL = ['ALL_FINISHED', 'ERROR', 'INTERRUPTED'];

const state = {
  config: null,
  user: null,
  assistant: null,
  experts: [],
  library: null,
  templateText: '',
  selectedExpertNid: '',
  searchQuery: '',
  conversations: new Map(),
  modelName: 'Auto',
  autoScrollPinned: true,
  isComposing: false,
};

const els = {
  viewLoading: document.getElementById('viewLoading'),
  viewAuth: document.getElementById('viewAuth'),
  viewWorkbench: document.getElementById('viewWorkbench'),

  authBadge: document.getElementById('authBadge'),
  authTitle: document.getElementById('authTitle'),
  authMessage: document.getElementById('authMessage'),
  btnRetryAuth: document.getElementById('btnRetryAuth'),
  btnAuthSwitchAssistant: document.getElementById('btnAuthSwitchAssistant'),

  drawerBackdrop: document.getElementById('drawerBackdrop'),
  expertSidebar: document.getElementById('expertSidebar'),
  btnOpenSidebar: document.getElementById('btnOpenSidebar'),
  btnCloseSidebar: document.getElementById('btnCloseSidebar'),

  userNameLabel: document.getElementById('userNameLabel'),
  userSchoolLabel: document.getElementById('userSchoolLabel'),
  btnRoleTeacher: document.getElementById('btnRoleTeacher'),
  btnRoleStudent: document.getElementById('btnRoleStudent'),

  assistantAvatarBox: document.getElementById('assistantAvatarBox'),
  assistantNameLabel: document.getElementById('assistantNameLabel'),
  assistantCategoryBadge: document.getElementById('assistantCategoryBadge'),
  assistantCountLabel: document.getElementById('assistantCountLabel'),

  expertSearchInput: document.getElementById('expertSearchInput'),
  btnSelectAutoRouter: document.getElementById('btnSelectAutoRouter'),
  autoRouterAvatarBox: document.getElementById('autoRouterAvatarBox'),
  autoRouterTitle: document.getElementById('autoRouterTitle'),
  expertMatchCount: document.getElementById('expertMatchCount'),
  expertList: document.getElementById('expertList'),

  btnLoadHistory: document.getElementById('btnLoadHistory'),
  btnNewSession: document.getElementById('btnNewSession'),
  btnExportMd: document.getElementById('btnExportMd'),
  btnExportJson: document.getElementById('btnExportJson'),
  btnOpenSwitchAssistant: document.getElementById('btnOpenSwitchAssistant'),
  sidebarAssistantNid: document.getElementById('sidebarAssistantNid'),

  topbarAvatarBox: document.getElementById('topbarAvatarBox'),
  topbarModePill: document.getElementById('topbarModePill'),
  topbarVersionTag: document.getElementById('topbarVersionTag'),
  topbarTargetName: document.getElementById('topbarTargetName'),
  topbarTerminalChip: document.getElementById('topbarTerminalChip'),
  topbarUserChip: document.getElementById('topbarUserChip'),

  messageFeed: document.getElementById('messageFeed'),
  emptyStateCard: document.getElementById('emptyStateCard'),
  emptyAvatarBox: document.getElementById('emptyAvatarBox'),
  emptyModeBadge: document.getElementById('emptyModeBadge'),
  emptyTargetName: document.getElementById('emptyTargetName'),
  emptyTargetDesc: document.getElementById('emptyTargetDesc'),
  starterLabel: document.getElementById('starterLabel'),
  starterPromptGrid: document.getElementById('starterPromptGrid'),
  sampleSection: document.getElementById('sampleSection'),
  sampleGrid: document.getElementById('sampleGrid'),
  messageList: document.getElementById('messageList'),
  btnScrollBottom: document.getElementById('btnScrollBottom'),

  streamNoticeBar: document.getElementById('streamNoticeBar'),
  streamNoticeText: document.getElementById('streamNoticeText'),
  composerInput: document.getElementById('composerInput'),
  composerCounter: document.getElementById('composerCounter'),
  btnSend: document.getElementById('btnSend'),
  btnStop: document.getElementById('btnStop'),
  modelSelect: document.getElementById('modelSelect'),

  modalSwitchAssistant: document.getElementById('modalSwitchAssistant'),
  switchAssistantForm: document.getElementById('switchAssistantForm'),
  inputAssistantNid: document.getElementById('inputAssistantNid'),
  switchAssistantError: document.getElementById('switchAssistantError'),
  btnRestoreDefaultAssistant: document.getElementById('btnRestoreDefaultAssistant'),

  toastStack: document.getElementById('toastStack'),
};

const attachments = createAttachments({
  box: document.querySelector('.composer-box'), input: els.composerInput,
  picker: document.getElementById('attachmentInput'), button: document.getElementById('btnAttach'),
  list: document.getElementById('attachmentList'), changed: updateComposerState,
  notify: message => showToast(message, { isError: true }),
});

function showToast(message, { isError = false } = {}) {
  const toast = makeEl('div', isError ? 'toast is-error' : 'toast', message);
  els.toastStack.appendChild(toast);
  setTimeout(() => toast.remove(), 2600);
}

function showScreen(name) {
  els.viewLoading.classList.toggle('is-hidden', name !== 'loading');
  els.viewAuth.classList.toggle('is-hidden', name !== 'auth');
  els.viewWorkbench.classList.toggle('is-hidden', name !== 'workbench');
}

function setSidebarOpen(open) {
  els.expertSidebar.classList.toggle('is-open', open);
  els.drawerBackdrop.classList.toggle('is-hidden', !open);
}

function getSelectedExpert() {
  if (!state.selectedExpertNid) return null;
  return state.experts.find((e) => e.agentNid === state.selectedExpertNid) || null;
}

function getActiveTarget() {
  const expert = getSelectedExpert();
  if (expert) {
    return {
      isAutoRouter: false,
      name: expert.name,
      avatar: expert.avatar || state.assistant?.avatar || '',
      description: expert.description || '已挂载专家，将定向把你的问题交由该专家处理。',
      version: expert.version,
    };
  }
  return {
    isAutoRouter: true,
    name: `${state.assistant?.name || 'AGI比特君'}（主助教自动路由）`,
    avatar: state.assistant?.avatar || '',
    description:
      state.assistant?.intro ||
      `已接入 ${state.assistant?.name || 'AGI比特君'}，可直接提问由主助教自动调度旗下 ${state.experts.length} 位已启用专家，或在左侧列表点击指定专家定向对话。`,
    version: '',
  };
}

function autoResizeComposer() {
  const el = els.composerInput;
  el.style.height = 'auto';
  el.style.height = `${Math.min(150, Math.max(26, el.scrollHeight))}px`;
}

function updateUrlState() {
  if (!state.config) return;
  const next = buildQueryUrl({
    assistantNid: state.config.assistantNid,
    expertNid: state.selectedExpertNid,
    terminal: state.config.terminal,
  });
  window.history.replaceState(null, '', next);
}

function renderTerminalSwitch() {
  const isTeacher = state.config?.terminal !== 'STUDENT';
  els.btnRoleTeacher.classList.toggle('is-active', isTeacher);
  els.btnRoleStudent.classList.toggle('is-active', !isTeacher);
  els.topbarTerminalChip.textContent = isTeacher ? '教师端' : '学生端';
}

function renderExpertPicker() {
  const q = state.searchQuery.trim().toLowerCase();
  const filtered = q
    ? state.experts.filter(
        (e) =>
          e.name.toLowerCase().includes(q) ||
          e.description.toLowerCase().includes(q)
      )
    : state.experts;

  els.btnSelectAutoRouter.classList.toggle('is-selected', !state.selectedExpertNid);
  els.expertMatchCount.textContent = `${filtered.length} / ${state.experts.length}`;
  els.expertList.replaceChildren();

  if (filtered.length === 0) {
    els.expertList.appendChild(
      makeEl('p', 'expert-empty-hint', '没有匹配的专家，请调整搜索关键词')
    );
    return;
  }

  filtered.forEach((expert) => {
    const btn = makeEl('button', 'expert-item');
    btn.type = 'button';
    btn.dataset.expertNid = expert.agentNid;
    if (expert.agentNid === state.selectedExpertNid) {
      btn.classList.add('is-selected');
    }

    const avBox = makeEl('div', 'avatar-frame avatar-sm');
    renderAvatarInto(avBox, expert.avatar, expert.name);

    const body = makeEl('div', 'expert-item-body');
    const top = makeEl('div', 'expert-item-top');
    const nameEl = makeEl('strong', 'expert-item-name', expert.name);
    top.appendChild(nameEl);
    if (expert.version) {
      top.appendChild(makeEl('span', 'badge-chip', `v${expert.version}`));
    }

    const descEl = makeEl(
      'p',
      'expert-item-desc',
      expert.description || '已挂载专家，点击即可定向对话。'
    );
    body.append(top, descEl);
    btn.append(avBox, body);

    btn.addEventListener('click', () => selectExpert(expert.agentNid));
    els.expertList.appendChild(btn);
  });
}

function renderActiveTargetChrome() {
  const target = getActiveTarget();

  renderAvatarInto(els.topbarAvatarBox, target.avatar, target.name);
  els.topbarTargetName.textContent = target.name;
  els.topbarModePill.textContent = target.isAutoRouter ? '主助教自动路由' : '定向专家';
  if (target.version) {
    els.topbarVersionTag.textContent = `v${target.version}`;
    els.topbarVersionTag.classList.remove('is-hidden');
  } else {
    els.topbarVersionTag.classList.add('is-hidden');
  }

  renderAvatarInto(els.emptyAvatarBox, target.avatar, target.name);
  els.emptyModeBadge.textContent = target.isAutoRouter ? '主助教自动路由' : '已锁定专家';
  els.emptyTargetName.textContent = target.name;
  els.emptyTargetDesc.textContent = target.description;

  const targetTitle = target.isAutoRouter
    ? state.assistant?.name || 'AGI比特君'
    : target.name;
  document.title = `${targetTitle} · 专家智能体工作台`;
}

/** 模板只填进输入框，由用户补全后自己发送；不覆盖用户写的内容。 */
function fillComposer(text) {
  if (attachments.busy) return;
  const el = els.composerInput;
  if (el.value.trim() && el.value !== state.templateText) {
    showToast('输入框里已有内容，请先发送或清空');
    el.focus();
    return;
  }
  state.templateText = text;
  el.value = text;
  autoResizeComposer();
  updateComposerState();
  el.focus();
  el.setSelectionRange(...firstBlank(text));
}

function starterButton(label, onClick) {
  const btn = makeEl('button', 'starter-btn', label);
  btn.type = 'button';
  btn.addEventListener('click', onClick);
  return btn;
}

function sampleCard(sample) {
  const card = makeEl('article', 'sample-card');
  const img = makeEl('img', 'sample-thumb');
  img.src = sample.thumb;
  img.alt = '';
  img.loading = 'lazy';
  const link = makeEl('a', 'btn btn-secondary btn-sm', '打开看看');
  link.href = sample.link;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  const use = makeEl('button', 'btn btn-primary btn-sm', '参考这个做');
  use.type = 'button';
  use.addEventListener('click', () => fillComposer(samplePrompt(sample)));
  const actions = makeEl('div', 'sample-actions');
  actions.append(link, use);
  const body = makeEl('div', 'sample-body');
  body.append(
    makeEl('span', 'badge-chip badge-cobalt', sample.play),
    makeEl('h3', 'sample-title', sample.title),
    makeEl('p', 'sample-summary', sample.summary),
    actions
  );
  card.append(img, body);
  return card;
}

function trainingStarters() {
  return state.config.terminal === 'TEACHER' && TRAINING_STARTERS.get(state.selectedExpertNid);
}

function renderStarterPrompts() {
  const library = state.library?.expertNid === state.selectedExpertNid ? state.library : null;
  const training = trainingStarters();
  const prompts = training || library?.prompts;
  els.starterLabel.textContent = training ? '训练任务模板（点击填入，补全后再发送）'
    : library ? '提示词模板，点一下填进输入框，补全后再发送' : DEFAULT_STARTER_LABEL;
  els.starterPromptGrid.replaceChildren(
    ...(prompts
      ? prompts.map((p) => starterButton(p.label, () => fillComposer(p.text)))
      : DEFAULT_STARTER_PROMPTS.map((prompt) => starterButton(prompt, () =>
        attachments.count ? fillComposer(prompt) : sendPrompt(prompt))))
  );
  els.sampleSection.classList.toggle('is-hidden', !library?.samples.length);
  els.sampleGrid.replaceChildren(...(library?.samples || []).map(sampleCard));
}

function scrollFeedToBottom(smooth = false) {
  els.messageFeed.scrollTo({
    top: els.messageFeed.scrollHeight,
    behavior: smooth ? 'smooth' : 'auto',
  });
  state.autoScrollPinned = true;
  els.btnScrollBottom.classList.add('is-hidden');
}

function scrollFeedIfPinned() {
  if (state.autoScrollPinned) {
    scrollFeedToBottom(false);
  } else {
    els.btnScrollBottom.classList.remove('is-hidden');
  }
}

/* ---------- 会话 ---------- */

/** 每个 账号+助教+专家 组合一份独立对话，回调只改自己那一份。 */
function activeConversation() {
  if (!state.user || !state.assistant) return null;
  const expertNid = state.selectedExpertNid;
  const key = conversationKey({ userNid: state.user.userNid, assistantNid: state.assistant.nid, expertNid });
  let conv = state.conversations.get(key);
  if (!conv) {
    conv = {
      key,
      expertNid,
      userNid: state.user.userNid,
      assistantNid: state.assistant.nid,
      messages: [],
      reply: null,
      phase: 'idle',
      turn: 0,
      controller: null,
      activityAt: 0,
      statusText: '',
      recoverReason: '',
      restoreChecked: false,
    };
    state.conversations.set(key, conv);
  }
  return conv;
}

const isActive = (conv) => conv === activeConversation();
const newId = (prefix) => `${prefix}_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;

/* ---------- 渲染 ---------- */

const views = new WeakMap();
const dirty = new Set();

function actionsFor(conv, msg) {
  return {
    copy: copyText,
    submit: (form) => submitForm(conv, msg, form),
    interact: (form) => pauseForm(conv, msg, form),
    resume: () => resumeManually(conv, msg),
    history: () => loadHistory(conv),
  };
}

function plainView(msg) {
  if (msg.role === 'system') return { el: makeEl('div', 'system-divider', msg.text), update() {} };
  const row = makeEl('div', 'msg-row is-user');
  const avatar = makeEl('div', 'avatar-frame avatar-sm', (state.user?.realName || '我').slice(0, 1));
  const wrap = makeEl('div', 'msg-body-wrap');
  const meta = makeEl('div', 'msg-meta');
  meta.append(
    makeEl('span', 'msg-sender', state.user?.realName || '我'),
    makeEl('span', 'msg-time', msg.timeLabel || clockLabel(msg.ts))
  );
  wrap.append(meta, makeEl('div', 'msg-bubble', msg.text));
  row.append(avatar, wrap);
  return { el: row, update() {} };
}

function viewOf(conv, msg) {
  let view = views.get(msg);
  if (!view) {
    view = msg.role === 'assistant' ? createReplyView(msg, actionsFor(conv, msg)) : plainView(msg);
    views.set(msg, view);
  }
  return view;
}

function renderConversation() {
  const conv = activeConversation();
  const messages = conv?.messages || [];
  els.messageList.replaceChildren(...messages.map((m) => viewOf(conv, m).el));
  messages.forEach((m) => viewOf(conv, m).update());
  els.emptyStateCard.classList.toggle('is-hidden', messages.length > 0);
  updateComposerState();
  if (messages.length) scrollFeedToBottom(false);
  else els.messageFeed.scrollTop = 0;
}

function flushRender() {
  dirty.forEach((msg) => views.get(msg)?.update());
  dirty.clear();
  scrollFeedIfPinned();
}

/** 流式期间按帧合并刷新。 */
function scheduleRender(conv, msg) {
  if (!isActive(conv)) return;
  if (!dirty.size) requestAnimationFrame(flushRender);
  dirty.add(msg);
}

/** 状态变化立即刷新。 */
function renderNow(conv, msg) {
  if (!isActive(conv)) return;
  views.get(msg)?.update();
  updateComposerState();
  scrollFeedIfPinned();
}

/** 表单已到但连接还开着（续接流常见），界面同样按等待作答处理。 */
function shownPhase(conv) {
  if (conv.phase === 'streaming' && pendingForm(conv.reply)?.status === 'pending') return 'awaiting';
  return conv.phase;
}

function noticeText(conv) {
  if (shownPhase(conv) === 'awaiting') return '等待你选择 · 请在上方表单作答，或点击“停止等待”结束本轮';
  if (conv.phase === 'recovering') {
    return conv.recoverReason === 'expired'
      ? '表单已超时，正在接收后续内容…'
      : '连接中断，正在恢复（任务仍在后台执行）';
  }
  if (conv.phase === 'detached') return '任务可能仍在后台执行 · 可点击回复下方的“继续接收”，或停止任务';
  if (conv.phase === 'stopping') return '正在请求平台停止本轮…';
  const idle = Date.now() - conv.activityAt;
  if (idle >= LONG_WAIT_HINT_MS) {
    return `仍在处理，已超过 ${Math.floor(idle / 10000) * 10} 秒没有新内容 · 可继续等待，或点击“停止生成”`;
  }
  return conv.statusText;
}

function updateComposerState() {
  const length = els.composerInput.value.length;
  els.composerCounter.textContent = `${length} / 4000`;
  const conv = activeConversation();
  const phase = attachments.busy ? 'uploading' : conv ? shownPhase(conv) : 'idle';
  const busy = phase !== 'idle';
  els.composerInput.readOnly = attachments.busy;
  els.btnSend.disabled = busy || (!attachments.count && !els.composerInput.value.trim());
  els.btnStop.classList.toggle('is-hidden', !busy);
  els.btnStop.disabled = phase === 'stopping';
  const stopLabel = { uploading: '取消上传', awaiting: '停止等待', detached: '停止任务', stopping: '正在停止…' }[phase] || '停止生成';
  if (els.btnStop.textContent !== stopLabel) els.btnStop.textContent = stopLabel;
  els.streamNoticeBar.classList.toggle('is-hidden', !busy);
  els.streamNoticeBar.classList.toggle('is-waiting', phase === 'awaiting');
  els.streamNoticeBar.classList.toggle('is-warn', phase === 'recovering' || phase === 'detached');
  const notice = attachments.busy ? '正在上传附件，全部上传成功后发送…' : busy ? noticeText(conv) : '';
  if (els.streamNoticeText.textContent !== notice) els.streamNoticeText.textContent = notice;
}

/* ---------- 轮次 ---------- */

function restoreForm(form) {
  const saved = recallForm(form.formId);
  if (saved && form.status === 'pending') {
    form.status = saved.answers ? 'submitted' : 'closed';
    form.answers = saved.answers;
    if (!saved.answers) form.closedReason = '你结束了本轮，这张表单没有在本页确认提交。';
  }
  if (isFormPaused(form.formId)) form.pause = 'paused';
}

/** 开始新的一段连接：废弃旧连接的回调。返回本段的序号。 */
function beginTurn(conv, msg) {
  conv.controller?.abort();
  conv.controller = new AbortController();
  conv.reply = msg;
  msg.note = null;
  conv.turn += 1;
  return conv.turn;
}

const contentSize = (msg) => msg.log.reduce((sum, item) => sum + 1 + (item.text?.length || 0), 0);

function frameHandler(conv, msg, turn, apply, live) {
  return (frame) => {
    if (conv.turn !== turn) return 'stop';
    if (frame.id) msg.lastEventId = frame.id;
    if (frame.event === 'ERROR') msg.errorText = frame.data?.msg || frame.data?.message || frame.data?.text || '';
    const before = contentSize(msg);
    const { substantive } = apply(frame, { receivedAt: Date.now(), live, restoreForm });
    if (contentSize(msg) !== before) conv.activityAt = Date.now();
    if (substantive) {
      conv.phase = 'streaming';
      msg.status = 'streaming';
      conv.statusText = frame.event === 'TOOL_REQUEST' && frame.data?.data?.name === '询问用户'
        ? '正在准备确认表单…' : currentBusinessProgress(msg);
      updateComposerState();
    }
    scheduleRender(conv, msg);
    return frame.event === 'TIMEOUT' ? 'stop' : undefined;
  };
}

function settle(conv, msg, result) {
  if (TERMINAL.includes(result.terminalEvent)) return completeTurn(conv, msg, result.terminalEvent);
  // 表单出现后流会直接结束且没有终止事件
  if (pendingForm(msg)) return awaitUser(conv, msg);
  return recover(conv, msg, { initialDelay: RESUME_POLICY.delaysMs[0] });
}

function awaitUser(conv, msg) {
  conv.phase = 'awaiting';
  conv.controller = null;
  msg.status = 'awaiting';
  renderNow(conv, msg);
}

function completeTurn(conv, msg, terminalEvent) {
  conv.phase = 'idle';
  conv.controller = null;
  clearActiveTurn(conv.key);
  msg.status = terminalEvent === 'ERROR' ? 'error' : terminalEvent === 'INTERRUPTED' ? 'stopped' : 'done';
  for (const form of msg.forms.values()) {
    if (form.status === 'pending') form.status = 'closed';
  }
  if (terminalEvent === 'ERROR') msg.note = { text: msg.errorText || '专家返回错误，请稍后重试。' };
  else if (terminalEvent === 'INTERRUPTED') msg.note = { text: '平台中断了本轮回复。' };
  else if (!replyText(msg) && !msg.forms.size) msg.note = { text: '（本轮已结束，未返回文本内容）' };
  renderNow(conv, msg);
  // 续接回放可能只含最近一段事件，用历史正文补全
  if (msg.resumed && terminalEvent === 'ALL_FINISHED') reconcileFromHistory(conv, msg);
}

function failTurn(conv, msg, err) {
  const network = !err?.httpStatus && !err?.isAuthError;
  conv.phase = 'idle';
  conv.controller = null;
  msg.status = 'error';
  if (!network && !err?.isAuthError) clearActiveTurn(conv.key);
  if (err?.isAuthError) {
    msg.note = { text: '当前 Polymas 登录态已失效，请重新登录后刷新。' };
    showToast('登录态已失效，请重新登录 Polymas', { isError: true });
  } else {
    const text = err?.message || '请求专家接口失败，请稍后重试。';
    // 网络层失败时无法确认平台是否已收到，保留续接入口
    msg.note = { text, actions: network ? ['resume'] : [] };
    showToast(text, { isError: true });
  }
  renderNow(conv, msg);
}

function detach(conv, msg) {
  conv.phase = 'detached';
  conv.controller = null;
  msg.status = 'disconnected';
  msg.note = conv.recoverReason === 'expired'
    ? { text: '表单已超时，平台应已按建议选项继续。暂时没有可续接的内容。', actions: ['history', 'resume'] }
    : { text: '连接中断，暂时没能恢复接收。任务可能仍在后台执行。', actions: ['resume', 'history'] };
  renderNow(conv, msg);
}

const sleep = (ms, signal) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });

function turnRecord(conv, msg, prompt) {
  return {
    traceId: msg.traceId,
    sessionId: getSessionId(conv.key),
    prompt,
    senderName: msg.senderName,
    requestedName: msg.requestedName || '',
    avatarUrl: msg.avatarUrl,
    ts: msg.ts,
  };
}

function promptOf(conv, msg) {
  const index = conv.messages.indexOf(msg);
  const before = conv.messages[index - 1];
  return before?.role === 'user' ? before.text : '';
}

/**
 * 断线续接。续接流每隔约两分钟会正常结束，需要反复续接；
 * 只有连续且收不到任何事件的尝试才会耗尽次数。
 */
async function recover(conv, msg, { initialDelay = 0, reason = 'disconnected' } = {}) {
  const turn = beginTurn(conv, msg);
  const { signal } = conv.controller;
  const { delaysMs, minGapMs, stableMs, maxTotalMs } = RESUME_POLICY;
  const startedAt = Date.now();
  let failures = 0;
  let quiet = 0;
  let delay = initialDelay;
  let rotating = false; // 上一段是正常结束，马上能接上
  conv.recoverReason = reason;
  msg.resumed = true;
  saveActiveTurn(conv.key, turnRecord(conv, msg, promptOf(conv, msg)));

  const showRecovering = () => {
    if (conv.turn !== turn) return;
    conv.phase = 'recovering';
    msg.status = 'recovering';
    renderNow(conv, msg);
  };

  while (conv.turn === turn) {
    // 正常轮换时稍等再提示，避免提示条每两分钟闪一次
    let noticeTimer;
    if (rotating) noticeTimer = setTimeout(showRecovering, delay + 1500);
    else showRecovering();
    await sleep(delay, signal);
    if (conv.turn !== turn) return clearTimeout(noticeTimer);
    if (Date.now() - startedAt > maxTotalMs) {
      clearTimeout(noticeTimer);
      return detach(conv, msg);
    }

    const connectedAt = Date.now();
    const before = contentSize(msg);
    const merger = createResumeMerger(msg);
    const onFrame = frameHandler(conv, msg, turn, (frame, options) => merger.apply(frame, options), false);
    let frames = 0;
    let result = null;
    try {
      result = await resumeExpertChat(state.config.apiBase, { traceId: msg.traceId }, {
        signal,
        onOpen: () => {
          clearTimeout(noticeTimer);
          if (conv.turn !== turn) return;
          conv.phase = 'streaming';
          msg.status = 'streaming';
          renderNow(conv, msg);
        },
        onFrame: (frame) => {
          frames += 1;
          return onFrame(frame);
        },
      });
    } catch (err) {
      if (conv.turn === turn && err?.isAuthError) {
        clearTimeout(noticeTimer);
        return failTurn(conv, msg, err);
      }
    }
    clearTimeout(noticeTimer);
    if (conv.turn !== turn) return;
    merger.finish();
    renderNow(conv, msg);

    // 平台说暂时没有可续接内容：任务执行中历史为空，不能据此认定已结束
    if (result && !result.resumed) {
      if (await settleFromHistory(conv, msg, turn)) return;
      if (conv.turn !== turn) return;
    }
    if (result && TERMINAL.includes(result.terminalEvent)) {
      return completeTurn(conv, msg, result.terminalEvent);
    }
    if (pendingForm(msg)) return awaitUser(conv, msg);

    if (frames > 0) {
      failures = 0;
      const progressed = contentSize(msg) !== before || Date.now() - connectedAt >= stableMs;
      quiet = progressed ? 0 : quiet + 1;
      // 两次连接之间至少间隔 minGap；反复空转时逐步放慢
      const gap = quiet > 1 ? delaysMs[Math.min(quiet - 1, delaysMs.length - 1)] : minGapMs;
      delay = Math.max(0, gap - (Date.now() - connectedAt));
      rotating = true;
    } else {
      failures += 1;
      if (failures >= delaysMs.length) return detach(conv, msg);
      delay = delaysMs[failures - 1];
      rotating = false;
    }
  }
}

async function findHistoryRow(conv, msg) {
  const rows = await fetchRecentHistory(state.config.apiBase, {
    fromUserNid: conv.userNid,
    toUserNid: conv.assistantNid,
    sessionId: getSessionId(conv.key),
  });
  return rows.find((r) => r?.msgType === 'ROBOT_ANSWER' && String(r.traceId) === msg.traceId) || null;
}

/** 查历史：本轮已完成就补全收尾，停在表单上就恢复作答。返回是否已处理。 */
async function settleFromHistory(conv, msg, turn) {
  let row = null;
  try {
    row = await findHistoryRow(conv, msg);
  } catch {
    row = null;
  }
  if (conv.turn !== turn || !row) return false;
  const [restored] = mapHistoryRows([row], { fromUserNid: conv.userNid, restoreForm });
  if (restored && pendingForm(restored)) {
    Object.assign(msg, { log: restored.log, forms: restored.forms });
    awaitUser(conv, msg);
    return true;
  }
  if (row.stepStatus !== 'DONE' || !row.msgText) return false;
  reconcileAnswer(msg, row.msgText);
  completeTurn(conv, msg, 'ALL_FINISHED');
  return true;
}

async function reconcileFromHistory(conv, msg) {
  try {
    const row = await findHistoryRow(conv, msg);
    if (row?.msgText && reconcileAnswer(msg, row.msgText)) renderNow(conv, msg);
  } catch {
    /* 补全失败时保留已显示内容 */
  }
}

function resumeManually(conv, msg) {
  if (conv.reply !== msg || (conv.phase !== 'idle' && conv.phase !== 'detached')) return;
  recover(conv, msg, { initialDelay: 0 });
}

async function sendPrompt(rawText) {
  const text = String(rawText || '').trim() || (attachments.count ? '请阅读附件，概括主要内容，先不要执行其他操作。' : '');
  const conv = activeConversation();
  if (!text || !conv || conv.phase !== 'idle' || attachments.busy) return;
  if (trainingStarters() && state.templateText && rawText.includes('____')) {
    showToast('请先补全模板中的空白项');
    els.composerInput.focus();
    els.composerInput.setSelectionRange(...firstBlank(rawText));
    return;
  }

  const target = getActiveTarget();
  const terminal = state.config.terminal;
  const sessionId = getSessionId(conv.key);
  const fileInfos = attachments.count ? await attachments.upload(state.config.apiBase, conv.assistantNid) : [];
  if (!fileInfos || !isActive(conv) || terminal !== state.config.terminal || conv.phase !== 'idle' || sessionId !== getSessionId(conv.key)) return;
  const displayText = [text, ...fileInfos.map(f => `附件：${f.fileName}`)].join('\n');
  // 旧回复上的续接入口失效
  conv.messages.forEach((m) => {
    if (m.note?.actions?.length) {
      m.note = { text: m.note.text };
      renderNow(conv, m);
    }
  });
  const userMsg = { id: newId('u'), role: 'user', text: displayText, ts: Date.now() };
  const reply = createReply({
    id: newId('a'),
    senderName: target.isAutoRouter ? state.assistant.name : target.name,
    avatarUrl: target.avatar,
    traceId: createTraceId(),
  });
  reply.requestedName = target.isAutoRouter ? '' : target.name;
  conv.messages.push(userMsg, reply);
  if (fileInfos.length) attachments.clear();
  els.composerInput.value = '';
  state.templateText = '';
  autoResizeComposer();

  const turn = beginTurn(conv, reply);
  conv.phase = 'streaming';
  conv.activityAt = Date.now();
  conv.statusText = target.isAutoRouter
    ? `正在由 ${state.assistant.name} 路由并生成回复…`
    : `正在向 ${target.name} 请求回复…`;
  saveActiveTurn(conv.key, turnRecord(conv, reply, displayText));
  if (isActive(conv)) {
    renderConversation();
    scrollFeedToBottom(true);
  }

  try {
    const result = await streamExpertChat(state.config.apiBase, {
      userNid: conv.userNid,
      assistantNid: conv.assistantNid,
      expertNid: conv.expertNid,
      prompt: text,
      fileInfos,
      sessionId,
      traceId: reply.traceId,
      modelName: state.modelName,
      terminal,
      bizCode: state.config.bizCode,
      signal: conv.controller.signal,
      onFrame: frameHandler(conv, reply, turn, (frame, options) => applyFrame(reply, frame, options), true),
    });
    if (conv.turn !== turn) return;
    settle(conv, reply, result);
  } catch (err) {
    // 主动停止或新建会话时序号已变化，不再处理
    if (conv.turn === turn) failTurn(conv, reply, err);
  }
}

/* ---------- 表单 ---------- */

async function submitForm(conv, msg, form) {
  if (form.status !== 'pending' || conv.reply !== msg) return;
  if (conv.phase !== 'awaiting' && conv.phase !== 'streaming') return;
  if (isExpired(form)) {
    expireForm(conv, msg, form);
    return;
  }
  const invalid = firstInvalidField(form);
  if (invalid) {
    form.step = invalid.index;
    form.error = invalid.message;
    renderNow(conv, msg);
    return;
  }

  form.status = 'submitting'; // 在任何 await 之前加锁，防止重复提交
  form.error = '';
  const payload = buildConfirmPayload(form);
  const turn = beginTurn(conv, msg);
  conv.phase = 'streaming';
  conv.activityAt = Date.now();
  conv.statusText = '已提交，等待专家继续…';
  msg.status = 'streaming';
  renderNow(conv, msg);

  try {
    const result = await confirmExpertForm(state.config.apiBase, payload, {
      signal: conv.controller.signal,
      lastEventId: msg.lastEventId,
      onOpen: () => {
        if (conv.turn !== turn) return;
        form.status = 'submitted';
        form.answers = payload.fields.map((f) => f.answer);
        rememberForm(form.formId, form.answers);
        renderNow(conv, msg);
      },
      onFrame: frameHandler(conv, msg, turn, (frame, options) => applyFrame(msg, frame, options), true),
    });
    if (conv.turn === turn) settle(conv, msg, result);
  } catch (err) {
    if (conv.turn !== turn) return;
    if (form.status !== 'submitting') {
      failTurn(conv, msg, err);
      return;
    }
    form.status = 'pending';
    form.error = `提交失败：${err?.message || '网络异常'}`;
    if (err?.isAuthError) showToast('登录态已失效，请重新登录 Polymas', { isError: true });
    awaitUser(conv, msg);
  }
}

async function pauseForm(conv, msg, form) {
  if (form.status !== 'pending' || form.pause === 'paused' || form.pause === 'pausing') return;
  if (form.pause === 'failed' && Date.now() - form.lastPauseAt < FORM_TIMEOUT_POLICY.pauseRetryGapMs) return;
  if (isExpired(form)) return;
  form.pause = 'pausing';
  form.lastPauseAt = Date.now();
  renderNow(conv, msg);
  try {
    await pauseConfirmTimer(state.config.apiBase, form.formId);
    form.pause = 'paused';
    rememberPaused(form.formId);
  } catch {
    form.pause = 'failed';
  }
  renderNow(conv, msg);
}

/** 倒计时归零：平台已按建议选项继续，只接收后续输出，绝不代为提交。 */
function expireForm(conv, msg, form) {
  form.status = 'expired';
  form.error = '';
  renderNow(conv, msg);
  if (conv.reply === msg) {
    recover(conv, msg, { initialDelay: FORM_TIMEOUT_POLICY.resumeAfterExpiryMs, reason: 'expired' });
  }
}

function tick() {
  for (const conv of state.conversations.values()) {
    const msg = conv.reply;
    const form = msg && pendingForm(msg);
    if (!form || (conv.phase !== 'awaiting' && conv.phase !== 'streaming')) continue;
    if (isExpired(form)) expireForm(conv, msg, form);
    else if (isActive(conv)) views.get(msg)?.update();
  }
  if (state.assistant) updateComposerState();
}

/* ---------- 停止、新建、历史 ---------- */

async function stopConversation(conv) {
  if (!conv || conv.phase === 'idle' || conv.phase === 'stopping') return;
  const msg = conv.reply;
  const turn = beginTurn(conv, msg);
  conv.phase = 'stopping';
  msg.status = 'stopped';
  for (const form of msg.forms.values()) {
    if (form.status !== 'pending' && form.status !== 'submitting') continue;
    form.unconfirmed = form.status === 'submitting'; // 请求可能已到达平台
    form.status = 'closed';
    form.closedReason = form.unconfirmed ? '你结束了本轮；这次提交是否被接收尚未确认。' : '你结束了本轮，这张表单没有提交。';
    rememberForm(form.formId, null);
  }
  clearActiveTurn(conv.key); // 手动停止后不再自动续接
  renderNow(conv, msg);

  try {
    await abandonChat(state.config.apiBase, msg.traceId);
    if (conv.turn !== turn) return;
    conv.phase = 'idle';
    conv.controller = null;
    msg.note = { text: '（已手动停止）' };
  } catch {
    showToast('停止请求未成功，后台可能仍在执行', { isError: true });
    if (conv.turn !== turn) return;
    conv.phase = 'detached';
    conv.controller = null;
    msg.status = 'disconnected';
    msg.note = { text: '停止请求未成功，后台可能仍在执行。可再次停止，或继续接收。', actions: ['resume'] };
  }
  renderNow(conv, msg);
}

function newSession() {
  const conv = activeConversation();
  if (!conv) return;
  if (conv.phase !== 'idle') stopConversation(conv);
  conv.turn += 1;
  conv.controller?.abort();
  conv.controller = null;
  conv.phase = 'idle';
  conv.reply = null;
  conv.messages = [];
  renewSessionId(conv.key);
  attachments.select(conv, state.config.terminal, true);
  clearActiveTurn(conv.key);
  renderConversation();
  setSidebarOpen(false);
  showToast('已新建会话，下一条提问将开启新上下文');
}

async function loadHistory(conv = activeConversation()) {
  if (!conv) return;
  if (attachments.busy || (conv.phase !== 'idle' && conv.phase !== 'detached')) {
    showToast('本轮进行中，请先完成或停止', { isError: true });
    return;
  }
  const sessionId = getSessionId(conv.key);
  const turn = conv.turn;
  try {
    const rows = await fetchRecentHistory(state.config.apiBase, {
      fromUserNid: conv.userNid,
      toUserNid: conv.assistantNid,
      sessionId,
    });
    // 查询期间新建了会话或发起了新一轮，丢弃结果
    if (conv.turn !== turn || sessionId !== getSessionId(conv.key)) return;
    const list = mapHistoryRows(rows, { fromUserNid: conv.userNid, restoreForm });
    if (conv.phase === 'detached') {
      // 任务状态不明时，历史里出现本轮结果才替换本页内容并解锁
      const traceId = conv.reply?.traceId;
      const row = rows.find((r) => r?.msgType === 'ROBOT_ANSWER' && String(r.traceId) === traceId);
      const restored = list.find((m) => m.traceId === traceId);
      if (row?.stepStatus !== 'DONE' && !(restored && pendingForm(restored))) {
        showToast('平台历史里还没有本轮的完成记录，可继续接收或稍后再试');
        return;
      }
      conv.phase = 'idle';
      clearActiveTurn(conv.key);
    }
    if (!list.length) {
      showToast('本会话暂无历史记录');
      return;
    }
    const avatarUrl = state.assistant.nid === conv.assistantNid ? state.assistant.avatar : '';
    list.forEach((m) => {
      if (m.role === 'assistant') m.avatarUrl = avatarUrl;
    });

    // 历史里还没有本页最近一轮时，保留它
    const local = conv.reply;
    if (local?.log.length && !list.some((m) => m.traceId === local.traceId)) {
      const index = conv.messages.indexOf(local);
      list.push(...conv.messages.slice(Math.max(0, index - 1), index + 1));
    }
    conv.messages = [{ id: newId('sys'), role: 'system', text: `已同步本会话 ${list.length} 条历史`, ts: Date.now() }, ...list];
    conv.reply = [...list].reverse().find((m) => m.role === 'assistant') || null;
    if (conv.reply && pendingForm(conv.reply)) {
      conv.phase = 'awaiting';
      saveActiveTurn(conv.key, turnRecord(conv, conv.reply, promptOf(conv, conv.reply)));
    }
    if (isActive(conv)) {
      renderConversation();
      setSidebarOpen(false);
    }
    showToast(`已拉取本会话 ${list.length} 条记录`);
  } catch (err) {
    showToast(err?.message || '拉取历史记录失败', { isError: true });
  }
}

/** 刷新页面后恢复进行中的一轮。 */
function restoreActiveTurn() {
  const conv = activeConversation();
  if (!conv || conv.restoreChecked) return;
  conv.restoreChecked = true;
  const record = getActiveTurn(conv.key);
  if (!record?.traceId || conv.messages.length || record.sessionId !== getSessionId(conv.key)) return;
  const reply = createReply({
    id: newId('a'),
    senderName: record.senderName,
    avatarUrl: record.avatarUrl,
    traceId: record.traceId,
    ts: record.ts,
  });
  reply.requestedName = record.requestedName;
  if (record.prompt) conv.messages.push({ id: newId('u'), role: 'user', text: record.prompt, ts: record.ts });
  conv.messages.push(reply);
  conv.reply = reply;
  renderConversation();
  recover(conv, reply, { initialDelay: 0 });
}

// 教师建训草稿只在所属专家中显示；其他入口保留原有的共享输入框。
const sharedDraft = {};
function switchComposer(expertNid, terminal) {
  const previous = trainingStarters() ? activeConversation() : sharedDraft;
  previous.draft = els.composerInput.value;
  previous.template = state.templateText;
  state.selectedExpertNid = expertNid;
  state.config.terminal = terminal;
  attachments.select(activeConversation(), terminal);
  const next = trainingStarters() ? activeConversation() : sharedDraft;
  els.composerInput.value = next.draft || '';
  state.templateText = next.template || '';
  autoResizeComposer();
  updateComposerState();
  renderStarterPrompts();
}

function selectExpert(expertNid) {
  if (expertNid === FIXED.expertNid) {
    window.location.assign('./materials.html');
    return;
  }
  switchComposer(expertNid || '', state.config.terminal);
  updateUrlState();
  renderExpertPicker();
  renderActiveTargetChrome();
  renderConversation();
  restoreActiveTurn();
  setSidebarOpen(false);
  const target = getActiveTarget();
  showToast(
    target.isAutoRouter ? '已切换为主助教自动路由' : `已定向切换到：${target.name}`
  );
}

async function loadModels() {
  if (!FEATURES.modelPicker) return;
  try {
    const models = await fetchModelList(state.config.apiBase, state.assistant.nid);
    const options = [{ value: 'Auto', label: 'Auto' }, ...models.filter((m) => m.value !== 'Auto')];
    els.modelSelect.replaceChildren(
      ...options.map((m) => {
        const option = makeEl('option', null, m.label);
        option.value = m.value;
        return option;
      })
    );
    if (!options.some((m) => m.value === state.modelName)) state.modelName = 'Auto';
    els.modelSelect.value = state.modelName;
    els.modelSelect.classList.remove('is-hidden');
  } catch {
    state.modelName = 'Auto';
    els.modelSelect.classList.add('is-hidden');
  }
}

/* ---------- 复制与导出 ---------- */

async function copyText(text, successMsg) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      throw new Error('no clipboard api');
    }
    showToast(successMsg);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      showToast(successMsg);
    } catch {
      showToast('复制失败', { isError: true });
    } finally {
      ta.remove();
    }
  }
}

const FORM_STATUS_LABEL = { pending: '待作答', submitting: '提交中', submitted: '已提交', expired: '已超时', closed: '已结束' };

function formsOf(msg) {
  return msg.log
    .filter((i) => i.t === 'form')
    .map((i) => msg.forms.get(i.formId))
    .map((form) => ({
      title: form.title,
      status: FORM_STATUS_LABEL[form.status],
      fields: form.fields.map((f, i) => ({ question: f.question, answer: form.answers?.[i] ?? '' })),
    }));
}

const senderOf = (m) => (m.role === 'user' ? state.user.realName || '我' : m.agentName || m.senderName);
const textOf = (m) => (m.role === 'assistant' ? replyText(m) : m.text);

function exportMessages() {
  return activeConversation()?.messages || [];
}

function buildMarkdownExport() {
  const lines = [
    `# ${state.assistant?.name || '专家智能体'} 对话记录`,
    '',
    `- **助教 NID**：${state.assistant?.nid || ''}`,
    `- **当前模式**：${getActiveTarget().name}`,
    `- **调用端**：${state.config?.terminal || 'TEACHER'}`,
    `- **导出时间**：${new Date().toLocaleString('zh-CN', { hour12: false })}`,
    '',
    '## 对话内容',
    '',
  ];

  exportMessages().forEach((m) => {
    if (m.role === 'system') {
      lines.push(`> ${m.text}`, '');
      return;
    }
    lines.push(`### ${senderOf(m)}`, '');
    if (m.role === 'assistant') {
      formsOf(m).forEach((form) => {
        lines.push(`> 表单：${form.title}（${form.status}）`);
        form.fields.forEach((f) => lines.push(`> - ${f.question}：${f.answer}`));
        lines.push('');
      });
    }
    lines.push(textOf(m), '');
  });
  return lines.join('\n');
}

function buildJsonExport() {
  return JSON.stringify(
    {
      assistantNid: state.assistant?.nid || '',
      assistantName: state.assistant?.name || '',
      selectedExpertNid: state.selectedExpertNid,
      terminal: state.config?.terminal || 'TEACHER',
      exportedAt: new Date().toISOString(),
      messages: exportMessages().map((m) => ({
        role: m.role,
        senderName: m.role === 'system' ? '' : senderOf(m),
        text: textOf(m),
        forms: m.role === 'assistant' ? formsOf(m) : [],
        timestamp: new Date(m.ts).toISOString(),
      })),
    },
    null,
    2
  );
}

function downloadFile(filename, content, mimeType) {
  if (exportMessages().length === 0) {
    showToast('当前暂无对话记录可导出', { isError: true });
    return;
  }
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`已导出 ${filename}`);
}

async function bootstrapWorkbench() {
  attachments.cancel();
  showScreen('loading');
  try {
    state.config = resolveConfigFromLocation(window.location.search);
    if (state.config.expertNid === FIXED.expertNid) {
      window.location.replace('./materials.html');
      return;
    }
    const user = await fetchCurrentUser(state.config.apiBase);
    const library = loadLibrary();
    const { assistant, experts } = await fetchAssistantConfig(
      state.config.apiBase,
      state.config.assistantNid
    );

    state.user = user;
    state.assistant = assistant;
    state.library = await library;
    state.experts = experts;
    state.selectedExpertNid =
      state.config.expertNid &&
      experts.some((e) => e.agentNid === state.config.expertNid)
        ? state.config.expertNid
        : '';

    els.userNameLabel.textContent = user.realName;
    els.userSchoolLabel.textContent = user.schoolName || 'Polymas 已认证会话';
    els.topbarUserChip.textContent = user.realName;

    renderAvatarInto(els.assistantAvatarBox, assistant.avatar, assistant.name);
    renderAvatarInto(els.autoRouterAvatarBox, assistant.avatar, assistant.name);
    els.assistantNameLabel.textContent = assistant.name;
    els.autoRouterTitle.textContent = `${assistant.name}（自动路由）`;
    els.assistantCategoryBadge.textContent = assistant.categoryName;
    els.assistantCountLabel.textContent = `已启用 ${experts.length} 位挂载专家`;
    els.sidebarAssistantNid.textContent = assistant.nid;

    renderTerminalSwitch();
    renderExpertPicker();
    renderActiveTargetChrome();
    renderStarterPrompts();

    attachments.select(activeConversation(), state.config.terminal);
    showScreen('workbench');
    renderConversation();
    restoreActiveTurn();
    loadModels();
  } catch (err) {
    if (err instanceof ExpertApiError && err.isAuthError) {
      els.authBadge.textContent = '需要 Polymas 登录态';
      els.authTitle.textContent = '尚未检测到有效登录会话';
      els.authMessage.textContent =
        '当前浏览器尚未在 *.polymas.com 登录（或从本地 http://127.0.0.1 直接访问未附带同站 Cookie）。请在当前浏览器先登录 PDS 或教学中心后点击重新检测。';
    } else {
      els.authBadge.textContent = '加载失败';
      els.authTitle.textContent = '无法连接助教配置';
      els.authMessage.textContent =
        err?.message || '请确认你当前账号对该助教拥有访问权限，或检查助教 NID 是否正确。';
    }
    showScreen('auth');
  }
}

function openSwitchAssistantModal() {
  els.inputAssistantNid.value =
    state.config?.assistantNid || DEFAULT_CONFIG.assistantNid;
  els.switchAssistantError.classList.add('is-hidden');
  els.modalSwitchAssistant.classList.remove('is-hidden');
}

function bindEvents() {
  els.btnRetryAuth.addEventListener('click', bootstrapWorkbench);
  els.btnAuthSwitchAssistant.addEventListener('click', openSwitchAssistantModal);
  els.btnOpenSwitchAssistant.addEventListener('click', () => {
    setSidebarOpen(false);
    openSwitchAssistantModal();
  });

  els.btnOpenSidebar.addEventListener('click', () => setSidebarOpen(true));
  els.btnCloseSidebar.addEventListener('click', () => setSidebarOpen(false));
  els.drawerBackdrop.addEventListener('click', () => setSidebarOpen(false));

  els.btnRoleTeacher.addEventListener('click', () => {
    if (!state.config || state.config.terminal === 'TEACHER') return;
    switchComposer(state.selectedExpertNid, 'TEACHER');
    renderTerminalSwitch();
    updateUrlState();
    showToast('已切换为教师端身份 (TEACHER)');
  });

  els.btnRoleStudent.addEventListener('click', () => {
    if (!state.config || state.config.terminal === 'STUDENT') return;
    switchComposer(state.selectedExpertNid, 'STUDENT');
    renderTerminalSwitch();
    updateUrlState();
    showToast('已切换为学生端身份 (STUDENT) — 需该专家技能支持学生角色');
  });

  els.expertSearchInput.addEventListener('input', () => {
    state.searchQuery = els.expertSearchInput.value;
    renderExpertPicker();
  });

  els.btnSelectAutoRouter.addEventListener('click', () => selectExpert(''));

  els.btnLoadHistory.addEventListener('click', () => loadHistory());
  els.btnNewSession.addEventListener('click', newSession);
  els.modelSelect.addEventListener('change', () => {
    state.modelName = els.modelSelect.value;
  });

  const exportName = () => (state.assistant?.name || 'expert').replace(/[^\u4e00-\u9fa5A-Za-z0-9_-]/g, '_');
  els.btnExportMd.addEventListener('click', () => {
    downloadFile(`${exportName()}_对话记录.md`, buildMarkdownExport(), 'text/markdown;charset=utf-8');
  });
  els.btnExportJson.addEventListener('click', () => {
    downloadFile(`${exportName()}_对话记录.json`, buildJsonExport(), 'application/json;charset=utf-8');
  });

  els.messageFeed.addEventListener('scroll', () => {
    const gap =
      els.messageFeed.scrollHeight -
      els.messageFeed.scrollTop -
      els.messageFeed.clientHeight;
    state.autoScrollPinned = gap < 72;
    const empty = !activeConversation()?.messages.length;
    els.btnScrollBottom.classList.toggle('is-hidden', state.autoScrollPinned || empty);
  });
  els.btnScrollBottom.addEventListener('click', () => scrollFeedToBottom(true));

  els.composerInput.addEventListener('input', () => {
    if (!els.composerInput.value) state.templateText = '';
    autoResizeComposer();
    updateComposerState();
  });
  els.composerInput.addEventListener('compositionstart', () => {
    state.isComposing = true;
  });
  els.composerInput.addEventListener('compositionend', () => {
    state.isComposing = false;
  });
  els.composerInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      if (state.isComposing || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      sendPrompt(els.composerInput.value);
    }
  });
  els.btnSend.addEventListener('click', () => sendPrompt(els.composerInput.value));
  els.btnStop.addEventListener('click', () => attachments.busy ? attachments.cancel() : stopConversation(activeConversation()));

  els.switchAssistantForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const nid = els.inputAssistantNid.value.trim();
    if (!isValidId(nid)) {
      els.switchAssistantError.textContent = '请输入有效的助教 NID（4-64位字母/数字）';
      els.switchAssistantError.classList.remove('is-hidden');
      return;
    }
    els.modalSwitchAssistant.classList.add('is-hidden');
    const nextUrl = buildQueryUrl({
      assistantNid: nid,
      expertNid: '',
      terminal: state.config?.terminal || DEFAULT_CONFIG.terminal,
    });
    window.history.replaceState(null, '', nextUrl);
    bootstrapWorkbench();
  });

  els.btnRestoreDefaultAssistant.addEventListener('click', () => {
    els.modalSwitchAssistant.classList.add('is-hidden');
    const nextUrl = buildQueryUrl({
      assistantNid: DEFAULT_CONFIG.assistantNid,
      expertNid: '',
      terminal: DEFAULT_CONFIG.terminal,
    });
    window.history.replaceState(null, '', nextUrl);
    bootstrapWorkbench();
  });

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-close-modal');
      const modal = id ? document.getElementById(id) : null;
      if (modal) modal.classList.add('is-hidden');
    });
  });

  els.modalSwitchAssistant.addEventListener('click', (e) => {
    if (e.target === els.modalSwitchAssistant) {
      els.modalSwitchAssistant.classList.add('is-hidden');
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      els.modalSwitchAssistant.classList.add('is-hidden');
      setSidebarOpen(false);
    }
  });
}

bindEvents();
bootstrapWorkbench();
setInterval(tick, 1000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) tick();
});
