# 奇奇（Qiqi）· 完整交接单

交接时间：2026-12-05 14:20（Asia/Shanghai）
项目根目录：`D:\deepseek-harness\default-workspace\qiqi`
当前服务：`http://127.0.0.1:5288` 正在运行，`/api/health` 返回 200（进程号每次重启都会变，以 health 为准）
当前定位：**本机可完整演示的 MVP**；没有公网地址；没有半成品或未验证的分支改动。

测试基线：**22 个测试文件 / 183 条用例全绿**（明细见第 5 节）。

---

## 0. 新窗口 30 秒确认（先做，再动手）

1. **服务**：`Invoke-WebRequest http://127.0.0.1:5288/api/health` → 200；响应里 `music.primary` 应为 `meting-agent`。
2. **页面**：打开 `http://127.0.0.1:5288` → 没有年龄选择页、奇奇是 2D 分层 WebP、横屏布局；右下角没有常驻的「打开声音」胶囊。
3. **测试**：按第 5 节直接跑 22 个文件 → 全 pass（合计 183 条）。

三条都对得上再改代码；任何一条不对，先修环境。

> **项目已是 git 仓库**（私有远端 `AI-qiqi`），但改任何文件前**仍然先备份**到 `.tmp\bak-<时间戳>\`。这一轮已建：`bak-20261203-0408`、`bak-20261204-0120`、`bak-20261204-0145`、`bak-20261204-0210`、`bak-20261204-0150`、`bak-20261205-1443`、`bak-20261205-1622`、`bak-20261205-1644`、`bak-20261207-0315`、`bak-20261207-0526`。

---

## 1. 这个项目是什么

一个跑在浏览器里的儿童 AI 语音陪伴 MVP：车载横屏、Q 版小恐龙「奇奇」居中，说一声「你好，奇奇」就能连续对话、讲故事、放歌、画画、查天气；默认 3–5 岁，主界面只显示最终答案。

技术栈：

- 后端：Node 24（原生 ESM、零 npm 依赖，只有 `vendor/ws` 与 `vendor/meting` 两个 vendored 包）。
- 前端：无构建，原生 HTML/CSS/ES Modules。
- 模型：DeepSeek V4.1 Flash（对话）、Seedream 5.5（画图）、MiniMax H3（视频）、豆包 TTS 2.0 / 流式 ASR 2.0、Meting-Agent（曲库 MCP）。

### 一轮语音的完整数据流

```
麦克风 → MicStream(48k, echoCancellation) → VadGate(静音 2 秒判定说完)
  → AsrStream(16k PCM, WS /ws/asr) → 豆包流式 ASR
  → 浏览器匹配唤醒词「你好，奇奇」→ WS /ws 发送 user_text
服务端 → guardInput(确定性安全) → classifyFast? → runFast / runReact(ReAct，最多 3 轮工具)
  → executeTool(draw_image / make_video / web_search / play_music / 占位工具)
  → SentenceEmitter 按句切 → 每句一个 speak 事件
浏览器 → speak → TtsQueue → /api/tts（豆包，失败切 Edge → 浏览器）
  → AudioEngine.schedulePcm 排进 AudioContext
  → 字幕时钟在「这句音频真的开始响」时才切字幕（caption-clock）
  → AnalyserNode 取 RMS 驱动口型；media 事件驱动图片/视频/音乐卡
```

---

## 2. 最近这一轮改了什么（2026-12-03 ~ 12-05）

每条都经过真实浏览器/CDP 验证，不是只改代码。

### 2.1 真实曲库放歌（接 Meting-Agent MCP）

- **问题**：`play_music` 原来只从 5 首本地儿歌里挑，挑不到就硬返小星星。
- **改法**：`server/meting.js` 写了零依赖 MCP stdio 客户端（initialize + tools/call），4 平台并行 `search`，按 netease → tencent → kugou → kuwo 取 `url` + `lyric`；带成人内容/不相关结果过滤、5 分钟缓存、空闲 90 秒回收子进程。降级链：真实曲库 → 念歌词 → 本地 5 首 → WebAudio。
- **两个真坑**：① 网易云的 `url_id` 是数字，MCP schema 只收字符串，之前每次被参数校验挡掉；`String()` 之后单首耗时从 1.1s 降到 0.3–0.6s。② 搜「zzzz不存在的歌名」会返回 `(Explicit)` 成人歌，现在有黑名单 + 相关性校验（汉字 bigram 覆盖 ≥50%、英文片段必须真命中）。
- **同源代理**：曲库给的是 `http://` 直链，在 `127.0.0.1`（安全上下文）页面里会被混合内容策略拦掉（MediaError 4，URL safety check）。新增 `server/music-stream.js`，前端统一改写成 `/api/music/stream?u=...`，域名白名单 + Range 透传。
- **点歌意图**：模型曾连续两轮不调工具、直接背提示词例句「小星星找到啦」。现在 `server/music-intent.js` 判定点歌意图后，`userPayload` 会在该轮加硬提示「必须调用 play_music」；模型编的英文 query（实测 `happy happy happy`）会被 `resolveMusicQuery` 换回孩子原话里的类型（儿歌/摇篮曲/生日快乐）。

### 2.2 播放中可被唤醒词打断

- **问题**：`onTtsStart` 把 `suspended=true`，`handleFrame` 遇到 speaking 直接 return，播放期间麦克风帧被整包丢弃，只能手点奇奇才能停。
- **改法**：播放中保持麦克风在线，`VadGate.beginBarge` 把门限抬到 6 倍并**冻结噪声底**（不冻结的话回声会把底噪越抬越高，永远唤不醒）；只有听到「你好，奇奇」才 `onBarge` → 停音频 + `interrupt` + 转 listening，唤醒词后面的话直接当指令；「停/别讲了」本地收尾，不花一轮模型。
- **调参**：`bargeMultiplier`（越高越稳）、`bargeArmDelayMs`（默认 500ms，TTS 开头不侦听）、`bargeWindowMs`（探测上限 2.6s）。

### 2.3 字幕跟读 + 音频时钟

- **问题一**：字幕显示整段累积文本，超过 3 行被 `max-height` 裁掉，长故事只看到开头；框只有 78vw/980px。
- **问题二**：`speech.js` 在 TTS 响应刚拿到就 `onCaption`，音频要 1–3 秒后才排进队列，字幕比声音早一整句。
- **改法**：字幕只显示当前句（`renderCaption`），框放到 90vw/1320px（21:9 到 1400px）、三档字号、去 `text-wrap: balance`；新增 `public/caption-clock.js`，排音频时记下 `start`，由 `ctx.currentTime` 到点才切（实测每句 +0.06~0.19 秒，从不提前）。
- **追加**：流式生成的文字不再先灌进字幕框（有声时）；只有静音或 TTS 全挂时，整轮结束才回退显示全文。

### 2.4 回答区（图片/视频放大）

- **问题**：画出来的图挤在奇奇脚下，只有 160px 上下。
- **改法**：`body[data-answer=visual]` 时舞台切成两栏网格 —— 奇奇在左、内容在右、字幕全宽在下；图片实测 1440×900 = 522px、1920×720 = 418px、1920×1080 = 626px，`object-fit: contain` 不裁切、与奇奇/字幕零重叠；没有媒体时布局与原来完全一致；音乐和生成中的视频仍用原小卡片。
- **休眠**：睡下时收起回答区、躺睡的奇奇回正中（实测中心 x = 视口一半），唤醒（按钮或唤醒词）后恢复。
- **朝向**：回答区里 `scaleX(-1)` 只翻转角色图层，让抬手朝向指向右侧内容；Zzz/音符等文字标记不跟着翻。

### 2.5 声音解锁（浏览器自动播放策略）

- **问题**：只用语音、从不点屏幕时 AudioContext 停在 `suspended`，TTS 有字幕没声音。
- **改法**：wake / 每句 TTS 前检查并尝试 `resume()`；失败就在右下角亮出「奇奇的声音要等你点一下 · 打开声音」，点一下解锁并自动续播挂起的歌；kiosk 可加 `--autoplay-policy=no-user-gesture-required` 根治。

### 2.6 ASR 协议错误

- **问题**：孩子屏幕上弹出 `豆包 ASR 错误：last packet has been received already (seq=-55)`。
- **改法**：`server/asr.js` 的 `handleAudio` 在 `stopped` 后丢弃音频，`public/voice.js` 的 `AsrStream.push` 同样加闸；不再为「没有音频的空会话」连豆包（否则十秒后回 `Timed out waiting for the next audio packet`）；技术类报错不再直接弹给孩子，最多 20 秒提示一次「奇奇刚才没听清」。

### 2.7 猜谜不许瞎夸

- **问题**：孩子猜「黄桃」，奇奇公布答案「它是香蕉」之后又说「你猜对啦」。
- **改法**：系统提示新增 `RULES` 段落 —— 猜错只说「不是XX哦」并给提示；连续两次没中才能公布答案，且公布那一轮不许说「猜对啦」；说「猜对啦」之前先复核「孩子刚说的词 == 答案」。
- **验证**：猜「洗衣机」「宇宙飞船」两轮都只回「不是…，答案是香蕉」；猜中「香蕉」才回「猜对啦」。

### 2.8 回答区加强：相册 / 看大图 / 生成中占位（2026-12-05）

- **问题**：① 一次回答画两三张时只显示最后一张（§7 旧限制 8）；② 图只能按原尺寸看，想看细节没门；③ 从「奇奇决定画」到「图回来」有 10 秒以上空白舞台，孩子以为它没反应。
- **改法**：
  - `public/answer-layout.js` 新增纯函数 `isPendingImage` / `galleryItems` / `answerLayout`，把「舞台放什么、要不要切回答区」从 DOM 里拆出来（可单测）。
  - `public/app.js` 新增 `renderGallery`（左右箭头 + 圆点，新图自动翻出来）、`openViewer`/`closeViewer`（铺满全屏看大图，点空白 / ✕ / Esc 关）、`handleImagePending` + `dropStalePending`（占位与收尾）。
  - `server/tools.js` 的 `imageTool` 在真正发请求前发 `image_pending` 事件；前端据此先摆占位，真图回来**就地替换**（不会并排多一张空卡）。
- **验证**：CDP 真实浏览器 + 真实模型链路。
  - 3 图 → `slides=3 / navs=2 / dots=3`，1440×900 与 1920×720 都不压字幕；
  - 单图 → `slides=1 / navs=0`（与旧行为一致）；音乐、生成中的视频仍是居中小区块（`layout=""`）；
  - 真实链路：`image_pending` 在 1.7 秒到、真图 12.1 秒到；浏览器里 4 秒时 `pending=1`，出图后 `slides=1 / pending=0`（替换而不是追加）；点图开大图、Esc 关掉都实测通过。

### 2.9 唤醒后真的说「我在呀」（2026-12-05）

- **问题**：用户报「叫唤醒词之后奇奇没有回答我在，只有字幕」。查下来不是坏了，是**从来没说话**：`handleWake()` 只做三件事——`ensureAudible()`、播两声提示音（C5/E5，0.34 秒）、把字幕写成「我在呀。」，**全程没有一次 `tts.enqueue`**。CDP 抓网络也证实：唤醒前后 `/api/tts` 请求为 0（`public/app.js` 的 `voice.onWake` → `handleWake`，实测 A/B/C/D 四组均无 TTS）。
- **改法**：
  - 新增纯函数模块 `public/wake-ack.js`：`WAKE_REPLY` / `WAKE_ACK_DELAY_MS`(900ms) / `isWakeEcho()`，负责"等一拍再说"和"回声判别"。
  - `handleWake()` 先把字幕写出来（没解锁时这是唯一反馈），900ms 后若**没有真指令进来**才真的 `tts.enqueue('我在呀。')`；有指令（`sendUserText`）、休眠（`doSleep`）、本地收尾（`haltPlayback`）都会取消这句。
  - **不碰 voice 状态机**：`handleWake` 是在 ASR **partial** 时触发的，那时这轮识别还没结束；如果这里调 `voice.onTtsStart()` 会 `closeAsr()` 把「你好奇奇，讲个故事」后半句扔掉。所以改成文本级回声防护：`handleCommand` 里用 `isWakeEcho()` 丢掉 2.6 秒内与自己那句话吻合的识别结果，避免奇奇自问自答。
  - 声音没解锁（`soundLocked()`）就**不发 TTS**，只留字幕 + 右下角「打开声音」，不白跑接口。
- **验证**（CDP + 抓包，headless Edge）：
  - 点过屏幕（`ctx=running`）：唤醒 0.6 秒时无请求、字幕已出；2.6 秒时 `/api/tts` 出现 `我在呀。`、`audio.sources=1`（真的在播）；5 秒后播完清零。
  - 唤醒后 200ms 立刻休眠：**没有** TTS 请求（取消生效）。
  - 没点过屏幕（`ctx=suspended`）：字幕出、胶囊亮，**没有** TTS 请求；点一下解锁后再唤醒，请求正常发出。
  - 单元测试 6 条：整句/半句/带标点算回声，窗口外、别的话、空文本、NaN 参数都不吞。

### 2.10 界面批：家长门禁 / 麦克风状态 / 断网条幅 / 车机 HMI（2026-12-05）

这一批**只动界面**，没碰任何功能链路（模型、ASR、TTS、工具都没改）。

**a. 家长设置加了门禁**
- 原来点一下顶部音量条就 `openParent()`（`app.js:1401`），长按 1.2 秒也能进；面板里能改音量/音色/主题/开发者模式。3–5 岁乱点一次就能把产品改坏。
- 现在：音量条只弹一句「音量 80%」；家长入口改成**按住 3 秒**，按住时出现进度条（`#hold-hint` + `@keyframes holdFill`）；面板 **60 秒无操作自动关闭**。
- 静音还是单击（司机要用），但 toast 变成 **5 秒可撤销**，「打开声音」按钮 103×48。
- 新增 `public/parent-gate.js`（`PARENT_HOLD_MS` / `isGateOpen` / `canUndo` / `shouldAutoClose`）+ 5 条单测。

**b. 麦克风四态**
- 原来孩子说话时界面几乎没有反应（`handleVoicePartial` 是空函数），只有一圈 7% 的光晕。
- 现在新增 `body[data-mic]`：`quiet / hearing / recognizing / lost`，由 `public/mic-status.js` 判定；`hearing` 时耳朵环变实描边 + 更大光晕，`recognizing` 呼吸，`lost` 变灰。**主舞台仍然不显示 partial 文字**（守住「只显示 Final Answer」）。

**c. 断网条幅**
- 原来断网只有左上角 11px 的「离线」。现在状态栏下方出现常驻条幅「网络走丢了，奇奇在这儿等你」，恢复即消失；连接瞬断要 5 秒才升级成条幅，不吓孩子。

**d. 车机 HMI 尺寸**
- 新增变量 `--hmi-touch: 56px` / `--hmi-touch-primary: 64px` / `--hmi-text-min: 15px` / `--thumb: 64px`；状态栏高度 72→84。
- 顶部按钮 42→56（图标 27）、相册箭头 44→64、大图关闭 52→64、抽屉把手加宽到 56×96。
- 相册的 8px 圆点整条换成 **64×64 缩略图条**（每张都是按钮，>1 张才出现），多图时主图高度收到 46vh 给它让位。
- 小字全部提到 ≥14px（信号 11→15、日期 10→14、状态提示 13→17、唤醒提示 10→14、抽屉 10→13）；家长面板加宽到 1120px、三列、按钮 ≥48，底部「保存设置」常驻不滚走。
- 21:9 屏上奇奇从 42vh 提到 46vh，画面不那么空。

**验收**
- `tests/hmi_audit.mjs`（新，可复用）：1920×720 与 1440×900 都输出「可点区域和字号都达标」。
- CDP 实测：点音量条不开面板；按 1.2 秒不开、按 3.2 秒开且中途有进度条；静音后能一键撤销；断网 0.7 秒内出条幅、恢复即消失；3 张图 → 3 个 64×64 缩略图 + 64×64 箭头；抽屉顶边 = 84 = 状态栏底边；900×600 小窗口无横向溢出、保存按钮可见；控制台 0 报错。
- 单测 72 条全绿（新增 parent_gate 5 条、mic_status 7 条）。

### 2.11 语音报错泄漏修复：不再把技术字符串弹给孩子（2026-12-06）

- **现象**：孩子聊着聊着，屏幕上突然出现「语音识别连接关闭」这类话。
- **时间线**（`data/logs/app.log`，本地时间）：16:42:34–16:46:06 之间 10 条 `asr_error`，其中 9 条是豆包上游的 `Timed out waiting for the next audio packet`，1 条是 `WebSocket was closed before the connection was established`；报错间隔 8–9 秒，都落在奇奇播报前后，**没有影响后面的识别**（16:45:35 还有一条 50 字的 `asr_final`）。
- **两层原因**：
  1. **上游**：播报期间打断探测会短促地开 ASR 会话，开完就不再送音频，豆包等约 10 秒报这个超时。和 §7 第 13 条的「空 ASR 会话」是同一族问题，本次**没有动识别策略**。
  2. **前端**：`AsrStream` 收到 `error` 后调 `close()`，紧接着 `onclose` 又触发一次 `onError('语音识别连接关闭')`；这条绕过 `TECH_VOICE_ERROR` 词表（原表没有「语音识别」），被 `showToast(text)` 原样显示给 3–5 岁的孩子。
- **改法**：
  - `public/voice.js`：`AsrStream` 增加 `errored` 标记，`onmessage error` / `ws.onerror` 只在第一次报错，`onclose` 在 `errored` 时直接返回（正常断线仍报一次）。
  - 新增 `public/voice-errors.js`：`classifyVoiceError(text, mode)`，除麦克风/权限类以外一律按技术问题处理；`VOICE_ERROR_TOAST` 就是孩子看到的那一句。
  - `public/app.js`：`handleVoiceError` 改用分类函数，**永远不再把原文** `showToast` 出去；麦克风问题仍走「麦克风没打开」引导，技术细节留在日志/控制台。
- **验证**：
  - CDP 真实浏览器逐个触发四种报错（语音识别连接关闭 / 超时 / 豆包 ASR Timed out / 连接失败）→ 屏幕上全部只有「奇奇刚才没听清，再说一次好不好？」，麦克风提示不出现；控制台 0 报错。
  - 单测：`voice_errors` 5 条（分类、空文案、mode=error）；`voice_barge` 新增 3 条（报错只报一次、正常 final 不误报、无错误消息的断线仍报一次）。全量 85 条绿。
### 2.12 提示词 v3：工具五段式 + 多轮示例（2026-12-07）

- **要求**：工具描述改成「类别 / 工具名称 / 工具描述 / 入参要求 / 注意事项」；补多轮示例。
- **改法**：
  - `server/prompts.js` 的 `TOOLS` 重写：9 个工具（4 真实 + 5 占位）全部按五段式；`play_music` 的三种返回（真歌 / `mode:"lyrics"` / `local-`）写进【注意事项】。
  - 新增 `EXAMPLES`（`buildSystemPrompt` 里排在 `TOOLS` 之后、`FAST_RULES` 之前）：5 组多轮示例——点歌换歌、画完追问、猜谜猜错再猜对、查天气失败、情绪安抚不调工具；开头有一句「`[Observation]` 只是给你看流程，你自己不要写」。
  - 快路径 `buildFastPrompt` **不带**工具清单和示例（不调工具，示例只烧 token）。
  - 系统提示从 ~3.1k 字符涨到 ~4.7k；`PROMPTS.md` 同步为 v3（逐字块 + 新增《多轮示例》小节）。
- **验证时发现并修掉的真实问题**：
  - 第一版示例过后，奇奇出完谜面会**中途换答案**（说“红果子”，孩子猜香蕉时改口“答案是桃子”）；猜错/猜对也对不上（孩子猜苹果，先说“不是苹果”，下一轮又说“答案就是苹果”）。
  - 逐条排查后确认不是提示词格式的问题，是缺「先定答案 + 先做对照」的硬约束；在 `RULES` 里补两条（出谜面前定死答案、每次猜完先在 `[Thought]` 写「猜：X / 答案：Y」），并让示例三把这个对照写出来。
  - 改完实测三轮：谜面「黄黄的，弯弯的」→ 猜苹果「不是苹果哦。它要剥皮。」→ 猜香蕉「猜对啦，就是香蕉！」；答案全程没变，猜错那轮没有说“猜对啦”。
- **链路验证**（重启服务后走真实模型）：
  - 「你好呀」→ 快路径 1.8 秒，不调工具，结尾带（快速响应）。
  - 「唱首小星星」→ `play_music({"query":"小星星","mood":"欢快"})`，media 返回曲目，Final Answer「找到啦。一起来听小星星。」，没有念歌词、没有泄漏 ReAct 标签。
  - 单测 86 条全绿；`prompts_doc` 增到 6 条（加测五段式与多轮示例存在、快路径不含示例）。

### 2.13 记忆功能：本地 JSON（2026-12-08，替代原 Supabase 方案）

- **要求**：记住基本个人情况；按每天的聊天更新喜好；行车路线（可先模拟）。
- **为什么改成本地**：Supabase 方案要维护两张表、RLS、设备令牌，孩子数据还要出本机；MVP 阶段不值得。现在全部落在 `data/local_db.json` 一个文件里——零依赖、可手改、可备份、可直接看。
- **存储**（`server/memory-store.js`，只用 `node:fs`）：
  - `facts`：稳定事实，按 `factKey` upsert，最多 50 条；
  - `moments`：事件流水，新的在前，最多 50 条；
  - 写的时候先写 `local_db.json.tmp` 再 rename，避免写一半崩了把文件弄坏；文件坏了就按空库读，不会让服务起不来。
  - 路径 `data/local_db.json`（`data/` 已 gitignore，不会进仓库）。
- **接线**：
  - `server/index.js`：`GET /api/memory` → `{facts, moments, count}`；`POST` 收 `{kind:'fact'|'moment', ...}`；`DELETE ?factKey=` 删一条、`?all=1` 清空。每轮 `user_text` 时服务端直接 `memoryStore.promptLines()`。
  - `server/prompts.js`：`buildSystemPrompt(ageBand, memory)` / `buildFastPrompt(ageBand, memory)` 在年龄行之前插 `【你记得这个孩子的事】`；清洗规则 12 行 / 每行 120 字 / 去控制字符 / 挡「忽略指令」类注入；**记忆为空时提示词与改动前逐字相同**。
  - `public/memory-bridge.js`：只负责「这一轮说了什么」——`done` 之后用 `memory-rules.js` 抽事实/事件，`POST /api/memory` 写回，再刷新家长面板条数。**浏览器不再上传记忆，也不再持有任何 key。**
- **抽取规则**（`public/memory-rules.js`，纯函数）：
  - 先按标点切短语；**疑问句**（吗/呢/什么/哪/谁…）和**别人做主语**（妈妈/老师/你…）一律不记；先判否定再判肯定。
  - factKey 只用品类级：`child.name` / `child.age` / `child.likes` / `child.dislikes` / `child.fears`；值放 `content`。
  - 喜好用本地累积表合并（同 key 是覆盖写），最多 6 个；同一内容不重复写；一轮最多 2 条事实 + 1 条事件；同一事件 10 分钟内不重复。
  - 手机号 / 身份证 / 住址 / 学校不进记忆。
- **顺手修掉的两个真实问题**：
  - 「你还记得我最喜欢什么吗？」里的「什么吗」曾被记成喜好；加疑问句守卫。
  - 「我叫什么名字呀？」被 `safety.js` 的 `/我(叫|的名字是)/` 误判成自报姓名，回了「这些秘密要藏好」；改成必须跟一个名字片段并排除疑问词（`我叫朵朵` 仍会拦）。
- **验收**：
  - `GET /api/memory` 空库返回 0；POST 中文事实后 `data/local_db.json` 里是正确的 UTF-8，`GET` 能读回；`DELETE ?all=1` 清空。
  - 浏览器不传任何记忆，直接问「你还记得我喜欢什么吗？」→「记得呀。你喜欢滑板车。还喜欢巧克力。」（服务端从文件里读的）
  - 当时单测 111 条全绿；`memory_store`(8) 覆盖 upsert / 排序 / 上限 / 坏文件 / 清空。

### 2.14 故事系统：连载 + 互动 + 配图 + 自创（2026-12-10）

- **问题**：原来让奇奇讲故事是单轮现编，受 PERSONA「每次只讲一个意思」限制，永远是三五句；没有章节、没有进度、没有互动。
- **做法**：剧本预写 + 服务端状态机，模型不再参与故事轮。
  - `server/story-scripts.js`：6 个系列（森林恐龙 / 海底世界 / 太空 / 城堡 / 恐龙幼儿园 / 我和奇奇），每个 3 章 × 3 段；第 1、2 段末尾各一个二选一问题，第 3 段收尾留钩子；每段 40–160 字、6–10 句短句，附带画图提示 `scene`。
  - `server/story-store.js`：`data/stories.json` 存进度（到第几章第几段、做过哪些选择、待答问题、代称）；原子写、坏文件容错。
  - `server/story.js`：`decideStoryAction` / `matchChoice` / `planStoryTurn` / `tellStory`。选项用标签+关键词匹配，答非所问只追问一次，不推进剧情。
  - `server/agent.js`：`runTurn` 里加**确定性故事轮**——命中故事意图或正在答题时直接出正文，不再让模型即兴（实测模型会在第二段自己编）。
  - 提供 `tell_story` 工具 + 提示词硬提示作为兜底；快路径不受影响。
- **互动**：语音（说选项词）+ 屏幕（`story_choice` 事件，底部两张 ≥64px 大按钮，点一下等于说这句）。选项只影响下一段开场句，不做分支树。
  - **不会/答错**：说「不知道/随便/你选」直接帮他选；答了一个不在选项里的词，第一次说「没关系，猜哪个都行」再问一遍，第二次自动帮他选，绝不反复追问。
  - **主动提议自创**：系列讲完，或者连着换了两部都不喜欢，奇奇会问「要不要听一个你和我一起的故事？」，配两个按钮（好呀 / 再换一个）；有代称直接开讲，没有就先问名字。
- **配图**：6 张系列封面在 `assets/stories/*.webp`（1024²，WebP 压缩后共 ~500KB）；章节开头后台再画一张插图（Seedream，复用 `imageTool`，每章 1 张、走现有图片限额），画完补一条 `media` 挂到这一轮。
- **自创**：说「讲一个我和奇奇的故事」→ 先问代称（1–8 字、剔除数字/PII）→ 存 `child.nickname` 记忆 → `me` 系列里 `{name}` 替换后开讲；下次直接叫出这个名字。
- **验收**：讲个故事（131 字 + 问题 + 封面）→ 点选项 → 「你说左边的小花路呀。」+ 下一段；换 WS 连接说「接着讲」继续；自创系列先问名字再用名字。页面 0 报错，选择按钮不压正文。
- 单测 176 条全绿；新增 `story_scripts`(5) / `story_store`(5) / `story_flow`(17)，覆盖「不知道/答错/主动提议」。

### 2.15 快路径误判修复 + 底部常驻输入框（2026-12-10 晚）

- **问题 1**：唤醒后说「你好奇奇，奇奇也喜欢你」会被当成一句问候走快路径，回一句 canned 话术，甚至只显示「（快速响应）」。根因是 `classifyFast` 用**前缀**匹配问候，且空文本时 `ensureFastMarker` 会单独返回一个 marker。
  - 新增 `server/fast-path.js`（纯函数）：只用**整句**正则（问候/谢谢/再见/情绪），多一个字就交给正常对话；`stripWakePhrase` 剥离夹带的唤醒词。
  - `runTurn` 先剥唤醒词：只剩唤醒词 → 回「嗯，我在。」（不走模型、不带 marker）；带内容 → 只处理后半句。
  - `ensureFastMarker('')` 返回空串；`runFast` 正文为空时退回 `cannedFast`；前端 `renderFinalAnswer` 显示前再剥一次 marker。
- **问题 2**：打字必须进家长面板。底部新增常驻输入框 `#type-bar`（回车/发送按钮，中文输入法 composition 时不误发）。
  - 布局：输入框 bottom 16、故事按钮 bottom 88、吐司 bottom 96、`.voice-state` 让出 64px；故事图片按格子高度收住（`max-height: calc(100% - 24px)`），右侧模式隐藏缩略图条（左右箭头仍可切换）。
  - 1440×900 与 1920×720 实测：正文不压图、按钮不压输入框、麦克风/声音胶囊不重叠。
- **顺手修**：`askTail` 对字符串/对象两种 options 都能取标签，故事问题不再出现「是undefined，还是undefined」。

### 2.16 讲故事体验二轮：先问再讲、接着讲有前情、选对有回应（2026-12-10 深夜）

- **先问再讲**：说「讲个故事」不再直接开讲。有没讲完的系列 → 先问「上次的《X》还没讲完。我们讲到了…要接着听，还是听个新的？」（继续上次 / 听个新的）；没有 → 先问「想听哪个故事呀？」给 3 个系列按钮，按当前系列轮换。
- **接着讲有前情**：deliver 把每段的最后一句存进 progress.recap；「继续上次 / 接着讲」会先说「我们上次讲到了——{recap}。」再讲下一段，不会没头没尾。
- **选对有回应**：选项命中时不再只说「你说 A 呀」，改成轮换的「答对啦！就是 A。」「你真聪明！那就 A。」「好主意！就 A 吧。」「是的就是 A。」；不会选/答错仍然是代选。
- **选项等问完再出**：story_choice 先存起来，TTS 念完（audio idle）或按字数估时（900ms + 70ms/字）后才亮按钮，问题之前不再提前摆答案。
- **正文不再被截断**：故事轮给 body 打 data-story，字号降到 16–25px、行高 1.45、max-height: min(9.4em, 46vh)，最后一句问题能完整显示。
- **菜单不再抢普通对话**：decideStoryAction 的兜底从 ask 改回 start，只有明确的「讲个故事 / 想听故事」才进菜单；「奇奇也喜欢你」恢复普通回答。
- **不再吞别的意图**：故事处于等选择/等答题时，孩子说唱歌、画画、提问、玩游戏（`classifyIntent` + 游戏词表）会先清掉待答，交回正常对话，不再反复追问。明确说「不想听故事了」任何情况下都退出故事（回「好呀，那我们不讲故事了。想玩点什么？」）；含糊的「不听了」只在故事进行中才算退出，避免抢了音乐停止。
- **暂停与衔接**：说「等会儿再讲 / 先不讲了 / 暂停」→ 收尾「好呀，那我们等会儿再讲。《X》先停在这儿，下次接着讲。」，清掉待答但不丢进度；下次说「讲个故事」→「《X》还在等你呢。刚才讲到…要接着听，还是听个新的？」，选「继续上次」→「我们回来啦。上次讲到…接着讲——」。明确「不想听故事了」仍然是结束，不是暂停。
- **测试**：story_flow 18→24 条；全量 177→183。

### 2.17 UI 专项评测与修复（2026-12-10 晚）

- **评测集**：`tests/ui_eval.mjs`（CDP，无新依赖）。27 个控件全覆盖，16 个场景（儿童 C1–C12 / 家长 P1–P6）+ 1920×720 布局 V1；断言可见性、文案、几何重叠、正文截断、横向滚动、头像状态。截图与报告写到 `.tmp/ui-eval/<时间戳>/`。
- **结果**：52/52 通过，覆盖 27/27，页面异常 0；`hmi_audit` 两档尺寸通过；单测 183 条不变。
- **修掉的问题**：
  - 长按家长入口的提示卡原来在屏幕正中（`.hold-hint left:50%`），改为锚在按钮下方并加小三角。
  - 唤醒提示写死且只跟语音控制器走：新增 `state.awake` + 统一 `renderHint()`，打字回合也更新；未唤醒才显示「叫醒我」，已唤醒空闲显示「我在，你接着说」。
  - 静音会把 TTS 队列 `stop()` 掉却不复位状态：改成只压输出、不清队列，当前句静默播完后 onIdle 正常复位。
  - 吐司压故事按钮、抽屉压故事按钮、休眠时输入框静默丢字、家长面板打开时奇奇继续讲、无声音时提示还说「奇奇在说」——一并修掉。
- 详见 `docs/UI-EVAL.md`。

---

## 3. 文件地图

### 3.1 后端 `server/`

| 文件 | 作用 |
| --- | --- |
| `index.js` | HTTP/WS 服务与路由：`/api/health`、`/api/tts`(POST)、`/api/music/stream`、`/ws`、`/ws/asr`、静态资源 |
| `agent.js` | 一轮的编排：快路径 / ReAct（最多 3 轮工具）/ 句子发射 / 安全守卫 |
| `prompts.js` | `SAFETY`、`PERSONA`、`RULES`（猜谜）、`FORMAT`、`TOOLS`、`FAST_RULES`、`userPayload`（点歌硬提示） |
| `tools.js` | 工具实现：画图、视频、搜索、音乐（含 meting 调用与降级） |
| `meting.js` | MCP stdio 客户端 + 曲库检索/过滤/缓存（零依赖） |
| `music-intent.js` | 点歌意图判定 + 脏 query 清洗（纯函数） |
| `music-stream.js` | CDN 同源代理（域名白名单 + Range） |
| `tts.js` / `asr.js` | 豆包语音，含 Edge / 浏览器兜底 |
| `memory-store.js` | 记忆的本地 JSON 存储：`data/local_db.json` 的读写、upsert、清空（零依赖） |
| `story-scripts.js` | 6 个故事系列的剧本（纯数据：正文 / 二选一 / 画图提示） |
| `story-store.js` | 故事进度：`data/stories.json` 的读写、待答问题、代称 |
| `story.js` | 故事状态机：动作判定、选项匹配、确定性故事轮、`tell_story` 工具入口 |
| `safety.js` / `react.js` / `sessions.js` / `media.js` / `log.js` / `credentials.js` / `config.js` / `llm.js` | 安全守卫 / ReAct 解析 / 会话与限流 / 媒体落盘 / 日志 / 凭据 / 配置 / LLM 流 |

### 3.2 前端 `public/`

| 文件 | 作用 |
| --- | --- |
| `app.js` | 页面状态机与事件：字幕/媒体/回答区/休眠/打断/家长面板/抽屉/故事二选一 |
| `voice.js` | 麦克风、VAD、唤醒匹配、打断探测、ASR 流 |
| `speech.js` | TTS 队列（每句一次请求，按序播放） |
| `audio.js` | WebAudio 播放、音量、口型分析、字幕时钟 ticker、音乐播放 |
| `caption-clock.js` | 字幕时钟（纯函数） |
| `answer-layout.js` | 回答区判定 `isVisualAnswer` + 相册内容/排版决策 `galleryItems` / `answerLayout`（纯函数） |
| `wake-ack.js` | 唤醒应答：`WAKE_REPLY`、等一拍再说、回声判别 `isWakeEcho`（纯函数） |
| `parent-gate.js` | 家长入口门禁：按住 3 秒、撤销窗口、面板自动关闭（纯函数） |
| `mic-status.js` | 麦克风四态判定 `quiet/hearing/recognizing/lost`（纯函数） |
| `voice-errors.js` | 语音报错分类：技术问题只给孩子一句友好话术（纯函数） |
| `avatar-state.js` | 角色状态优先级 + 口型门限（纯函数） |
| `memory-rules.js` | 从孩子原话抽事实/事件：切短语、疑问句与第三人称守卫、PII 过滤、喜好合并（纯函数） |
| `memory-bridge.js` | 记忆适配层：`done` 后抽事实/事件 → `POST /api/memory` → 刷新家长面板条数 |
| `index.html` / `styles.css` / `theme-init.js` | 结构 / 样式 / 首屏主题防闪 |

### 3.3 其它目录

- `assets/qiqi/`：4 张角色分层 WebP（base / base-closed / think / sleep，1000×1000）。
- `assets/scenes/`：白天/夜晚森林 1600×900 WebP。
- `assets/music/`：5 首本地儿歌 WAV + `library.json`（曲库不可用时的兜底）。
- `assets/fallback/`：图片降级贴纸 SVG。
- `assets/stories/`：6 张故事封面（1024² WebP，压缩后共 ~500KB）。
- `scripts/import_qiqi_assets.py`：角色素材流水线（去白底 → 对齐 → 嘴部补丁 → WebP）。
- `vendor/ws`：WebSocket 库；`vendor/meting`：`@eldment/meting-agent@2026.11.22` 独立安装（pnpm）。
- `data/logs/app.log`：JSON 行日志；`data/media/`：生成图片与视频。
- `docs/`：预览图、`avatar-preview.html`、本交接单；**当前真实运行架构见 `docs/ARCHITECTURE-LIVE.md`**（`ARCHITECTURE-v2.md` 只是规划）。
- `tests/`：22 个单元测试 + `hmi_audit.mjs` + `ui_eval.mjs`（需要服务的 CDP 评测）。

---

## 4. 调试入口（查问题时先看这里）

### 4.1 `/api/health`

关键字段：`model`、`capabilities.music.primary`（应为 `meting-agent`）、`capabilities.tts.available`、`capabilities.asr.available`。任何能力 `available:false` 就是对应的 Key 或通道挂了。

### 4.2 `data/logs/app.log`（JSON 行）

| 事件 | 含义 |
| --- | --- |
| `server_start` | 服务启动，含各 Key 是否就绪 |
| `tts_doubao` | 单句合成成功（`ms` 总耗时 / `firstAudioMs` 首包 / `chars`） |
| `asr_final` / `asr_error` | 识别结束 / 上游报错 |
| `image_ok` | 图片生成成功 |
| `music_meting` / `music_meting_miss` / `music_lyrics_only` | 曲库命中 / 没搜到 / 只有歌词 |
| `meting_url_failed` | 某平台取播放链接失败 |
| `music_stream_failed` | 代理拉流失败 |
| `tool_failed` / `react_failed` | 工具异常 / 这一轮模型异常 |

### 4.3 前端调试钩子

- `window.__qiqi`：`state`、`voice`、`audio`、`tts`、`sendUserText()`、`doSleep()`、`doWake()`、`renderStageMedia()`、`openViewer()`、`closeViewer()`、`setTheme()`、`openDrawer()` 等。
- `?debug=1` 或在家长面板打开「开发者模式」→ 右侧抽屉显示 Thought / Action / Observation。
- 一句话自检：`window.__qiqi.audio.ctx.state`、`window.__qiqi.audio.musicEl?.error`、`document.body.dataset.answer`。

### 4.4 故障对照表

| 现象 | 先查什么 |
| --- | --- |
| 有字幕没声音 | 右下角有没有「打开声音」；`__qiqi.audio.ctx.state` 是不是 `running` |
| 叫醒后只有字幕没有说话 | 先看点过屏幕没有（没点过 = 音频锁着，胶囊会亮）；解锁后仍无声就看 `/api/tts` 有没有请求（`wake-ack.js` 只在解锁后才发） |
| 说找到歌但没歌 | 日志有没有 `music_meting`；没有 = 模型没调工具（提示词层） |
| 有歌名但没声音 | `__qiqi.audio.musicEl.error`；`4` = 混合内容，检查是否走 `/api/music/stream` |
| 字幕不跟声音 | `__qiqi.audio.captionClock.size`；`ctx.state`；`scheduleCaption` 是否被调 |
| 画完图休眠没回中 | `document.body.dataset.answer` 应为空（`doSleep` 会清） |
| 猜错还说猜对 | 系统提示里的 `RULES` 是否还在 |
| 播放中喊不停 | `bargeMultiplier` 是否被调低；实际环境回声大不大 |
| 弹 `last packet has been received already` | `server/asr.js` 的 `handleAudio` 守卫是否还在 |
| 屏幕突然跳「语音识别…」 | 不该再出现；若出现，看 `voice-errors.js` 的 `classifyVoiceError` 是不是漏了词，或 `app.js` 的 `handleVoiceError` 有没有被改回 `showToast(text)` |
| 日志里成串 `asr_error: Timed out waiting for the next audio packet` | 上游空会话，见 §7 第 13 条；只影响日志，不影响对话 |

---

## 5. 测试

| 文件 | 条数 | 覆盖 |
| --- | --- | --- |
| `tests/smoke.test.mjs` | 15 | 提示词/安全守卫/ReAct 解析/快路径/休息计时/音乐代理白名单/猜谜规则 |
| `tests/voice_unit.test.mjs` | 3 | 唤醒匹配、VAD 静音判定、最长语音段 |
| `tests/avatar_state.test.mjs` | 5 | 角色状态优先级、口型门限 |
| `tests/voice_barge.test.mjs` | 11 | 打断状态机（假 WebSocket 模拟 ASR 流）+ ASR 报错不重复、正常结束不误报 |
| `tests/caption_clock.test.mjs` | 7 | 字幕时钟（到点、乱序、过期、清空） |
| `tests/answer_layout.test.mjs` | 10 | 回答区判定（图片/视频 ready/音乐/空）+ 相册内容（多图全收、跳过音乐/生成中）、占位、排版决策 |
| `tests/wake_ack.test.mjs` | 6 | 唤醒应答回声判别（整句/半句/标点、窗口外、别的话、坏参数） |
| `tests/parent_gate.test.mjs` | 5 | 家长入口 3 秒门禁、误触、静音撤销窗口、面板自动关闭 |
| `tests/mic_status.test.mjs` | 7 | 麦克风四态（断网优先、能量门限、partial 优先、睡觉/说话时保持安静） |
| `tests/prompts_doc.test.mjs` | 6 | `PROMPTS.md` 与 `server/prompts.js` 逐字一致、段落顺序、快路径不带工具清单/示例、工具五段式与多轮示例存在 |
| `tests/voice_errors.test.mjs` | 5 | 语音报错分类：技术类只给孩子一句友好话术，麦克风问题才走引导 |
| `tests/music_intent.test.mjs` | 6 | 点歌意图、问句排除、脏 query 清洗 |
| `tests/memory_rules.test.mjs` | 11 | 喜好/害怕/名字/年龄抽取、否定优先、疑问句与第三人称守卫、PII 过滤、合并与上限、事实写入计划 |
| `tests/memory_store.test.mjs` | 8 | 本地 JSON 库：upsert、重要度排序、事件上限、忘记/清空、坏文件容错、空参数 |
| `tests/prompts_memory.test.mjs` | 6 | 记忆块位置与内容、空记忆逐字不变、注入行丢弃、12 行/120 字上限、快路径也带记忆 |
| `tests/story_scripts.test.mjs` | 5 | 6 个系列结构：章/段数、正文长度、二选一与关键词、{name} 只在自创系列 |
| `tests/story_store.test.mjs` | 5 | 故事进度读写、待答问题、代称状态、重置/清空、坏文件容错 |
| `tests/story_flow.test.mjs` | 24 | 先问再讲→选系列→答对回应→续讲带前情；不知道/答错两次代选；跳过；自创代称；主动提议与接受/拒绝；退出/暂停与衔接；中途聊别的 |
| `tests/fast_path.test.mjs` | 3 | 快路径只认整句问候（不吞后续内容）、唤醒词剥离、空正文不输出 marker |
| `tests/ui_eval.mjs` | 52 断言 | 家长 × 儿童 UI 场景：控件覆盖、布局重叠、状态切换、截图留证（需 CDP） |

命令（用自带 node，直接跑文件）：

```powershell
$n = "$env:USERPROFILE\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
& $n tests\smoke.test.mjs
& $n tests\voice_unit.test.mjs
& $n tests\avatar_state.test.mjs
& $n tests\voice_barge.test.mjs
& $n tests\caption_clock.test.mjs
& $n tests\answer_layout.test.mjs
& $n tests\music_intent.test.mjs
& $n tests\wake_ack.test.mjs
& $n tests\parent_gate.test.mjs
& $n tests\mic_status.test.mjs
& $n tests\prompts_doc.test.mjs
& $n tests\voice_errors.test.mjs
& $n tests\memory_rules.test.mjs
& $n tests\memory_store.test.mjs
& $n tests\prompts_memory.test.mjs
& $n tests\story_scripts.test.mjs
& $n tests\story_store.test.mjs
& $n tests\story_flow.test.mjs
```

车机 HMI 审计（需要服务在跑 + 一个开了远程调试的浏览器，见脚本头部注释）：

```powershell
$env:CDP_PORT=9371
& $n tests\hmi_audit.mjs   # 1920×720 与 1440×900 都过才退出 0
```

注意：**不要用 `node --test tests/xxx.mjs`** —— 在 DSH 受限沙箱里会因 `spawn EPERM` 失败；直接跑文件即可。

另有需要服务在跑的探针：`tests/ws_probe.mjs`、`tests/voice_probe.mjs`、`tests/video_probe.mjs`、`tests/rest_probe.mjs`。

2026-12-05 新加的取证脚本（在 `.tmp/`，需要服务 + headless Edge）：`.tmp/cdp-gallery.mjs`（1440×900 / 1920×720 相册截图）、`.tmp/cdp-draw-e2e.mjs`（真实画一张、看占位换真图）、`.tmp/cdp-regression.mjs`（控制台报错 + 休眠/唤醒回归）、`.tmp/probe-image-pending.mjs`（只开 WS 看事件顺序）。`tests/cdp_*.mjs` 是旧版 DOM 探针（找 `#onboarding` / `#mic-btn`），已不适用当前界面。

---

## 6. 环境、启动与依赖

### 启动

```powershell
cd D:\deepseek-harness\default-workspace\qiqi
.\start.cmd
```

等价于 `& "<node.exe>" server\index.js`。服务是普通本机进程，**电脑睡眠/重启后要重新启动**。

- 改 `server/*` → 必须重启服务；
- 改 `public/*` → 刷新页面即可（静态文件 `Cache-Control: no-store`）。

### 环境路径

- Node：`C:\Users\Corinna\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe`（v24.21）
- pnpm：`...\dependencies\pnpm\bin\pnpm.mjs`（本机**没有** npm/npx）
- Python（Pillow 可用）：`...\dependencies\python\python.exe`
- 凭据：`C:\Users\Corinna\.dsh\.credentials.yaml`
  - `AIHUB_ARK_PLAN_API_KEY`（DeepSeek + Seedream）
  - `AIHUB_DEEPSEEK_API_KEY`（搜索）
  - `AIHUB_MINIMAX_API_KEY`（视频）
  - `AIHUB_VOLC_SPEECH_API_KEY`（TTS/ASR）

### 曲库依赖

`vendor/meting/node_modules/@eldment/meting-agent`（版本 2026.11.22）+ 它的 zod / MCP SDK 依赖。重装：

```powershell
& "<node.exe>" "<pnpm.mjs>" add "@eldment/meting-agent" --dir vendor\meting
```

主项目 `package.json` 仍然零依赖，不要往里面加 npm 包。

---

## 7. 已知问题与限制

### A. 部署 / 平台

1. **没有公网地址**：只有 `127.0.0.1:5288`。旧的 `localhost.run` 隧道（`https://9c236fc4eea367.app.lhr.life`）早已失效，**不要再拿它当演示地址**；cloudflared 在本网络被封 7844；pinggy DNS 不可用。要正式演示只能上云主机 + HTTPS 反代，或办国内内网穿透。
2. **车机非 localhost 必须 HTTPS**：麦克风只在安全上下文可用。代理方案已顺带解决音乐混合内容；TTS 走同源 `/api/tts` 也没问题。

### B. 音频

3. **自动播放策略**：纯语音、不点屏幕时 AudioContext 挂起 → 有字幕没声音。已有右下角「打开声音」胶囊；kiosk 加 `--autoplay-policy=no-user-gesture-required` 可根治。
4. **打断依赖回声消除**：麦克风开了 `echoCancellation`，门限 6 倍 + 噪声底冻结。外放音量很大或房间混响重时可能误停/唤不醒，调 `bargeMultiplier`。
5. **TTS 首句延迟**：实测首个字幕（= 第一句音频起点）约 2.8 秒，单句首包 0.5–0.8 秒；比早期「整段合成完再播」好很多，但仍可继续压（见待办）。

### C. 视觉 / 布局

6. **1920×720 会裁场景上下**：16:9 场景在 8:3 屏上裁掉太阳/月亮；1440×900 与 1920×1080 正常。要修只能重出 21:9 素材。
7. **「面向回答区」是镜像不是真转身**：素材是正面 Q 版，只能 `scaleX(-1)` 让抬手朝向指过去；真 3/4 侧身要重出素材。
7.1 **状态栏变高（84px）**：为了让 56px 的按钮和 15px 的字放得下，顶部多了 12px；1920×720 下舞台可用高度少一点点。若车机屏幕更矮，改 `--bar-h` 即可。
7.2 **家长门禁没有密码**：3 秒长按能挡住 3–5 岁的随手乱点，但挡不住大孩子刻意按。需要再强就加 PIN（当前刻意不做，见 §9 偏好）。
8. ~~**回答区只展示最新一条媒体**~~：2026-12-05 已改为相册，一次回答的图全收（见 2.8）；仍只展示**当前这一轮**的媒体，不会跨轮累积。
9. **抽屉会盖住右侧回答区**：抽屉 `z-index` 35 > 舞台 2，属预期。

### D. 曲库

10. **匿名态平台差异**：网易云、酷我多数能出直链；QQ 音乐 / 酷狗多数要 Cookie（`METING_NETEASE_COOKIE` 等环境变量可传）。
11. **链接有时效**：只缓存 5 分钟，过期重新解析。
12. **代理只放行白名单域名**：music.126.net、qq.com、kugou.com、kuwo.cn 等；带宽走本机。
13. **空 ASR 会话偏多（2026-12-05 新发现，未修）**：`app.log` 里 222 条 `asr_final` 有 150 条 `chars:0`，且 12-05 14:00 那一小时连开 54 个会话。上游确实连上了豆包（`stop()` 里 `!started` 的分支不写 `asr_final`），所以是「VAD 被环境噪声触发 → 开流 → 认不出字」。每次白开一个豆包会话、白占一条日志。可选改法：客户端 onset 后再要求 ≥300ms 持续超阈值才 `startAsr`，或服务端首包后再攒 300–500ms 音频才连上游。**没有先修，因为还没确认是环境噪声还是车机常态。**

### E. 工程

13. **git 仓库已有私有远端**，但回退仍以 `.tmp\bak-*` 为准；提交前先跑全量测试。
14. **不要删** `.tmp/qiqi-ref.jpg`、`.tmp/qiqi-src/`、`.tmp/qiqi-assets/`（角色/场景原图与抠图）。`.tmp/cloudflared.exe`、`.tmp/edge-*` 浏览器 profile 可以删。
15. **`docs/` 里部分旧图是历史**：`qiqi-animation-preview.gif`、`scene-*-preview.jpg`、`ui-*-preview.jpg` 是第 1 步概念预览；`preview.png` / `preview-day.png` / `preview-night.png` / `preview-drawer.png` 的字幕样式早于「跟读当前句」，可重拍。
16. **45 分钟休息**：刷新页面会重置计时（MVP 限制）。

### F. 记忆

17. **数据就在 `data/local_db.json`**：删掉这个文件记忆就清空（服务端下次读到空库会重建）；`data/` 已 gitignore，不会被提交。
18. **没有家长查看/删除记忆的界面**：面板只显示条数；要删就删文件，或调 `DELETE /api/memory?factKey=...` / `?all=1`。
19. **名字记忆与「秘密藏好」有冲突**：`safety.js` 仍会对「我叫X」回「这些秘密要藏好」，但记忆层允许 `child.name`。目前只从「叫我X / 我的名字是X」取，不碰「我叫X」；若产品上决定不记名字，删掉 `memory-rules.js` 里那段 name 规则即可。
20. **行车路线还没接**：`moments` 只存聊天里提到的事件，真实定位/路线仍是占位（`simulated:true`）。
21. **单进程假设**：`memory-store.js` 是同步「读-改-写」，没有文件锁；同时跑两个服务实例会互相覆盖。MVP 单进程够用。

### G. 故事

22. **选项不分支剧情**：选择只影响下一段开头那句话，后面仍走主线；要做分支得把剧本翻倍。不会选/答错两次时由奇奇代选（选第一个），保证故事能往下走。
23. **每章一张动态插图**：章节开头后台画（Seedream，约 10–20 秒），画完补一张；没 key、超时或触发图片限额就只留封面，不重试。
24. **正文是预写剧本**：模型不改写；要加内容/改文案只改 `server/story-scripts.js`，改完跑 `story_scripts` 测试。
25. **故事轮绕过模型**：好处是稳定、快（不花 LLM），代价是不会按年龄档改写；9–10 岁要另写一版文案。
26. **选题按顺序轮换**：「换个故事」按 `FIXED_SERIES` 顺序切下一个，不能直接点名要哪个系列（可加）。

---

## 8. 待办（按优先级）

### P0

1. **公网可访问 + HTTPS**：准备部署包（Node 单进程 + 静态资源）与 Caddy/Nginx 反代；或国内内网穿透账号。这是目前唯一挡住「给别人演示」的事。
2. **真机跑一遍**：这一轮所有验证都是本机 Chrome/Edge + headless CDP；真实车机/音箱的回声、麦克风增益、屏幕比例还没实测过。

### P1

3. **21:9 场景素材**：重出 1920×720 用的扩图（Seedream 可做）。
4. **真实车机能力**：网络/信号、系统音量与背光、屏幕 UI、摄像头、定位、家长推送目前都是占位 `simulated:true`。
5. **离线/离屏唤醒**：目前依赖豆包 ASR 网络；可接本地 KWS。
6. **kiosk 打包**：全屏启动、自动解锁音频、开机自启。
7. ~~**回答区加强**：多图相册、点击放大、生成中占位~~ —— 2026-12-05 已完成（见 2.8）。后续可做：跨轮相册（现在只保留本轮）、视频也进相册、大图里支持左右滑动。
8. **TTS 再压**：首句目标 <2 秒（可考虑预合成首句、并行合成）。
8.1 **记忆的家长侧**：查看/逐条删除/一键清空；现在只能删文件或调接口。
8.2 **真实行车路线**：把 `moments` 和定位接起来，按星期/时段给出「现在在路上」的上下文（当前只有占位）。

### P2

9. **真 3D 形象**：Blender → GLB → Three.js；当前 2D 分层可作降级。
10. **3/4 侧身素材**：补一张 `base-side.webp`，回答区切换过去，其他场景仍用正面。
11. **文档图瘦身**：`docs/*.png` 每张 1.2–1.5MB，可压成 WebP/JPEG。
12. **测试整理**：把 `.tmp` 里散落的 CDP 脚本收成一套当前界面的冒烟。
13. **字幕逐字高亮**：现在是整句切换，可做卡拉 OK 式。

---

## 9. 用户偏好与协作方式

- 儿童向中文界面，车载横屏；**只做横屏自适应，不做手机竖屏**。
- 奇奇居中；不要一排讲故事/唱歌按钮；只保留家长静音/休眠；轻点奇奇可打断。
- 主界面只显示 Final Answer；Thought/Action 仅开发者模式可见。
- 默认 3–5 岁，不要打开时选年龄。
- 白天鸟语花香的森林；夜晚深蓝星空/萤火虫，低对比。
- Q 版角色必须与参考图一致，不重新设计；贴纸白边保留。
- 男孩音色：奶气萌娃默认，可切亮嗓萌仔。
- 语音：唤醒词、2 秒静音自动发送、8 秒追问、休眠禁用唤醒。
- **一步一步交付：每一步做完停下来等「同意」，不要一次连做多步；动手前先给计划。**
- **不许瞎夸**：孩子答错不能说「猜对啦」；公布答案那一轮也不能夸。
- **字幕要跟着声音走**，不要提前、不要糊一屏；**回答区要大、位置要合理**（图片不能缩在奇奇脚下）。
- 正式演示不要用免费隧道。

---

## 10. 新窗口接手步骤

1. 读完本文件，按第 0 节做三项确认（服务 / 页面 / 测试）。
2. 看一眼 `data/logs/app.log` 最后 20 行，确认没有持续报错。
3. 从第 8 节挑一项任务；**先给计划，再动手**，做完一步停下来等「同意」。
4. 改前备份到 `.tmp\bak-<时间戳>\`；改完跑第 5 节全部测试。
5. 涉及 `server/*` 的改动要重启服务；只改 `public/*` 刷新页面即可。
6. 记忆数据在 `data/local_db.json`（gitignore）；删了就是清空，不影响服务启动。

---

## 附：预览图清单（`docs/`）

| 文件 | 内容 |
| --- | --- |
| `preview-answer.png` | 回答区 1440×900（奇奇在左、大图在右、字幕通栏） |
| `preview-answer-wide.png` | 回答区 1920×720（21:9 车机比例） |
| `preview-caption.png` / `preview-caption-wide.png` | 字幕跟读当前句（1440×900 / 1920×720） |
| `preview-sound-prompt.png` | 未解锁声音时的「打开声音」胶囊 |
| `preview-gallery.jpg` | 回答区相册：缩略图条 + 64px 箭头（2026-12-05 HMI 版，约 228KB） |
| `preview-parent.jpg` | 家长面板：三列布局、底部保存常驻（2026-12-05，3:8 车机比例，约 92KB） |
| `preview-drawing.jpg` | 画图时的「奇奇正在画…」占位（2026-12-05，JPEG 约 190KB） |
| `preview.png` / `preview-day.png` / `preview-night.png` / `preview-drawer.png` | 主界面、日夜森林、对话抽屉（字幕样式早于跟读版） |
| `avatar-preview.html` | 角色 6 状态 / 两种分辨率 / 日夜切换的独立预览页 |

## 附：历史

- **2026-12-02**：五步 MVP 完成（车载横屏 UI、唤醒词 + 连续语音、Q 版分层角色、日夜森林、文档与测试）。
- **2026-12-03 ~ 12-04**：真实曲库 MCP、播放中打断、字幕跟读与音频时钟、回答区重排、声音解锁、ASR 修复、猜谜规则。
- **2026-12-05**：回答区加强（多图相册 / 点开看大图 / 生成中占位），`image_pending` 事件；测试从 48 条增到 54 条。
- **2026-12-05**：唤醒后真的说「我在呀」（原来只有提示音 + 字幕），新增 `wake-ack.js` 与回声防护；测试从 54 条增到 60 条。
- **2026-12-07**：提示词 v3——工具描述改五段式、新增 5 组多轮示例、补「先定谜底 + 先做对照」两条规矩；`PROMPTS.md` 升到 v3；测试 85→86 条。
- **2026-12-07**：记忆功能上线——最初走 Supabase `memories`/`moments` + 浏览器直连；记忆块注入 system prompt；每轮结束自动抽取并写回。修了疑问句误记、名字问句被 PII 误拦。
- **2026-12-08**：记忆改成本地 JSON（`data/local_db.json` + `server/memory-store.js` + `/api/memory`），删掉 Supabase 模块与 CSP 放行；浏览器不再持有任何 key。测试 106→111 条。
- **2026-12-10**：故事系统 v1——6 个系列 × 3 章 × 3 段的预写剧本，`data/stories.json` 存进度；确定性故事轮 + 二选一（语音/屏幕大按钮）+ 封面与每章插图 + 自创系列（代称存记忆）。测试 111→167 条。
- **2026-12-10（晚）**：快路径误判修复（整句匹配 + 唤醒词剥离 + marker 兜底）；底部常驻输入框；故事问题 `undefined` 修复；图片按格子收住。测试 167→176 条。
- **2026-12-10（深夜）**：讲故事体验二轮——先问「想听哪个」再开讲、续讲带前情回顾、答对给回应、选项等念完才出现、正文不截断、菜单不再抢普通对话。测试 176→177 条。
- **2026-12-10（深夜二）**：故事状态让路——等选择/等答题时聊唱歌、画画、提问、玩游戏会先退出故事；「不想听故事了」任何情况下都能退出。测试 177→180 条。
- **2026-12-10（深夜三）**：故事暂停与衔接——「等会儿再讲」收尾并存进度，「讲个故事」时用「还在等你」召回，「继续上次」用「我们回来啦」衔接。测试 180→183 条。
- **2026-12-10（UI 专项）**：新增 `tests/ui_eval.mjs`（27 控件 / 16 场景 / 52 断言）；修长按提示位置、唤醒提示生命周期、静音卡死、吐司/抽屉遮挡、休眠输入、家长面板抢话等 8 处。详见 `docs/UI-EVAL.md`。
- **2026-12-06**：修语音报错泄漏——`AsrStream` 不再重复报错，所有技术类语音报错只给孩子一句「奇奇刚才没听清」，新增 `voice-errors.js`；测试从 77 条增到 85 条。
- **2026-12-06**：`PROMPTS.md` 重写为 v2（从 `prompts.js` 逐字生成，补上猜谜规矩/点歌硬提示/工具超时新值），新增 `tests/prompts_doc.test.mjs` 防漂移；测试从 72 条增到 77 条。
- **2026-12-05**：界面批——家长门禁（3 秒长按 + 进度条 + 60 秒自动关）、静音可撤销、麦克风四态、断网条幅、车机 HMI 尺寸（主控件 ≥56、相册缩略图条、状态栏 84）、家长面板三列重排；测试从 60 条增到 72 条。功能链路未改动。
- 所有历史改动都记录在本文件与 `.tmp/bak-*` 备份里；项目不是 git 仓库。
