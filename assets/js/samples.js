/* 样例库与内置提示词。数据由专家包的 样例库.json 同步而来，不在这里维护。 */

const BLANK = '____';
const LINK_RE = /^https:\/\/apps\.polymas\.com\/[A-Za-z0-9/_-]+\/index\.html$/;
const ID_RE = /^[a-z0-9-]{1,40}$/;

const filled = (value) => typeof value === 'string' && value.trim() !== '';

export function normalizeLibrary(raw) {
  if (!raw || !filled(raw.expertNid) || !Array.isArray(raw.samples) || !Array.isArray(raw.prompts)) return null;
  return {
    expertNid: raw.expertNid,
    prompts: raw.prompts.filter((p) => filled(p?.label) && filled(p?.text)),
    samples: raw.samples
      .filter((s) => ID_RE.test(s?.id) && LINK_RE.test(s.link) && filled(s.title) && filled(s.play))
      .map((s) => ({ ...s, thumb: `assets/data/samples/${s.id}.jpg` })),
  };
}

export async function loadLibrary() {
  try {
    const res = await fetch('./assets/data/samples.json');
    return res.ok ? normalizeLibrary(await res.json()) : null;
  } catch {
    return null;
  }
}

export function samplePrompt({ title, play }) {
  return `请参考样例《${title}》的${play}玩法，为我的课做一个互动演示网页。\n课程：${BLANK}\n知识点：${BLANK}\n课程 ID（选填）：${BLANK}`;
}

export function firstBlank(text) {
  const at = text.indexOf(BLANK);
  return at < 0 ? [text.length, text.length] : [at, at + BLANK.length];
}
