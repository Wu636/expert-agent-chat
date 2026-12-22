# 专家智能体工作台

与 Polymas 专家智能体对话的静态网页：选专家、在线作答确认表单、预览专家做好的互动网页，并提供样例卡供参考。

纯 HTML / CSS / JS，没有构建步骤，也没有运行时依赖。

线上入口：<https://apps.polymas.com/sl/sl8d2137c7c670>（需先登录 Polymas；短链会跟随最新发布版）

## 目录

| 路径 | 内容 |
|---|---|
| `index.html`、`assets/js/app.js` | 对话页与主流程 |
| `materials.html`、`assets/js/materials.js` | 课程素材检索页 |
| `assets/js/expert-api.js` | 平台接口，登录态取自同站 Cookie |
| `assets/js/config.js` | 默认助教、终端、断线续接策略 |
| `assets/js/session.js` | 每个分页随机生成会话 ID |
| `assets/js/forms.js` | `ask_user_question` 表单 |
| `assets/data/` | 样例库与封面图 |
| `tests/` | 单元测试、本机模拟服务、浏览器联调 |

## 本机运行

```bash
python3 tests/mock_server.py
# 打开 http://127.0.0.1:8765/index.html?apiBase=/api
```

模拟服务只绑定 127.0.0.1，不访问平台。真实接口要求页面位于 `*.polymas.com` 才能带上登录态，所以真实对话只能在发布后验证。

## 网址参数

| 参数 | 作用 |
|---|---|
| `expertNid` | 打开后直接选中该专家 |
| `assistantNid` | 换用其他助教，默认值见 `config.js` |
| `terminal` | `TEACHER`（默认）或 `STUDENT` |

## 测试

```bash
node --test tests/*.test.mjs
python3 tests/e2e_browser.py            # 全部场景，需要 playwright
python3 tests/e2e_browser.py samples    # 只跑指定场景
```

## 维护须知

- **会话 ID 不能固定，也不要放进网址。** 平台只按会话 ID 区分上下文，不核对账号；两个人用同一个 ID 会读到对方的对话。
- **不要直接改 `assets/data/`。** 它由专家包「HTML教学创意专家」的 `样例库.json` 经 `scripts/sync_samples.py <本目录>` 生成，直接改会在下次同步时被覆盖。
- **发布包只含 `index.html`、`materials.html` 和 `assets/`。** 每次发布都会产生新的直接链接，旧链接停在旧版，对外请用短链。
