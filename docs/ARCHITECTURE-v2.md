# 奇奇 v2 架构设计（适配迭代方案）

> **历史文档**：2026-12-10 起被 [ARCHITECTURE-REACT.md](ARCHITECTURE-REACT.md) 取代。
> 文中的导演 / 状态机 / 能力注册表均为当时的提案，代码已按"纯 ReAct"回滚，不要再照着实现。

> 配套文档：`docs/ROADMAP.md`。本文只回答"怎么装得下"，不改产品范围。
> 硬约束：零 npm 依赖（vendor 除外）、无构建、单进程、纯函数优先、每一步可独立上线与回滚。

---

## 0. 结论先说

架构上只需要**三个新东西**，其余都是现有模块的搬家与收口：

1. **Trip（行程）成为一等公民**：跨轮状态有地方放，断线能续，指标有归属。
2. **Director（导演）从模型手里拿走"演什么"**：模型只负责"怎么写"，调度变成纯函数——可测、可回放、可限预算。
3. **Capability Registry（能力注册表）**：降级链、超时、熔断、健康检查从四处散落收成一处。

一句话：**把"每轮让模型自由发挥"改成"导演排片、能力执行、行程记账"。**

---

## 1. 为什么现在装不下

| 迭代要的能力 | 现在卡在哪 |
| --- | --- |
| 行程级指标、时长预算、休息计时 | 只有 `Session`，挂在 WS 连接上；刷新即丢（45 分钟清零就是这么来的） |
| 节目单、故事连载 | ~~没有跨轮容器，故事是单轮一次性生成~~ → 2026-12-10 已修：故事走预写剧本 + `data/stories.json`，节目单仍未接 |
| 家长报告 | 只有 JSONL 日志行，没有聚合，也没有"行程"这个单位 |
| 车机信号、离线、屏幕档案 | 没有平台适配层，全部硬编码在 `app.js` |
| 统一的降级与健康 | 散在 `tts.js` / `asr.js` / `tools.js` / `agent.js` |

还有一个结构性问题：`public/app.js` 已经 64KB，是状态机 + DOM + 网络 + 播放的合体。再加导演、行程、报告、车机适配，必然失控。

---

## 2. 三个关键决策

### 2.1 Trip 一等公民

**为什么不是 Session**：Session 的生命周期绑在 WebSocket 上，语义是"这次连接"。但产品关心的是"这段路"——它跨越断线、跨越车机休眠、跨越家长换设备。

**设计**

- 客户端在"唤醒/上车"时创建 Trip，携带 `tripId`；服务端 `Map<tripId, Trip>` 持有，**WS 断开不销毁**。
- 重连走 `hello.resumeTripId`，客户端补交离线期间的 telemetry。
- Trip 持有全部跨轮状态：`program`、`storyCursor`、`budget`、`restTimer`、`telemetryBuffer`。
- 落盘只写**聚合**（时长、轮次、内容类型分布、介入次数、结束原因），不写对话原文。
- 45 分钟休息计时从 Session 挪到 Trip，并按 `childKey + deviceId` 持久化，刷新不再清零。

**边界**：Trip 不管"这一轮怎么答"，只管"这一段时间里发生了什么"。答一轮仍然交给 Turn Runner。

### 2.2 Director + Program：把决策从模型手里拿回来

现在每轮"要不要调工具、调哪个"由模型在 ReAct 里决定。结果是三种已知病症：点歌不调工具、成本不可控（随时可能生图）、没有节奏（孩子点菜）。

**Director 是确定性调度器**，输入 `TripState + Intent + Program + Clock`，输出 `Plan`：

- 规则优先级固定、可单测、可回放
- 模型只在 `kind` 内部生成内容，**不决定结构**
- 每类 `kind` 有预算（时长、TTS 字符、图片次数），超了就换下一项

**Program 是 Director 的输入之一，不是第二个决策者**：它只负责"按 30 分钟排一张表"，Director 负责"现在执行哪一项、要不要插播孩子的请求"。

**顺手修掉的历史债**：猜谜"不许瞎夸"现在靠 `prompts.js` 里的硬约束撑着，同类问题（点歌不调工具）已经翻车过三次。改成 `riddle.js` 状态机（`answer` 定死、`guessed` 记录、`reveal` 只在两次未中后触发），这类 bug 从"提示词祈祷"变成"单测覆盖"。

**上线方式**：影子模式。Director 先只计算并记录 `plan_shadow`，实际仍走老路径；用真实行程跑两周，对比"导演会怎么做"和"实际怎么做"，再切换。

### 2.3 Capability Registry

现在加一个能力要改三处（工具表、agent 分支、健康检查）。注册表把四件事收口：

- 统一超时与 `AbortSignal`
- 统一降级链（`fallbacks`）
- 统一熔断（连续 3 次失败 → 打开 60 秒）
- 统一健康检查，`/api/health` 直接输出注册表

每个能力自带 `cost`：`{ ttsChars, images, ms }`。Director 用它做预算，不用再散落魔法数字。

---

## 3. 分层

```
座舱端（无构建）
  UI Shell ── 舞台 / 字幕 / 家长面板 / 报告
  交互内核 ── 语音 FSM · 端点 · 播放队列 · 字幕时钟
  行程客户端 ── trip · telemetry · 断线续接
  平台适配 ── 车机信号 · 屏幕档案 · 离线缓存
        │ WS v2（trip 作用域）             │ HTTP
Node 单进程
  网关 ── hello/鉴权/限流/协议翻译
  行程调度 ── Trip FSM · 预算 · 导演 · 节目单
  Turn Runner ── 今天的 agent.js（快路径 / ReAct / 说话）
  能力注册表 ── 故事 / 歌 / 谜语 / 画 / 搜索 / 提示 / 语音
  数据层 ── 记忆 / 故事 / 行程 / 报告（本地 JSON，服务端读写；后续可换任意后端）
  运维 ── health 矩阵 · 指标聚合 · JSONL 日志
```

一轮的调用顺序（改造后）：

```
voice.endpoint.commit
  → user.text(v2)                   网关
  → trip.beginTurn()                行程记账
  → intent.classify()               词表优先，模型兜底
  → director.decide()               Plan{kind, params, budget}
  → capability.invoke(kind)         超时 / 降级 / 熔断
  → speak × N（带 seq）             客户端播放队列
  → telemetry 批量回传              trip.endTurn()
```

---

## 4. 目录改造

```
server/
  gateway.js        WS 路由、协议编解码、hello / 鉴权 / 限流（从 index.js 抽出）
  protocol.js       v1 ↔ v2 翻译器（双栈期，单测覆盖）
  trip.js           Trip 状态机 + 预算 + 记账
  director.js       纯函数：trip + intent + program → Plan
  program.js        纯函数：时长 / 时段 / 孩子档案 → 节目单
  intent.js         纯函数：文本 → 意图（词表优先，模型兜底）
  story.js          章节生成 + 连续性 + 缓存键
  riddle.js         纯函数：谜语状态机（替代提示词约束）
  report.js         纯函数：聚合 → 行程小结 / 周报
  metrics.js        漏斗聚合
  capabilities/
    registry.js     注册 / 超时 / 熔断 / 降级 / 健康
    story.js song.js riddle.js draw.js search.js notice.js speech.js
  stores/
    index.js        put / append / list / remove + outbox
    memory.js story.js trip.js report.js
  （保留）prompts.js safety.js react.js tools.js llm.js tts.js asr.js
  （保留）meting.js music-stream.js music-intent.js media.js log.js credentials.js config.js

public/
  app.js            只做装配，目标 < 200 行
  ui/shell.js stage.js parent.js report.js
  voice/fsm.js stream.js vad.js endpoint.js wake.js
  playback/queue.js audio.js caption.js
  trip/client.js telemetry.js
  platform/vehicle.js screen.js offline.js
  （保留纯函数）answer-layout.js avatar-state.js caption-clock.js
                parent-gate.js mic-status.js wake-ack.js voice-errors.js memory-rules.js
```

原则：**能纯函数的地方一定是纯函数**——`director` / `program` / `intent` / `endpoint` / `riddle` / `report` 都不碰 IO，直接单测。

---

## 5. 关键契约

### 5.1 Trip

```js
// server/trip.js
export class Trip {
  constructor({ id, childKey, deviceId, startedAt, source })
  state      // idle | armed | listening | thinking | speaking | followup | resting | asleep | ended
  enter(next, reason)        // 状态迁移，非法迁移直接抛错（开发期）/ 记日志（生产）
  budget()                   // { turnsLeft, imagesLeft, ttsCharsLeft, msLeft }
  beginTurn({ text, confidence })  → turnId
  endTurn({ plan, speakMs, degraded }) 
  note(event, payload)       // telemetry 缓冲
  snapshot()                 // 给 /api/health 与报告
  end(reason)                // 汇总落库
}
```

### 5.2 Director / Plan

```js
// server/director.js —— 纯函数，无 IO
export function decide({ trip, intent, program, now }) → Plan

// Plan
{
  kind: 'story' | 'song' | 'riddle' | 'draw' | 'chat' | 'repair' | 'safety' | 'rest' | 'sleep' | 'stop',
  params: { storyId, chapter, query, mood, prompt },
  expectMs: 90000,           // 预计占用时长，用于节目单推进
  budget: { ttsChars: 500, images: 0 },
  reason: 'program.slot' | 'child.request' | 'safety' | 'budget.exhausted',
  fallbackKind: 'chat'
}
```

规则优先级（固定顺序，可单测）：

| 序 | 条件 | Plan |
| --- | --- | --- |
| 0 | 生理/危险/自伤信号 | `safety`（不经过模型） |
| 1 | 明确的停/别说了 | `stop` |
| 2 | 休息计时到 / 预算耗尽 | `rest` |
| 3 | 孩子明确点单（故事/歌/谜语/画） | 对应 kind（受配额） |
| 4 | 节目单当前槽位到时 | 槽位 kind |
| 5 | 上一轮没听清 / 答非所问 | `repair` |
| 6 | 其他 | `chat` |

### 5.3 Capability

```js
// server/capabilities/registry.js
register({
  id: 'story.chapter',
  timeoutMs: 8000,
  cost: { ttsChars: 480, images: 0 },
  health: () => true,
  run: async (ctx) => ({ text, meta }),
  fallbacks: ['story.local']
})

invoke(id, params, { trip, signal })
  → { ok, value, provider, ms, degradedFrom }
```

### 5.4 WS v2 信封

```json
{ "v": 2, "type": "user.text", "tripId": "t_01H...", "turnId": "u_7",
  "seq": 12, "ts": 1765100000000, "data": { "text": "讲个故事", "confidence": 0.86 } }
```

| 方向 | type | 说明 |
| --- | --- | --- |
| C→S | `hello` | `deviceId / childKey / token / resumeTripId` |
| C→S | `trip.start` `trip.end` | 行程边界 |
| C→S | `user.text` `user.interrupt` | 一轮的输入与打断 |
| C→S | `telemetry.batch` | 断线补偿 |
| S→C | `trip.state` | 状态机同步（渲染唯一依据） |
| S→C | `plan` | 这一轮演什么（调试可见） |
| S→C | `speak` `caption` `stage` | 说话 / 字幕 / 媒体 |
| S→C | `notice` | 安全直达 / 家长提示 |
| S→C | `error.friendly` | 只有这一种错误会到孩子眼前 |

兼容：服务端双栈，`protocol.js` 把 v1 的 `user_text / speak / done` 翻译成 v2；老页面不炸，两周后删 v1。

### 5.5 Store

```js
// server/stores/index.js
await put('story', row)        // upsert
await append('moment', row)    // insert
await list('memories', { childKey })
await remove('memory', id)
```

当前实现就是 `data/local_db.json` 一个文件（`server/memory-store.js`），没有外部依赖、也不出本机。以后要多设备/多孩子，再在这个接口后面换 Postgres 即可，上层调用不用动。

---

## 6. 状态机

### 6.1 Trip（服务端持有，唯一真相）

```
idle --wake--> armed --vad.start--> listening --vad.end--> thinking
thinking --plan--> speaking --tts.end--> followup --timeout--> armed
speaking --barge-in--> listening          （打断直接回到听）
thinking --interrupt--> armed
armed --sleep--> asleep --wake--> armed
any --rest--> resting --cooldown--> armed
any --trip.end--> ended
```

### 6.2 Voice（客户端持有，只做本地即时反馈）

```
dormant → armed → capturing → endpointing → submitting → waiting → speaking → followup → armed
```

规则：**服务端 Trip 说了算，客户端不双写**。客户端状态只用于麦克风四态与本地立即可见的反馈；两者不一致时以 `trip.state` 为准。

### 6.3 端点判定（纯函数）

```js
// public/voice/endpoint.js
update({ elapsedMs, silenceMs, hasSpeech, partialText, now })
  → { decision: 'wait' | 'extend' | 'commit', reason }
```

判决依据：句尾拖音、疑问词悬空、词数、上一轮是否被打断。用合成帧跑单测，不需要真麦克风。

---

## 7. 数据模型（新增三张表）

```sql
-- 故事进度（连载的核心资产）
create table stories (
  id uuid primary key default gen_random_uuid(),
  child_key text not null,
  story_id text not null,
  world text not null,
  title text not null,
  characters jsonb not null default '[]',
  chapter int not null default 0,
  summary text not null default '',
  hook text not null default '',
  updated_at timestamptz not null default now(),
  unique (child_key, story_id)
);

-- 行程摘要（北极星指标的来源；只存聚合，不存原文）
create table trips (
  id text primary key,
  child_key text,
  device_id text,
  started_at timestamptz not null,
  ended_at timestamptz,
  duration_s int,
  turns int,
  kinds jsonb,              -- {"story":3,"song":1}
  interventions int default 0,
  ended_reason text
);

-- 家长报告（按周期生成，可重算）
create table reports (
  id uuid primary key default gen_random_uuid(),
  child_key text not null,
  period text not null,     -- 2026-W50 / trip:t_01H...
  payload jsonb not null,
  created_at timestamptz not null default now()
);
```

RLS 全部只放行服务端 service role；前端拿不到任何 key，只拿短期 token。

---

## 8. 延迟预算（每层领一段）

| 段 | 预算 | 现状 | 归属 |
| --- | --- | --- | --- |
| 唤醒 → 本地应答出声 | 0–300ms | 900ms 且无 TTS | 客户端 |
| 说完 → 提交 | 0ms（用户感知） | 固定 2s 静音 | 端点判定 |
| 提交 → 首句文本 | 0–900ms | 约 1.2s | Turn Runner + 填充语 |
| 首句 → 首包音频 | 200–500ms | 约 0.7s | TTS 能力 |
| 首包 → 出声 | <100ms | — | 播放队列 |

目标：**唤醒到第一个字 ≤1.5s**。任何一层超预算就要在日志里显式标出 `budget_over`，否则优化无从谈起。

---

## 9. 迁移路径（7 个 PR，每步可跑可回滚）

| # | 内容 | 验收 | 回滚 |
| --- | --- | --- | --- |
| PR1 | 协议 v2 双栈 + telemetry + Trip 骨架（旁路） | 15 个测试文件全绿；真实一轮行为不变 | 关开关 |
| PR2 | `app.js` 机械拆模块（不改逻辑） | CDP 截图与 `hmi_audit` 前后一致 | 换回旧文件 |
| PR3 | Director / Program / Intent（影子模式） | 影子 plan 与实际对照日志 | 只删日志 |
| PR4 | 故事连载 + 节目单接管 story/song/riddle | 30 分钟行程验收 | 切回 ReAct 路径 |
| PR5 | 行程摘要 + 周报 + 记忆管理 | 家长 30 秒看懂 | 关报告入口 |
| PR6 | 平台适配（车机信号 / 屏幕档案 / 离线包） | 真机冒烟清单 | 降级到 web 适配器 |
| PR7 | 记忆 key 迁到服务端 + 家长口令 | 前端包搜不到 key | 保留旧模块只读 |

顺序的理由：**PR1/PR2 是安全网**（先让改造可测、可回滚），PR3 只观察不改行为，PR4 才开始真正换引擎。

---

## 10. 测试策略

- **纯函数单测**：`director` / `program` / `intent` / `endpoint` / `riddle` / `report`，预计新增约 40 条。
- **协议契约**：v1 ↔ v2 翻译器的双向测试，保证老页面不炸。
- **回放测试**：把 telemetry JSONL 喂给 director，断言 plan 序列一致——调度逻辑从此可以"重放事故"。
- **HMI 审计**：扩展到屏幕档案（21:9 / 16:9 / 4:3），不只两个尺寸。
- **真机冒烟**：第 0 步产出的基线脚本，每次上车都跑。

---

## 11. 不做的架构

- **不引框架**（React/Vue）与构建链：无构建是这个项目最大的运维优势，换不来。
- **不引 TypeScript 编译**：JSDoc + 纯函数单测足够。
- **不拆微服务**：单进程内分层已经够；拆了只会让车内网络抖动变成两种故障。
- **不做通用事件总线 / 插件系统**：只有 Trip / Director / Capability 三个接口，别造第四个。
- **不为离线重写存储**：先 outbox 补交，离线只保证"能放本地内容"。

---

## 12. 一页总结

| 问题 | 架构答案 | 落地在 |
| --- | --- | --- |
| 跨轮状态没地方放 | Trip 一等公民，WS 断开不销毁 | `trip.js` |
| 演什么全靠模型 | Director 纯函数排片，模型只写内容 | `director.js` `program.js` |
| 降级链散落四处 | Capability Registry | `capabilities/registry.js` |
| 客户端 64KB 巨石 | 按职责拆模块，纯函数保留 | `public/ui|voice|playback|trip|platform` |
| 家长看不见 | 行程摘要 + 报告表 | `report.js` `stores/report.js` |
| 车机/离线没入口 | 平台适配层 + 设备档案 | `platform/*.js` |
| key 在前端 | 服务端持 key + 短期 token | `stores/` + PR7 |
