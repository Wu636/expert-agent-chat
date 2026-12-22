import { DEFAULT_API_BASE as api, isValidId } from './config.js';
import { fetchAssistantConfig, fetchCurrentUser, requestJson } from './expert-api.js';

// 专家身份只由发布配置决定，禁止从链接、用户文本或目标课的专家列表覆盖。
export const FIXED = Object.freeze({ assistantNid: '8nowUt7f6U', expertNid: 'sbFpN15laL' });
const get = path => requestJson(api, path);
const post = (path, body) => requestJson(api, path, { method:'POST', body });
const services = {
  role: id => get('/teacher-course/courseTeam/userRole?courseId=' + encodeURIComponent(id)),
  info: id => get('/basic-course/course/getCourseInfo?courseId=' + encodeURIComponent(id)),
  libraries: id => get('/basic-course/course/queryKnowledge?courseId=' + encodeURIComponent(id)),
  detail: args => post('/knowledgeBase/polymas/knowledge/item/queryKnowledgeChunkDetail', args),
  user: () => fetchCurrentUser(api),
  host: () => fetchAssistantConfig(api, FIXED.assistantNid),
  courses: userNid => post('/polymasApp/user/relation/new/agent/list', {
    userNid, terminalType:'PC', roleTypeForPC:'PC_TEACHER'
  }),
  forward: id => get('/basic-course/agentBotCourse/getByCourseId?courseId=' + encodeURIComponent(id)),
  reverse: nid => get('/basic-course/course/getCourseInfoByAgentCode?agentCode=' + encodeURIComponent(nid)),
  bindings: agentNid => post('/llmOps/agent/knowledge/bind/list', { agentNid }),
  history: async (fromUserNid, sessionId) => (await post('/chatim/v1/robot/chat/history', {
    page:1, pageSize:10, fromUserNid, toUserNid:FIXED.assistantNid, sessionId
  })).list,
};

export function verifyIdentity(user, expected) {
  if (!user.isTeacher || !user.userNid || (expected && user.userNid !== expected))
    throw new Error('登录账号或教师权限已变化，请刷新页面。');
}

export async function resolveCourse(input, svc = services, expected) {
  const courseId = input.trim();
  if (!isValidId(courseId)) throw new Error('请填写有效的课程 ID。');
  const user = await svc.user();
  verifyIdentity(user,expected);
  const role = await svc.role(courseId);
  if (!['teacher','leader','admin'].includes(role)) throw new Error('当前账号没有可确认的本课教学或管理角色。');
  const info = await svc.info(courseId);
  if (info?.courseId !== courseId || info.isFrozen !== 0) throw new Error('课程状态异常或已冻结。');
  const [host, list, mapping] = await Promise.all([svc.host(), svc.courses(user.userNid), svc.forward(courseId)]);
  const courseAssistant = mapping?.code;
  if (!courseAssistant || !Array.isArray(list) || list.filter(x =>
    x.friendNid === courseAssistant && x.appCategory === 'AI_COURSE_REPRESENTATIVE' &&
    x.isV5 === true && x.friendshipStatusDesc === '正常' && x.isPublish === 1
  ).length !== 1) throw new Error('无法确认本账号可用的课程助教，请核对登录身份和课程 ID。');
  if (!FIXED.expertNid || host.assistant.nid !== FIXED.assistantNid ||
      host.experts.filter(x => x.agentNid === FIXED.expertNid && x.teacherEnabled).length !== 1)
    throw new Error('固定专家尚未启用，已停止，不会自动切换到其他专家。');
  const reverse = await svc.reverse(courseAssistant);
  if (reverse?.courseId !== courseId || !reverse.courseName) throw new Error('课程和助教不匹配，请核对学期与课程。');
  const [bound,courseLibraries] = await Promise.all([svc.bindings(courseAssistant),svc.libraries(courseId)]);
  const libraries = Array.isArray(bound) ? bound.filter(x => x.knowledgeType === 'course') : [];
  if (libraries.length !== 1 || !isValidId(libraries[0]?.knowledgeBaseNid || ''))
    throw new Error('未能唯一确定课程知识库，已停止。');
  const lib = libraries[0];
  if (!Array.isArray(courseLibraries) || courseLibraries.length !== 1 ||
      courseLibraries[0]?.courseId !== courseId || courseLibraries[0].baseNid !== lib.knowledgeBaseNid)
    throw new Error('教学中心的知识库和课程信息不一致，已停止。');
  if (!(Number(lib.resourceCount) > 0)) throw new Error('课程库为空或资源数量无法确认。');
  verifyIdentity(await svc.user(),user.userNid);
  return Object.freeze({ courseId, courseAssistant, userNid:user.userNid, courseName:reverse.courseName,
    term:reverse.term, kb:lib.knowledgeBaseNid, count:lib.resourceCount, role });
}

export async function prepareQuestion(previous, text, svc = services) {
  if (!previous || !text.trim() || text.length > 2500) throw new Error('请先核对课程，再填写问题。');
  const current = await resolveCourse(previous.courseId, svc, previous.userNid);
  if (['userNid','kb','courseAssistant','courseName','term','role'].some(k => previous[k] !== current[k]))
    throw new Error('账号、课程或知识库已变化，请重新核对课程。');
  const prompt = [
    '本轮只读使用私有技能 course-knowledge-search，按说明执行 scripts/course_lookup.py。禁止使用其他检索技能、历史回答或网络补答，不能修改环境和身份。',
    '目标课程 courseId 为 ' + current.courseId + '。请从本次问题提取一个主题词，按运行时真实权限查询。',
    '简答后，每条材料严格用三行。第一行列脚本返回的文件名、知识块标题和完整教学中心详情链接，第二行以“知识块原文”标注一条逐字摘录，第三行以“设计建议”标注一句设计建议。未核实就说明原因并停止。',
    '本次问题 ' + JSON.stringify(text.trim())
  ].join('\n');
  return { ...FIXED, userNid:current.userNid, terminal:'TEACHER', prompt };
}

// 不用指令、工具请求中的字符串或模型自述推断知识库的授权与命中。
export async function readEvidence(course, result, svc = services) {
  const fail = () => { throw new Error('本轮没有可核实的本课引用，未展示正文。'); };
  if (!result.skillRequested || result.foreignAgent || result.otherSearch ||
      result.terminalEvent !== 'ALL_FINISHED' || !result.answerChatNid || !result.traceId) fail();
  const rows = await svc.history(course.userNid, result.sessionId);
  const hits = rows.filter(x => x.msgType === 'ROBOT_ANSWER' && x.stepStatus === 'DONE' &&
    x.nid === result.answerChatNid && String(x.traceId) === result.traceId &&
    x.fromUserNid === FIXED.assistantNid && x.toUserNid === course.userNid);
  if (hits.length !== 1 || !hits[0].msgText?.trim()) fail();
  const events = kind => (hits[0].resources || []).filter(x => x.agentMsgType === kind)
    .map(({agentExtraData:raw}) => typeof raw === 'string' ? JSON.parse(raw) : raw);
  const answers = events('ANSWER');
  const ends = events('ALL_FINISHED');
  if (!answers.length || ends.length !== 1 ||
    [...answers,...ends].some(x => x?.agentNid !== FIXED.expertNid)) fail();
  const answer = hits[0].msgText;
  if (answer !== result.streamText) fail();
  const links = answer.match(/https?:\/\/[^\s)\]）<>"]+/gi) || [];
  const lines = answer.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  if (!links.length || links.length > 5 || new Set(links).size !== links.length) fail();
  const refs = [];
  for (const link of links) {
    const index = lines.findIndex(line=>line.includes(link));
    const quote = lines[index+1]?.match(/^[ \t>*-]*知识块原文[*：: \t　]*[“「]?(.+)$/)?.[1]?.trim().replace(/[”」]$/,'');
    const advice = lines[index+2]?.match(/^[ \t>*-]*设计建议[*：: \t　]*(.+)$/)?.[1]?.trim();
    if (!quote || quote.length < 9 || quote.length > 180 || /[<>]/.test(quote)) fail();
    const url = new URL(link);
    const baseId = url.searchParams.get('baseId');
    const docId = url.searchParams.get('docId');
    const chapterId = url.searchParams.get('chapterId');
    const expected = 'https://hike-teaching-center.polymas.com/agent-course-full/' + course.courseId +
      '/knowledge-block/detail?baseId=' + course.kb + '&docId=' + docId + '&chapterId=' + chapterId;
    if (baseId !== course.kb || !isValidId(docId) || !isValidId(chapterId) || expected !== link) fail();
    const detail = await svc.detail({knowledgeBaseId:course.kb,docId,id:docId,chapterId});
    if (detail?.knowledgeBaseId !== course.kb || detail.docId !== docId || detail.chapterId !== chapterId ||
        !detail.fileName || !detail.chapterTitle || !lines[index].includes(detail.fileName) ||
        !lines[index].includes(detail.chapterTitle) || typeof detail.chapterContent !== 'string' ||
        !detail.chapterContent.includes(quote)) fail();
    refs.push({title:detail.fileName + ' · ' + detail.chapterTitle,link,quote,
      advice: advice && advice.length <= 260 ? advice : ''});
  }
  return {answer:refs.map(x=>x.quote).join('\n\n'),refs};
}
