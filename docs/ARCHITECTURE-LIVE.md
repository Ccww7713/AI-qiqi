# 奇奇 · 当前真实运行架构（2026-12-10）

> **历史快照**：描述的是 react-only 清理之前的 main。当前架构见 [ARCHITECTURE-REACT.md](ARCHITECTURE-REACT.md)。
> 文中提到的 director / program / riddle 未接线模块已在 feat/react-only 分支删除。

> 这份文档描述的是**此刻跑在 `127.0.0.1:5288` 上的代码**，不是 `docs/ARCHITECTURE-v2.md` 里的规划。v2 是"下一步怎么长"的提案，其中导演/节目单/谜语状态机已经写了文件但**没有接线**（见第 13 节）。

## 0. 运行时快照（实测）

| 项 | 值 |
| --- | --- |
| 进程 | `node server/index.js`，pid 25900，2026-12-10 04:50 启动 |
| 监听 | `127.0.0.1:5288`（`QI_QI_PORT` 可改） |
| 运行时 | Node v24.21.0，原生 ESM，无构建步骤 |
| 依赖 | 零 npm 依赖；只 vendor 了 `ws` 和 meting MCP（`vendor/meting`） |
| 健康检查 | `GET /api/health` → `{ok:true, model:"deepseek-v4.1-flash", capabilities: 全部 available}` |
| 模型 | 文本 `deepseek-v4.1-flash`；图片 `doubao-seedream-5-5-261028`；视频 `MiniMax-H3`；TTS 豆包 `zh_male_naiqimengwa_uranus_bigtts`；ASR 豆包 bigmodel |
| 数据 | `data/local_db.json`、`data/stories.json`、`data/media/`、`data/logs/app.log` |

## 1. 一句话架构

**一个 Node 单进程同时做 HTTP 静态站、两个 WebSocket 网关、回合编排和工具执行；浏览器只做"采集 + 播放 + 渲染"；外部能力（大模型、生图、视频、搜索、TTS、ASR、曲库）在服务端按降级链调用。**

## 2. 部署形态

```mermaid
flowchart LR
  subgraph B["浏览器 · public/（无构建，ES Modules）"]
    APP["app.js 编排 / 事件 / DOM"]
    VOICE["voice.js VAD · 唤醒 · 打断"]
    SPEECH["speech.js TtsQueue · MicRecorder · 浏览器ASR"]
    AUDIO["audio.js AudioContext 播放/字幕时钟/口型"]
    APP --> VOICE
    VOICE --> SPEECH
    SPEECH --> AUDIO
  end

  subgraph N["Node 单进程 · server/"]
    HTTP["HTTP 路由 /api/* + 静态"]
    WS["/ws 控制通道"]
    ASRWS["/ws/asr 音频通道"]
    AGENT["agent.js 回合管线"]
    TOOLS["tools.js 工具执行"]
    TTS["tts.js 豆包/Edge"]
    ASRS["asr.js 豆包 ASR 桥"]
    STORY["story.js 故事状态机"]
    MEM["memory-store.js 本地记忆"]
  end

  B <-->|"HTTP /api/tts /api/memory /api/music/stream"| HTTP
  B <-->|"WS JSON 事件"| WS
  B <-->|"WS 二进制 PCM 16k"| ASRWS
  WS --> AGENT
  AGENT --> TOOLS
  AGENT --> STORY
  WS --> MEM
  ASRWS --> ASRS
  HTTP --> TTS
  HTTP --> MEM

  TTS --> DOUBAO["豆包 TTS"]
  TTS --> EDGE["Edge TTS"]
  ASRS --> SAUC["豆包 SAUC ASR"]
  AGENT --> LLM["Ark plan · deepseek-v4.1-flash"]
  TOOLS --> ARK["Ark Seedream 生图"]
  TOOLS --> MM["MiniMax 视频"]
  TOOLS --> SEARCH["DeepSeek Search / wttr.in"]
  TOOLS --> METING["Meting MCP 子进程（stdio）"]
  METING --> CDN["网易云/QQ/酷狗/酷我 CDN"]
```

## 3. 进程与端口

| 端点 | 类型 | 作用 |
| --- | --- | --- |
| `/`、`/public/*` | HTTP | 主界面与静态资源（HTML/CSS/JS 均 no-store） |
| `/assets/*` | HTTP | 场景、角色、封面、曲库（只读，防目录穿越） |
| `/media/*` | HTTP | 生成图片/视频（`data/media`，24h 清理） |
| `/fallback/*` | HTTP | 生图失败时的本地贴纸 |
| `GET /api/health` | HTTP | 版本、模型、能力可用性、限额 |
| `POST /api/tts` | HTTP | 文本 → PCM/MP3（≤300 字），返回 `X-TTS-Provider` |
| `GET/POST/DELETE /api/memory` | HTTP | 读/写/删本地记忆 |
| `GET /api/music/stream?u=` | HTTP | 音乐 CDN 同源代理（域名白名单 + Range） |
| `/ws` | WebSocket | 控制通道：hello、user_text、interrupt、set_age… |
| `/ws/asr` | WebSocket | 音频通道：浏览器 PCM → 豆包 ASR → partial/final |

安全头：`nosniff`、`no-referrer`、CSP `default-src 'self'`（media/img 允许 blob/data）。

## 4. 一次语音回合的完整数据流

```mermaid
sequenceDiagram
  participant M as 麦克风
  participant V as voice.js
  participant A as asr.js
  participant S as 豆包 ASR
  participant W as /ws
  participant G as agent.js
  participant T as tools.js
  participant Q as TtsQueue
  participant O as AudioEngine

  M->>V: 16k PCM（MicRecorder 降采样）
  V->>V: VAD 判起止 / 唤醒词匹配
  V->>A: /ws/asr 二进制帧
  A->>S: 豆包 SAUC 流
  S-->>A: partial / final
  A-->>V: partial / final
  V->>W: user_text（唤醒词已剥离）
  W->>G: runTurn(session, text)
  G->>G: 安全守卫 → 休息/限流 → 故事？→ 快路径？→ ReAct
  G->>T: executeTool(name,args)
  T-->>G: observation
  G-->>W: assistant_delta / assistant_done / media …
  W-->>Q: speak 句子
  Q->>Q: POST /api/tts
  Q->>O: schedulePcm / decodeAndPlay
  O-->>M: 扬声器 + 字幕时钟 + 口型分析
```

## 5. 服务端模块（真实文件）

| 文件 | 行数 | 职责 |
| --- | --- | --- |
| `server/index.js` | 309 | HTTP 路由、两个 WS 网关、会话建立、turnSeq 守卫、启动/清理 |
| `server/agent.js` | 335 | 回合编排：唤醒词剥离、安全、休息、快路径、确定性故事轮、ReAct（最多 3 轮工具）、最终回答与事件发送 |
| `server/prompts.js` | 281 | 系统提示词分块拼装（SAFETY/PERSONA/RULES/STORY/FORMAT/TOOLS/EXAMPLES/FAST_RULES + 记忆 + 年龄）、快路径提示、userPayload |
| `server/tools.js` | 372 | 工具执行与降级：生图/视频/搜索/音乐/故事/车机占位；超时、限流、compactResult |
| `server/llm.js` | 92 | Ark plan `chat/completions` 流式客户端，45s 超时，thinking 字段兼容回退 |
| `server/react.js` | 182 | ReAct 协议解析（Thought/Action/Final Answer）+ 句级拆分（SentenceEmitter） |
| `server/story.js` | 470 | 故事状态机：菜单/续讲/暂停/答题/代选/自创；确定性出正文 |
| `server/story-scripts.js` | 415 | 6 个系列 × 3 章 × 3 段剧本（纯数据） |
| `server/story-store.js` | 108 | `data/stories.json` 原子读写、坏文件容错 |
| `server/memory-store.js` | 90 | `data/local_db.json` 事实/事件、promptLines、上限与原子写 |
| `server/sessions.js` | 94 | 内存会话、20 条消息窗口、限流、45 分钟休息、2 小时清扫 |
| `server/tts.js` | 329 | 豆包 TTS 二进制协议 + Edge TTS 回退 + 短缓存 + 可用性状态 |
| `server/asr.js` | 196 | 浏览器 ↔ 豆包 SAUC 桥：鉴权头、gzip 帧、结束包去重、错误映射 |
| `server/meting.js` | 350 | 以 stdio 启 Meting MCP 子进程，做 initialize/tools/call，90s 空闲回收 |
| `server/music-stream.js` | 65 | 音乐 CDN 同源代理（域名白名单、Range 透传） |
| `server/music-intent.js` | 28 | 点歌 query 清洗（去掉"唱首歌"等噪声） |
| `server/safety.js` | 84 | 输入守卫（身份/PII/自伤）、输出过滤、贴纸选择、朗读清洗 |
| `server/config.js` | 85 | 环境变量、路径、限额、模型与 provider 配置 |
| `server/credentials.js` | 52 | 从 `~/.dsh/.credentials.yaml` 的 refs 或环境变量取 Key（带 mtime 缓存） |
| `server/media.js` | 51 | 图片/视频落盘、`/media` 解析、24h 清理 |
| `server/log.js` | 29 | `data/logs/app.log` JSONL |
| `server/director.js` / `program.js` / `riddle.js` | 121/47/25 | **影子模块，未接线**（见第 13 节） |
| `server/intent.js` | 38 | 意图词表；被 `story.js` 用来判断"孩子是不是在说别的事" |

## 6. 回合管线（`runTurn` 的真实顺序）

1. 去空白、截断 300 字；剥离开头的唤醒词（"你好奇奇，讲个故事"→"讲个故事"）；只剩唤醒词则回"嗯，我在。"。
2. `guardInput`：自伤/PII/身份问题直接给安全话术（不进模型）。
3. `checkRest`：连续聊 45 分钟 → 休息 5 分钟；`rateLimit`：10 分钟最多 30 轮。
4. "再说一遍" → 复读上一轮。
5. `planStoryTurn`：故事意图/答题/暂停/菜单 → **确定性故事轮**（不经过模型）。
6. `classifyFast`：整句问候/谢谢/再见/情绪/别画别唱 → 快路径（canned 或 180 token 小请求）。
7. 其余 → `runReact`：
   - system prompt + 最近 12 条消息 + userPayload（含故事硬提示）
   - 最多 3 轮工具；每轮解析 `[Action]`，执行后把 observation 塞回消息
   - 模型可以边流式说边调工具；句子级 TTS
   - 没有 Final Answer 时补一次"直接回答"请求
8. 输出统一走 `filterOutput`（去模型名、URL、Markdown、危险内容），再发 `assistant_done`；TTS 按句发 `speak`。

## 7. 工具与降级链

| 工具 | 主通道 | 超时/限额 | 降级 |
| --- | --- | --- | --- |
| `draw_image` | Ark Seedream | 25s，3 张/10 分钟 | 本地贴纸（`/fallback/*`）+ `image_pending` 占位 |
| `make_video` | MiniMax-H3 | 异步任务，120s 下载，1 个/10 分钟 | `video_failed` + 本地动画/角色动作 |
| `web_search` | DeepSeek Search | 10 次/10 分钟 | 天气走 wttr.in；再不行"奇奇不知道" |
| `play_music` | Meting MCP（网易/QQ/酷狗/酷我） | 90s 空闲回收 | 本地曲库 → 歌词朗读 → WebAudio 清唱 |
| `tell_story` | 本地剧本 + `data/stories.json` | 无网络 | 章节插图用 Seedream（可失败，不阻塞） |
| `car_setting`/`screen_show`/`camera_look`/`car_location`/`contact_parent` | 占位 | — | 明确回"当前设备未接入"，不假装 |

## 8. WebSocket 协议（`/ws`）

**客户端 → 服务端**：`hello`、`set_age`、`set_city`、`reset`、`interrupt`、`user_text`。

**服务端 → 客户端**（`app.js` 的 `handleEvent` 全部实现）：

| 事件 | 含义 |
| --- | --- |
| `ready` | 会话就绪 + 能力 + 配置 |
| `user_ack` | 孩子这句话被接受（可 redacted） |
| `state` | thinking / tool / speaking / idle |
| `react` | thought / action / observation（开发者模式可见） |
| `assistant_delta` / `assistant_done` | 流式文本 / 最终文本（含 `fastPath`、`story`） |
| `speak` | 一句待朗读文本 |
| `media` | 图片/音乐卡片；`image_pending`、`video_pending/ready/failed` |
| `story_choice` | 故事二选一/菜单（前端延迟到念完才显示） |
| `safety` / `rest` / `error` / `done` | 安全话术 / 休息 / 友好错误 / 本轮结束 |
| `age_changed` / `city_changed` / `reset_done` | 设置回执 |

`/ws/asr`：客户端发 `{type:"start"}` + 16k PCM 二进制；服务端回 `ready` / `partial` / `final` / `error`。

## 9. 前端架构

| 模块 | 行数 | 职责 |
| --- | --- | --- |
| `public/app.js` | 1915 | 全局编排：WS 客户端、事件分发、DOM 渲染、故事选项时序、记忆桥、家长面板、休眠/休息、提示文案、输入框 |
| `public/voice.js` | 695 | 麦克风采集（16k PCM）、VAD、唤醒词、播放中打断、ASR 流、会话状态机 |
| `public/speech.js` | 302 | `TtsQueue`（/api/tts → AudioEngine，失败退浏览器 TTS）、`MicRecorder`、`BrowserAsr` |
| `public/audio.js` | 249 | AudioContext、PCM 调度、音乐播放、音量/静音、字幕时钟、口型分析 |
| `public/caption-clock.js` | 37 | 按音频时钟切字幕（不是拿到响应就切） |
| `public/avatar-state.js` | 41 | 角色状态优先级（睡/唱/想/说/听）+ 口型门限 |
| `public/answer-layout.js` | 29 | 回答区判定（大图/音乐/空）与相册内容 |
| `public/memory-bridge.js` / `memory-rules.js` | 81/135 | 本地记忆抽取、合并索引、写入 `/api/memory` |
| `public/parent-gate.js` | 21 | 3 秒长按、5 秒撤销、60 秒自动关 |
| `public/mic-status.js` | 13 | 麦克风四态（quiet/hearing/recognizing/lost） |
| `public/voice-errors.js` | 14 | 技术错误 → 孩子能懂的一句话 |
| `public/wake-ack.js` | 20 | "我在呀"回声判别（900ms 延迟 + 2.6s 窗口） |
| `public/theme-init.js` | 10 | 首屏前定主题，避免闪白 |

### 9.1 语音状态机

`waking → listening → thinking → speaking → followup → sleeping`，另有 `error`。

- **唤醒**：partial/final 命中"你好，奇奇/奇奇你好"等；唤醒后 900ms 再说"我在呀"（防抢话），并把这句话从 ASR 结果里去掉。
- **VAD**：能量门限 + 静音 2s（唤醒态 1.5s）+ 最长 15s；播放中只探测唤醒词（barge-in），命中才切到 listening。
- **打断**：点奇奇小人 / 说唤醒词 / 点休眠，都会停 TTS + 音频 + 通知服务端 `interrupt`。

### 9.2 前端 UI 分层（z-index）

状态栏 30 → 抽屉 35 → 底部输入框 40 → 故事选项/家长弹层 60 → 大图 64/65 → toast 100。  
底部固定区：麦克风提示（26）、声音胶囊（27）、输入框（40）、故事按钮（60），互不重叠是 `ui_eval` 的硬断言。

## 10. 数据与存储

| 存储 | 位置 | 内容 | 生命周期 |
| --- | --- | --- | --- |
| 会话 | 内存 `SessionManager` | 消息窗口 20 条、年龄/城市、限流计数、待处理视频 | 2 小时无访问清扫 |
| 记忆 | `data/local_db.json` | `facts[{factKey,content,importance}]×50` + `moments×50`，单条 ≤120 字 | 跨重启；家长可删 |
| 故事 | `data/stories.json` | 当前系列、章节/段、选择、recap、待答、代称、暂停 | 跨重启 |
| 媒体 | `data/media/{images,videos}` | 生成图片/视频 | 24 小时清理 |
| 日志 | `data/logs/app.log` | JSONL：tts/asr/tool/turn 事件 | 手动/外部轮转 |

写入都是"先写 `.tmp` 再 rename"，坏文件按空库读。

## 11. 提示词与安全

- 系统提示词分块顺序：**SAFETY → PERSONA → RULES → STORY → FORMAT → TOOLS → EXAMPLES → FAST_RULES**，末尾追加记忆块（≤12 条事实 + 5 条事件）和年龄行；`PROMPTS.md` 与代码逐字一致，有测试防漂移。
- 快路径用独立的短提示（不带工具清单/示例），末尾加"（快速响应）"内部标记，前端永不显示。
- `guardInput`：身份问题（"你是真人吗"）、PII（手机号/地址/学校）、自伤 → 固定安全话术；PII 会以"已隐藏"入历史。
- `filterOutput`：模型名 → 奇奇、去 URL/标签/Markdown、危险内容替换。
- 限流：回合 30/10min、生图 3、视频 1、搜索 10；连续 45 分钟强制休息 5 分钟。

## 12. 配置与密钥

| 环境变量 | 默认 | 说明 |
| --- | --- | --- |
| `QI_QI_HOST` / `QI_QI_PORT` | 127.0.0.1 / 5288 | 监听 |
| `QI_QI_TEXT_MODEL` | deepseek-v4.1-flash | 文本模型 |
| `QI_QI_IMAGE_MODEL` | doubao-seedream-5-5-261028 | 生图 |
| `QI_QI_VIDEO_MODEL` | MiniMax-H3 | 视频 |
| `QI_QI_TTS_PROVIDER` / `QI_QI_ASR_PROVIDER` | auto | auto / doubao / edge / browser |
| `QI_QI_MAX_TURNS/IMAGES/VIDEOS/SEARCHES` | 30/3/1/10 | 10 分钟限额 |
| `QI_QI_REST_AFTER_MS` / `REST_COOLDOWN_MS` | 45min / 5min | 休息 |
| `DSH_HOME` | `~/.dsh` | 读 `.credentials.yaml` 的 refs |

密钥从 `~/.dsh/.credentials.yaml` 的 `refs`（`AIHUB_ARK_PLAN_API_KEY`、`AIHUB_DEEPSEEK_API_KEY`、`AIHUB_MINIMAX_API_KEY`、`AIHUB_VOLC_SPEECH_API_KEY`）或同名环境变量取；浏览器不持有任何 Key。

## 13. 没接线的模块（重要）

- `server/director.js`、`program.js`、`riddle.js`：导演/节目单/谜语状态机，只被 `scripts/replay-director.mjs` 和它们自己的测试引用；`agent.js`、`index.js` **没有任何 import**。运行时不会走它们。
- `server/intent.js` 只有 `story.js` 在用（判断"唱歌/画画/提问/游戏"要不要让故事让路）。
- `public/speech.js` 的 `ServerAsr` 是早期实现，当前语音链路用 `voice.js` 的 `AsrStream`；保留作工具类。
- `docs/ARCHITECTURE-v2.md` 是规划文档（Trip/导演/能力注册表），不是现状。

## 14. 测试与工具

| 工具 | 规模 | 用途 |
| --- | --- | --- |
| `node --test tests/*.test.mjs` | 22 个文件 / 183 条 | 纯函数 + 状态机 + 提示词防漂移 |
| `tests/hmi_audit.mjs` | 2 档尺寸 | 触控 ≥56/44、字号 ≥14 |
| `tests/ui_eval.mjs` | 27 控件 / 16 场景 / 52 断言 | 家长 × 儿童 UI 评测，截图+报告 |
| `scripts/replay-director.mjs` | — | 导演影子回放（未接线） |
| `scripts/build_qiqi_assets.py` 等 | — | 角色/场景/曲库素材生成 |

## 15. 已知边界

- 会话（消息窗口/限流/休息）只在内存，服务重启即清；记忆和故事在文件里。
- 车机能力（空调/屏幕/摄像头/定位/家长推送）是占位，明确说"未接入"。
- 音乐依赖 Meting MCP 子进程与外部 CDN，版权/可用性不受本项目控制。
- 无真实麦克风/扬声器的环境（headless）只能验证状态与 DOM，音频波形不在自动测试范围。
- 单人单设备假设：没有账号体系、没有多设备同步。
