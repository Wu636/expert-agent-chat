import { wordCard, wordFile } from './docx-preview.js';

function isSafeHttpUrl(raw) {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Render inline Markdown tokens (`code`, **bold**, *italic*, [text](https://...))
 * using safe DOM APIs only.
 */
function appendInline(parent, text) {
  const tokenRe =
    /`[^`]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[[^\]\n]+\]\(https?:\/\/(?:[^\s()]|\([^\s()]*\))+\)|https:\/\/[^\s<>，。；！？）)\]`*]+/gi;
  let lastIndex = 0;
  let match;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parent.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      const code = document.createElement('code');
      code.textContent = token.slice(1, -1);
      parent.appendChild(code);
    } else if (token.startsWith('**') && token.endsWith('**')) {
      const strong = document.createElement('strong');
      appendInline(strong, token.slice(2, -2));
      parent.appendChild(strong);
    } else if (token.startsWith('*') && token.endsWith('*')) {
      const em = document.createElement('em');
      em.textContent = token.slice(1, -1);
      parent.appendChild(em);
    } else if (token.startsWith('[')) {
      const closeBracket = token.indexOf('](');
      const label = token.slice(1, closeBracket);
      const href = token.slice(closeBracket + 2, -1);
      const file = wordFile(href, label);
      if (file) {
        parent.appendChild(wordCard(file));
      } else if (isSafeHttpUrl(href)) {
        const a = document.createElement('a');
        a.href = href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = label;
        parent.appendChild(a);
      } else {
        parent.appendChild(document.createTextNode(token));
      }
    } else {
      const href = token.replace(/[.,;!]+$/, '');
      const file = wordFile(href);
      if (file) parent.append(wordCard(file), token.slice(href.length));
      else parent.append(token);
    }
    lastIndex = tokenRe.lastIndex;
  }

  if (lastIndex < text.length) {
    parent.appendChild(document.createTextNode(text.slice(lastIndex)));
  }
}

function tableCells(line) {
  const value = line.trim().replace(/^\|/, '');
  const cells = [];
  let current = '';
  // 转义竖线和行内代码里的竖线不是列边界。
  for (const [token] of value.matchAll(/\\\||`[^`]+`|./gu)) {
    if (token === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += token === '\\|' ? '|' : token;
    }
  }
  if (current) cells.push(current.trim());
  return cells;
}

function tableStart(lines, index) {
  if (!lines[index].includes('|') || !lines[index + 1]?.includes('|')) return null;
  const divider = tableCells(lines[index + 1]);
  if (!divider.length || !divider.every((s) => /^:?-{3,}:?$/.test(s))) return null;
  const header = tableCells(lines[index]);
  return header.length === divider.length ? { header, divider } : null;
}

function appendTable(container, { header, divider }, lines, index) {
  const wrapper = document.createElement('div');
  wrapper.className = 'table-scroll';
  wrapper.tabIndex = 0;
  wrapper.setAttribute('role', 'region');
  wrapper.setAttribute('aria-label', '回复表格');
  const hint = document.createElement('div');
  hint.className = 'table-hint';
  hint.textContent = '左右滑动查看完整表格';
  const table = document.createElement('table');
  table.className = 'md-table';
  function addRow(section, cells, tag) {
    const row = section.insertRow();
    cells.forEach((text, col) => {
      const cell = document.createElement(tag);
      if (tag === 'th') cell.scope = 'col';
      if (divider[col].endsWith(':')) cell.style.textAlign = divider[col].startsWith(':') ? 'center' : 'right';
      appendInline(cell, text);
      row.append(cell);
    });
  }
  addRow(table.createTHead(), header, 'th');
  const body = table.createTBody();
  let next = index + 2;
  while (lines[next]?.includes('|') && !lines[next].trimStart().startsWith('```')) {
    const row = tableCells(lines[next]);
    if (row.length !== header.length) break; // 流式未写完的行先保留原文
    addRow(body, row, 'td');
    next += 1;
  }
  wrapper.append(table, hint);
  container.append(wrapper);
  const updateOverflow = () => {
    wrapper.classList.toggle('is-overflowing', table.scrollWidth > wrapper.clientWidth + 1);
  };
  updateOverflow();
  if ('ResizeObserver' in window) new ResizeObserver(updateOverflow).observe(wrapper);
  return next;
}

const SECTION = /^\*\*([^*\n]{2,80})\*\*[:：]?$/;
// 顿号后面还是数字时是列举（“1、2、3 关”），不是序号，保留原文。
const ORDERED = /^(\d{1,5})(?:[.)]\s+|、(?!\s*\d)\s*)/;

/**
 * Safely render Markdown text into container via pure DOM manipulation.
 */
export function renderMarkdownSafe(container, rawText) {
  container.replaceChildren();
  const lines = String(rawText || '').replace(/\r\n/g, '\n').split('\n');

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const codeLines = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const pre = document.createElement('pre');
      const code = document.createElement('code');
      code.textContent = codeLines.join('\n');
      pre.appendChild(code);
      container.appendChild(pre);
      continue;
    }

    // Headings (# .. ####)
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = Math.min(4, Math.max(2, headingMatch[1].length + 1));
      const h = document.createElement(`h${level}`);
      appendInline(h, headingMatch[2]);
      container.appendChild(h);
      i += 1;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const bqLines = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        bqLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      const bq = document.createElement('blockquote');
      bqLines.forEach((bLine, idx) => {
        if (idx > 0) bq.appendChild(document.createElement('br'));
        appendInline(bq, bLine);
      });
      container.appendChild(bq);
      continue;
    }

    const table = tableStart(lines, i);
    if (table) {
      i = appendTable(container, table, lines, i);
      continue;
    }

    // Standalone bold lines are usually section headings in expert deliverables.
    const strongHeading = trimmed.match(SECTION);
    if (strongHeading) {
      const h = document.createElement('h3');
      appendInline(h, strongHeading[1]);
      container.appendChild(h);
      i += 1;
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const ul = document.createElement('ul');
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const li = document.createElement('li');
        appendInline(li, lines[i].replace(/^\s*[-*+]\s+/, ''));
        ul.appendChild(li);
        i += 1;
      }
      container.appendChild(ul);
      continue;
    }

    // Ordered list
    const first = trimmed.match(ORDERED);
    if (first) {
      const ol = document.createElement('ol');
      ol.start = Number(first[1]);
      while (i < lines.length && ORDERED.test(lines[i].trimStart())) {
        const li = document.createElement('li');
        appendInline(li, lines[i].trimStart().replace(ORDERED, ''));
        ol.appendChild(li);
        i += 1;
      }
      container.appendChild(ol);
      continue;
    }

    // 专家经常不在正文与标题、表格之间留空行。逐行判断，避免吞掉后续块。
    const p = document.createElement('p');
    appendInline(p, line);
    container.appendChild(p);
    i += 1;
  }
}
