import { executeTool } from '../server/tools.js'

const session = () => ({
  id: 'fallback', ageBand: '6-8', city: '',
  counters: { turns: [], images: [], videos: [], searches: [] },
  pendingVideos: new Map(),
})
const baseCtx = { session: session(), turnText: '画一只小恐龙', send: () => {}, signal: undefined }

const image = await executeTool('draw_image', { prompt: '一只可爱的小恐龙' }, { ...baseCtx, keys: { arkPlan: 'bad-key' } })
console.log('IMAGE_FALLBACK', JSON.stringify(image))

const placeholder = await executeTool('screen_show', { scene: '把屏幕变蓝' }, baseCtx)
console.log('PLACEHOLDER', JSON.stringify(placeholder))

const videoGate = await executeTool('make_video', { prompt: '小恐龙跳舞' }, { ...baseCtx, turnText: '讲个故事', keys: { minimax: 'bad' } })
console.log('VIDEO_GATE', JSON.stringify(videoGate))

const edge = await fetch('http://127.0.0.1:5292/api/tts', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ text: '奇奇你好，这是备用声音。', rate: 0 }),
})
const bytes = Buffer.from(await edge.arrayBuffer())
console.log('EDGE_TTS', edge.status, edge.headers.get('x-tts-provider'), edge.headers.get('content-type'), bytes.length)
