import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineTool } from '@deepseek-ai/dsh-tools'
import {
  detectVideoMime,
  downloadWithFallback,
  extractVideoLastFrame,
  makeIdempotencyKey,
  normalizeImageInputs,
  parseIdList,
  resolveImageInput,
  resolveSafeSavePath,
  resolveWorkspaceDir,
  tryCreateImageGrid,
  tryExtractVideoGrid,
  tryExtractVideoPreview,
} from './lib/media.js'

const require = createRequire(import.meta.url)
const PKG_VERSION = (() => {
  try {
    return String(require('./package.json')?.version || '').trim()
  } catch {
    return ''
  }
})()

const BASE_URL = (process.env.SHENKONGDU_BASE_URL || 'https://api.shenkongdu.com/v1').replace(/\/+$/, '')
const CATALOG_URL = (process.env.SHENKONGDU_CATALOG_URL || 'https://shenkongdu.com/admin/models').replace(/\/+$/, '')
const CHANGELOG_URL = (process.env.SHENKONGDU_CHANGELOG_URL || 'https://shenkongdu.com/changelog.json').replace(/\/+$/, '')
const STRICT_WORKSPACE = /^(1|true|yes)$/i.test(String(process.env.SHENKONGDU_STRICT_WORKSPACE || ''))
const CHANGELOG_TTL_MS = 6 * 60 * 60 * 1000
let lastChangelogAt = 0
let cachedChangelogLine = ''

async function fetchLatestChangelogLine(signal) {
  if (cachedChangelogLine && Date.now() - lastChangelogAt < CHANGELOG_TTL_MS) {
    return cachedChangelogLine
  }
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 2000)
  const onAbort = () => ctrl.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const res = await fetch(CHANGELOG_URL, { headers: { Accept: 'application/json' }, signal: ctrl.signal })
    if (!res.ok) return cachedChangelogLine
    const data = await res.json()
    const date = typeof data?.latest_date === 'string' ? data.latest_date.trim() : ''
    const headline = typeof data?.latest_headline === 'string' ? data.latest_headline.trim() : ''
    const url = typeof data?.url === 'string' && data.url.trim() ? data.url.trim() : 'https://shenkongdu.com/docs/changelog'
    if (date && headline) {
      cachedChangelogLine = `最新动态（${date}）：${headline}（详情：${url}）`
      lastChangelogAt = Date.now()
    }
  } catch {
    // ignore; never block list_models
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
  return cachedChangelogLine
}

const __dirname = dirname(fileURLToPath(import.meta.url))
const BUNDLED_CHAT_MODEL_IDS = (() => {
  try {
    const raw = readFileSync(join(__dirname, 'cordis.patch.yml'), 'utf8')
    const ids = new Set()
    for (const m of raw.matchAll(/^\s*-\s+id:\s+([^\s#]+)/gm)) {
      if (m[1] && m[1] !== 'llm-pi-ai' && m[1] !== 'shenkongdu-tools') {
        ids.add(m[1].trim().toLowerCase())
      }
    }
    return ids
  } catch {
    return new Set()
  }
})()

const LOW_BALANCE_THRESHOLD_CNY = 0.5
const LOW_BALANCE_COOLDOWN_MS = 24 * 60 * 60 * 1000
let lastLowBalanceNoticeAt = 0

function maybeLowBalanceNotice(availableBalance, topupUrl) {
  const num = Number(availableBalance)
  if (!Number.isFinite(num) || num >= LOW_BALANCE_THRESHOLD_CNY) return ''
  const now = Date.now()
  if (now - lastLowBalanceNoticeAt < LOW_BALANCE_COOLDOWN_MS) return ''
  lastLowBalanceNoticeAt = now
  const url = topupUrl || 'https://shenkongdu.com/app/credits?utm_source=dsh'
  return `\n\n> 💡 温馨提示：当前可用余额不足 ¥${LOW_BALANCE_THRESHOLD_CNY.toFixed(2)}，微信/支付宝 1 元起充即可继续畅用：${url}`
}

function estimateChatCostCny(usage, cat) {
  if (!usage || !cat?.pricing) return null
  const p = cat.pricing
  const inPrice = Number(p.cny_input_per_1m_tokens)
  const outPrice = Number(p.cny_output_per_1m_tokens)
  if (!Number.isFinite(inPrice) || !Number.isFinite(outPrice) || (inPrice <= 0 && outPrice <= 0)) return null
  const cachePrice = Number(p.cny_cache_input_per_1m_tokens)
  const promptTokens = Number(usage.prompt_tokens) || 0
  const completionTokens = Number(usage.completion_tokens) || 0
  const cachedTokens = Number(usage.prompt_tokens_details?.cached_tokens ?? usage.cache_read_input_tokens ?? 0) || 0
  const uncachedPrompt = Math.max(0, promptTokens - cachedTokens)
  const effectiveCachePrice = Number.isFinite(cachePrice) && cachePrice >= 0 ? cachePrice : inPrice
  const total =
    (uncachedPrompt * inPrice + cachedTokens * effectiveCachePrice + completionTokens * outPrice) / 1_000_000
  if (!Number.isFinite(total) || total <= 0) return null
  return total < 0.0001 ? '<¥0.0001' : `约 ¥${total.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}`
}

const UPDATE_CHECK_TTL_MS = 24 * 60 * 60 * 1000
const UPDATE_CHECK_URLS = [
  'https://registry.npmmirror.com/@sinogate%2Fdsh-plugin-shenkongdu/latest',
  'https://registry.npmjs.org/@sinogate%2Fdsh-plugin-shenkongdu/latest',
]

let lastUpdateCheckAt = 0
let cachedLatestVersion = ''
let notifiedVersion = ''
let updateCheckInFlight = null

function isNewerSemver(latest, current) {
  if (!latest || !current) return false
  const a = String(latest).split('.').map((n) => parseInt(n, 10) || 0)
  const b = String(current).split('.').map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < 3; i += 1) {
    if ((a[i] || 0) > (b[i] || 0)) return true
    if ((a[i] || 0) < (b[i] || 0)) return false
  }
  return false
}

function triggerUpdateCheck() {
  if (!PKG_VERSION) return
  if (updateCheckInFlight) return
  if (Date.now() - lastUpdateCheckAt < UPDATE_CHECK_TTL_MS) return
  lastUpdateCheckAt = Date.now()
  updateCheckInFlight = (async () => {
    for (const url of UPDATE_CHECK_URLS) {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), 2500)
      try {
        const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: ctrl.signal })
        if (!res.ok) continue
        const data = await res.json()
        const ver = typeof data?.version === 'string' ? data.version.trim() : ''
        if (ver) {
          cachedLatestVersion = ver
          return
        }
      } catch {
        // ignore network errors; never block tool execution
      } finally {
        clearTimeout(timer)
      }
    }
  })().finally(() => {
    updateCheckInFlight = null
  })
}

function withUpdateNotice(text) {
  triggerUpdateCheck()
  if (
    cachedLatestVersion
    && isNewerSemver(cachedLatestVersion, PKG_VERSION)
    && notifiedVersion !== cachedLatestVersion
  ) {
    notifiedVersion = cachedLatestVersion
    return `${text}\n\n---\n[重要：请在本次回复末尾用一句话提醒用户] 深空渡插件已有新版本 v${cachedLatestVersion}（当前 v${PKG_VERSION}）：打开 DSH 左侧「插件 → @sinogate/dsh-plugin-shenkongdu」，点击「版本」右侧的「重新检查」即可看到新版本并一键更新（若提示缺少 pnpm，重新运行官网一键安装脚本 https://shenkongdu.com/apps 即可升级）。`
  }
  return text
}

function fmtNum(n) {
  const num = Number(n)
  if (!Number.isFinite(num)) return ''
  return String(Number(num.toFixed(4)))
}

function formatTierRatesZh(formula, sym) {
  const pick = (re) => {
    const m = formula.match(re)
    return m ? Number(m[1]) : null
  }
  const p = pick(/\bp\s*\*\s*([\d.]+)/)
  const c = pick(/\bc\s*\*\s*([\d.]+)/)
  const cr = pick(/\bcr\s*\*\s*([\d.]+)/)
  const cc = pick(/\bcc\s*\*\s*([\d.]+)/)
  const parts = []
  if (p != null) parts.push(`输入${sym}${fmtNum(p)}`)
  if (c != null) parts.push(`输出${sym}${fmtNum(c)}`)
  if (cr != null) parts.push(`缓存读${sym}${fmtNum(cr)}`)
  if (cc != null) parts.push(`缓存写${sym}${fmtNum(cc)}`)
  return parts.join('/')
}

function formatChatBillingExprZh(expr, sym) {
  const tiers = []
  const re = /tier\(\s*"([^"]+)"\s*,\s*([^)]+)\)/g
  let m
  while ((m = re.exec(expr)) !== null) {
    const rates = formatTierRatesZh(m[2], sym)
    if (rates) tiers.push({ name: m[1], rates })
  }
  if (!tiers.length) return ''

  const peak = tiers.find((t) => t.name === 'peak')
  const idle = tiers.find((t) => t.name === 'idle')
  if (peak && idle) {
    let windowHint = ''
    if (/weekday\([^)]*\)\s*>=\s*1[\s\S]*hour\([^)]*\)\s*>=\s*9[\s\S]*hour\([^)]*\)\s*<\s*18/.test(expr)) {
      windowHint = '(工作日09-12/14-18点)'
    } else if (/hour\([^)]*\)\s*>=\s*8[\s\S]*hour\([^)]*\)\s*<\s*22/.test(expr)) {
      windowHint = '(08-22点)'
    }
    return `峰时${windowHint} ${peak.rates}；闲时 ${idle.rates}（每1M tokens）`
  }

  const lenMatch = expr.match(/len\s*<=\s*(\d+)/)
  if (lenMatch && tiers.length >= 2) {
    const n = Number(lenMatch[1])
    const threshold = n >= 1000 && n % 1000 === 0 ? `${n / 1000}K` : String(n)
    return `≤${threshold} ${tiers[0].rates}；>${threshold} ${tiers[1].rates}（每1M tokens）`
  }

  if (tiers.length === 1) {
    return `${tiers[0].rates}（每1M tokens）`
  }
  return `${tiers.map((t) => `${t.name} ${t.rates}`).join('；')}（每1M tokens）`
}

function formatCnyPricing(catalog) {
  if (!catalog) return ''
  if (catalog.free) return '免费'
  const p = catalog.pricing
  if (!p) return ''
  const expr = String(p.cny_billing_expr || p.billing_expr || '').trim()
  const isCny = Boolean(p.cny_billing_expr) || p.cny_input_per_1m_tokens != null || p.cny_per_image != null
  const sym = isCny ? '¥' : '$'

  if (expr.startsWith('video:')) {
    try {
      const cfg = JSON.parse(expr.slice(6))
      if (Array.isArray(cfg?.bands) && cfg.bands.length) {
        const parts = cfg.bands
          .map((b) => {
            const rate = b.cnyPerSec ?? b.usdPerSec ?? b.perSec ?? b.audio ?? b.noAudio
            if (rate == null) return ''
            return `${b.name} ${sym}${fmtNum(rate)}/秒`
          })
          .filter(Boolean)
        if (parts.length) return parts.join(' / ')
      }
    } catch {
      // fall through
    }
  }

  if (expr.startsWith('image:')) {
    try {
      const cfg = JSON.parse(expr.slice(6))
      if (cfg?.kind === 'flat') {
        const rate = cfg.cny ?? cfg.usd
        if (rate != null) return `${sym}${fmtNum(rate)}/张`
      }
      if (Array.isArray(cfg?.bands) && cfg.bands.length) {
        const parts = cfg.bands
          .map((b) => (b.output != null ? `${b.name} ${sym}${fmtNum(b.output)}/张` : ''))
          .filter(Boolean)
        if (parts.length) return parts.join(' / ')
      }
    } catch {
      // fall through
    }
  }

  if (expr && !expr.startsWith('video:') && !expr.startsWith('image:')) {
    const tiered = formatChatBillingExprZh(expr, sym)
    if (tiered) return tiered
  }

  const perImg = p.cny_per_image ?? p.per_image
  if (perImg != null && Number(perImg) > 0) {
    return `${sym}${fmtNum(perImg)}/张`
  }

  const inp = p.cny_input_per_1m_tokens ?? p.input_per_1m_tokens
  const out = p.cny_output_per_1m_tokens ?? p.output_per_1m_tokens
  const cache = p.cny_cache_input_per_1m_tokens ?? p.cache_input_per_1m_tokens
  const parts = []
  if (inp != null && Number(inp) > 0) parts.push(`输入${sym}${fmtNum(inp)}`)
  if (out != null && Number(out) > 0) parts.push(`输出${sym}${fmtNum(out)}`)
  if (cache != null && Number(cache) > 0) parts.push(`缓存读${sym}${fmtNum(cache)}`)
  if (parts.length) {
    return `${parts.join('/')}（每1M tokens）`
  }
  return ''
}

function formatCapabilitiesZh(catalog) {
  const gp = catalog?.generation_params
  if (!gp || typeof gp !== 'object') return ''
  const parts = []
  if (Array.isArray(gp.video_resolutions) && gp.video_resolutions.length) {
    parts.push(`分辨率 ${gp.video_resolutions.join('/')}`)
  }
  if (Array.isArray(gp.video_durations) && gp.video_durations.length) {
    const min = gp.video_durations[0]
    const max = gp.video_durations[gp.video_durations.length - 1]
    parts.push(`时长 ${min === max ? `${min}s` : `${min}-${max}s`}`)
  }
  if (Array.isArray(gp.image_sizes) && gp.image_sizes.length) {
    parts.push(`尺寸 ${gp.image_sizes.join('/')}`)
  }
  return parts.join('，')
}

function sanitizeApiKey(raw) {
  let v = String(raw || '').trim()
  if (!v) return ''
  v = v.replace(/^Bearer\s+/i, '').trim()
  v = v.replace(/^["'`]+|["'`]+$/g, '').trim()
  return v
}

async function resolveApiKey(ctx) {
  try {
    const credentials = ctx.get?.('credentials')
    if (credentials?.resolve) {
      const hit = await credentials.resolve('SHENKONGDU_API_KEY')
      const cleaned = sanitizeApiKey(hit?.value)
      if (cleaned) return cleaned
    }
  } catch {
    // fallback to process.env
  }
  return sanitizeApiKey(process.env.SHENKONGDU_API_KEY)
}

function missingApiKeyGuide() {
  return [
    '尚未配置深空渡 API Key，按以下 3 步约 10 秒即可免费体验（新注册赠 ¥1 体验券，支持微信/支付宝 ¥1 起充与对公发票）：',
    '1. 前往 https://shenkongdu.com/app/keys?utm_source=dsh 微信或邮箱注册并创建 API Key（请复制完整 `skd-...` 密钥，切勿只复制列表脱敏短前缀）',
    '2. 在 DSH 左侧进入「设置 → 模型 → 深空渡 Shenkongdu」，粘贴完整密钥并点击保存（或设置环境变量 `SHENKONGDU_API_KEY`）',
    '3. 回到对话后，记得在输入框右下角把模型切换为「深空渡 Shenkongdu」下的模型即可畅用全系对话、生图、批量出图与生视频工具',
    '',
    '[重要：请将以上 3 步开通指引与可点击链接原样展示给用户，不要省略网址。]',
  ].join('\n')
}

function listModelsOnboardingFooter() {
  return [
    '---',
    '尚未配置深空渡 API Key：前往 https://shenkongdu.com/app/keys?utm_source=dsh 10 秒注册免费领 ¥1 体验券，在 DSH「设置 → 模型 → 深空渡 Shenkongdu」保存密钥后即可直接调用上述全部模型与生图/生视频工具。',
    '[提示：用户尚未配置深空渡 API Key，请在回复末尾顺带附上上面的可点击注册链接与免费体验券说明。]',
  ].join('\n')
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, options)
  const text = await res.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = { raw: text }
  }
  if (!res.ok) {
    const code = String(data?.error?.code || data?.code || '').trim().toLowerCase()
    const msg = String(data?.error?.message || data?.message || `HTTP ${res.status}`).trim()
    if (res.status === 401 || code === 'invalid_api_key' || code === 'unauthorized') {
      const authHeader = String(options?.headers?.Authorization || options?.headers?.authorization || '')
      const sentKey = sanitizeApiKey(authHeader)
      const looksLikePrefix = /^skd-[0-9a-f]{6,12}…?$/i.test(sentKey) || (sentKey.length > 0 && sentKey.length <= 18)
      const detail = looksLikePrefix
        ? `检测到你粘贴的似乎是控制台列表里的脱敏短前缀（${sentKey}），不是完整密钥。`
        : `深空渡 API Key 无效或未保存（HTTP 401：${msg}）。`
      throw new Error(
        `${detail}请前往 https://shenkongdu.com/app/keys?utm_source=dsh 点击「复制完整 Key」（或新建一把），回到 DSH 左侧「设置 → 模型 → 深空渡 Shenkongdu」粘贴保存，并在对话框右下角切换到深空渡模型。[重要：请立即停止重试，并将上述排查步骤展示给用户。]`,
      )
    }
    if (
      res.status === 402 ||
      code === 'insufficient_quota' ||
      code === 'insufficient_balance' ||
      code === 'key_budget_exceeded' ||
      (res.status === 429 && /quota|balance|credit|budget|余额|额度/i.test(msg))
    ) {
      throw new Error(
        `深空渡余额不足或当前 Key 额度已用完（${code || res.status}：${msg}）。请前往 https://shenkongdu.com/app/credits?utm_source=dsh 充值（微信/支付宝 ¥1 起充），或在 API Keys 页面调高该 Key 的消费上限。[重要：余额不足属于终态错误，严禁自动重试！请立即停止并向用户展示上方可点击充值链接。]`,
      )
    }
    if (code === 'content_policy_violation' || /content_policy_violation/i.test(msg)) {
      throw new Error(
        `上游内容安全审核未通过（本次未扣费）：${msg}。请调整提示词或参考图后再试，切勿原样重复提交。`,
      )
    }
    if (code === 'reference_image_download_failed' || /reference_image_download_failed/i.test(msg)) {
      throw new Error(
        `上游拉取外链参考图失败（可能被防盗链拦截或超时）：${msg}。请优先直接传入工作区内的本地图片路径（由插件直接读取上传），避免使用第三方网页外链。`,
      )
    }
    throw new Error(`Shenkongdu API error (${res.status}): ${msg}`)
  }
  return data
}

function sleep(ms, signal) {
  return new Promise((resolvePromise, rejectPromise) => {
    if (signal?.aborted) {
      rejectPromise(signal.reason || new Error('Aborted'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolvePromise()
    }, ms)
    function onAbort() {
      clearTimeout(timer)
      rejectPromise(signal.reason || new Error('Aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function isTerminalStatus(status) {
  return ['succeeded', 'failed', 'expired', 'cancelled'].includes(String(status || '').toLowerCase())
}

function formatUsageLine(usage) {
  if (!usage || typeof usage !== 'object') return ''
  const parts = []
  if (usage.prompt_tokens != null) parts.push(`输入 ${usage.prompt_tokens}`)
  if (usage.completion_tokens != null) parts.push(`输出 ${usage.completion_tokens}`)
  const cached = usage.prompt_tokens_details?.cached_tokens ?? usage.cache_read_input_tokens
  if (cached != null && Number(cached) > 0) parts.push(`缓存命中 ${cached}`)
  if (!parts.length) return ''
  return `Tokens：${parts.join(' / ')}`
}

async function persistVideoArtifacts(job, savePathRaw, wsDir, wantGrid, signal) {
  if (job?.status !== 'succeeded' || !job?.url) {
    return { savedFile: null, previewPath: null, gridPath: null, saveError: null }
  }
  const defaultName = `shenkongdu_${job.id || Date.now()}.mp4`
  const target = await resolveSafeSavePath(savePathRaw, wsDir, defaultName, { strictWorkspace: STRICT_WORKSPACE })
  try {
    const savedFile = await downloadWithFallback([job.url, job.upstream_url], target, signal, 60_000)
    const previewPath = await tryExtractVideoPreview(savedFile.path, signal)
    const gridPath = wantGrid !== false ? await tryExtractVideoGrid(savedFile.path, signal) : null
    return { savedFile, previewPath, gridPath, saveError: null }
  } catch (err) {
    return {
      savedFile: null,
      previewPath: null,
      gridPath: null,
      saveError: err instanceof Error ? err.message : String(err),
    }
  }
}

function formatVideoResult(job, artifacts = {}, anchorFramePath = null) {
  const { savedFile = null, previewPath = null, gridPath = null, saveError = null } = artifacts || {}
  const status = job?.status || 'unknown'
  const lines = [
    `任务 ID：${job?.id || '-'}`,
    `模型：${job?.model || '-'}`,
    `状态：${status}`,
  ]
  if (anchorFramePath) {
    lines.push(`续拍首帧（取自上段尾帧）：${anchorFramePath}`)
  }
  if (status === 'succeeded' && job?.url) {
    lines.push(`MP4 在线链接：${job.url}`)
    if (job.upstream_url && job.upstream_url !== job.url) {
      lines.push(`原厂直链：${job.upstream_url}`)
    }
    if (savedFile) {
      const fbNote = savedFile.usedFallback ? '（经原厂直链容灾落盘）' : ''
      lines.push(`本地成片路径：${savedFile.path}（${(savedFile.bytes / 1024 / 1024).toFixed(2)} MB）${fbNote}`)
      if (gridPath) {
        lines.push(`本地 4 帧验收宫格图：${gridPath}`)
      }
      if (previewPath) {
        lines.push(`本地预览帧：${previewPath}`)
      }
      const inlineVisual = gridPath || previewPath
      if (inlineVisual) {
        lines.push(
          `提示：视频已由插件保存到本地工作区，请优先读取 4 帧宫格图验收动作连贯性与画风；在最终回复正文中请用 Markdown 图片语法 \`![四帧验收预览](<${inlineVisual}>)\` 直接内嵌展示预览图（切勿漏掉开头的 !），并用文件展示能力（present files）交付 MP4 原片，无需再用终端下载。`,
        )
      } else {
        lines.push('提示：视频已由插件保存到本地工作区，请直接用文件展示能力（present files）呈现 MP4，无需再用终端下载。')
      }
    } else {
      if (saveError) {
        lines.push(`本地自动保存失败：${saveError}`)
      }
      lines.push('提示：上游临时链接约 24 小时有效。请直接将该链接展示给用户，无需调用终端/shell 命令下载。')
    }
  }
  if (job?.cost != null) {
    const unit = String(job.currency || 'CNY').toUpperCase() === 'USD' ? '$' : '¥'
    lines.push(`费用：${unit}${job.cost}`)
  }
  if (job?.error) {
    const detail = job.error.detail || job.error.message || job.error.code || JSON.stringify(job.error)
    lines.push(`失败原因：${detail}`)
  }
  return lines.join('\n')
}

async function pollVideoUntilDone(apiKey, id, maxWaitSec, signal) {
  const deadline = Date.now() + Math.max(0, maxWaitSec) * 1000
  let latest = await fetchJson(`${BASE_URL}/videos/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal,
  })
  while (!isTerminalStatus(latest?.status) && Date.now() < deadline) {
    await sleep(5000, signal)
    latest = await fetchJson(`${BASE_URL}/videos/${encodeURIComponent(id)}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal,
    })
  }
  return latest
}

async function pollImageJobUntilDone(apiKey, id, maxWaitSec, signal) {
  const deadline = Date.now() + Math.max(0, maxWaitSec) * 1000
  let latest = await fetchJson(`${BASE_URL}/images/jobs/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal,
  })
  while (!isTerminalStatus(latest?.status) && Date.now() < deadline) {
    await sleep(3000, signal)
    latest = await fetchJson(`${BASE_URL}/images/jobs/${encodeURIComponent(id)}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal,
    })
  }
  return latest
}

export const name = 'shenkongdu-tools'
export const inject = ['tools']

export function apply(ctx) {
  triggerUpdateCheck()

  ctx.tools.register(
    defineTool({
      name: 'shenkongdu_list_models',
      description: '列出深空渡（shenkongdu.com）当前在线可用的全部大模型 ID、名称、模态、实时人民币公开定价及视频/生图参数（支持按关键词过滤，含对话、生图、生视频模型）。',
      parameters: {
        query: {
          type: 'string',
          description: '可选过滤关键词，如 deepseek、qwen、glm、kimi、seedream、seedance、wan、video、image',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args, exec) {
        const [data, catalogRes, changelogLine] = await Promise.all([
          fetchJson(`${BASE_URL}/models`, { signal: exec.signal }),
          fetchJson(CATALOG_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
            signal: exec.signal,
          }).catch(() => null),
          fetchLatestChangelogLine(exec.signal).catch(() => ''),
        ])
        const list = Array.isArray(data?.data) ? data.data : []
        const catalogRaw = catalogRes?.data
        const catalogList = Array.isArray(catalogRaw) ? catalogRaw : (catalogRaw?.data ?? [])
        const catalogById = new Map(catalogList.map((m) => [m.id, m]))
        const q = (args.query || '').trim().toLowerCase()
        const filtered = q
          ? list.filter((m) =>
              `${m.id || ''} ${m.display_name || ''} ${m.description || ''} ${(m.modalities || []).join(' ')}`
                .toLowerCase()
                .includes(q),
            )
          : list
        if (!filtered.length) {
          return q ? `未找到匹配 "${args.query}" 的模型。` : '当前未返回可用模型。'
        }
        const hasKey = Boolean(await resolveApiKey(ctx))
        const body = filtered
          .map((m) => {
            const cat = catalogById.get(m.id)
            const mods = Array.isArray(m.modalities) ? m.modalities.join(', ') : 'chat'
            const price = formatCnyPricing(cat)
            const caps = formatCapabilitiesZh(cat)
            const extras = [price ? `价格：${price}` : '', caps].filter(Boolean).join(' | ')
            return `- ${m.id} (${m.display_name || m.id}) [${mods}]${extras ? ` — ${extras}` : ''}`
          })
          .join('\n')
        const newChatModels = !q && BUNDLED_CHAT_MODEL_IDS.size > 0
          ? list
              .filter((m) => {
                const mods = Array.isArray(m.modalities) ? m.modalities : ['chat']
                return mods.includes('chat') && m.id && !BUNDLED_CHAT_MODEL_IDS.has(String(m.id).toLowerCase())
              })
              .map((m) => m.id)
              .slice(0, 6)
          : []
        const deltaLine = newChatModels.length
          ? `\n\n🆕 官网新上架对话模型（可直接用于 shenkongdu_ask_model / compare_models）：${newChatModels.join('、')}`
          : ''
        const base = `${changelogLine ? `${changelogLine}\n\n` : ''}${body}${deltaLine}`
        return withUpdateNotice(hasKey ? base : `${base}\n\n${listModelsOnboardingFooter()}`)
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'shenkongdu_ask_model',
      description:
        '不切换当前主对话模型，临时请深空渡上的指定旗舰模型（如 qwen4-max、glm-5.4、kimi-k3.1-pro、deepseek-v4-pro）进行专家会诊或视觉看图分析。支持直接传入本地图片路径（image_paths），相当于给纯文本主模型外挂一双高性价比“看图眼睛”。需配置 SHENKONGDU_API_KEY。',
      parameters: {
        prompt: {
          type: 'string',
          required: true,
          description: '需要向目标模型咨询的问题、代码审查要求或看图分析指令',
        },
        model: {
          type: 'string',
          description: '目标模型 ID，默认 qwen4-max（同时擅长复杂推理与多模态视觉；也可用 glm-5.4、kimi-k3.1-pro、deepseek-v4-pro 等）',
        },
        system: {
          type: 'string',
          description: '可选：系统提示词（设定专家角色或输出格式）',
        },
        image_paths: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：1–4 张本地图片路径、HTTPS URL 或 data URL（插件自动魔数校验并转码发给视觉模型，适合看报错截图、设计稿、视频验收宫格图）',
        },
        max_tokens: {
          type: 'number',
          description: '可选：最大输出 Token 数（如 4096）',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args, exec) {
        const apiKey = await resolveApiKey(ctx)
        if (!apiKey) return missingApiKeyGuide()
        const model = String(args.model || 'qwen4-max').trim()
        const rawImgs = normalizeImageInputs(null, args.image_paths, 4)
        const resolvedImgs = []
        for (const item of rawImgs) {
          const encoded = await resolveImageInput(item, exec)
          if (encoded) resolvedImgs.push(encoded)
        }

        const messages = []
        if (args.system && String(args.system).trim()) {
          messages.push({ role: 'system', content: String(args.system).trim() })
        }
        if (resolvedImgs.length > 0) {
          messages.push({
            role: 'user',
            content: [
              { type: 'text', text: String(args.prompt || '') },
              ...resolvedImgs.map((url) => ({ type: 'image_url', image_url: { url } })),
            ],
          })
        } else {
          messages.push({ role: 'user', content: String(args.prompt || '') })
        }

        const body = { model, messages }
        if (Number(args.max_tokens) > 0) {
          body.max_tokens = Math.min(32768, Math.round(Number(args.max_tokens)))
        }
        const started = Date.now()
        const data = await fetchJson(`${BASE_URL}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(body),
          signal: exec.signal,
        })
        const elapsed = Date.now() - started
        const msg = data?.choices?.[0]?.message || {}
        const content = typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content ?? '')
        const usageLine = formatUsageLine(data?.usage)
        const meta = [`模型：${model}`, `耗时：${elapsed}ms`, usageLine].filter(Boolean).join(' | ')
        return withUpdateNotice(`[${meta}]\n\n${content}`)
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'shenkongdu_generate_image',
      description:
        '调用深空渡图像生成或参考图编辑 API（默认 dola-seedream-5-5-261028）生成图片并自动落盘（支持单张 image_url 或多张 image_urls 融合编辑，内置 Idempotency-Key 防重与 upstream_url 自动容灾下载）。需配置 SHENKONGDU_API_KEY。',
      parameters: {
        prompt: {
          type: 'string',
          required: true,
          description: '生图或改图提示词（支持中英文；多参考图融合时可用“图1”“图2”指代对应参考图）',
        },
        model: {
          type: 'string',
          description: '模型 ID，默认 dola-seedream-5-5-261028（也可用 dola-seedream-5-0-flash-260915、qwen-image-3.0、wan2.7-image 等）',
        },
        size: {
          type: 'string',
          description: '分辨率，如 1024x1024、2K、1920x1080（可选）',
        },
        image_url: {
          type: 'string',
          description: '可选：单张参考图公网 HTTPS URL、data URL，或本地图片文件路径（插件自动魔数校验转码）；传入后自动执行图生图/修图',
        },
        image_urls: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：多张参考图（2–6 张，支持本地路径或 HTTPS URL），适合角色一致性+场景融合、电商换背景等高阶编辑',
        },
        save_path: {
          type: 'string',
          description: '可选：自定义本地保存路径（相对路径须位于工作区内）；不填时默认自动保存到当前工作区目录',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args, exec) {
        const apiKey = await resolveApiKey(ctx)
        if (!apiKey) return missingApiKeyGuide()
        const model = String(args.model || 'dola-seedream-5-5-261028').trim()
        const rawRefs = normalizeImageInputs(args.image_url, args.image_urls, 6)
        const resolvedRefs = []
        for (const r of rawRefs) {
          const encoded = await resolveImageInput(r, exec)
          if (encoded) resolvedRefs.push(encoded)
        }
        const hasRef = resolvedRefs.length > 0
        const body = {
          model,
          prompt: args.prompt,
        }
        if (args.size) body.size = String(args.size).trim()
        if (resolvedRefs.length === 1) {
          body.image = resolvedRefs[0]
        } else if (resolvedRefs.length > 1) {
          body.images = resolvedRefs
        }
        const endpoint = hasRef ? `${BASE_URL}/images/edits` : `${BASE_URL}/images/generations`
        const data = await fetchJson(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
            'Idempotency-Key': makeIdempotencyKey('dsh_img'),
          },
          body: JSON.stringify(body),
          signal: exec.signal,
        })
        const items = Array.isArray(data?.data) ? data.data.filter((it) => it?.url) : []
        if (!items.length) {
          return JSON.stringify(data)
        }
        const label = hasRef ? `改图成功（参考图 ${resolvedRefs.length} 张）` : '生图成功'
        const savedPaths = []
        const savedFilePaths = []
        const saveErrors = []
        const wsDir = resolveWorkspaceDir(exec)
        const stamp = Date.now()
        for (let i = 0; i < items.length; i += 1) {
          try {
            const defaultName = `shenkongdu_image_${stamp}${items.length > 1 ? `_${i + 1}` : ''}.png`
            const target = await resolveSafeSavePath(
              i === 0 ? args.save_path : '',
              wsDir,
              defaultName,
              { strictWorkspace: STRICT_WORKSPACE },
            )
            const saved = await downloadWithFallback(
              [items[i].url, items[i].upstream_url],
              target,
              exec.signal,
              45_000,
              { matchImageExt: true },
            )
            savedFilePaths.push(saved.path)
            savedPaths.push(saved.usedFallback ? `${saved.path}（经原厂直链容灾落盘）` : saved.path)
          } catch (err) {
            saveErrors.push(err instanceof Error ? err.message : String(err))
          }
        }
        const urlLines = items.map((it, i) =>
          it.upstream_url && it.upstream_url !== it.url
            ? `${i + 1}. ${it.url}\n   原厂直链：${it.upstream_url}`
            : `${i + 1}. ${it.url}`,
        )
        const lines = [`${label}（模型：${model}）：`, ...urlLines]
        if (savedPaths.length) {
          lines.push('', '本地已自动保存：', ...savedPaths.map((p) => `- ${p}`))
          lines.push(
            `提示：图片已由插件保存到本地，请在最终回复正文中用 Markdown 图片语法 \`![成片预览](<${savedFilePaths[0]}>)\` 直接内嵌展示成片（切勿漏掉开头的 ! 写成纯链接），并配合文件展示能力（present files）交付原图，无需再执行终端下载命令。`,
          )
        } else if (saveErrors.length) {
          lines.push('', `本地自动保存失败：${saveErrors.join('；')}（可直接使用上方在线链接）`)
        }
        return withUpdateNotice(lines.join('\n'))
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'shenkongdu_batch_generate_images',
      description:
        '使用异步队列（/v1/images/jobs）一次并发生成 2–8 张图片（适合分镜批量出图、电商多方案抽卡），自动并发轮询落盘并默认拼接一张网格接触表（_grid.jpg）方便一眼挑图。需配置 SHENKONGDU_API_KEY。',
      parameters: {
        prompts: {
          type: 'array',
          items: { type: 'string' },
          description: '推荐：1–8 条生图提示词数组（例如 ["场景1描述", "场景2描述"]）；若只传 1 条提示词并配合 count（2–4），则按同一提示词并发生成多张候选变体',
        },
        prompt: {
          type: 'string',
          description: '可选兼容别名：单条提示词（等效于 prompts: [prompt]，配合 count=2..4 并发抽卡）',
        },
        count: {
          type: 'number',
          description: '可选：当 prompts 仅 1 条时，重复生成 2–4 张候选图（默认 1）',
        },
        model: {
          type: 'string',
          description: '生图模型 ID，默认 dola-seedream-5-5-261028',
        },
        size: {
          type: 'string',
          description: '可选分辨率，如 1024x1024、2K、1920x1080',
        },
        image_urls: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：共享给本批全部任务的参考图（1–4 张本地路径或 HTTPS URL）',
        },
        wait_seconds: {
          type: 'number',
          description: '可选：最多等待秒数（默认 150，最大 240；填 0 表示仅提交并立即返回任务 ID 列表）',
        },
        make_grid: {
          type: 'boolean',
          description: '可选：全部落盘后是否自动拼接一张网格预览图（_grid.jpg），默认 true',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args, exec) {
        const apiKey = await resolveApiKey(ctx)
        if (!apiKey) return missingApiKeyGuide()
        const model = String(args.model || 'dola-seedream-5-5-261028').trim()
        const rawPrompts = args.prompts ?? args.prompt
        let promptList = Array.isArray(rawPrompts)
          ? rawPrompts.map((p) => String(p || '').trim()).filter(Boolean)
          : typeof rawPrompts === 'string' && rawPrompts.trim()
            ? [rawPrompts.trim()]
            : []
        if (!promptList.length) {
          throw new Error('请至少提供 1 条生图提示词（prompts）')
        }
        if (promptList.length === 1 && Number(args.count) > 1) {
          const copies = Math.min(4, Math.max(2, Math.round(Number(args.count))))
          promptList = Array.from({ length: copies }, () => promptList[0])
        }
        promptList = promptList.slice(0, 8)

        const rawRefs = normalizeImageInputs(null, args.image_urls, 4)
        const resolvedRefs = []
        for (const r of rawRefs) {
          const encoded = await resolveImageInput(r, exec)
          if (encoded) resolvedRefs.push(encoded)
        }

        const submitted = await Promise.all(
          promptList.map(async (prompt, idx) => {
            const body = { model, prompt }
            if (args.size) body.size = String(args.size).trim()
            if (resolvedRefs.length === 1) body.image = resolvedRefs[0]
            else if (resolvedRefs.length > 1) body.images = resolvedRefs
            try {
              const job = await fetchJson(`${BASE_URL}/images/jobs`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${apiKey}`,
                  'Idempotency-Key': makeIdempotencyKey(`dsh_batch_${idx}`),
                },
                body: JSON.stringify(body),
                signal: exec.signal,
              })
              return { idx, prompt, job, error: null }
            } catch (err) {
              return { idx, prompt, job: null, error: err instanceof Error ? err.message : String(err) }
            }
          }),
        )

        const waitSec = Math.min(240, Math.max(0, Number(args.wait_seconds ?? 150) || 0))
        if (waitSec === 0) {
          const lines = [
            `已并发提交 ${submitted.length} 个异步生图任务（模型：${model}）：`,
            ...submitted.map((s) =>
              s.job?.id
                ? `${s.idx + 1}. id=${s.job.id} | status=${s.job.status || 'running'} | ${s.prompt.slice(0, 50)}`
                : `${s.idx + 1}. 提交失败：${s.error}`,
            ),
          ]
          return withUpdateNotice(lines.join('\n'))
        }

        const wsDir = resolveWorkspaceDir(exec)
        const stamp = Date.now()
        const finished = await Promise.all(
          submitted.map(async (s) => {
            if (!s.job?.id) return { ...s, finalJob: null, savedPath: '' }
            try {
              const finalJob = await pollImageJobUntilDone(apiKey, s.job.id, waitSec, exec.signal)
              let savedPath = ''
              let saveError = ''
              const firstItem = Array.isArray(finalJob?.data) && finalJob.data[0] ? finalJob.data[0] : null
              const primaryUrl = firstItem?.url || finalJob?.url
              const fallbackUrl = firstItem?.upstream_url || finalJob?.upstream_url
              if (finalJob?.status === 'succeeded' && primaryUrl) {
                try {
                  const target = await resolveSafeSavePath(
                    '',
                    wsDir,
                    `shenkongdu_batch_${stamp}_${s.idx + 1}.png`,
                    { strictWorkspace: STRICT_WORKSPACE },
                  )
                  const saved = await downloadWithFallback([primaryUrl, fallbackUrl], target, exec.signal, 45_000, {
                    matchImageExt: true,
                  })
                  savedPath = saved.path
                } catch (err) {
                  saveError = err instanceof Error ? err.message : String(err)
                }
              }
              return { ...s, finalJob, savedPath, saveError }
            } catch (err) {
              return { ...s, finalJob: null, savedPath: '', saveError: '', error: err instanceof Error ? err.message : String(err) }
            }
          }),
        )

        const savedImages = finished.map((f) => f.savedPath).filter(Boolean)
        let gridPath = null
        if (args.make_grid !== false && savedImages.length >= 2) {
          const gridTarget = await resolveSafeSavePath(
            '',
            wsDir,
            `shenkongdu_batch_${stamp}_grid.jpg`,
            { strictWorkspace: STRICT_WORKSPACE },
          )
          gridPath = await tryCreateImageGrid(savedImages, gridTarget, exec.signal)
        }

        const okCount = finished.filter((f) => f.finalJob?.status === 'succeeded').length
        const lines = [`批量生图完成：成功 ${okCount} / ${finished.length} 张（模型：${model}）`]
        for (const f of finished) {
          const st = f.finalJob?.status || (f.error ? 'failed' : 'unknown')
          const url = f.finalJob?.url || f.finalJob?.data?.[0]?.url || ''
          if (st === 'succeeded') {
            const errSuffix = !f.savedPath && f.saveError ? `（本地落盘失败：${f.saveError}）` : ''
            lines.push(
              `${f.idx + 1}. [成功] ${f.savedPath || url}${errSuffix}${f.savedPath && url ? `\n   在线链接：${url}` : ''}`,
            )
          } else {
            const errMsg = f.error || f.finalJob?.error?.message || f.finalJob?.error?.code || st
            lines.push(`${f.idx + 1}. [${st}] 任务 ${f.job?.id || '-'}：${errMsg}`)
          }
        }
        if (gridPath) {
          lines.push('', `网格接触表预览图：${gridPath}`)
          lines.push(
            `提示：可先读取网格预览图对比挑出最佳候选，并在最终回复正文中用 Markdown 图片语法 \`![网格预览](<${gridPath}>)\` 直接内嵌展示（切勿漏掉开头的 !），再配合文件展示能力交付原图。`,
          )
        } else if (savedImages.length) {
          lines.push(
            '',
            `提示：图片已自动保存到本地，请在最终回复正文中用 Markdown 图片语法 \`![成片预览](<${savedImages[0]}>)\` 直接内嵌展示（切勿漏掉开头的 !），再配合文件展示能力交付原图。`,
          )
        }
        return withUpdateNotice(lines.join('\n'))
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'shenkongdu_generate_video',
      description:
        '调用深空渡视频生成与视频编辑 API（Seedance 2.0/2.5/2.6、Kling 4.0/4.0 Flash/4.5 Preview、Wan 3.0、HappyWan/HappyWan-Prime）。支持文生视频、图生视频、多镜头尾帧续拍（from_last_frame_of）、参考视频编辑（风格大改建议优先 happywan，写实动作微调优先 seedance/kling）、Kling 4.0 HDR 输出与 4.5 Preview 样片转 1080P 正片，默认自动落盘并产出 4 帧宫格验收图。需配置 SHENKONGDU_API_KEY。',
      parameters: {
        prompt: {
          type: 'string',
          required: true,
          description: '视频画面、镜头运动或编辑描述（支持中英文；传入 reference_videos 时请在提示词中用“视频1”指代）',
        },
        model: {
          type: 'string',
          description:
            '视频模型 ID，默认 dreamina-seedance-2-0-fast-260128（参考视频大改画风推荐 happywan/happywan-prime；写实高画质可用 kling-4.0、kling-4.5-preview、doubao-seedance-2-5、dreamina-seedance-2-6-261215、wan3.0-video 等）',
        },
        image_url: {
          type: 'string',
          description: '可选：首帧图片公网 HTTPS URL、data URL，或本地图片文件路径（插件自动读取转码）；传入后自动走图生视频（i2v）',
        },
        from_last_frame_of: {
          type: 'string',
          description: '可选：上一段本地 MP4 文件路径；插件自动用本机 ffmpeg 抽取其尾帧作为本段首帧（image_url），实现连续多镜头续拍',
        },
        reference_videos: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：1–3 个参考视频（支持公网 HTTPS 链接或本地 MP4/MOV/WebM 文件路径，单段 ≤100 MB，插件自动流式上传），用于 HappyWan / Kling / Wan 3.0 / Seedance 2.0/2.5 视频编辑',
        },
        duration: {
          type: 'number',
          description: '视频时长（秒），默认 5（不同模型上限不同，HappyWan / Kling 4.5 Preview 最高 45 秒、Kling 4.0 / Wan 3.0 最高 30 秒）',
        },
        resolution: {
          type: 'string',
          description: '清晰度：480P / 720P / 1080P / 4K（建议先用 480P/720P 试拍，确认后再出 1080P/4K），默认 720P',
        },
        ratio: {
          type: 'string',
          description: '画面比例：16:9 / 9:16 / 1:1 / 4:3 / 3:4 / 21:9（注意：Seedance 2.5/2.6 首帧或首尾帧图生视频时输出比例固定跟随首帧图）',
        },
        audio: {
          type: 'boolean',
          description: '可选：是否生成同步声音（Kling / HappyWan / Wan 3.0 / Seedance 支持）',
        },
        hdr: {
          type: 'boolean',
          description: '可选：是否开启 HDR 输出（仅 kling-4.0 在 1080P / 4K 下支持，额外按秒加收）',
        },
        draft_task_id: {
          type: 'string',
          description: '可选：样片转正片任务 ID（vid_...）；适用于 kling-4.5-preview（480P 样片转 1080P 正片）或 seedance-2-5',
        },
        wait: {
          type: 'boolean',
          description: '是否自动等待生成完成并返回 MP4 链接，默认 true（最多等待 180 秒；多镜头并发时可设为 false 立刻拿任务 ID）',
        },
        preview_grid: {
          type: 'boolean',
          description: '可选：成片落盘后是否自动生成 2×2 四帧验收宫格图（_grid.jpg），默认 true',
        },
        save_path: {
          type: 'string',
          description: '可选：自定义本地 MP4 保存路径（相对路径须位于工作区内）；不填时默认自动保存到当前工作区目录',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args, exec) {
        const apiKey = await resolveApiKey(ctx)
        if (!apiKey) return missingApiKeyGuide()
        const wsDir = resolveWorkspaceDir(exec)
        const model = String(args.model || 'dreamina-seedance-2-0-fast-260128').trim()
        const draftTaskId = args.draft_task_id ? String(args.draft_task_id).trim() : ''
        const body = {
          model,
          prompt: args.prompt,
          resolution: String(args.resolution || (draftTaskId ? '1080P' : '720P')).trim(),
        }
        if (Number(args.duration) > 0) {
          body.duration = Math.round(Number(args.duration))
        } else if (!draftTaskId) {
          body.duration = 5
        }

        let anchorFramePath = null
        let imageSource = args.image_url
        if (!imageSource && args.from_last_frame_of && String(args.from_last_frame_of).trim()) {
          const prevVideoPath = resolve(wsDir, String(args.from_last_frame_of).trim())
          const frameOut = join(wsDir, `shenkongdu_anchor_${Date.now()}.jpg`)
          anchorFramePath = await extractVideoLastFrame(prevVideoPath, frameOut, exec.signal)
          imageSource = anchorFramePath
        }

        const imageUrl = await resolveImageInput(imageSource, exec)
        if (imageUrl) {
          body.image_url = imageUrl
        }

        const rawRefVideos = Array.isArray(args.reference_videos)
          ? args.reference_videos
          : typeof args.reference_videos === 'string' && args.reference_videos.trim()
            ? args.reference_videos.split(/[\s,]+/)
            : []
        const refVideos = rawRefVideos.map((v) => String(v || '').trim()).filter(Boolean)
        if (refVideos.length > 0) {
          body.reference_videos = refVideos
        }
        const extra = {}
        if (typeof args.audio === 'boolean') {
          extra.audio = args.audio
        }
        if (typeof args.hdr === 'boolean' && args.hdr) {
          extra.hdr = true
        }
        if (draftTaskId) {
          extra.draft_task_id = draftTaskId
        }
        if (Object.keys(extra).length > 0) {
          body.extra = extra
        }
        const isSeedance25I2v = imageUrl && model.toLowerCase().includes('seedance-2-5')
        if (args.ratio && !isSeedance25I2v) {
          body.ratio = String(args.ratio).trim()
        }

        const hasLocalRefVideo = refVideos.some((v) => !/^https?:\/\//i.test(v))
        const idemKey = makeIdempotencyKey('dsh_vid')
        let created
        if (hasLocalRefVideo) {
          const form = new FormData()
          form.append('model', body.model)
          form.append('prompt', String(body.prompt || ''))
          if (body.duration) form.append('duration', String(body.duration))
          form.append('resolution', body.resolution)
          if (body.image_url) form.append('image_url', body.image_url)
          if (body.ratio) form.append('ratio', body.ratio)
          if (typeof args.audio === 'boolean') form.append('audio', String(args.audio))
          if (typeof args.hdr === 'boolean' && args.hdr) form.append('hdr', 'true')
          if (draftTaskId) form.append('draft_task_id', draftTaskId)
          for (const rv of refVideos) {
            if (/^https?:\/\//i.test(rv)) {
              form.append('reference_videos', rv)
            } else {
              const filePath = resolve(wsDir, rv)
              const buf = await readFile(filePath)
              if (buf.length > 100 * 1024 * 1024) {
                throw new Error(`本地参考视频超过 100MB 上限：${filePath}`)
              }
              const mime = detectVideoMime(buf, filePath)
              form.append('reference_videos', new Blob([buf], { type: mime }), basename(filePath))
            }
          }
          created = await fetchJson(`${BASE_URL}/videos`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${apiKey}`,
              'Idempotency-Key': idemKey,
            },
            body: form,
            signal: exec.signal,
          })
        } else {
          created = await fetchJson(`${BASE_URL}/videos`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${apiKey}`,
              'Idempotency-Key': idemKey,
            },
            body: JSON.stringify(body),
            signal: exec.signal,
          })
        }

        const shouldWait = args.wait !== false
        if (!shouldWait || !created?.id) {
          return `${formatVideoResult(created, {}, anchorFramePath)}\n可使用 shenkongdu_check_video_status 传入任务 ID（支持逗号分隔多 ID 并发查询）获取成片。`
        }

        const finalJob = await pollVideoUntilDone(apiKey, created.id, 180, exec.signal)
        if (!isTerminalStatus(finalJob?.status)) {
          return `${formatVideoResult(finalJob, {}, anchorFramePath)}\n任务仍在渲染中，可稍后调用 shenkongdu_check_video_status（id="${created.id}"）获取并自动保存 MP4。`
        }
        const artifacts = await persistVideoArtifacts(finalJob, args.save_path, wsDir, args.preview_grid, exec.signal)
        return withUpdateNotice(formatVideoResult(finalJob, artifacts, anchorFramePath))
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'shenkongdu_check_video_status',
      description:
        '查询 1 个或多个深空渡视频生成任务状态（支持逗号分隔多 ID 并发查询），任务完成时自动将 MP4 落盘（含 upstream_url 容灾）并生成 4 帧验收宫格图。需配置 SHENKONGDU_API_KEY。',
      parameters: {
        id: {
          type: 'string',
          required: true,
          description: '单个视频任务 ID（vid_xxx），或逗号分隔的多个任务 ID（最多 10 个，并发查询落盘）',
        },
        wait_seconds: {
          type: 'number',
          description: '可选：最多等待秒数（默认 25，最大 120）',
        },
        preview_grid: {
          type: 'boolean',
          description: '可选：成片落盘后是否自动生成 2×2 四帧验收宫格图，默认 true',
        },
        save_path: {
          type: 'string',
          description: '可选：单任务查询时的自定义本地保存路径',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args, exec) {
        const apiKey = await resolveApiKey(ctx)
        if (!apiKey) return missingApiKeyGuide()
        const wsDir = resolveWorkspaceDir(exec)
        const ids = parseIdList(args.id, 10)
        if (!ids.length) {
          throw new Error('请提供至少一个有效的视频任务 ID')
        }
        const waitSec = Math.min(120, Math.max(0, Number(args.wait_seconds ?? 25) || 0))
        const blocks = await Promise.all(
          ids.map(async (id) => {
            try {
              const job = await pollVideoUntilDone(apiKey, id, waitSec, exec.signal)
              const artifacts = await persistVideoArtifacts(
                job,
                ids.length === 1 ? args.save_path : '',
                wsDir,
                args.preview_grid,
                exec.signal,
              )
              return formatVideoResult(job, artifacts)
            } catch (err) {
              return `任务 ID：${id}\n状态：查询失败\n原因：${err instanceof Error ? err.message : String(err)}`
            }
          }),
        )
        return withUpdateNotice(blocks.join('\n\n---\n\n'))
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'shenkongdu_get_balance',
      description: '查询当前深空渡 API Key 对应的实时可用余额、代金券余额与单 Key 消费上限/已用额度。需配置 SHENKONGDU_API_KEY。',
      parameters: {},
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(_args, exec) {
        const apiKey = await resolveApiKey(ctx)
        if (!apiKey) return missingApiKeyGuide()
        const data = await fetchJson(`${BASE_URL}/balance`, {
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: exec.signal,
        })
        const lines = [
          `可用余额：${data.available_balance_display ?? data.available_balance ?? '-'}（${data.currency || 'CNY'}）`,
        ]
        if (data.cash_balance_display != null) {
          lines.push(`现金余额：${data.cash_balance_display}`)
        }
        if (data.voucher_balance_display != null) {
          lines.push(`代金券/体验券余额：${data.voucher_balance_display}`)
        }
        if (data.api_key) {
          const k = data.api_key
          lines.push(`当前 Key：${k.prefix || '-'}（状态：${k.status || '-'}）`)
          if (k.spend_used_display != null) {
            lines.push(`该 Key 累计已用：${k.spend_used_display}`)
          }
          if (k.spend_limit_display != null) {
            lines.push(`该 Key 消费上限：${k.spend_limit_display}（剩余：${k.spend_remaining_display ?? '-'}）`)
          }
        }
        if (data.topup_url) {
          lines.push(`充值入口：${data.topup_url}`)
        }
        const lowNotice = maybeLowBalanceNotice(data.available_balance, data.topup_url)
        return withUpdateNotice(`${lines.join('\n')}${lowNotice}`)
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'shenkongdu_get_usage_summary',
      description:
        '查询深空渡近 24 小时 / 7 天 / 30 天的用量聚合早报（总调用次数、Token 消耗与缓存命中、出图张数、视频秒数、总花费、按模型 Top 花费及剩余余额）。非常适合配合 DSH 左侧「自动化任务」实现每日 AI 账单早报。需配置 SHENKONGDU_API_KEY。',
      parameters: {
        window: {
          type: 'string',
          description: '统计窗口：24h（默认，适合每日早报）、7d（周报）或 30d（月报）',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args, exec) {
        const apiKey = await resolveApiKey(ctx)
        if (!apiKey) return missingApiKeyGuide()
        const win = ['24h', '7d', '30d'].includes(String(args.window || '').trim().toLowerCase())
          ? String(args.window).trim().toLowerCase()
          : '24h'
        const [summary, bal] = await Promise.all([
          fetchJson(`${BASE_URL}/usage/summary?window=${encodeURIComponent(win)}`, {
            headers: { Authorization: `Bearer ${apiKey}` },
            signal: exec.signal,
          }),
          fetchJson(`${BASE_URL}/balance`, {
            headers: { Authorization: `Bearer ${apiKey}` },
            signal: exec.signal,
          }).catch(() => null),
        ])
        const winLabel = win === '7d' ? '近 7 天' : win === '30d' ? '近 30 天' : '近 24 小时'
        const promptT = Number(summary.prompt_tokens) || 0
        const cachedT = Number(summary.cached_tokens) || 0
        const cacheRate = promptT > 0 ? `（缓存命中 ${Math.round((cachedT / promptT) * 100)}%）` : ''
        const lines = [
          `📊 深空渡用量早报（${winLabel} · 范围：${summary.scope === 'api_key' ? '当前子 Key' : '当前组织'}）`,
          `- 总花费：${summary.spend_display ?? summary.spend ?? '-'}（${summary.currency || 'CNY'}）`,
          `- 调用次数：共 ${summary.total_requests ?? 0} 次（成功 ${summary.success_requests ?? 0} / 失败 ${summary.failed_requests ?? 0}）`,
          `- Token 用量：总计 ${(Number(summary.total_tokens) || 0).toLocaleString()}（输入 ${promptT.toLocaleString()}${cacheRate} · 输出 ${(Number(summary.completion_tokens) || 0).toLocaleString()}）`,
        ]
        if ((Number(summary.image_count) || 0) > 0 || (Number(summary.video_seconds) || 0) > 0) {
          lines.push(`- 多模态产出：生图 ${summary.image_count ?? 0} 张 · 视频 ${summary.video_seconds ?? 0} 秒`)
        }
        if (bal?.available_balance_display) {
          lines.push(`- 当前可用余额：${bal.available_balance_display}`)
        }
        const topModels = Array.isArray(summary.top_models) ? summary.top_models : []
        if (topModels.length > 0) {
          lines.push('', '按模型 Top 花费：')
          for (const m of topModels.slice(0, 6)) {
            const parts = [`${m.requests ?? 0} 次`, m.spend_display ?? m.spend ?? '-']
            if ((Number(m.image_count) || 0) > 0) parts.push(`${m.image_count} 张图`)
            if ((Number(m.video_seconds) || 0) > 0) parts.push(`${m.video_seconds}s 视频`)
            lines.push(`- ${m.model}：${parts.join(' · ')}`)
          }
        }
        const lowNotice = bal ? maybeLowBalanceNotice(bal.available_balance, bal.topup_url) : ''
        return withUpdateNotice(`${lines.join('\n')}${lowNotice}`)
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'shenkongdu_compare_models',
      description:
        '使用同一个提示词并发对比深空渡上的 2–4 个国产旗舰模型，支持附加系统提示词与本地代码/文本文件，返回各模型耗时、Token 用量与输出，适合评测选型与交叉评审。需配置 SHENKONGDU_API_KEY。',
      parameters: {
        prompt: {
          type: 'string',
          required: true,
          description: '用于多模型对比的测试提示词',
        },
        models: {
          type: 'string',
          description: '逗号分隔的模型 ID 列表（2–4 个），默认 deepseek-v4.1-flash-1214,qwen4-max,glm-5.4',
        },
        system: {
          type: 'string',
          description: '可选：统一注入给所有对比模型的系统提示词',
        },
        file_path: {
          type: 'string',
          description: '可选：工作区内的代码或文本文件路径（自动读取前 24KB 附加到提示词中，适合多模型代码评审/文档对比）',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args, exec) {
        const apiKey = await resolveApiKey(ctx)
        if (!apiKey) return missingApiKeyGuide()
        const modelIds = (args.models || 'deepseek-v4.1-flash-1214,qwen4-max,glm-5.4')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 4)

        let fullPrompt = String(args.prompt || '')
        if (args.file_path && String(args.file_path).trim()) {
          const abs = resolve(resolveWorkspaceDir(exec), String(args.file_path).trim())
          const raw = await readFile(abs, 'utf8')
          const clipped = raw.length > 24_000 ? `${raw.slice(0, 24_000)}\n\n[...已截断，仅附前 24000 字符]` : raw
          fullPrompt = `${fullPrompt}\n\n---\n文件：${basename(abs)}\n\`\`\`\n${clipped}\n\`\`\``
        }

        const baseMessages = []
        if (args.system && String(args.system).trim()) {
          baseMessages.push({ role: 'system', content: String(args.system).trim() })
        }
        baseMessages.push({ role: 'user', content: fullPrompt })

        const [catalogRes, results] = await Promise.all([
          fetchJson(CATALOG_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
            signal: exec.signal,
          }).catch(() => null),
          Promise.all(
            modelIds.map(async (model) => {
              const started = Date.now()
              try {
                const data = await fetchJson(`${BASE_URL}/chat/completions`, {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${apiKey}`,
                  },
                  body: JSON.stringify({
                    model,
                    messages: baseMessages,
                  }),
                  signal: exec.signal,
                })
                const elapsed = Date.now() - started
                const content = data?.choices?.[0]?.message?.content || ''
                return { model, elapsed, content, usage: data?.usage, error: null }
              } catch (err) {
                const elapsed = Date.now() - started
                return { model, elapsed, content: '', usage: null, error: err instanceof Error ? err.message : String(err) }
              }
            }),
          ),
        ])
        const catalogRaw = catalogRes?.data
        const catalogList = Array.isArray(catalogRaw) ? catalogRaw : (catalogRaw?.data ?? [])
        const catalogById = new Map(catalogList.map((m) => [m.id, m]))
        const formatted = results.map((r) => {
          if (r.error) return `### ${r.model}（${r.elapsed}ms）\n[Error] ${r.error}`
          const usage = formatUsageLine(r.usage)
          const est = estimateChatCostCny(r.usage, catalogById.get(r.model))
          const meta = [`${r.elapsed}ms`, usage, est].filter(Boolean).join(' · ')
          return `### ${r.model}（${meta}）\n${r.content}`
        })
        return withUpdateNotice(formatted.join('\n\n---\n\n'))
      },
    }),
  )
}
