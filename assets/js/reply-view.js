/**
 * 助教回复与表单卡片的渲染。节点按分块 key 复用、只改变化的部分，
 * 保证展开状态、输入焦点与滚动位置不因流式更新或续接重播而丢失。
 * 全部使用 textContent / DOM API，不拼接 HTML。
 */
import { findArtifacts } from './artifacts.js';
import {
  FORM_TIMEOUT_POLICY,
  applySuggestion,
  fieldError,
  formatCountdown,
  remainingMs,
  suggestionChoices,
} from './forms.js';
import { renderMarkdownSafe } from './markdown.js';
import { buildBlocks, businessProgressForTool, currentBusinessProgress, replyText } from './turn.js';

let uid = 0;

export function makeEl(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function button(className, text) {
  const node = makeEl('button', className, text);
  node.type = 'button';
  return node;
}

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

export function renderAvatarInto(container, avatarUrl, fallbackName) {
  container.replaceChildren();
  const label = (fallbackName || '智').trim().slice(0, 1) || '智';
  if (avatarUrl) {
    const img = document.createElement('img');
    img.referrerPolicy = 'no-referrer';
    img.src = avatarUrl;
    img.alt = fallbackName || '智能体头像';
    img.addEventListener('error', () => {
      container.replaceChildren(document.createTextNode(label));
    });
    container.appendChild(img);
  } else {
    container.textContent = label;
  }
}

/* ---------- 过程分块 ---------- */

function reasonView() {
  const node = makeEl('details', 'reason-block');
  const summary = makeEl('summary');
  const body = makeEl('div', 'reason-text');
  node.append(summary, body);
  return {
    node,
    update(block, { live }) {
      setText(summary, live ? '思考中…' : '思考过程');
      node.classList.toggle('is-live', live);
      if (body.textContent !== block.text) {
        const top = body.scrollTop;
        body.textContent = block.text;
        body.scrollTop = top;
      }
    },
  };
}

// TOOL_REQUEST 不是成功回执。仅显示业务阶段，不暴露命令、路径或参数。
const TOOL_STATE_LABEL = { running: '进行中', stopped: '已中止', unknown: '未确认' };

function toolItem(item) {
  const li = makeEl('li', `tool-item is-${item.state}`);
  const mark = makeEl('span', 'tool-mark');
  mark.setAttribute('aria-hidden', 'true');
  li.append(mark, makeEl('span', 'tool-name', item.label.replace(/^正在/, '')));
  if (TOOL_STATE_LABEL[item.state]) li.append(makeEl('span', 'tool-state', TOOL_STATE_LABEL[item.state]));
  return li;
}

function toolsView() {
  const node = makeEl('ul', 'tool-list');
  node.setAttribute('aria-label', '业务进度记录');
  let signature = '';
  return {
    node,
    update(block) {
      const groups = [];
      for (const { name, label, state } of block.items) {
        const last = groups.at(-1);
        const progress = label || businessProgressForTool(name);
        if (last?.label === progress) last.state = state;
        else groups.push({ label: progress, state });
      }
      const next = JSON.stringify(groups);
      if (next === signature) return;
      signature = next;
      node.replaceChildren(...groups.map(toolItem));
    },
  };
}

function answerView() {
  const node = makeEl('div', 'msg-bubble md-body');
  let rendered = null;
  return {
    node,
    update(block) {
      if (rendered === block.text) return;
      rendered = block.text;
      renderMarkdownSafe(node, block.text);
    },
  };
}

function gapView() {
  return { node: makeEl('div', 'gap-note', '中间部分过程未能恢复'), update() {} };
}

/* ---------- 表单卡片 ---------- */

const BADGE = { pending: '等待作答', submitting: '提交中', submitted: '已提交', expired: '已超时', closed: '已结束' };

function formView(actions) {
  const node = makeEl('form', 'form-card');
  node.noValidate = true;
  node.tabIndex = -1;
  const titleId = `form-title-${(uid += 1)}`;
  node.setAttribute('aria-labelledby', titleId);

  let data = null;
  let mode = '';
  let parts = null;
  let historyButton = null;
  let announced = 'none';

  const editable = () => data.status === 'pending' || data.status === 'submitting';

  // 开始操作即暂停倒计时；仅移动焦点的按键不算。
  const touch = (event) => {
    if (event.type === 'keydown' && ['Tab', 'Shift', 'Escape'].includes(event.key)) return;
    if (data?.status === 'pending') actions.interact(data);
  };
  ['pointerdown', 'keydown', 'input'].forEach((type) => node.addEventListener(type, touch));

  function header() {
    const head = makeEl('div', 'form-head');
    const title = makeEl('h3', 'form-title', data.title);
    title.id = titleId;
    const chip = makeEl('span', 'form-badge');
    chip.setAttribute('aria-live', 'off'); // 倒计时每秒变化，不逐次播报
    head.append(title, chip);
    return { head, chip };
  }

  function focusStep() {
    parts.fieldsets[data.step]?.querySelector('input, textarea')?.focus();
  }

  function goNext() {
    const message = fieldError(data.fields[data.step], data.drafts[data.step]);
    data.error = message;
    if (!message) data.step = Math.min(data.fields.length - 1, data.step + 1);
    refreshEdit(Date.now());
    focusStep();
  }

  node.addEventListener('submit', (event) => {
    event.preventDefault();
    if (data.status !== 'pending') return;
    if (data.step < data.fields.length - 1) {
      goNext();
      return;
    }
    actions.submit(data);
    if (data.error && data.status === 'pending') focusStep();
  });

  function buildField(field, index) {
    const draft = data.drafts[index];
    const set = makeEl('fieldset', 'form-question-set');
    const legend = makeEl('legend');
    const kind = field.type === 'RADIO' ? '单选' : field.type === 'CHECKBOX' ? '多选' : '选填';
    const questionId = `${titleId}-q${index}`;
    const question = makeEl('span', 'form-question', field.question);
    question.id = questionId;
    legend.append(question, makeEl('span', 'form-kind', kind));
    set.appendChild(legend);

    const inputs = [];
    let otherBox = null;
    let otherText = null;
    let textarea = null;
    const changed = () => {
      data.error = '';
      parts.error.textContent = '';
    };

    if (field.type === 'TEXT') {
      textarea = makeEl('textarea', 'form-text');
      textarea.rows = 3;
      textarea.maxLength = 2000;
      textarea.setAttribute('aria-labelledby', questionId);
      textarea.placeholder = '请输入内容';
      textarea.addEventListener('input', () => {
        draft.text = textarea.value;
        changed();
      });
      set.appendChild(textarea);
    } else {
      const type = field.type === 'RADIO' ? 'radio' : 'checkbox';
      const name = `${titleId}-${index}`;
      const read = () => {
        draft.selected = field.options.filter((_, i) => inputs[i].checked);
        draft.otherOn = Boolean(otherBox?.checked);
        changed();
      };
      const choice = (labelText, suggested) => {
        const label = makeEl('label', 'form-choice');
        const input = document.createElement('input');
        input.type = type;
        input.name = name;
        input.addEventListener('change', read);
        label.append(input, makeEl('span', 'form-choice-text', labelText));
        if (suggested) label.appendChild(makeEl('span', 'form-tag', '建议'));
        return { label, input };
      };
      const { matched } = suggestionChoices(field);
      field.options.forEach((option) => {
        const { label, input } = choice(option, matched.includes(option));
        inputs.push(input);
        set.appendChild(label);
      });
      if (field.hasOtherOption) {
        const row = makeEl('div', 'form-other-row');
        const { label, input } = choice('其他', false);
        otherBox = input;
        otherText = makeEl('input', 'form-other');
        otherText.type = 'text';
        otherText.maxLength = 500;
        otherText.placeholder = '请输入其他内容';
        otherText.setAttribute('aria-label', `其他内容：${field.question}`);
        const pickOther = () => {
          if (!otherBox.checked) {
            otherBox.checked = true;
            read();
          }
        };
        otherText.addEventListener('focus', () => {
          pickOther();
          if (data.status === 'pending') actions.interact(data);
        });
        otherText.addEventListener('input', () => {
          draft.other = otherText.value;
          pickOther();
          changed();
        });
        row.append(label, otherText);
        set.appendChild(row);
      }
    }

    const sync = () => {
      inputs.forEach((input, i) => {
        input.checked = draft.selected.includes(field.options[i]);
      });
      if (otherBox) otherBox.checked = draft.otherOn;
      if (otherText) otherText.value = draft.other;
      if (textarea) textarea.value = draft.text;
    };

    if (field.suggestion) {
      const line = makeEl('div', 'form-suggest');
      const { rest } = suggestionChoices(field);
      if (field.type === 'TEXT' || rest) line.appendChild(makeEl('span', null, `建议：${field.type === 'TEXT' ? field.suggestion : rest}`));
      const adopt = button('form-link', '采用建议');
      adopt.addEventListener('click', () => {
        applySuggestion(field, draft);
        sync();
        changed();
      });
      line.appendChild(adopt);
      set.appendChild(line);
    }
    sync();
    return set;
  }

  function buildEdit() {
    const { head, chip } = header();
    const fieldsets = data.fields.map(buildField);
    const error = makeEl('p', 'form-error');
    error.setAttribute('role', 'alert');
    const footer = makeEl('div', 'form-footer');
    const progress = makeEl('span', 'form-progress');
    const prev = button('btn btn-secondary', '上一题');
    const next = button('btn btn-primary', '下一题');
    const submit = makeEl('button', 'btn btn-primary', '提交');
    submit.type = 'submit';
    prev.addEventListener('click', () => {
      data.step = Math.max(0, data.step - 1);
      data.error = '';
      refreshEdit(Date.now());
      focusStep();
    });
    next.addEventListener('click', goNext);
    const actionsRow = makeEl('span', 'form-buttons');
    actionsRow.append(prev, next, submit);
    footer.append(progress, actionsRow);
    const timer = makeEl('p', 'form-timer-note');
    const live = makeEl('span', 'sr-only');
    live.setAttribute('role', 'status');
    // 倒计时说明放在最下方，文字变化不会在点击途中挪动选项和按钮。
    node.replaceChildren(head, ...fieldsets, error, footer, timer, live);
    parts = { chip, fieldsets, error, progress, prev, next, submit, timer, live };
  }

  function refreshEdit(now) {
    const total = data.fields.length;
    const busy = data.status === 'submitting';
    parts.fieldsets.forEach((set, i) => {
      set.hidden = i !== data.step;
      set.disabled = busy;
    });
    parts.progress.textContent = total > 1 ? `第 ${data.step + 1} / ${total} 题` : '';
    parts.prev.hidden = total < 2 || data.step === 0;
    parts.next.hidden = data.step >= total - 1;
    parts.submit.hidden = data.step < total - 1;
    parts.prev.disabled = busy;
    parts.submit.disabled = busy;
    setText(parts.submit, busy ? '提交中…' : data.error.startsWith('提交失败') ? '重试提交' : '提交');
    setText(parts.error, data.error);

    const left = remainingMs(data, now);
    const clock = left === null ? '' : formatCountdown(left);
    let chip = left === null ? BADGE.pending : `剩余 ${clock}`;
    let note = '到时将按建议选项继续；开始作答会暂停倒计时。';
    if (busy) {
      chip = BADGE.submitting;
      note = '正在提交，请勿重复操作。';
    } else if (data.pause === 'paused') {
      chip = '已暂停计时';
      note = '倒计时已暂停，可以慢慢填写。';
    } else if (data.pause === 'pausing') {
      note = '正在暂停倒计时…';
    } else if (data.pause === 'failed') {
      chip = left === null ? '仍在倒数' : `仍在倒数 ${clock}`;
      note = '暂停失败，平台仍在倒数，到时将按建议选项继续。继续操作表单会再试一次。';
    }
    setText(parts.chip, chip);
    setText(parts.timer, note);
    const urgent = !busy && data.pause !== 'paused' && left !== null && left <= FORM_TIMEOUT_POLICY.urgentMs;
    parts.chip.classList.toggle('is-urgent', urgent);
    parts.chip.classList.toggle('is-paused', data.pause === 'paused');
    parts.timer.classList.toggle('is-warn', data.pause === 'failed');
    if (announced !== data.pause) {
      announced = data.pause;
      parts.live.textContent = data.pause === 'paused' ? '倒计时已暂停' : data.pause === 'failed' ? '暂停倒计时失败，仍在倒数' : '';
    }
  }

  function buildRead() {
    const { head, chip } = header();
    chip.textContent = BADGE[data.status];
    chip.classList.add(`is-${data.status}`);
    const summary = makeEl('dl', 'form-summary');
    data.fields.forEach((field, i) => {
      let answer;
      if (data.status === 'submitted') {
        answer = data.answers ? data.answers[i] || '（未填写）' : '（本页没有记录答案）';
      } else if (data.status === 'expired') {
        answer = field.suggestion ? `建议选项：${field.suggestion}` : '（没有建议选项）';
      } else {
        answer = data.unconfirmed ? '（提交结果未确认）' : '（未提交）';
      }
      summary.append(makeEl('dt', null, field.question), makeEl('dd', null, answer));
    });
    node.replaceChildren(head, summary);
    historyButton = null;
    if (data.status === 'expired') {
      node.appendChild(makeEl('p', 'form-result-note', '已超时，平台已按建议选项继续。'));
      const refresh = button('btn btn-secondary btn-sm', '刷新本会话历史');
      refresh.addEventListener('click', () => actions.history());
      node.appendChild(refresh);
      historyButton = refresh;
    } else if (data.status === 'closed') {
      node.appendChild(makeEl('p', 'form-result-note', data.closedReason || '本轮已结束，这张表单没有在本页提交。'));
    }
    parts = null;
  }

  return {
    node,
    update(block, { now, receiving }) {
      const changedForm = data !== block.form;
      data = block.form;
      const next = editable() ? 'edit' : data.status;
      if (next !== mode || changedForm) {
        const hadFocus = node.contains(document.activeElement);
        mode = next;
        node.dataset.status = data.status;
        if (next === 'edit') buildEdit();
        else buildRead();
        if (hadFocus) node.focus({ preventScroll: true });
      }
      node.dataset.status = data.status;
      if (mode === 'edit') refreshEdit(now);
      else if (historyButton) historyButton.hidden = receiving;
    },
  };
}

const BLOCK_VIEWS = { reason: reasonView, tools: toolsView, answer: answerView, form: formView, gap: gapView };

/* ---------- 成品卡片 ---------- */

function artifactCard(artifact, actions) {
  const card = makeEl('section', 'artifact-card');
  const title = makeEl('h4', 'artifact-title', artifact.title);
  const address = makeEl('div', 'artifact-url', artifact.url);
  const row = makeEl('div', 'artifact-actions');
  const open = makeEl('a', 'btn btn-primary btn-sm', '打开网页');
  open.href = artifact.url;
  open.target = '_blank';
  open.rel = 'noopener noreferrer';
  const copy = button('btn btn-secondary btn-sm', '复制链接');
  copy.addEventListener('click', () => actions.copy(artifact.url, '已复制链接'));
  row.append(open, copy);

  const preview = makeEl('details', 'artifact-preview');
  preview.appendChild(makeEl('summary', null, '预览'));
  preview.addEventListener('toggle', () => {
    if (!preview.open || preview.querySelector('iframe')) return;
    const frame = document.createElement('iframe');
    // 不加 allow-same-origin：本页与成品可能同源，沙箱内脚本不得读取本页。
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.referrerPolicy = 'no-referrer';
    frame.title = `${artifact.title} 预览`;
    frame.src = artifact.url;
    preview.appendChild(frame);
  });
  card.setAttribute('aria-label', `成品：${artifact.title}`);
  card.append(title, address, row, preview);
  return { card, title };
}

/* ---------- 整条回复 ---------- */

const NOTE_ACTIONS = { resume: '继续接收', history: '刷新本会话历史' };

export function createReplyView(msg, actions) {
  const row = makeEl('div', 'msg-row is-ai');
  row.dataset.msgId = msg.id;
  const avatar = makeEl('div', 'avatar-frame avatar-sm');
  const wrap = makeEl('div', 'msg-body-wrap reply-wrap');

  const meta = makeEl('div', 'msg-meta');
  const sender = makeEl('span', 'msg-sender');
  const badge = makeEl('span', 'msg-observed-badge is-hidden');
  const copy = button('msg-copy-btn', '复制');
  copy.addEventListener('click', () => actions.copy(replyText(msg), '已复制该条回复'));
  meta.append(sender, makeEl('span', 'msg-time', msg.timeLabel || clockLabel(msg.ts)), badge, copy);

  const body = makeEl('div', 'reply-blocks');
  // 每条回复只有一个过程入口，不随流式分块、表单确认或断线回放重建。
  const process = makeEl('details', 'tool-block');
  const summary = makeEl('summary');
  const detail = makeEl('div', 'tool-detail');
  process.append(summary, detail);
  const dots = makeEl('div', 'thinking-dots');
  dots.setAttribute('aria-label', '正在思考');
  dots.append(makeEl('span'), makeEl('span'), makeEl('span'));
  const artifacts = makeEl('div', 'artifact-list');
  const refs = makeEl('details', 'reply-refs');
  const refsSummary = makeEl('summary');
  const refsList = makeEl('ul');
  refs.append(refsSummary, refsList);
  refs.open = true;
  const note = makeEl('div', 'msg-note');
  wrap.append(meta, process, body, dots, artifacts, refs, note);
  row.append(avatar, wrap);

  const views = new Map();
  const cards = new Map();
  let avatarKey = '';
  let refsCount = -1;
  let noteKey = null;

  function updateBlocks(now) {
    const blocks = buildBlocks(msg);
    const keys = new Set(blocks.map((b) => b.key));
    for (const [key, view] of views) {
      if (!keys.has(key)) {
        view.node.remove();
        views.delete(key);
      }
    }
    const receiving = msg.status === 'streaming' || msg.status === 'recovering';
    const last = msg.log.at(-1);
    const cursors = new Map([[body, body.firstChild], [detail, detail.firstChild]]);
    let previousSpeaker = msg.agentName;
    blocks.forEach((block) => {
      const internal = block.kind === 'reason' || block.kind === 'tools';
      const parent = internal ? detail : body;
      let view = views.get(block.key);
      if (!view) {
        const inner = BLOCK_VIEWS[block.kind](actions);
        const holder = makeEl('div', 'reply-block');
        const label = makeEl('div', 'block-agent');
        holder.append(label, inner.node);
        view = { node: holder, label, inner };
        views.set(block.key, view);
      }
      const showAgent = internal ? block.showAgent : block.agent && block.agent !== previousSpeaker;
      if (!internal && block.agent) previousSpeaker = block.agent;
      view.label.hidden = !showAgent;
      setText(view.label, showAgent ? block.agent : '');
      const live = receiving && last?.t === 'reason' && block === blocks.findLast(b => b.kind === 'reason');
      view.inner.update(block, { now, live, receiving });
      const cursor = cursors.get(parent);
      if (view.node === cursor) cursors.set(parent, cursor.nextSibling);
      else parent.insertBefore(view.node, cursor);
    });
    process.hidden = !detail.childElementCount;
    const active = msg.status === 'streaming' && Boolean(last);
    process.classList.toggle('is-live', active);
    const title = active
      ? currentBusinessProgress(msg)
      : ({
        awaiting: '等待你的确认',
        stopped: '任务已停止',
        disconnected: '连接中断，待恢复',
        error: '处理失败，请查看提示',
        recovering: '正在恢复连接',
        done: '查看处理记录',
      }[msg.status] || '查看处理记录');
    setText(summary, title);
    return blocks.length;
  }

  function update(now = Date.now()) {
    const name = msg.agentName || msg.senderName || '专家';
    const url = msg.agentAvatar || msg.avatarUrl || '';
    if (avatarKey !== `${url}|${name}`) {
      avatarKey = `${url}|${name}`;
      renderAvatarInto(avatar, url, name);
    }
    setText(sender, name);
    const differs = Boolean(msg.requestedName && msg.agentName && msg.requestedName !== msg.agentName);
    badge.classList.toggle('is-hidden', !differs);
    setText(badge, differs ? `请求对象：${msg.requestedName}` : '');

    const count = updateBlocks(now);
    dots.hidden = !(count === 0 && (msg.status === 'streaming' || msg.status === 'recovering'));

    const text = replyText(msg);
    copy.hidden = !text;
    for (const artifact of findArtifacts(text)) {
      let entry = cards.get(artifact.url);
      if (!entry) {
        entry = artifactCard(artifact, actions);
        cards.set(artifact.url, entry);
        artifacts.appendChild(entry.card);
      }
      setText(entry.title, artifact.title);
    }

    refs.hidden = msg.refs.length === 0;
    if (refsCount !== msg.refs.length) {
      refsCount = msg.refs.length;
      refsSummary.textContent = `参考资料（${refsCount}）`;
      refsList.replaceChildren(
        ...msg.refs.map((ref) => {
          const li = makeEl('li');
          if (ref.url) {
            const link = makeEl('a', null, ref.title);
            link.href = ref.url;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            li.appendChild(link);
          } else {
            li.textContent = ref.title;
          }
          return li;
        })
      );
    }

    note.hidden = !msg.note;
    const nextNoteKey = msg.note ? `${msg.note.text}|${(msg.note.actions || []).join()}` : '';
    if (noteKey !== nextNoteKey) {
      noteKey = nextNoteKey;
      note.replaceChildren();
      if (msg.note) {
        note.appendChild(makeEl('span', null, msg.note.text));
        for (const action of msg.note.actions || []) {
          const control = button('btn btn-secondary btn-sm', NOTE_ACTIONS[action]);
          control.addEventListener('click', () => actions[action]());
          note.appendChild(control);
        }
      }
    }
  }

  return { el: row, update };
}

export function clockLabel(ts) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
