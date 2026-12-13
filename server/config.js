import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export const ROOT = resolve(import.meta.dirname, '..')
export const PUBLIC_DIR = join(ROOT, 'public')
export const ASSETS_DIR = join(ROOT, 'assets')
export const DATA_DIR = join(ROOT, 'data')
export const MEDIA_DIR = join(DATA_DIR, 'media')
export const LOG_DIR = join(DATA_DIR, 'logs')
export const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh')

function num(name, fallback) {
  const value = Number(process.env[name])
  return Number.isFinite(value) && value > 0 ? value : fallback
}

export const config = {
  version: '1.0.0',
  host: process.env.QI_QI_HOST || '127.0.0.1',
  port: num('QI_QI_PORT', 5288),
  city: process.env.QI_QI_CITY || '北京',
  restAfterMs: num('QI_QI_REST_AFTER_MS', 45 * 60 * 1000),
  restCooldownMs: num('QI_QI_REST_COOLDOWN_MS', 5 * 60 * 1000),
  maxTurnsPer10Min: num('QI_QI_MAX_TURNS', 30),
  maxImagesPer10Min: num('QI_QI_MAX_IMAGES', 3),
  maxVideosPer10Min: num('QI_QI_MAX_VIDEOS', 1),
  maxSearchesPer10Min: num('QI_QI_MAX_SEARCHES', 10),
  ttsProvider: process.env.QI_QI_TTS_PROVIDER || 'auto',
  asrProvider: process.env.QI_QI_ASR_PROVIDER || 'auto',
  debug: process.env.QI_QI_DEBUG === '1',
  arkPlanBase: process.env.QI_QI_ARK_PLAN_BASE || 'https://ark.cn-beijing.volces.com/api/plan/v3',
  textModel: process.env.QI_QI_TEXT_MODEL || 'deepseek-v4.1-flash',
  imageModel: process.env.QI_QI_IMAGE_MODEL || 'doubao-seedream-5-5-261028',
  videoModel: process.env.QI_QI_VIDEO_MODEL || 'MiniMax-H3',
  minimaxBase: process.env.QI_QI_MINIMAX_BASE || 'https://api.minimax.cn',
  searchUrl: process.env.QI_QI_SEARCH_URL || 'https://api.deepseek.com/v1/tools/search',
  tts: {
    url: process.env.QI_QI_TTS_URL || 'wss://openspeech.bytedance.com/api/v3/tts/bidirection',
    resourceId: process.env.QI_QI_TTS_RESOURCE || 'seed-tts-2.0',
    voice: process.env.QI_QI_TTS_VOICE || 'zh_male_naiqimengwa_uranus_bigtts',
    sampleRate: 24000,
  },
  asr: {
    url: process.env.QI_QI_ASR_URL || 'wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async',
    resourceId: process.env.QI_QI_ASR_RESOURCE || 'volc.seedasr.sauc.duration',
  },
  edgeTts: {
    url: process.env.QI_QI_EDGE_TTS_URL || 'wss://api.msedgeservices.com/tts/cognitiveservices/websocket/v1',
    // Edge 朗读的客户端公开 token（不是账号密钥，Edge/edge-tts 客户端通用）；可用环境变量覆盖。
    token: process.env.QI_QI_EDGE_TTS_TOKEN || '6A5AA1D4EAFF4E9FB37E23D68491D6F4',
    version: '143.0.3650.75',
    voice: process.env.QI_QI_EDGE_VOICE || 'zh-CN-YunxiaNeural',
  },
  textFallback: {
    endpoint: process.env.QI_QI_TEXT_FALLBACK_ENDPOINT || '',
    model: process.env.QI_QI_TEXT_FALLBACK_MODEL || '',
    key: process.env.QI_QI_TEXT_FALLBACK_KEY || '',
  },
  imageFallback: {
    endpoint: process.env.QI_QI_IMAGE_FALLBACK_ENDPOINT || '',
    model: process.env.QI_QI_IMAGE_FALLBACK_MODEL || '',
    key: process.env.QI_QI_IMAGE_FALLBACK_KEY || '',
  },
  videoFallback: {
    endpoint: process.env.QI_QI_VIDEO_FALLBACK_ENDPOINT || '',
    model: process.env.QI_QI_VIDEO_FALLBACK_MODEL || '',
    key: process.env.QI_QI_VIDEO_FALLBACK_KEY || '',
  },
  searchFallback: {
    endpoint: process.env.QI_QI_SEARCH_FALLBACK_ENDPOINT || '',
    key: process.env.QI_QI_SEARCH_FALLBACK_KEY || '',
  },
}

export function publicConfig() {
  return {
    version: config.version,
    city: config.city,
    restAfterMs: config.restAfterMs,
    restCooldownMs: config.restCooldownMs,
    tts: { primary: 'doubao', fallback: ['edge', 'browser'], voice: config.tts.voice, sampleRate: config.tts.sampleRate },
    asr: { primary: 'doubao', fallback: ['browser'], sampleRate: 16000 },
    limits: {
      turns: config.maxTurnsPer10Min,
      images: config.maxImagesPer10Min,
      videos: config.maxVideosPer10Min,
      searches: config.maxSearchesPer10Min,
    },
  }
}
