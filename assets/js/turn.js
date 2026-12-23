/**
 * 一轮助教回复的纯数据模型。
 * msg.log 是按到达顺序归一化的条目（思考/回答文字段、工具、表单、缺口），
 * 界面分块由 buildBlocks 推导；表单作答状态单独按 formId 保存。
 */
import { createForm, isExpired } from './forms.js';

const HIDDEN_TOOLS = new Set(['询问用户']); // 紧接着就是表单本身，不再单列
const OVERLAP_PROBE = 30;
const MIN_PROBE = 8; // 更短的残句（如单个句号）会错配到任意位置

// 只认完整动作名。工具请求表示意图，不是成功回执。
const STAGES = new Map();
function stage(label, ...names) {
  for (const name of names) STAGES.set(name, `正在${label}`);
}
stage('核对任务要求', '技能文件理解中', '读取技能说明');
stage('回顾相关信息', '记忆搜索', '搜索记忆');
stage('阅读相关材料', '读取文件', 'read_file');
stage('整理交付文件', '编辑文件', '写入文件', '写入交付文件', 'write_file', 'docx_writer');
stage('查找课程资料', '课程检索', '知识库检索', 'list_resources', 'course_lookup');
stage('阅读课程资料', 'read_resource');
stage('整理训练需求', '需求设计', 'gen_requirement');
stage('规划训练流程', 'planner', 'flow_graph');
stage('整理分关剧本', 'director');
stage('准备训练插图', 'gen_images', 'media_plan', 'creator_bridge');
stage('制作资料卡', 'gen_cards');
stage('添加训练资料', 'mount_resources', '挂载资料');
stage('挑选角色形象', 'list_humans', 'list_avatars');
stage('查找角色音色', 'list_voices');
stage('配置训练角色', '成员配置', '数字人配置', 'create_human', 'avatar_sync');
stage('设置评价标准', '设置评价标准', '设置评分标准');
stage('核对训练配置', 'parse_config', 'validate_config');
stage('生成训练配置', '生成配置', 'gen_config', 'config_generator');
stage('创建训练任务', '新建训练', '创建训练', 'create_basic', 'create_pro');
stage('写入训练阶段', '注入阶段', 'inject_basic', 'inject_pro');
stage('保存训练结果', '保存训练', 'save_task');
stage('发布训练任务', '发布训练', 'publish_basic', 'publish_pro', 'publish_task');

const GENERIC_PROGRESS = '正在处理当前任务';
// 命令开头允许切换目录，以及用 echo / printf 把输入传给脚本。
const LEAD = String.raw`^(?:cd\s+[^;&|\n]+&&\s*)?`;
const PIPED = String.raw`(?:(?:echo|printf)\s+(?:(?:'[^']*'|"[^"\n]*")\s*)+\|\s*)?`;
const PYTHON = String.raw`(?:\S*\/)?python(?:3(?:\.\d+)?)?\s+`;
const SCRIPT_CALL = new RegExp(`${LEAD}${PIPED}${PYTHON}` + String.raw`(?:-[Bu]+\s+)*(?:"([^"\n]+)"|'([^'\n]+)'|([^\s'";&|]+))(?=\s|$)`);
const LINK_CALL = new RegExp(`${LEAD}${PYTHON}` + String.raw`-c\s+["']\s*from tools\.out_service\.workspace import import_local_file\b`);
// 仅识别直接调用的 Python 入口；不在参数、文档正文或命令输出中搜索脚本名。
export function businessProgressForTool(name, detail = '') {
  const key = String(name || '').trim().toLowerCase();
  if (!/^(执行命令|运行脚本|工具调用|shell|bash|run_command)$/.test(key)) {
    return STAGES.get(key.replace(/\.py$/, '')) || GENERIC_PROGRESS;
  }
  let command = typeof detail === 'string' ? detail.trim() : detail?.command;
  if (typeof command !== 'string') return GENERIC_PROGRESS;
  if (command.startsWith('{')) command = parseExtra(command)?.command;
  if (typeof command !== 'string') return GENERIC_PROGRESS;
  if (LINK_CALL.test(command.trim())) return '正在准备演示链接';
  const match = command.trim().match(SCRIPT_CALL);
  if (!match) return GENERIC_PROGRESS;
  const file = (match[1] || match[2] || match[3]).split('/').at(-1);
  if (!file.endsWith('.py')) return GENERIC_PROGRESS;
  const script = file.slice(0, -3);
  const args = command.trim().slice(match[0].length).trim();
  const action = args.split(/\s+/, 1)[0];
  if (/(?:^|\s)(?:--(?:dry[-_]run|preview|check|help|status|validate-only)|-h)(?:[=\s]|$)/i.test(args)) return GENERIC_PROGRESS;
  if (script === '__main__' && /^--action\s+generate_multimodal_image(?:\s|$)/.test(args)) return '正在生成网页配图';
  if (/^checks?\d*$/.test(script)) return '正在检查网页效果';
  if (script === 'planner' && action === 'check') return '正在核对训练方案';
  if (script === 'director' && action === 'merge') return '正在合并各关剧本';
  if (script === 'gen_requirement') {
    if (['--query', '--ids', '--list'].includes(action)) return '正在匹配训练模板';
    if (/\.json$/.test(action)) return '正在生成训练需求文档';
  }
  if (/^(publish|create|inject)_/.test(script) && (!args || /^(?:check|status|preview|help)$/.test(action))) return GENERIC_PROGRESS;
  return STAGES.get(script) || GENERIC_PROGRESS;
}

export function currentBusinessProgress(msg) {
  const last = msg.log.at(-1);
  if (pendingForm(msg)?.status === 'pending') return '等待你的确认';
  const steps = msg.log.filter((item) => item.t === 'tool').length;
  if (last?.t === 'tool') return last.progress === GENERIC_PROGRESS ? `${GENERIC_PROGRESS}（第 ${steps} 步）` : last.progress;
  if (last?.t === 'answer') return '正在整理专家回复';
  if (last?.t === 'form') return '正在处理你的选择';
  return steps ? '正在考虑下一步' : '正在分析任务需求';
}

export function safeHttpUrl(value) {
  if (typeof value !== 'string') return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '';
  } catch {
    return '';
  }
}

export function createReply({ id, senderName = '', avatarUrl = '', ts = Date.now(), traceId = '' } = {}) {
  return {
    id,
    role: 'assistant',
    senderName,
    avatarUrl,
    agentName: '',
    agentAvatar: '',
    lastAgent: '',
    status: 'streaming',
    log: [],
    forms: new Map(),
    refs: [],
    note: null,
    traceId,
    ts,
  };
}

// 能在两条事件流之间对齐的条目；缺 id 的工具不参与对齐与去重。
const idOf = (item) => {
  if (item.t === 'tool') return item.id ? `tool:${item.id}` : '';
  return item.t === 'form' ? `form:${item.formId}` : '';
};
const squash = (text) => String(text || '').replace(/\s/g, '');

function addRefs(msg, list) {
  if (!Array.isArray(list)) return;
  for (const item of list) {
    const url = safeHttpUrl(item?.previewUrl || item?.url);
    const title = String(item?.title || item?.fileName || item?.name || url || '').trim();
    if (title && !msg.refs.some((r) => r.title === title && r.url === url)) msg.refs.push({ title, url });
  }
}

/**
 * 应用一个 SSE 帧。返回 { substantive }：是否带来了实质内容（心跳、路由信息不算）。
 */
export function applyFrame(msg, frame, { receivedAt = Date.now(), live = true, restoreForm } = {}) {
  const data = frame?.data;
  const nothing = { substantive: false };
  if (!data || typeof data !== 'object' || data.malformed) return nothing;

  const agent = typeof data.agentName === 'string' ? data.agentName : '';
  const avatar = safeHttpUrl(data.agentAvatar);
  const last = msg.log[msg.log.length - 1];
  const push = (item) => {
    msg.log.push({ ...item, agent, avatar });
    msg.agentName ||= agent;
    msg.agentAvatar ||= avatar;
    msg.lastAgent = agent || msg.lastAgent;
    // 回放与历史里，表单之后出现内容即表示平台已继续执行
    if (!live && item.t !== 'form') sealForms(msg, receivedAt);
    return { substantive: true };
  };

  switch (frame.event) {
    case 'REASONING':
    case 'ANSWER': {
      const text = typeof data.text === 'string' ? data.text : '';
      if (!text) return nothing;
      const t = frame.event === 'ANSWER' ? 'answer' : 'reason';
      const append = last?.t === t && last.agent === agent && (t === 'reason' || data.isAdditional === true);
      if (!append) return push({ t, text });
      last.text += text;
      return { substantive: true };
    }
    case 'TOOL_REQUEST': {
      // 参数里有服务器路径和命令，只保留 id 与名称。
      const name = String(data.data?.name || '工具调用');
      if (HIDDEN_TOOLS.has(name)) return { substantive: true };
      const toolId = String(data.data?.id || '');
      if (toolId && msg.log.some((i) => i.t === 'tool' && i.id === toolId)) return { substantive: true };
      const detail = data.data?.input?.command || data.data?.content;
      return push({ t: 'tool', id: toolId, name, progress: businessProgressForTool(name, detail), parallel: data.isAdditional === true });
    }
    case 'FUNCTION_EVENT': {
      const body = data.data?.functionName ? data.data : data;
      if (body.functionName !== 'user_confirm' || !body.parameters?.formId) return nothing;
      const formId = String(body.parameters.formId);
      if (!msg.forms.has(formId)) {
        const form = createForm(body.parameters, { receivedAt, live });
        restoreForm?.(form);
        msg.forms.set(formId, form);
      }
      if (msg.log.some((i) => i.t === 'form' && i.formId === formId)) return { substantive: true };
      return push({ t: 'form', formId });
    }
    case 'ALL_FINISHED':
    case 'AGENT_MODEL_FINISHED':
      addRefs(msg, data.data?.refResources);
      return nothing;
    case 'REASON_REFERENCE':
      if (data.data?.type === 'FILE') addRefs(msg, data.data.data);
      return nothing;
    default:
      return nothing;
  }
}

/** 表单之后又出现了内容，说明平台已经继续执行，这张表单不能再答。 */
export function sealForms(msg, now = Date.now()) {
  let contentAfter = false;
  for (let i = msg.log.length - 1; i >= 0; i -= 1) {
    const item = msg.log[i];
    if (item.t === 'form') {
      const form = msg.forms.get(item.formId);
      if (contentAfter && form?.status === 'pending') form.status = isExpired(form, now) ? 'expired' : 'closed';
    } else if (item.t !== 'gap') {
      contentAfter = true;
    }
  }
}

export function pendingForm(msg) {
  for (let i = (msg?.log.length || 0) - 1; i >= 0; i -= 1) {
    if (msg.log[i].t !== 'form') continue;
    const form = msg.forms.get(msg.log[i].formId);
    if (form?.status === 'pending' || form?.status === 'submitting') return form;
  }
  return null;
}

export function replyText(msg) {
  return msg.log.filter((i) => i.t === 'answer').map((i) => i.text).join('\n\n');
}

/** 最新一批工具调用（并行调用算同一批）。 */
function trailingTools(log) {
  const tail = new Set();
  for (let i = log.length - 1; i >= 0 && log[i].t === 'tool'; i -= 1) {
    tail.add(log[i]);
    if (!log[i].parallel) break;
  }
  return tail;
}

export function buildBlocks(msg) {
  const blocks = [];
  const counts = {};
  const tail = trailingTools(msg.log);
  const tailState = { streaming: 'running', recovering: 'unknown', stopped: 'stopped', disconnected: 'unknown', error: 'unknown' }[msg.status] || 'done';
  let group = {};
  let previousAgent = '';

  const add = (item, kind, extra, key) => {
    counts[kind] = (counts[kind] || 0) + 1;
    const block = {
      key: key || `${kind}:${counts[kind]}`,
      kind,
      agent: item.agent || '',
      avatar: item.avatar || '',
      showAgent: Boolean(item.agent && previousAgent && item.agent !== previousAgent),
      ...extra,
    };
    previousAgent = item.agent || previousAgent;
    blocks.push(block);
    return block;
  };

  for (const item of msg.log) {
    if (item.agent && previousAgent && item.agent !== previousAgent) group = {};
    if (item.t === 'reason') {
      if (!group.reason) group.reason = add(item, 'reason', { text: item.text });
      else group.reason.text += `\n${item.text}`;
    } else if (item.t === 'tool') {
      group.tools ||= add(item, 'tools', { items: [] });
      group.tools.items.push({ id: item.id, name: item.name, label: item.progress, state: tail.has(item) ? tailState : 'done' });
    } else {
      group = {};
      if (item.t === 'answer') add(item, 'answer', { text: item.text });
      else if (item.t === 'form') add(item, 'form', { form: msg.forms.get(item.formId) }, `form:${item.formId}`);
      else add(item, 'gap', {});
    }
  }
  return blocks;
}

/* ---------- 断线续接 ---------- */

/** next 的开头落在 prev 的什么位置；没有重叠返回 -1。 */
function overlapAt(prev, next) {
  const probe = next.slice(0, OVERLAP_PROBE);
  // 优先取“从该处到结尾都与 next 开头一致”的位置，避免重复句子造成错位
  if (probe.length >= MIN_PROBE) {
    for (let at = prev.indexOf(probe); at >= 0; at = prev.indexOf(probe, at + 1)) {
      if (next.startsWith(prev.slice(at))) return at;
    }
    const found = prev.lastIndexOf(probe);
    if (found >= 0) return found;
  }
  for (let k = Math.min(probe.length, prev.length); k >= 4; k -= 1) {
    if (prev.endsWith(next.slice(0, k))) return prev.length - k;
  }
  return -1;
}

const GAP = Object.freeze({ t: 'gap', agent: '', avatar: '' });

/** 按第一段文字的重叠位置拼接；找不到重叠返回 null。 */
function textJoin(base, replay) {
  const head = replay[0];
  if (!head.text) return null;
  const first = base[0];
  if (first.t === head.t && (head.text.startsWith(first.text) || first.text.startsWith(head.text))) return replay.slice();
  for (let i = base.length - 1; i >= 0; i -= 1) {
    if (base[i].t !== head.t) continue;
    const at = overlapAt(base[i].text, head.text);
    if (at < 0) continue;
    return [...base.slice(0, i), { ...base[i], text: base[i].text.slice(0, at) + head.text }, ...replay.slice(1)];
  }
  return null;
}

const textLength = (log) => log.reduce((sum, i) => sum + squash(i.text).length, 0);

function covers(merged, base) {
  const ids = new Set(merged.map(idOf));
  return textLength(merged) >= textLength(base) && base.every((i) => !idOf(i) || ids.has(idOf(i)));
}

/**
 * 续接回放只是最近约 500 个事件的窗口，不能直接替换或追加。
 * 还无法判断如何拼接（重播没追上断点）时原样返回 base。
 */
export function mergeLogs(base, replay) {
  if (!replay.length) return base;
  if (!base.length) return replay.slice();

  // 1. 以两边都有的工具或表单为锚点
  const known = new Map(base.map((item, i) => [idOf(item), i]).filter(([key]) => key));
  for (let j = 0; j < replay.length; j += 1) {
    const i = known.get(idOf(replay[j]));
    if (i === undefined) continue;
    const merged = [...base.slice(0, i), ...replay.slice(j)];
    return covers(merged, base) ? merged : base;
  }

  // 2. 按文字重叠拼接
  const joined = textJoin(base, replay);
  if (joined && covers(joined, base)) return joined;

  // 3. 出现了 base 里没有的工具或表单，或一段足够长却对不上的文字，说明回放已越过断点
  const head = replay[0];
  const passed = !head.text || replay.some((item) => idOf(item)) || (!joined && head.text.length >= MIN_PROBE);
  return passed ? [...base, GAP, ...replay] : base;
}

/** 为一次续接连接创建合并器：重播先在内存中归并，只有追上后才改动 msg。 */
export function createResumeMerger(msg) {
  const base = msg.log;
  const replay = createReply({ id: 'replay' });
  replay.forms = msg.forms;
  return {
    apply(frame, options = {}) {
      const result = applyFrame(replay, frame, options);
      msg.log = mergeLogs(base, replay.log);
      msg.agentName ||= replay.agentName;
      msg.agentAvatar ||= replay.agentAvatar;
      msg.lastAgent = replay.lastAgent || msg.lastAgent;
      for (const ref of replay.refs) addRefs(msg, [ref]);
      sealForms(msg, options.receivedAt);
      return result;
    },
    /** 连接结束时仍未能拼接：把回放里确实新增的内容接在缺口之后，避免整段丢失。 */
    finish() {
      if (msg.log !== base) return;
      const shown = squash(base.map((i) => i.text || '').join(''));
      const ids = new Set(base.map(idOf));
      const fresh = replay.log.filter((i) =>
        i.t === 'answer' ? !shown.includes(squash(i.text)) : Boolean(idOf(i)) && !ids.has(idOf(i))
      );
      if (!fresh.some((i) => i.t === 'answer' || i.t === 'form')) return;
      msg.log = [...base, GAP, ...fresh];
      sealForms(msg);
    },
  };
}

/** 历史正文是已显示回答的超集时，用它补全（回放窗口可能截掉开头）。 */
export function reconcileAnswer(msg, fullText) {
  const target = squash(fullText);
  const answers = msg.log.filter((i) => i.t === 'answer');
  const current = squash(replyText(msg));
  if (!target || target.length <= current.length || !answers.every((a) => target.includes(squash(a.text)))) return false;
  const anchor = answers[answers.length - 1];
  const item = { t: 'answer', text: String(fullText), agent: anchor?.agent || msg.lastAgent, avatar: anchor?.avatar || '' };
  if (!anchor) {
    msg.log = [...msg.log, item];
  } else {
    msg.log = msg.log.flatMap((i) => (i === anchor ? [item] : i.t === 'answer' ? [] : [i]));
  }
  return true;
}

/* ---------- 历史记录 ---------- */

function parseExtra(value) {
  if (value && typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function replyFromRow(row, id, { now, restoreForm }) {
  const msg = createReply({
    id,
    senderName: row.fromUserInfo?.nickName || row.fromUserInfo?.name || '历史回复',
    traceId: row.traceId ? String(row.traceId) : '',
    ts: now,
  });
  const resources = Array.isArray(row.resources) ? [...row.resources] : [];
  resources.sort((a, b) => (a?.sortOrder || 0) - (b?.sortOrder || 0));
  for (const resource of resources) {
    const data = parseExtra(resource?.agentExtraData);
    if (data) {
      const event = resource.agentMsgType || resource.resourceType;
      applyFrame(msg, { event, data }, { receivedAt: now, live: false, restoreForm });
    }
  }
  const text = typeof row.msgText === 'string' ? row.msgText : '';
  if (text.trim() && !reconcileAnswer(msg, text) && !replyText(msg)) {
    msg.log.push({ t: 'answer', text, agent: '', avatar: '' });
  }
  msg.status = 'done';
  msg.traceId ||= [...msg.forms.values()][0]?.traceId || '';
  sealForms(msg, now);
  for (const form of msg.forms.values()) {
    if (form.status !== 'pending') continue;
    if (row.stepStatus === 'ABANDONED' || row.stepStatus === 'CANCEL') form.status = 'closed';
    else if (isExpired(form, now)) form.status = 'expired';
  }
  if (pendingForm(msg)) msg.status = 'awaiting';
  return msg;
}

export function mapHistoryRows(rows, { fromUserNid, now = Date.now(), restoreForm } = {}) {
  const sorted = [...(Array.isArray(rows) ? rows : [])].sort((a, b) =>
    a?.createTime && b?.createTime ? String(a.createTime).localeCompare(String(b.createTime)) : 0
  );
  const out = [];
  sorted.forEach((row, index) => {
    const id = `hist_${row?.nid || row?.msgId || 'row'}_${index}`;
    const timeLabel = row?.createTime ? String(row.createTime).slice(11, 16) : '';
    const isUser = row?.fromUserNid === fromUserNid && row?.msgType !== 'ROBOT_ANSWER';
    if (isUser) {
      if (typeof row.msgText === 'string' && row.msgText.trim()) {
        out.push({ id, role: 'user', text: row.msgText, timeLabel, ts: now });
      }
      return;
    }
    const msg = replyFromRow(row || {}, id, { now, restoreForm });
    if (msg.log.length) out.push(Object.assign(msg, { timeLabel }));
  });
  return out;
}
