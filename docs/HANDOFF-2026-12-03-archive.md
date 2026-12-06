# 奇奇（Qiqi）· 项目当前进度交接单

交接时间：2026-12-02 13:20（Asia/Shanghai）
项目根目录：`D:\deepseek-harness\default-workspace\qiqi`
当前服务：`http://127.0.0.1:5288` 正在运行，`/api/health` 返回 200（model=`deepseek-v4.1-flash`，voice=`zh_male_naiqimengwa_uranus_bigtts`，TTS/ASR 均可用）
当前阶段：**五步计划全部完成**，是一个可在本机演示的完整 MVP；没有公网地址，公网隧道已关闭。

---

## 1. 当前实现到了哪一步

已经完成：

- **车载横屏 UI**：奇奇居中、顶部状态栏浮在场景上（网络、时间、音量、静音、休眠）、右侧对话抽屉、家长面板、休息遮罩、休眠遮罩。
- **唤醒词 + 连续语音**：`你好，奇奇`（兼容你好奇奇/你好呀奇奇/嗨奇奇/奇奇你好）；本地 VAD，静音 2 秒自动发送；回答后 8 秒免唤醒追问；没有录音/发送按钮。
- **Final-only**：主界面只显示最终答案，Thought/Action 只在家长开发者模式或 `?debug=1` 的抽屉里出现。
- **男孩音色**：默认「奶气萌娃」，可切「亮嗓萌仔」，Edge/浏览器 TTS 兜底，家长面板可试听。
- **新 Q 版角色**：薄荷绿小恐龙，分层 WebP（站立开嘴 / 闭嘴 / 思考 / 躺睡），TTS 音量驱动口型，唱歌音符，休眠躺睡 + Zzz；图片 404 回退旧 SVG。
- **白天/夜晚森林场景**：1600×900 WebP，0.9 秒交叉淡入；白天飞鸟/蝴蝶/花瓣，夜晚萤火虫/流星；字幕奶油牌/深蓝牌；场景图 404 回退旧 CSS 天空。
- **默认 3–5 岁**：打开即主界面，没有年龄页；旧年龄一次性迁移到 `qiqi.age.v2`；家长面板仍可改 6–8 / 9–10。
- **麦克风自动开启**：打开 500ms 后自动 `getUserMedia`；失败只显示左下角小胶囊「麦克风没打开，奇奇听不见 · 开启语音 · 帮助」，不挡主界面。
- **只做横屏**：已删除 390×844/手机竖屏规则；已实测 1280×720、1440×900、1920×720、1920×1080。
- **文档**：`docs/preview.png`、`preview-night.png`、`preview-day.png`、`preview-drawer.png` 都是当前 App 的真实截图；README/PROMPTS 已同步。
- **猜谜不瞎夸（2026-12-04）**：系统提示加 `RULES` 段落（出谜面等孩子猜；猜错只说“不是XX哦”并给提示；连续两次没中才能公布答案，且公布那一轮不许说“猜对啦”；说对之前先复核“孩子刚说的词 == 答案”）。实测：猜“洗衣机/宇宙飞船”两轮都只回“不是…，答案是香蕉”，猜中“香蕉”才回“猜对啦”。
- **回答区（2026-12-04 第 2 步）**：有图片/视频时舞台切成两栏网格——奇奇在左、内容在右、字幕全宽在下；图片实测 1440×900 为 522px、1920×720 为 418px、1920×1080 为 626px（旧版只有 160px 上下），`object-fit: contain` 不裁切、与奇奇/字幕零重叠；没有媒体时布局与原来完全一致；音乐和“生成中的视频”仍用原小卡片。休眠时自动收起回答区、躺睡的奇奇回到正中，唤醒（按钮或唤醒词）后恢复；回答区里只镜像角色图层让奇奇面向右侧内容（Zzz/音符等文字标记不跟着翻）。
- **字幕跟读当前句（2026-12-03 第 3 步）**：字幕框不再倒整段文字，只显示 TTS 正在念的那一句（`TtsQueue.onCaption` → `renderCaption`），长句自动降字号；框宽从 78vw/980px 放到 90vw/1320px（21:9 到 1400px），去掉 `text-wrap: balance`，最大高度 3 行不裁切。20+ 句的长故事能跟到最后一句，全文仍在右侧抽屉。2026-12-04 起字幕改成**音频时钟驱动**：TTS 响应回来时不再立刻换字幕，而是记下这句的"预定开始时刻"，由 `AudioContext.currentTime` 到点才切（实测每句误差 +0.06~0.19s，绝不提前）；声音没解锁时字幕会等着，解锁后和音频一起从头走。流式生成的文字**不再先灌进字幕框**（之前第一秒会先糊一屏字再跳回第一句）；只有静音或 TTS 全挂时，整轮结束后才回退显示全文。
- **播放中可被打断（2026-12-03 第 2 步）**：奇奇讲故事/唱歌时麦克风不再关掉，门限抬到 6 倍并冻结噪声底；听到「你好，奇奇」立刻停音频、断本轮转 listening，唤醒词后面的话直接当指令；说「停/别讲了」本地就地收尾，不花一轮大模型。点击奇奇打断保留。
- **真实曲库放歌（2026-12-03 第 1 步）**：`play_music` 接 Meting-Agent（stdio MCP，装在 `vendor/meting/`），先 `search` 四个平台再取 `url` + `lyric`，返回真播放链接和歌词；搜不到才退到本地 5 首儿歌/WebAudio。带成人内容与不相关结果过滤。直链经 `/api/music/stream` 同源代理播放（网易云给的是 http，浏览器会按混合内容拦掉）。2026-12-04 补：孩子说“想听歌/想听儿歌”时 `userPayload` 会加一条硬提示强制调 `play_music`（否则模型会背提示词里的例句、“找到啦”却根本没调工具）；模型编的英文 query（实测出现过 `happy happy happy`）会被 `resolveMusicQuery` 换回孩子的类型。

测试基线（当前全绿）：

- `tests/smoke.test.mjs` **15/15**
- `tests/voice_unit.test.mjs` **3/3**
- `tests/avatar_state.test.mjs` **5/5**
- `tests/voice_barge.test.mjs` **8/8**
- `tests/caption_clock.test.mjs` **7/7**
- `tests/answer_layout.test.mjs` **4/4**
- `tests/music_intent.test.mjs` **6/6**

---

## 2. 核心文件与作用

### 2.1 新增文件

| 文件 | 作用 |
| --- | --- |
| `assets/qiqi/base.webp` | 站立开嘴，63.9KB，1000×1000 |
| `assets/qiqi/base-closed.webp` | 闭嘴（base 原图 + 同源嘴部补丁），62.3KB |
| `assets/qiqi/think.webp` | 手托下巴思考，59KB |
| `assets/qiqi/sleep.webp` | 侧躺闭眼，50.8KB |
| `assets/scenes/day.webp` | 白天森林，133.3KB，1600×900 |
| `assets/scenes/night.webp` | 夜晚森林，95.6KB，1600×900 |
| `scripts/import_qiqi_assets.py` | 角色素材流水线：去白底 → 对齐 → 嘴部补丁 → 统一 1000×1000 画布 → 导出 WebP + 检查拼图 |
| `public/avatar-state.js` | 纯函数：状态优先级 `resolveAvatarState`、口型门限 `createMouthGate`（0.12 开 / 0.06 关 / 70ms 保持） |
| `tests/avatar_state.test.mjs` | 5 条状态/口型用例 |
| `docs/avatar-preview.html` | 独立预览页：6 状态 / 1920×720 与 1440×900 / 日夜切换 / 自动轮播，双击即可看 |
| `docs/preview-night.png` | 夜晚森林截图（新增） |
| `server/music-intent.js` | 点歌意图判定 + 脏 query 清洗（纯函数） |
| `public/answer-layout.js` | 纯函数 `isVisualAnswer`：图片恒进回答区、视频仅 ready、音乐不进 |
| `public/caption-clock.js` | 字幕时钟（纯函数）：按音频时刻排队、到点回调、过旧丢弃 |
| `server/meting.js` | 零依赖 MCP stdio 客户端 + 曲库检索/过滤/降级/5 分钟缓存 |
| `server/music-stream.js` | 音乐 CDN 同源代理（域名白名单 + Range 透传），解决 http 直链的混合内容拦截 |
| `vendor/meting/` | `@eldment/meting-agent` 独立安装目录（pnpm，主项目仍零依赖） |

### 2.2 修改文件

| 文件 | 改动 |
| --- | --- |
| `public/index.html` | 加 `.scene` 两层场景图 + 白天/夜晚动效层；旧内联 SVG 换成 4 层 `.qiqi-avatar`（base/closed/think/sleep + 气泡/Zzz/音符），旧 SVG 保留为 404 兜底；删除整个 `setup-overlay` 年龄页；新增 `#mic-prompt` 小胶囊和 `#mic-sheet` 麦克风帮助面板 |
| `public/styles.css` | 场景层/动效/暗角；状态栏改为浮层毛玻璃（`--bar-h`）；字幕牌（第 3 步加宽到 90vw/1320px、三档字号、去 balance；第 2 步加回答区网格与大图样式、听筒环定位）；角色分层与状态动画；麦克风提示样式；**删除 `@media (max-width: 620px)` 整套竖屏规则** |
| `public/voice.js` | `onTtsStart` 不再 suspend：`handleBargeFrame` 抬高门限探测唤醒词，`enterBarge` 转 listening；`VadGate.beginBarge` 冻结噪声底（否则回声会把底噪抬高到永远唤不醒） |
| `public/audio.js` | `schedulePcm/scheduleBuffer/decodeAndPlay` 改为返回 `{start,duration}`；新增 `scheduleCaption` + 80ms 音频时钟 ticker；`stop()` 清空未播字幕 |
| `public/speech.js` | 删掉拿到 TTS 响应就 `onCaption` 的旧行为，改成排完音频再按 `start` 挂号字幕 |
| `public/app.js` | `setAnswerLayout` + `renderStageMedia` 决定回答区；`renderCaption` 跟读当前句（`renderFinalAnswer` 有字幕时不再倒全文）；`handleBarge` 停音频 + `interrupt`；`STOP_RE` 本地处理"停/别讲了"；`bargedIn` 挡掉打断后迟到的 speak；`syncAvatar()` + 60ms 口型循环；`watchScene()` 场景 404 回退；`savedAge()` + `qiqi.age.v2` 迁移；`startVoice/autoStart` 改为无年龄页自动开麦；`showMicPrompt/hideMicPrompt`；休眠强制夜间；`applyTheme` 支持休眠；音乐卡显示歌手 + 首句歌词，没链接时不误放小星星旋律；`styles.css` 补 `.media-artist/.media-lyrics` |
| `public/audio.js` | `AnalyserNode` 接在 master 后，新增 `getLevel()`（RMS，不做平滑，交给口型门限） |
| `server/sessions.js` | `Session.ageBand` 默认从 `'6-8'` 改为 `'3-5'` |
| `server/tools.js` | `musicTool` 改 async：Meting 搜歌 → 直链/歌词 → 本地曲库 → WebAudio |
| `server/index.js` | music 能力上报改成 `meting-agent`，降级链 local-library → tts-lyrics → webaudio |
| `tests/smoke.test.mjs` | 新增「sessions default to the 3-5 age band」「play_music asks the real catalog」等用例 |
| `README.md` | 开头改为 Q 版 + 日夜森林；快速开始去掉选年龄；麦克风说明改为左下角提示；已实现补 3–5 岁/森林/Q 版角色；文件结构、测试命令、fake mic 说明同步 |
| `PROMPTS.md` | 顶部加默认年龄档说明（3–5，打开即用） |
| `docs/preview.png` / `preview-day.png` / `preview-drawer.png` | 全部替换为当前 App 真实截图 |

### 2.3 未改动但相关

`server/agent.js`、`prompts.js`、`safety.js`、`tts.js`、`asr.js`、`tools.js`、`media.js`、`log.js`、`credentials.js`、`public/voice.js`、`speech.js`、`theme-init.js`、`assets/music/`、`assets/fallback/` 均保持原逻辑。

---

## 3. UI 与“3D”形象的具体进展

**先明确：当前不是 3D 模型，是 2D Q 版分层帧动画。** 没有骨骼、没有 Three.js、没有 Blender 资产。如果要做真 3D，需要另开 Blender/Three.js 任务。

### 3.1 角色

- 参考图：2048×2048 薄荷绿 Q 版小恐龙，白底、大眼、粉腮、奶油肚皮、深色描边。
- 四个透明 WebP 共用 1000×1000 画布、底部中心对齐，切换状态不跳位。
- `base-closed.webp` 不是直接拿第二次生成整帧，而是**把同源闭嘴渲染的嘴部区域贴回 base 本体**（按 alpha 框对齐、局部校色、羽化 11px），所以开合时只有嘴动，眼睛/腮红/轮廓/贴纸白边都不变。
- 贴纸白边按你的要求**保留**。
- 状态优先级：休眠 > 唱歌 > 思考 > 说话 > 倾听 > 待机。
- 口型：`AnalyserNode` 取 TTS/音乐的 RMS，门限 0.12 开、0.06 关、最短保持 70ms，60ms 采样；只在“真的有声音输出”时开合（用 `audioBusy()` 判断，不用 `state.speaking`，因为后者在音频排程时就会变 false）。
- 唱歌：音符上浮；思考：思考姿态 + 三点气泡；休眠：躺睡 + Zzz + 全屏夜间。

### 3.2 场景与布局

- 白天：晨光森林 + 飞鸟横穿 + 蝴蝶扇翅 + 花瓣飘落。
- 夜晚：深蓝森林 + 8 只萤火虫 + 每 11 秒一颗流星。
- 主题切换 0.9 秒交叉淡入；`body[data-scene]` 控制 photo/fallback；场景图 404 回退旧 CSS 天空/云/山丘。
- 状态栏从实心条改成浮在场景上的毛玻璃条（72/64px，`--bar-h`）。
- 字幕改成奶油色（夜：深蓝）毛玻璃牌，避免草地上看不清。
- 休眠时 `applyTheme` 强制夜间，配合半透明遮罩，躺睡和唤醒卡片都看得见。
- 横屏自适应：头像 `min(42vh, 410px)`，状态栏/字幕按视口；已删竖屏；1920×720 会裁切 16:9 场景的上下（太阳/月亮看不到），1440×900 和 1920×1080 能看到全景。

---

## 4. 接下来需要做的待办事项

### P0（影响演示/上线）

1. **公网可访问**：当前只有 `127.0.0.1:5288`。本机试过：
   - `localhost.run` 免费 SSH 隧道可用但极慢（首屏 30–60 秒，单句 TTS 约 10 秒），且隧道已关闭；
   - `cloudflared` 已下载且签名校验通过，但本网络到 Cloudflare 边缘的 7844（QUIC/TCP）被封，起不来；
   - `pinggy.io` DNS 不可用。
   建议：部署到有公网 IP 的云主机（可以准备部署包 + Caddy/Nginx HTTPS），或办一个国内内网穿透账号（cpolar/natapp）。**不要再用伦敦免费隧道做正式演示。**
2. **TTS 首句延迟**：实测长答案从文字开始到音频开始约 13 秒（整段合成完才播）。建议按句切分、边合成边播，首句目标 <2 秒。

### P1（体验完善）

3. **21:9 场景素材**：1920×720 是 8:3，16:9 素材会裁掉太阳/月亮；要保留就重出 21:9 扩图（Seedream 可做，但算新素材）。
4. **真实车机能力**：网络/信号、系统音量与背光、屏幕 UI、摄像头、定位、家长推送目前都是占位 `simulated:true`。
5. **离屏/离线唤醒**：目前唤醒依赖豆包 ASR 网络；可接本地 KWS。
6. **kiosk 打包与 HTTPS**：车机非 localhost 必须安全上下文，否则麦克风被禁。

### P2（可选）

7. **真 3D 形象**：如果想要可旋转/可骨骼的 3D，另开 Blender → GLB → Three.js 任务；当前 2D 分层与 3D 不冲突，可作为降级。
8. **文档图片瘦身**：`docs/*.png` 每张 1.2–1.5MB（照片类 PNG），可压成 JPEG/WebP。
9. **测试整理**：`tests/cdp_*.mjs` 是旧版 DOM 探针（找 `#onboarding`/`#mic-btn`），已不适用；新脚本散落在 `.tmp/cdp_*.mjs`，可整理成一套当前界面的 CDP 冒烟。

---

## 5. 环境、启动与测试

### 启动

    cd D:\deepseek-harness\default-workspace\qiqi
    .\start.cmd

或：

    & "$env:USERPROFILE\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe" server\index.js

访问 `http://127.0.0.1:5288`。
服务是普通本机进程，**电脑睡眠/重启后要重新启动**；当前服务已在跑（health 200）。

### 环境

- Node：`C:\Users\Corinna\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe`
- Python（Pillow 可用）：`C:\Users\Corinna\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe`
- 曲库：`vendor/meting/`（pnpm 装的 @eldment/meting-agent，用自带 Node 24.21 跑；重装命令见第 6 节）
- 凭据：`C:\Users\Corinna\.dsh\.credentials.yaml`
  - `AIHUB_ARK_PLAN_API_KEY`（DeepSeek + Seedream）
  - `AIHUB_DEEPSEEK_API_KEY`（搜索）
  - `AIHUB_MINIMAX_API_KEY`（视频）
  - `AIHUB_VOLC_SPEECH_API_KEY`（TTS/ASR）
- 聊天：DeepSeek V4.1 Flash；图片：Seedream 5.5；视频：MiniMax H3；语音：豆包 TTS/ASR。

### 测试

    & "<node.exe>" tests/smoke.test.mjs
    & "<node.exe>" tests/voice_unit.test.mjs
    & "<node.exe>" tests/avatar_state.test.mjs
    & "<node.exe>" tests/voice_probe.mjs

注意：在 DSH 的受限沙箱里 `node --test tests/xxx.mjs` 会因 `spawn EPERM` 失败，直接跑测试文件即可；本机 `node --test` 正常。

---

## 6. 已知问题与注意

1. **公网分享不可用**：`localhost.run` 隧道已关；之前给的 `https://9c236fc4eea367.app.lhr.life` 已失效。不要再拿它当演示地址。
2. **1920×720 裁切**：16:9 场景在 8:3 屏上上下被裁，白天没太阳、夜晚没月亮；1440×900/1920×1080 正常。
3. **TTS 长答案延迟**：见 P0-2。
4. **`docs/preview.png` 已换新**，但第 3 步改了字幕样式后这几张预览图里的字幕还是旧的窄框，重拍一次即可；`docs/qiqi-animation-preview.gif`、`scene-*-preview.jpg`、`ui-*-preview.jpg` 仍是第 1 步概念预览，保留作历史。
5. **不要删** `.tmp/qiqi-ref.jpg`、`.tmp/qiqi-src/`、`.tmp/qiqi-assets/`：角色/场景的原始图和抠图都在里面，删了要重新生成。`.tmp/cloudflared.exe`（52.9MB）可以删。
6. **项目不是 git 仓库**：没有版本回退，改前自己备份。
7. **麦克风**：浏览器只允许 localhost 或 HTTPS；Windows 隐私设置、站点权限、会议软件占用都会导致失败，左下角提示和帮助面板已覆盖这些原因。
8. **休眠/唤醒**：休眠会停麦克风、停 TTS、禁用唤醒词；长按右上角月亮 1.2 秒休眠，长按遮罩 1.2 秒或说唤醒词恢复。
9. **45 分钟休息**：刷新页面会重置计时（MVP 限制）。
10. **浏览器自动播放策略（已修，需点一下）**：只用语音、从不点屏幕时 AudioContext 停在 `suspended`，TTS 有字幕没声音。现在 wake / 每句 TTS 前都会检查并尝试 `resume()`，失败就在右下角显示「打开声音」胶囊；kiosk 加 `--autoplay-policy=no-user-gesture-required` 可根治。
11. **ASR「last packet has been received already」**：浏览器在 `stop` 之后还会推几百毫秒音频帧，豆包拒绝并回这个错。`server/asr.js` 的 `handleAudio` 与 `public/voice.js` 的 `AsrStream.push` 双层挡掉；这类协议错误也不再直接弹给孩子，最多提示一次「奇奇刚才没听清」。
12. **打断依赖回声消除**：麦克风开 `echoCancellation`，门限 6 倍 + 噪声底冻结；如果实测外放回声导致误停，调 `bargeMultiplier`（更高更稳）或 `bargeArmDelayMs`（TTS 开头 500ms 不侦听）。日志里没有打断次数统计，需要时在 `enterBarge` 里加一行 `log`。
13. **“面向回答区”是镜像，不是真转身**：奇奇素材是正面 Q 版，只能 `scaleX(-1)` 让抬手的朝向指向右边；要真正的 3/4 侧身得重出素材。
14. **音乐直链必须走代理**：曲库给的地址多为 `http://`，在 `127.0.0.1`（安全上下文）页面里会被混合内容策略拦掉（MediaError 4，URL safety check）。现在统一改写成 `/api/music/stream?u=<原始地址>`；代理只放行 music.126.net / qq.com / kugou.com / kuwo.cn 等域名，带宽走本机。
15. **放歌依赖公共曲库**：匿名态下网易云、酷我多数能出直链，QQ音乐/酷狗常要 Cookie（`METING_NETEASE_COOKIE` 等环境变量可传）。直链带时效，奇奇只缓存 5 分钟；浏览器端统一走 `/api/music/stream` 同源代理（见第 6 节第 13 条）。
16. **重装曲库依赖**：`& "<node>" "<pnpm.mjs>" add @eldment/meting-agent --dir vendor\meting`（本机没有 npm/npx）。

---

## 7. 用户偏好与验收口径

- 儿童向中文界面，车载横屏；**只做横屏自适应，不做手机竖屏**。
- 奇奇居中；不要一排讲故事/唱歌按钮；只保留家长静音/休眠；轻点奇奇可打断。
- 主界面只显示 Final Answer；Thought/Action 仅开发者模式可见。
- 默认 3–5 岁，不要打开时选年龄。
- 白天鸟语花香的森林；夜晚深蓝星空/萤火虫，低对比。
- Q 版角色必须与参考图一致，不重新设计；贴纸白边保留。
- 男孩音色，奶气萌娃默认，可切亮嗓萌仔。
- 语音：唤醒词、2 秒静音自动发送、8 秒追问、休眠禁用唤醒。
- **一步一步交付：每一步做完停下来等“同意”，不要一次连做多步。**

---

## 8. 新窗口接手步骤

1. 先读本文件，确认状态与文件。
2. 检查服务：`Invoke-WebRequest http://127.0.0.1:5288/api/health` 或浏览器打开。
3. 确认没有年龄页、角色是 2D 分层、只做横屏。
4. 按第 4 节选一项任务，先给计划，再动手。
