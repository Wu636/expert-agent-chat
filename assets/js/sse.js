/**
 * SSE 帧解析（纯函数模块）。按文本增量喂入，跨 chunk 的行和 CRLF 都能正确拼接。
 * 帧结构 { event, data, raw, id }；data 解析失败时为 { text, malformed:true }。
 */
export function createSseParser(onFrame) {
  let buffer = '';
  let eventName = '';
  let dataLines = [];
  let id = '';

  function dispatch() {
    if (!dataLines.length && !eventName) return;
    const raw = dataLines.join('\n').trim();
    let data = null;
    if (raw && raw !== '[DONE]') {
      try {
        data = JSON.parse(raw);
      } catch {
        data = { text: raw, malformed: true };
      }
    }
    const event = raw === '[DONE]' ? 'ALL_FINISHED' : eventName || data?.event || 'message';
    const frame = { event, data, raw, id };
    eventName = '';
    dataLines = [];
    id = '';
    onFrame(frame);
  }

  function processLine(line) {
    if (line === '') {
      dispatch();
      return;
    }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon >= 0 ? line.slice(0, colon) : line;
    let value = colon >= 0 ? line.slice(colon + 1) : '';
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') eventName = value;
    else if (field === 'data') dataLines.push(value);
    else if (field === 'id') id = value;
  }

  function drain(final) {
    let match;
    while ((match = /\r\n|\r|\n/.exec(buffer)) !== null) {
      // 末尾单独的 \r 可能是被切开的 \r\n，等下一块再判断。
      if (!final && match[0] === '\r' && match.index === buffer.length - 1) return;
      const line = buffer.slice(0, match.index);
      buffer = buffer.slice(match.index + match[0].length);
      processLine(line);
    }
  }

  return {
    push(text) {
      buffer += text;
      drain(false);
    },
    end() {
      drain(true);
      if (buffer) processLine(buffer);
      buffer = '';
      dispatch();
    },
  };
}
