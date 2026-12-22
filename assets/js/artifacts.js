/**
 * 识别回答中的成品网页链接。只认
 * https://apps.polymas.com/site/s/<字母数字>/index.html
 */
const CANDIDATE_RE = /https:\/\/apps\.polymas\.com\/site\/s\/[A-Za-z0-9]+\/index\.html(?![A-Za-z0-9_%/-]|\.[A-Za-z0-9])/g;

function validate(candidate) {
  try {
    const url = new URL(candidate);
    const ok =
      url.protocol === 'https:' &&
      url.hostname === 'apps.polymas.com' &&
      !url.port &&
      !url.username &&
      !url.password &&
      /^\/site\/s\/[A-Za-z0-9]+\/index\.html$/.test(url.pathname);
    return ok ? url : null;
  } catch {
    return null;
  }
}

export function findArtifacts(text) {
  const source = String(text || '');
  const found = new Map();
  for (const match of source.matchAll(CANDIDATE_RE)) {
    const url = validate(match[0]);
    if (!url) continue;
    const href = url.origin + url.pathname;
    // Markdown 链接文字作为标题
    const label = source.slice(0, match.index).match(/\[([^\]\n]{1,60})\]\($/)?.[1]?.trim();
    const title = label && !label.includes('://') && !/\.html?$/i.test(label) ? label : '';
    if (!found.has(href)) found.set(href, { url: href, title });
    else if (title && !found.get(href).title) found.get(href).title = title;
  }
  // 平台常把链接文字改成文件名；只有一个成品时，用回复里写明的标题代替
  const stated = found.size === 1 ? source.match(/标题\**\s*[:：]\s*\**\s*《?([^\n《》*]{1,60})/)?.[1]?.trim() : '';
  return [...found.values()].map((a) => ({
    url: a.url,
    title: a.title || stated || `互动网页 ${a.url.split('/').at(-2)}`,
  }));
}
