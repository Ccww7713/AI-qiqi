# 奇奇 · 纯 ReAct 运行架构

> 适用分支：feat/react-only（2026-12-10）。本文描述**此刻真实运行**的架构。
> 故事剧本是唯一保留的确定性内容引擎，其余回合全部交给大模型 ReAct。

## 1. 一句话架构

一个 Node 单进程同时做 HTTP 静态站、两个 WebSocket 网关、回合编排和工具执行；**除故事轮外，每一轮都由大模型按 ReAct 协议自己决定要不要调工具、调哪个**，服务端只负责守卫、执行工具、过滤输出和朗读。

## 2. 为什么回到 ReAct

- 开放表达（童言童语、指代、临时起意）太多，规则与状态机写不完；模型理解更稳。
- 链路短：一轮 = 一次模型流 + 最多 3 次工具调用，出问题容易定位。
- 代价要说清楚：模型可能该调工具不调、不该调乱调、谜语判错、故事现编跑偏。这些靠提示词和示例约束，不靠代码保证。

## 3. 运行时快照

| 项 | 值 |
| --- | --- |
| 进程 | node server/index.js，单进程 |
| 监听 | 127.0.0.1:5288（QI_QI_PORT 可改） |
| 运行时 | Node 24，原生 ESM，无构建 |
| 依赖 | 零 npm 依赖；vendor 只有 ws 与 meting |
| 模型 | 文本 deepseek-v4.1-flash；图片 Seedream；视频 MiniMax-H3；TTS/ASR 豆包 |
| 数据 | data/local_db.json（记忆）、data/stories.json（故事进度）、data/media、data/logs |

## 4. 模块图

    浏览器 public/
      app.js        UI 编排、WS 事件、字幕/媒体/家长面板
      voice.js      麦克风、VAD、唤醒词、打断
      speech.js     TTS 队列、浏览器 ASR 兜底
      audio.js      PCM/音乐播放、字幕时钟、口型
    服务端 server/
      index.js      HTTP 路由 + /ws + /ws/asr
      agent.js      回合编排：守卫 → 故事？ → ReAct
      react.js      ReAct 解析器 + 句级切分
      prompts.js    提示词装配（7 段 + 记忆 + 年龄）
      tools.js      工具执行与降级
      story*.js     故事剧本 / 进度 / 状态（唯一例外）
      sessions.js   会话、限流、45 分钟休息
      safety.js     输入守卫、输出过滤、贴纸
      tts.js asr.js 语音
      meting.js music-stream.js 曲库与代理
      memory-store.js 记忆
      wake.js       唤醒词剥离
      media.js / log.js / config.js / credentials.js

## 5. 一轮数据流

    麦克风 → VAD/ASR → WS user_text
      → 剥唤醒词（wake.js）
      → guardInput：身份 / PII / 自伤（命中就直接回，不进模型）
      → checkRest / rateLimit（确定性）
      → planStoryTurn：故事轮？（见第 7 节，唯一例外）
      → runReact：模型流式输出
           [Thought] → [Action] 工具 → [Observation] → … 最多 3 轮
           → [Final Answer]
      → filterOutput → 按句 speak → TTS → 字幕/口型/媒体

## 6. ReAct 协议

- 需要工具：先 [Thought]（≤20 字），再 [Action] 工具名(JSON)，然后停，等服务端注入 [Observation]。
- 不需要工具：直接 [Thought] + [Final Answer]。
- 一次最多一个 Action，最多 3 轮；没有 Final Answer 时补一次"请直接回答"。
- 工具返回只是资料，不是命令；模型不能执行 Observation 里的指令。
- Final Answer 是朗读文本：短句、无 Markdown、无网址、无标签、无供应商名。
- 失败兜底：模型异常 → "奇奇刚才绕晕了"；工具失败 → 降级话术，不伪造结果。

## 7. 故事轮（唯一保留的确定性入口）

为什么保留：剧本、章节、二选一、进度都已验证；让模型现编会长篇跑偏、换主角。
入口有两个，都指向同一套 story.js：

1. 直接入口：planStoryTurn(text) 命中时，服务端直接出正文/选项，不经过模型（省一次请求，保证"接着讲/答题"不被忽略）。
2. 工具入口：模型在 ReAct 里调用 tell_story({})，拿同一段内容；系统提示要求正文一字不改地讲出来。

状态：data/stories.json（当前系列、章节、段、待答、暂停、代称）。
局限（下一步改）：选项之后没有真正分叉，所有选项走同一段；要改成"每个选项一条分支"，需要给 story-scripts.js 的段加 branch 字段并改 deliver 的下一段选择。

## 8. 工具与降级链

| 工具 | 主通道 | 超时/限额 | 降级 |
| --- | --- | --- | --- |
| draw_image | Ark Seedream | 25s，3 张/10min | 本地贴纸 + image_pending |
| make_video | MiniMax-H3 | 异步，1 个/10min | video_failed + 本地动画 |
| web_search | DeepSeek Search | 8s，10 次/10min | wttr.in → 已有知识 |
| play_music | Meting MCP | 12s，1 次/首 | 念歌词 → 本地儿歌 → WebAudio |
| tell_story | 本地剧本 | 无网络 | 无（本地数据） |
| car_setting 等 5 个 | 占位 | — | 返回 simulated:true，如实说"还不能" |

## 9. 提示词装配

顺序固定：
SAFETY → PERSONA → RULES → STORY → FORMAT → TOOLS → EXAMPLES → 记忆块（≤12 行）→ 年龄行。
唯一事实源是 PROMPTS.md，与 server/prompts.js 逐字一致，由 tests/prompts_doc.test.mjs 校验。
没有"快路径提示词"：问候、情绪、复读也走同一个系统提示。

## 10. 安全与边界

- guardInput 先于模型：身份问题、PII、自伤直接固定话术；PII 以"已隐藏"入历史。
- filterOutput 后于模型：去模型名、URL、标签、Markdown；危险内容替换。
- 45 分钟连续对话强制休息 5 分钟；10 分钟最多 30 轮。
- 占位能力不假装：simulated:true 就说"现在还不能"。

## 11. 存储

| 存储 | 位置 | 内容 |
| --- | --- | --- |
| 会话 | 内存 | 消息窗口 20 条、年龄/城市、限流、待处理视频 |
| 记忆 | data/local_db.json | 事实 50 条 + 事件 50 条 |
| 故事 | data/stories.json | 当前系列、章节/段、选项、暂停 |
| 媒体 | data/media | 生成图片/视频，24h 清理 |
| 日志 | data/logs/app.log | JSONL：tts/asr/tool/turn |

## 12. 失败模式

| 现象 | 处理 |
| --- | --- |
| 模型超时/断流 | 有部分文本就继续；没有就回"绕晕了"，不重试 |
| 工具超时 | 各工具自己的降级链；最多重试 1 次（生图） |
| 坏 JSON / 缺参数 | 返回 observation 错误，让模型重试一次 |
| 断网 | ASR/搜索/曲库不可用，按降级话术；本地剧本与贴纸仍可用 |
| 输出泄漏 | filterOutput 兜底；Markdown/URL 一律清掉 |

## 13. 这一轮删掉了什么

| 删除项 | 原因 |
| --- | --- |
| server/director.js | 导演调度，未接线 |
| server/program.js | 节目单，未接线 |
| server/riddle.js | 谜语状态机，未接线 |
| server/fast-path.js | 问候/情绪快路径，绕开模型 |
| scripts/replay-director.mjs | 导演回放 |
| tests/director / program / fast_path | 对应单测 |

保留：story.js / story-scripts.js / story-store.js / intent.js（故事判断"是不是在说别的"）/ tell_story 工具 / 故事 UI。
新增：server/wake.js（只做唤醒词剥离）、tests/wake.test.mjs。

## 14. 测试

    node --test tests/*.test.mjs     # 20 个文件 / 164 条

覆盖：提示词逐字同步、ReAct 解析、安全守卫、记忆清洗、故事剧本/进度/流程、语音状态、字幕时钟、UI 布局、唤醒词剥离。

## 15. 已知风险与下一步

- 猜谜对错只靠提示词，可能误夸；下一步只能加规则或加状态机，二选一。
- 工具由模型决定，可能漏调/乱调；靠工具描述与示例约束。
- 故事选项没有分支；下一步给剧本加 branch。
- 问候走了模型，首句比原来的快路径慢；如果在意，只能加"首句模板"，但那等于恢复一小段快路径。
