"""本机联调用的模拟服务：只绑定 127.0.0.1，同时提供静态页面与 /api 接口。

用法：python3 tests/mock_server.py [端口]
然后打开 http://127.0.0.1:端口/index.html?apiBase=/api
场景由提问里的关键字决定，见 scenario_of()。不访问任何外部服务。
"""
import json
import sys
import threading
import time
from datetime import datetime, timedelta, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parent.parent
HOST_NID = "8nowUt7f6U"
FIXED_NID = "sbFpN15laL"
EXPERTS = {"expertWeb01": "HTML网页生成专家", "expertCase1": "案例分析专家"}
ARTIFACT = "https://apps.polymas.com/site/s/Ab12Cd/index.html"
EVIL = "<img src=x onerror=window.__xss=1>"
WORD_URL = "https://files.example.com/plan.docx?signature=a%2Bb&v=2"
TRAINING_REPLY = f"""需求稿已整理好。请先看四关的过关证据，再确认评分安排。
[预制菜包装设计·多角色需求访谈-能力训练需求文档.docx]({WORD_URL})
**四关设计**
| 关 | 学生要做的动作 | 过关证据 |
|---|---|---|
| 需求澄清 | 把“怕不好带”追问成具体的购买、返程和储存场景。 | 复述三条带场景的需求，并接受角色纠正。 |
| 结构核对 | 向工艺顾问说明哪层密封、哪层保护。 | 分清内外包装功能，说清课堂测试的局限。 |
| 场景判断 | 判断哪些问题靠包装解决，哪些需要配送配合。 | 给出组合方案，标明落地条件。 |
| 汇总复盘 | 交付《多方需求整理表》。 | 角色、需求、设计要求、来源四列齐全。 |
**请确认**
1、四关按 30、20、30、20 分分配，合计 **100 分**。
2、是否保留课堂测试与真实运输试验的区别？"""

LOCK = threading.Lock()
STATE = {"log": [], "turns": {}, "flags": {}, "abandoned": set()}

PROGRESS_COMMANDS = ['list_resources.py --course-knowledge SECRET'] * 18 + [
    'gen_requirement.py --query SECRET', 'planner.py check confirmed.json plan.json',
    'gen_requirement.py design.json --out SECRET.docx',
]


def progress_event(i):
    command = 'python3 /app/SECRET/scripts/' + PROGRESS_COMMANDS[i]
    return {'id': str(i), 'name': '执行命令', 'content': json.dumps({'command': command})}


def beijing_now():
    return datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d %H:%M:%S")


def scenario_of(prompt):
    for key in ("过程折叠", "四关设计", "确认失败", "提交后掉线", "中途断线", "续接用尽", "慢任务", "长任务", "停止失败",
                "超时续接", "超时无续接", "超时晚续接", "重播保持", "暂停失败", "单题表单", "恶意内容", "只有心跳", "刷新待答", "刷新重播"):
        if key in prompt:
            return key
    return "表单流程" if "表单" in prompt else "直接回答"


class Handler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, *args):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    # ---------- 基础 ----------

    def reply(self, payload, status=200):
        body = json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def ok(self, data):
        self.reply({"code": 200, "success": True, "data": data})

    def body(self):
        length = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(length) or b"{}")

    # ---------- SSE ----------

    def open_sse(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Transfer-Encoding", "chunked")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True

    def chunk(self, text):
        data = text.encode()
        self.wfile.write(b"%x\r\n" % len(data) + data + b"\r\n")
        self.wfile.flush()

    def emit(self, event, text=None, data=None, additional=False, agent="HTML网页生成专家", pause=0.02, event_id=""):
        payload = {
            "agentNid": None,
            "agentName": agent,
            "agentAvatar": f"http://127.0.0.1:{self.server.server_port}/tests/avatar.svg",
            "event": event,
            "text": text,
            "data": data,
            "isAdditional": additional,
        }
        head = f"id: {event_id}\n" if event_id else ""
        frame = f"{head}event: {event}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"
        cut = len(frame) // 2  # 故意把一帧切成两块
        self.chunk(frame[:cut])
        self.chunk(frame[cut:])
        time.sleep(pause)

    def end_sse(self):  # 注意不能叫 finish，会覆盖 socketserver 的同名方法
        self.wfile.write(b"0\r\n\r\n")  # 正常结束（EOF）

    def route_info(self):
        self.emit("REASON_REFERENCE", agent="AGI比特君", data={"type": "AGENT", "data": [{"agentName": "HTML网页生成专家"}]})

    def tool(self, tool_id, name, additional=False):
        self.emit("TOOL_REQUEST", additional=additional, data={
            "id": tool_id, "name": name,
            "input": {"working_directory": "/app/working/SECRET", "command": "cat /etc/SECRET"},
            "content": '{"command":"cat /etc/SECRET"}', "metadata": {}, "state": "pending",
        })

    def answer(self, *pieces, agent="HTML网页生成专家", pause=0.02):
        for index, piece in enumerate(pieces):
            self.emit("ANSWER", piece, additional=index > 0, agent=agent, pause=pause)

    def done(self, refs=None):
        self.emit("ALL_FINISHED", data={"refResources": refs} if refs else None)
        self.end_sse()

    def form(self, turn, form_id, title, fields):
        self.tool(f"ask-{form_id}", "询问用户")
        parameters = turn.setdefault("forms", {}).setdefault(form_id, {
            "formId": form_id, "traceId": turn["trace"], "title": title, "fields": fields, "createdAt": beijing_now(),
        })
        self.emit("FUNCTION_EVENT", data={"functionName": "user_confirm", "msgStatus": "SHOW",
                                          "parameters": parameters, "signallingType": "CARD"})

    def heartbeat_until(self, turn, flag):
        """只发心跳，直到测试放行或任务被终止。返回是否放行。"""
        for _ in range(600):
            if turn["trace"] in STATE["abandoned"]:
                return False
            if STATE["flags"].get(flag):
                return True
            self.emit("HEALTH_CHECK", "ok", agent="", pause=0.2)
        return False

    # ---------- GET ----------

    def do_GET(self):
        url = urlparse(self.path)
        query = parse_qs(url.query)
        path = url.path
        if path == "/__log":
            return self.reply(STATE["log"])
        if not path.startswith("/api/"):
            return super().do_GET()
        path = path[4:]
        STATE["log"].append({"path": path, "query": query})
        if path == "/llmOps/mdTemplate/v1/agentFullConfig":
            return self.ok({
                "basicInfo": {"nid": query["agentNid"][0], "appName": "AGI比特君", "categoryName": "V5 助教"},
                "subAgentVOS": [
                    *[{"agentNid": nid, "name": name, "enabled": True, "permission": "TEACHER,STUDENT",
                       "description": f"{name}的能力说明", "version": "1.0.0"} for nid, name in EXPERTS.items()],
                    {"agentNid": FIXED_NID, "name": "课程素材检索专家", "enabled": True, "permission": "TEACHER"},
                ],
            })
        if path == "/chatim/v1/robot/model/properties":
            return self.ok({"models": [
                {"modelName": "mock-model-a", "alias": "模型甲", "visible": True},
                {"modelName": "mock-hidden", "visible": False},
            ]})
        if path == "/teacher-course/courseTeam/userRole":
            return self.ok("teacher")
        if path == "/basic-course/course/getCourseInfo":
            return self.ok({"courseId": query["courseId"][0], "isFrozen": 0})
        if path == "/basic-course/course/queryKnowledge":
            return self.ok([{"courseId": query["courseId"][0], "baseNid": "kbMock0001"}])
        if path == "/basic-course/agentBotCourse/getByCourseId":
            return self.ok({"code": "courseBot01"})
        if path == "/basic-course/course/getCourseInfoByAgentCode":
            return self.ok({"courseId": "course0001", "courseName": "应急管理概论（模拟）", "term": "2026秋"})
        self.reply({"code": 404, "msg": "mock: unknown"}, 404)

    # ---------- POST ----------

    def do_POST(self):
        path = urlparse(self.path).path
        body = self.body()
        if path == "/__set":
            STATE["flags"].update(body)
            return self.reply({"ok": True})
        path = path[4:]
        STATE["log"].append({"path": path, "body": body,
                             "lastEventId": self.headers.get("Last-Event-ID"), "at": time.time()})
        try:
            self.handle_post(path, body)
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True

    def handle_post(self, path, body):
        if path == "/console/v1/get-current-user-detail":
            return self.ok({"userNid": "userMock01", "roleList": ["school_teacher"],
                            "realName": "测试教师", "schoolName": "模拟学校"})
        if path == "/polymasApp/user/relation/new/agent/list":
            return self.ok([{"friendNid": "courseBot01", "appCategory": "AI_COURSE_REPRESENTATIVE",
                             "isV5": True, "friendshipStatusDesc": "正常", "isPublish": 1}])
        if path == "/llmOps/agent/knowledge/bind/list":
            return self.ok([{"knowledgeType": "course", "knowledgeBaseNid": "kbMock0001", "resourceCount": 3}])
        if path == "/knowledgeBase/polymas/knowledge/item/queryKnowledgeChunkDetail":
            return self.ok({**{k: body[k] for k in ("knowledgeBaseId", "docId", "chapterId")},
                            "fileName": "教材.pdf", "chapterTitle": "第一章",
                            "chapterContent": "前文。应急预案应当明确组织体系与响应分级。后文。"})
        if path == "/ai-agent/assistant/v1/chat/stream":
            return self.stream(body)
        if path == "/ai-agent/assistant/v1/chat/confirm":
            return self.confirm(body)
        if path == "/ai-agent/assistant/v1/chat/resume":
            return self.resume(body)
        if path == "/ai-agent/assistant/v1/confirm/timereset":
            turn = next((t for t in STATE["turns"].values() if body["formId"] in t.get("forms", {})), None)
            return self.reply({"code": 200, "data": not (turn and turn["scenario"] == "暂停失败")})
        if path == "/ai-agent/assistant/v1/chat/abandoned":
            turn = STATE["turns"].get(body["traceId"])
            if turn and turn["scenario"] == "停止失败":
                return self.reply({"code": 500, "msg": "mock: 终止失败"})
            STATE["abandoned"].add(body["traceId"])
            return self.reply({"code": 200, "data": False})
        if path == "/chatim/v1/robot/chat/history":
            return self.history(body)
        self.reply({"code": 404, "msg": "mock: unknown"}, 404)

    # ---------- 场景 ----------

    def stream(self, body):
        meta = body["metaData"]
        trace = str(body["traceId"])
        if body["toNid"] == HOST_NID and meta.get("subAgentNIds") == [FIXED_NID]:
            scenario = "课程素材"
        else:
            scenario = scenario_of(body["userInput"])
        turn = {"trace": trace, "scenario": scenario, "session": meta["sessionId"], "prompt": body["userInput"],
                "answerChatNid": meta["answerChatNid"], "user": body["fromNid"], "host": body["toNid"],
                "confirms": 0, "resumes": 0}
        with LOCK:
            STATE["turns"][trace] = turn
        expert = (meta.get("subAgentNIds") or [""])[0]
        agent = EXPERTS.get(expert, "HTML网页生成专家")
        self.open_sse()
        if scenario == "课程素材":
            return self.course_stream(turn)
        self.route_info()

        if scenario == "过程折叠":
            self.emit('REASONING', '整理训练材料。', agent='训练专家')
            for i in range(19):
                self.emit('TOOL_REQUEST', agent='训练专家', data=progress_event(i))
            self.answer('四关草稿已整理好，正在核对训练方案。', agent='训练专家')
            self.emit('TOOL_REQUEST', agent='训练专家', data=progress_event(19))
            if not self.heartbeat_until(turn, 'release'):
                return self.end_sse()
            self.emit('TOOL_REQUEST', agent='训练专家', data=progress_event(20))
            self.answer(TRAINING_REPLY, agent='训练专家')
            return self.done()

        if scenario == "四关设计":
            split = TRAINING_REPLY.index("结构核对")
            self.answer(TRAINING_REPLY[:split], TRAINING_REPLY[split:], agent="训练专家")
            return self.done()

        if scenario == "直接回答":
            self.emit("REASONING", "先判断需求，", agent=agent, additional=True)
            self.emit("REASONING", "再给出简要回答。", agent=agent, additional=True)
            self.answer(f"我是{agent}。", "这是对“", body["userInput"][:20], "”的回答。", agent=agent)
            return self.done()

        self.emit("REASONING", "用户要做一个互动网页，先阅读技能说明，", additional=True)
        self.emit("REASONING", "再确认需要老师选择的内容。", additional=True)
        self.tool("t1", "技能文件理解中")
        self.tool("t2", "执行命令")

        if scenario == "表单流程":
            self.form(turn, f"F1-{trace}", "《应急管理概论》互动网页配置", [
                {"question": "选择演示场景方案（单选题）", "type": "RADIO", "hasOtherOption": True,
                 "options": ["方案A：预案全生命周期演示馆——从编制、评审、发布、演练到修订的完整流程沉浸式讲解",
                             "方案B：某市防汛应急预案实战演练——以真实城市汛情为背景，展示预案启动与分级响应",
                             "方案C：预案编制工作台——小组动手撰写应急预案"],
                 "defaultValue": "方案A：预案全生命周期演示馆——从编制、评审、发布、演练到修订的完整流程沉浸式讲解"},
                {"question": "希望网页包含哪些互动元素（多选题）", "type": "CHECKBOX", "hasOtherOption": True,
                 "options": ["知识卡片", "拖拽排序", "情景决策", "随堂小测验"], "defaultValue": "知识卡片"},
                {"question": "补充要求", "type": "TEXT", "options": None, "hasOtherOption": False,
                 "defaultValue": "面向本科生，课堂演示 15 分钟"},
            ])
            return self.end_sse()
        if scenario in ("确认失败", "提交后掉线", "超时续接", "超时无续接", "暂停失败", "单题表单", "只有心跳", "刷新待答",
                        "刷新重播", "超时晚续接"):
            self.answer("开始之前先确认一个信息。")
            self.form(turn, f"F1-{trace}", "演示对象确认", [
                {"question": "演示对象是谁？", "type": "RADIO", "options": ["老师", "学生"],
                 "hasOtherOption": False, "defaultValue": "老师"},
            ])
            return self.end_sse()
        if scenario == "恶意内容":
            self.tool("t3", f"工具{EVIL}")
            self.form(turn, f"F1-{trace}", f"标题{EVIL}", [
                {"question": f"题目{EVIL}", "type": "RADIO", "options": [f"选项{EVIL}", "普通"],
                 "hasOtherOption": True, "defaultValue": f"选项{EVIL}"},
            ])
            return self.end_sse()
        if scenario == "中途断线":
            self.tool("t3", "写入文件")
            self.answer("阶段一结论：资料已整理完毕。")
            self.tool("t4", "执行命令")
            return  # 不写结束块 = 连接异常中断
        if scenario in ("续接用尽", "重播保持"):
            return
        if scenario == "慢任务":
            if self.heartbeat_until(turn, "release"):
                self.answer("慢任务完成。")
                return self.done()
            return self.end_sse()
        # 长任务 / 停止失败：一直只有心跳
        self.heartbeat_until(turn, "never")
        self.end_sse()

    def confirm(self, body):
        turn = STATE["turns"].get(str(body["traceId"]))
        if not turn:
            return self.reply({"code": 404, "msg": "mock: no turn"})
        turn["confirms"] += 1
        scenario = turn["scenario"]
        if scenario == "确认失败" and turn["confirms"] == 1:
            return self.reply({"code": 500, "msg": "表单处理失败"}, 500)
        time.sleep(0.4)  # 留出时间验证重复点击
        self.open_sse()
        self.route_info()
        choice = body["fields"][0]["answer"]
        if scenario == "表单流程" and body["formId"].startswith("F1-"):
            self.answer("收到你的选择。", "还需要确认一件事。")
            self.form(turn, f"F2-{turn['trace']}", "发布方式确认", [
                {"question": "是否需要保存到备课？", "type": "RADIO", "options": ["需要", "不需要"],
                 "hasOtherOption": False, "defaultValue": "不需要"},
            ])
            return self.end_sse()
        if scenario == "表单流程":
            self.tool("t9", "写入文件")
            self.answer("## 网页生成完成\n\n", f"[防汛演练互动页]({ARTIFACT})\n\n", "- 四个场景\n- 两处分支选择")
            return self.done([{"title": "应急预案教材（第三章）", "previewUrl": "https://example.com/book"}])
        if scenario == "提交后掉线":
            self.answer("前半段：已记录你的选择，")
            return
        if scenario == "只有心跳":
            self.heartbeat_until(turn, "never")
            return self.end_sse()
        self.answer("你选的是：", choice, "。")
        return self.done()

    def resume(self, body):
        turn = STATE["turns"].get(str(body["traceId"]))
        if not turn:
            self.send_response(202)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        turn["resumes"] += 1
        scenario, round_no = turn["scenario"], turn["resumes"]
        if scenario == "续接用尽" and not STATE["flags"].get("resume_ok"):
            return self.reply({"code": 502, "msg": "gateway"}, 502)
        if (scenario in ("超时无续接", "刷新待答") or turn["trace"] in STATE["abandoned"]
                or (scenario == "超时晚续接" and round_no == 1)):
            self.send_response(202)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        self.open_sse()

        if scenario == "中途断线":
            if round_no == 1:
                # 回放只剩最近一段事件（丢掉了开头的思考与 t1/t2），之后约定时间正常结束
                time.sleep(0.6)
                self.tool("t3", "写入文件")
                self.answer("阶段一结论：资料已整理完毕。", pause=0)
                self.tool("t4", "执行命令")
                time.sleep(0.6)
                self.emit("REASONING", "开始生成网页内容。", additional=True, event_id="1-0")
                return self.end_sse()
            self.emit("REASONING", "开始生成网页内容。", additional=True)
            time.sleep(1.0)
            self.tool("t5", "执行命令")
            self.answer("最终结果：网页已生成。")
            return self.done()

        if scenario in ("续接用尽",):
            self.emit("REASONING", "恢复后继续。", additional=True)
            self.answer("续接成功，任务完成。")
            return self.done()
        if scenario == "慢任务":
            self.emit("REASONING", "用户要做一个互动网页，先阅读技能说明，", additional=True)
            self.tool("t1", "技能文件理解中")
            self.tool("t2", "执行命令")
            if self.heartbeat_until(turn, "release"):
                self.answer("慢任务完成。")
                return self.done()
            return self.end_sse()
        if scenario == "超时晚续接":
            self.answer("开始之前先确认一个信息。", pause=0)
            self.form(turn, f"F1-{turn['trace']}", "", [])
            self.answer("晚到的续接内容。")
            return self.done()
        if scenario == "重播保持":
            self.answer("开始之前先确认一个信息。", pause=0)
            self.form(turn, f"F1-{turn['trace']}", "演示对象确认", [
                {"question": "演示对象是谁？", "type": "RADIO", "options": ["老师", "学生"],
                 "hasOtherOption": False, "defaultValue": "老师"}])
            self.heartbeat_until(turn, "never")
            return self.end_sse()
        if scenario == "刷新重播":
            self.answer("开始之前先确认一个信息。", pause=0)
            self.form(turn, f"F1-{turn['trace']}", "", [])
            return self.end_sse()
        if scenario == "提交后掉线":
            self.answer("前半段：已记录你的选择，", "后半段：处理完成。")
            return self.done()
        if scenario in ("超时续接", "暂停失败"):
            self.answer("开始之前先确认一个信息。", pause=0)
            self.form(turn, f"F1-{turn['trace']}", "", [])
            self.answer("已按建议选项“老师”继续处理。")
            return self.done()
        self.heartbeat_until(turn, "never")
        self.end_sse()

    def history(self, body):
        session = body.get("sessionId")
        turns = [t for t in STATE["turns"].values() if t["session"] == session]
        if STATE["flags"].get("history_delay"):
            time.sleep(float(STATE["flags"]["history_delay"]))
        rows = []
        for turn in turns:
            def event(kind, order, **extra):
                return {"agentMsgType": kind, "resourceType": kind, "sortOrder": order,
                        "agentExtraData": json.dumps({"agentName": "HTML网页生成专家", "event": kind, **extra},
                                                     ensure_ascii=False)}
            row = {"nid": turn["answerChatNid"], "traceId": turn["trace"], "msgType": "ROBOT_ANSWER",
                   "fromUserNid": turn["host"], "toUserNid": turn["user"], "createTime": "2026-12-22 10:00:01",
                   "stepStatus": "DONE", "msgText": "", "resources": []}
            user = {"nid": "u" + turn["trace"], "msgType": "TEXT", "fromUserNid": turn["user"],
                    "msgText": turn["prompt"], "createTime": "2026-12-22 10:00:00"}
            scenario = turn["scenario"]
            if scenario == "课程素材":
                row.update(msgText=turn["text"], resources=[
                    event("ANSWER", 1, agentNid=FIXED_NID, text=turn["text"]),
                    event("ALL_FINISHED", 2, agentNid=FIXED_NID)])
            elif scenario in ("刷新待答",) and turn.get("forms"):
                parameters = next(iter(turn["forms"].values()))
                row.update(stepStatus="STOP", resources=[event(
                    "FUNCTION_EVENT", 1, data={"functionName": "user_confirm", "parameters": parameters})])
            elif scenario == "超时无续接" and STATE["flags"].get("history_ready"):
                row.update(msgText="开始之前先确认一个信息。历史记录：平台已按建议选项继续完成。")
            elif scenario == "中途断线":
                row.update(msgText="阶段一结论：资料已整理完毕。最终结果：网页已生成。")
            elif scenario == '过程折叠':
                row.update(msgText=TRAINING_REPLY, resources=[
                    event('TOOL_REQUEST', i, data=progress_event(i))
                    for i in range(len(PROGRESS_COMMANDS))
                ] + [event('ANSWER', len(PROGRESS_COMMANDS), text=TRAINING_REPLY)])
            elif scenario == "四关设计":
                row.update(msgText=TRAINING_REPLY)
            elif scenario == "直接回答":
                row.update(msgText=f"历史回答：{turn['prompt'][:20]}")
            else:
                continue
            rows += [user, row]
        self.ok({"list": rows})

    def course_stream(self, turn):
        link = ("https://hike-teaching-center.polymas.com/agent-course-full/course0001/knowledge-block/detail"
                "?baseId=kbMock0001&docId=doc00001&chapterId=chap0001")
        lines = [f"教材.pdf 第一章 {link}\n", "知识块原文：应急预案应当明确组织体系与响应分级。\n", "设计建议：可设计情境判断训练。"]
        turn["text"] = "".join(lines)
        self.emit("TOOL_REQUEST", data={"id": "c1", "name": "执行命令",
                                        "content": "python3 skills/course-knowledge-search/scripts/course_lookup.py"})
        for index, piece in enumerate(lines):
            self.emit("ANSWER", piece, additional=index > 0, data={"x": 1})
        self.done()


def serve(port=0):
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


if __name__ == "__main__":
    srv = serve(int(sys.argv[1]) if len(sys.argv) > 1 else 8765)
    print(f"http://127.0.0.1:{srv.server_port}/index.html?apiBase=/api", flush=True)
    try:
        while True:
            time.sleep(3600)
    except KeyboardInterrupt:
        srv.shutdown()
