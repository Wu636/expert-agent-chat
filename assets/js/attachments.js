import { uploadChatFile } from './expert-api.js';

const extensions = new Set('jpg jpeg png gif bmp webp pdf doc docx ppt pptx xls xlsx csv md html txt mp4'.split(' '));
const extension = file => file.name.split('.').pop().toLowerCase();
const sizeLabel = bytes => bytes < 1024 ? `${bytes} B` : bytes < 1048576
  ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(1)} MB`;

// Only the active draft can start a transfer. Never persist File objects or download URLs.
export function createAttachments({ box, input, picker, button, list, notify, changed }) {
  const drafts = new WeakMap();
  let draft = { files: [] };
  let transfer = null;
  let pickerOwner;

  function render() {
    button.disabled = Boolean(transfer);
    list.replaceChildren(...draft.files.map((entry, index) => {
      const { file, uploaded, error } = entry;
      const card = document.createElement('div');
      card.className = 'attachment-card' + (error ? ' is-error' : '');
      const badge = document.createElement('span');
      badge.className = 'attachment-type';
      badge.textContent = extension(file).toUpperCase();
      const info = document.createElement('div');
      info.className = 'attachment-info';
      const name = document.createElement('div');
      name.className = 'attachment-name';
      name.textContent = name.title = file.name;
      const status = document.createElement('div');
      status.className = 'attachment-detail';
      const label = error ? '上传失败，重新发送可重试' : uploaded ? '已上传' :
        transfer?.current === entry ? '上传中…' : '待发送';
      status.textContent = `${sizeLabel(file.size)} · ${label}`;
      info.append(name, status);
      const remove = document.createElement('button');
      remove.className = 'attachment-remove';
      remove.type = 'button';
      remove.setAttribute('aria-label', `移除 ${file.name}`);
      remove.textContent = '×';
      remove.disabled = Boolean(transfer);
      remove.onclick = () => {
        draft.files.splice(index, 1);
        render();
        input.focus();
      };
      card.append(badge, info, remove);
      return card;
    }));
    changed();
  }

  function add(files) {
    if (transfer) return notify('上传中，请稍后再添加文件');
    const skipped = new Set();
    if (!files.length) skipped.add('请选择文件，不支持文件夹');
    for (const file of files) {
      if (draft.files.length === 10) { skipped.add('最多添加 10 个文件'); break; }
      if (!file.name.includes('.') || !extensions.has(extension(file))) skipped.add('不支持该文件格式');
      else if (!file.size) skipped.add('不能上传空文件');
      else if (file.size > 200 * 1024 ** 2) skipped.add('单个文件不能超过 200 MB');
      else if (draft.files.some(({ file: f }) => f.name === file.name && f.size === file.size && f.lastModified === file.lastModified)) skipped.add('已跳过重复文件');
      else draft.files.push({ file });
    }
    if (skipped.size) notify([...skipped].join('；'));
    render();
    input.focus();
  }

  picker.accept = [...extensions].map(ext => `.${ext}`).join(',');
  button.onclick = () => { pickerOwner = draft; picker.click(); };
  picker.onchange = () => {
    if ((!pickerOwner || pickerOwner === draft) && picker.files.length) add(picker.files);
    picker.value = '';
    pickerOwner = null;
  };
  const isFiles = e => e.dataTransfer?.types.includes('Files');
  for (const type of ['dragover', 'drop']) {
    // A near miss must not navigate away from a running conversation.
    window.addEventListener(type, e => { if (isFiles(e)) e.preventDefault(); });
  }
  box.ondragover = e => {
    if (!isFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = transfer ? 'none' : 'copy';
    if (!transfer) box.classList.add('is-dragging');
  };
  box.ondragleave = e => { if (!box.contains(e.relatedTarget)) box.classList.remove('is-dragging'); };
  box.ondrop = e => {
    box.classList.remove('is-dragging');
    if (!isFiles(e)) return;
    e.preventDefault();
    add(e.dataTransfer.files);
  };

  function cancel() {
    if (!transfer) return;
    transfer.controller.abort();
    transfer = null;
    render();
  }

  return {
    get count() { return draft.files.length; },
    get busy() { return Boolean(transfer); },
    select(conv, terminal, reset = false) {
      cancel();
      if (reset || !drafts.has(conv)) drafts.set(conv, {});
      draft = drafts.get(conv)[terminal] ??= { files: [] };
      render();
    },
    cancel,
    clear() { draft.files = []; render(); },
    async upload(apiBase, assistantNid) {
      const task = { controller: new AbortController() };
      transfer = task;
      try {
        for (const entry of draft.files) {
          if (entry.uploaded) continue;
          task.current = entry;
          entry.error = false;
          render();
          const signal = AbortSignal.any([task.controller.signal, AbortSignal.timeout(300000)]);
          const result = await uploadChatFile(apiBase, assistantNid, entry.file, signal);
          if (task !== transfer) return null;
          entry.uploaded = result;
        }
        return draft.files.map(entry => entry.uploaded);
      } catch (err) {
        if (task === transfer) {
          task.current.error = true;
          notify(`附件上传失败，消息未发送：${err.message}`);
        }
        return null;
      } finally {
        if (task === transfer) { transfer = null; render(); }
      }
    },
  };
}
