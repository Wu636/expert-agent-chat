const NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const FILE_LIMIT = 16 * 1024 * 1024;
const XML_LIMIT = 4 * 1024 * 1024;

// 同时限制网络响应与实际解压后的大小，不能信任 ZIP 声明值。
async function readLimited(stream, limit) {
  const reader = stream.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) return new Blob(chunks).arrayBuffer();
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new Error('文档过大');
    }
    chunks.push(value);
  }
}

function u16(view, offset) { return view.getUint16(offset, true); }
function u32(view, offset) { return view.getUint32(offset, true); }

function readZipEntries(buffer) {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const min = Math.max(0, bytes.length - 0xffff - 22);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= min; i -= 1) {
    if (u32(view, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 ZIP 文档');
  const count = u16(view, eocd + 10);
  if (count > 4096) throw new Error('文件过于复杂');
  const directoryOffset = u32(view, eocd + 16);
  const entries = new Map();
  let cursor = directoryOffset;
  const decoder = new TextDecoder();
  for (let i = 0; i < count; i += 1) {
    if (u32(view, cursor) !== 0x02014b50) throw new Error('Word 文档目录损坏');
    const flags = u16(view, cursor + 8);
    const method = u16(view, cursor + 10);
    const compressedSize = u32(view, cursor + 20);
    const uncompressedSize = u32(view, cursor + 24);
    const nameLength = u16(view, cursor + 28);
    const extraLength = u16(view, cursor + 30);
    const commentLength = u16(view, cursor + 32);
    const localOffset = u32(view, cursor + 42);
    const name = decoder.decode(bytes.slice(cursor + 46, cursor + 46 + nameLength));
    entries.set(name, { flags, method, compressedSize, uncompressedSize, localOffset });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return { view, bytes, entries };
}

async function readEntry(zip, name) {
  const entry = zip.entries.get(name);
  if (!entry) throw new Error(`Word 文档缺少 ${name}`);
  if (entry.flags & 1 || entry.uncompressedSize > XML_LIMIT) throw new Error('文档受保护或过大');
  const { view, bytes } = zip;
  const offset = entry.localOffset;
  if (u32(view, offset) !== 0x04034b50) throw new Error('Word 文档数据损坏');
  const nameLength = u16(view, offset + 26);
  const extraLength = u16(view, offset + 28);
  const start = offset + 30 + nameLength + extraLength;
  if (start + entry.compressedSize > bytes.length) throw new Error('文件不完整');
  const compressed = bytes.subarray(start, start + entry.compressedSize);
  if (entry.method === 0 && compressed.length !== entry.uncompressedSize) throw new Error('正文长度错误');
  if (entry.method === 0) return compressed;
  if (entry.method !== 8 || !('DecompressionStream' in window)) {
    throw new Error('当前浏览器不支持解压 Word 文档');
  }
  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return readLimited(stream, XML_LIMIT);
}

// 只取正文字符，不加载文档内的外部资源，也不将 XML 节点插入网页。
function appendRuns(parent, paragraph) {
  for (const item of paragraph.getElementsByTagNameNS(NS, '*')) {
    if (item.localName === 't') parent.append(item.textContent);
    if (item.localName === 'br') parent.append(document.createElement('br'));
    if (item.localName === 'tab') parent.append('    ');
  }
}

function paragraphStyle(paragraph) {
  return paragraph.getElementsByTagNameNS(NS, 'pStyle')[0]?.getAttributeNS(NS, 'val') || '';
}

function renderTable(node, table) {
  const rows = [...node.children].filter((child) => child.localName === 'tr');
  rows.forEach((rowNode, rowIndex) => {
    const row = document.createElement('tr');
    [...rowNode.children].filter((child) => child.localName === 'tc').forEach((cellNode) => {
      const cell = document.createElement(rowIndex === 0 ? 'th' : 'td');
      [...cellNode.children].filter((child) => child.localName === 'p').forEach((paragraph) => {
        if (cell.childNodes.length) cell.appendChild(document.createElement('br'));
        appendRuns(cell, paragraph);
      });
      row.appendChild(cell);
    });
    (rowIndex === 0 ? table.tHead : table.tBodies[0]).appendChild(row);
  });
}

async function wordPage(url, signal) {
  const response = await fetch(url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!response.ok || !response.body) throw new Error('无法读取文件');
  const zip = readZipEntries(await readLimited(response.body, FILE_LIMIT));
  const xml = new TextDecoder().decode(await readEntry(zip, 'word/document.xml'));
  if (/<!DOCTYPE/i.test(xml)) throw new Error('不支持的 XML');
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const body = doc.getElementsByTagNameNS(NS, 'body')[0];
  if (!body || doc.querySelector('parsererror')) throw new Error('无法解析正文');
  const page = element('article', 'docx-page');
  for (const block of body.children) {
    if (block.localName === 'p') {
      const style = paragraphStyle(block).toLowerCase();
      const heading = style.match(/^heading([1-6])$/);
      const tag = heading ? `h${Math.min(4, Number(heading[1]) + 1)}` : style === 'title' ? 'h1' : 'p';
      const node = document.createElement(tag);
      if (['subtitle', 'note', 'bullet', 'listbullet'].includes(style)) node.className = `docx-${style}`;
      appendRuns(node, block);
      if (node.textContent.trim()) page.append(node);
    } else if (block.localName === 'tbl') {
      const table = element('table', 'docx-table');
      table.createTHead();
      table.createTBody();
      renderTable(block, table);
      const wrapper = element('div', 'table-scroll');
      wrapper.append(table);
      page.append(wrapper);
    }
  }
  if (!page.textContent.trim()) throw new Error('无可预览正文');
  return page;
}

function element(tag, className, text = '') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function downloadLink(file) {
  const a = element('a', 'btn btn-secondary btn-sm', '下载');
  a.href = file.url;
  a.download = file.title;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}

async function openPreview(file) {
  const dialog = element('dialog', 'document-preview');
  dialog.setAttribute('aria-label', `文档预览：${file.title}`);
  const header = element('header', 'document-bar');
  const close = element('button', 'icon-btn', '✕');
  close.type = 'button';
  close.autofocus = true;
  close.setAttribute('aria-label', '关闭预览');
  close.onclick = () => dialog.close();
  header.append(element('strong', 'document-title', file.title), downloadLink(file), close);
  const content = element('div', 'document-preview-body');
  const status = element('p', 'document-status', '正在读取 Word 文档…');
  status.setAttribute('role', 'status');
  content.append(status);
  dialog.append(header, content);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  dialog.addEventListener('close', () => {
    controller.abort();
    dialog.remove();
  }, { once: true });
  document.body.append(dialog);
  dialog.showModal();
  try {
    const page = await wordPage(file.url, controller.signal);
    content.replaceChildren(page);
    dialog.append(element('footer', 'document-hint', '正文预览 · 图片、分页与复杂版式请下载原件查看'));
  } catch {
    status.textContent = '暂时无法预览。文件可能过大、链接已失效或不允许跨站读取，请下载原件查看。';
  } finally {
    clearTimeout(timeout);
  }
}

export function wordFile(href, label = '') {
  try {
    const url = new URL(href);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    const name = decodeURIComponent(url.pathname.split('/').pop());
    if (!/\.docx$/i.test(name) && !/\.docx$/i.test(label)) return null;
    return { url: url.href, title: label || name };
  } catch {
    return null;
  }
}

export function wordCard(file) {
  const card = element('span', 'document-card');
  const preview = element('button', 'btn btn-primary btn-sm', '预览');
  preview.type = 'button';
  preview.setAttribute('aria-haspopup', 'dialog');
  preview.onclick = () => openPreview(file);
  card.append(element('span', 'document-mark', 'W'), element('strong', 'document-title', file.title),
    preview, downloadLink(file));
  return card;
}
