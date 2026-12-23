import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { defineTool } from '@deepseek-ai/dsh-tools'

const execFileAsync = promisify(execFile)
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

async function resolveApiKey(ctx) {
  try {
    const credentials = ctx.get?.('credentials')
    if (credentials?.resolve) {
      const hit = await credentials.resolve('SHENKONGDU_API_KEY')
      if (hit?.value && String(hit.value).trim()) {
        return String(hit.value).trim()
      }
    }
  } catch {
    // fallback to process.env
  }
  return (process.env.SHENKONGDU_API_KEY || '').trim()
}

async function requireApiKey(ctx) {
  const apiKey = await resolveApiKey(ctx)
  if (!apiKey) {
    throw new Error(
      '未检测到深空渡 API 密钥：请在 DSH「设置 → 模型 → 深空渡 Shenkongdu」中填入密钥并保存，或设置环境变量 SHENKONGDU_API_KEY。',
    )
  }
  return apiKey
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
    const msg = data?.error?.message || data?.message || `HTTP ${res.status}`
    throw new Error(`Shenkongdu API error (${res.status}): ${msg}`)
  }
  return data
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason || new Error('Aborted'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    function onAbort() {
      clearTimeout(timer)
      reject(signal.reason || new Error('Aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function isTerminalVideoStatus(status) {
  return ['succeeded', 'failed', 'expired', 'cancelled'].includes(String(status || '').toLowerCase())
}

function resolveWorkspaceDir(exec) {
  const candidates = [
    exec?.cwd,
    exec?.workspaceDir,
    exec?.workspaceRoot,
    exec?.session?.cwd,
    exec?.session?.workspaceDir,
    process.cwd(),
  ]
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) {
      return c.trim()
    }
  }
  return process.cwd()
}

function detectImageExt(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg'
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return '.png'
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return '.webp'
  if (buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === 'GIF8') return '.gif'
  if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) return '.bmp'
  return ''
}

function detectImageMime(buf, filePath) {
  const extByMagic = detectImageExt(buf)
  if (extByMagic === '.jpg') return 'image/jpeg'
  if (extByMagic === '.png') return 'image/png'
  if (extByMagic === '.webp') return 'image/webp'
  if (extByMagic === '.gif') return 'image/gif'
  if (extByMagic === '.bmp') return 'image/bmp'
  const ext = extname(filePath).toLowerCase()
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.gif') return 'image/gif'
  if (ext === '.bmp') return 'image/bmp'
  return 'image/png'
}

function alignImageExt(filePath, actualExt) {
  if (!actualExt) return filePath
  const cur = extname(filePath).toLowerCase()
  const normCur = cur === '.jpeg' ? '.jpg' : cur
  if (normCur === actualExt) return filePath
  if (!cur) return `${filePath}${actualExt}`
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'].includes(cur)) {
    return `${filePath.slice(0, -cur.length)}${actualExt}`
  }
  return filePath
}

function detectVideoMime(buf, filePath) {
  if (buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'video/webm'
  if (buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('ascii').toLowerCase()
    if (brand.startsWith('qt') || extname(filePath).toLowerCase() === '.mov') return 'video/quicktime'
    return 'video/mp4'
  }
  const ext = extname(filePath).toLowerCase()
  if (ext === '.webm') return 'video/webm'
  if (ext === '.mov') return 'video/quicktime'
  return 'video/mp4'
}

async function resolveImageInput(rawInput, exec) {
  const val = rawInput ? String(rawInput).trim() : ''
  if (!val) return ''
  if (/^(https?:\/\/|data:)/i.test(val)) return val
  const filePath = resolve(resolveWorkspaceDir(exec), val)
  const buf = await readFile(filePath)
  if (buf.length > 20 * 1024 * 1024) {
    throw new Error(`本地参考图超过 20MB 上限：${filePath}`)
  }
  const mime = detectImageMime(buf, filePath)
  return `data:${mime};base64,${buf.toString('base64')}`
}

async function downloadToFile(url, savePath, signal, timeoutMs = 25_000, opts = {}) {
  let target = resolve(String(savePath).trim())
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error(`下载超时（>${Math.round(timeoutMs / 1000)}s）`)), timeoutMs)
  const onAbort = () => controller.abort(signal.reason)
  if (signal?.aborted) {
    clearTimeout(timer)
    throw signal.reason || new Error('Aborted')
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const res = await fetch(url, { signal: controller.signal })
    if (!res.ok) {
      throw new Error(`下载失败（HTTP ${res.status}）`)
    }
    const buf = Buffer.from(await res.arrayBuffer())
    if (opts.matchImageExt) {
      target = alignImageExt(target, detectImageExt(buf))
    }
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, buf)
    return { path: target, bytes: buf.length }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

async function tryExtractVideoPreview(videoPath) {
  const previewPath = videoPath.replace(/\.mp4$/i, '_preview.jpg')
  if (previewPath === videoPath) return null
  try {
    await execFileAsync('ffmpeg', ['-y', '-ss', '00:00:01.5', '-i', videoPath, '-frames:v', '1', '-q:v', '2', previewPath], {
      timeout: 15000,
      windowsHide: true,
    })
    return previewPath
  } catch {
    return null
  }
}

function formatVideoResult(job, savedFile = null, previewPath = null) {
  const status = job?.status || 'unknown'
  const lines = [
    `任务 ID：${job?.id || '-'}`,
    `模型：${job?.model || '-'}`,
    `状态：${status}`,
  ]
  if (status === 'succeeded' && job?.url) {
    lines.push(`MP4 在线链接：${job.url}`)
    if (savedFile) {
      lines.push(`本地成片路径：${savedFile.path}（${(savedFile.bytes / 1024 / 1024).toFixed(2)} MB）`)
      if (previewPath) {
        lines.push(`本地预览帧：${previewPath}`)
      }
      lines.push('提示：视频文件已由插件直接保存到本地工作区，请直接使用文件展示能力（present files）把本地 MP4（以及预览帧，如有）呈现给用户，无需再执行终端/shell 下载命令。')
    } else {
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
  while (!isTerminalVideoStatus(latest?.status) && Date.now() < deadline) {
    await sleep(5000, signal)
    latest = await fetchJson(`${BASE_URL}/videos/${encodeURIComponent(id)}`, {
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
        return withUpdateNotice(changelogLine ? `${changelogLine}\n\n${body}` : body)
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'shenkongdu_generate_image',
      description:
        '调用深空渡图像生成或参考图编辑 API（默认 dola-seedream-5-5-261028）生成图片并返回 URL。传入 image_url 时自动走图生图编辑。需配置 SHENKONGDU_API_KEY。',
      parameters: {
        prompt: {
          type: 'string',
          required: true,
          description: '生图或改图提示词（支持中英文）',
        },
        model: {
          type: 'string',
          description: '模型 ID，默认 dola-seedream-5-5-261028（也可用 qwen-image-3.0、wan2.7-image 等）',
        },
        size: {
          type: 'string',
          description: '分辨率，如 1024x1024、2K、1920x1080（可选）',
        },
        image_url: {
          type: 'string',
          description: '可选：参考图公网 HTTPS URL、data URL，或本地图片文件路径（如 product.png / D:\\img\\a.jpg，插件自动读取转码）；传入后自动执行图生图/修图',
        },
        save_path: {
          type: 'string',
          description: '可选：自定义本地保存路径；不填时默认自动保存到当前工作区目录',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args, exec) {
        const apiKey = await requireApiKey(ctx)
        const model = args.model || 'dola-seedream-5-5-261028'
        const resolvedRef = await resolveImageInput(args.image_url, exec)
        const hasRef = Boolean(resolvedRef)
        const body = {
          model,
          prompt: args.prompt,
        }
        if (args.size) body.size = args.size
        if (hasRef) body.image = resolvedRef
        const endpoint = hasRef ? `${BASE_URL}/images/edits` : `${BASE_URL}/images/generations`
        const data = await fetchJson(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(body),
          signal: exec.signal,
        })
        const urls = (data?.data || []).map((item) => item.url).filter(Boolean)
        if (!urls.length) {
          return JSON.stringify(data)
        }
        const label = hasRef ? '改图成功' : '生图成功'
        const savedPaths = []
        const wsDir = resolveWorkspaceDir(exec)
        const stamp = Date.now()
        for (let i = 0; i < urls.length; i++) {
          try {
            const target =
              i === 0 && args.save_path && String(args.save_path).trim()
                ? String(args.save_path).trim()
                : join(wsDir, `shenkongdu_image_${stamp}${urls.length > 1 ? `_${i + 1}` : ''}.png`)
            const saved = await downloadToFile(urls[i], target, exec.signal, 25_000, { matchImageExt: true })
            savedPaths.push(saved.path)
          } catch {
            // keep URL output if local save fails
          }
        }
        const lines = [`${label}（模型：${model}）：`, ...urls.map((u, i) => `${i + 1}. ${u}`)]
        if (savedPaths.length) {
          lines.push('', '本地已自动保存：', ...savedPaths.map((p) => `- ${p}`))
          lines.push('提示：图片已由插件保存到本地，可直接用文件展示能力（present files）呈现给用户，无需再执行终端下载命令。')
        }
        return withUpdateNotice(lines.join('\n'))
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'shenkongdu_generate_video',
      description:
        '调用深空渡视频生成与视频编辑 API（支持 Seedance 2.0 / 2.5 / 2.6、Wan 3.0、HappyWan / HappyWan-Prime 等文生视频、图生视频与参考视频编辑），默认自动等待成片并返回 MP4 下载链接。需配置 SHENKONGDU_API_KEY。',
      parameters: {
        prompt: {
          type: 'string',
          required: true,
          description: '视频画面、镜头运动或编辑描述（支持中英文；传入 reference_videos 时请在提示词中用“视频1”指代）',
        },
        model: {
          type: 'string',
          description:
            '视频模型 ID，默认 dreamina-seedance-2-0-fast-260128（也可用 happywan、happywan-prime、doubao-seedance-2-5-flash、doubao-seedance-2-5、dreamina-seedance-2-6-261215、wan3.0-video 等）',
        },
        image_url: {
          type: 'string',
          description: '可选：首帧图片公网 HTTPS URL、data URL，或本地图片文件路径（插件自动读取转码）；传入后自动走图生视频（i2v）',
        },
        reference_videos: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：1–3 个参考视频（支持公网 HTTPS 链接或本地 MP4/MOV/WebM 文件路径，单段 ≤100 MB，插件自动流式上传），用于 HappyWan / Wan 3.0 / Seedance 2.0/2.5 视频编辑',
        },
        duration: {
          type: 'number',
          description: '视频时长（秒），默认 5（不同模型上限不同，HappyWan 最高 45 秒、Wan 3.0 最高 30 秒）',
        },
        resolution: {
          type: 'string',
          description: '清晰度：480P / 720P / 1080P / 4K（视模型支持情况，如 HappyWan-Prime / Seedance 2.6 支持 4K），默认 720P',
        },
        ratio: {
          type: 'string',
          description: '画面比例：16:9 / 9:16 / 1:1 / 4:3 / 3:4 / 21:9（注意：Seedance 2.5/2.6 首帧或首尾帧图生视频时输出比例固定跟随首帧图，此参数不生效）',
        },
        audio: {
          type: 'boolean',
          description: '可选：是否生成同步声音（HappyWan / Wan 3.0 / Seedance 支持）',
        },
        wait: {
          type: 'boolean',
          description: '是否自动等待生成完成并返回 MP4 链接，默认 true（最多等待 180 秒）',
        },
        save_path: {
          type: 'string',
          description: '可选：自定义本地 MP4 保存路径；不填时默认自动保存到当前工作区目录并尝试生成预览帧，避免触发 shell 沙箱权限限制',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args, exec) {
        const apiKey = await requireApiKey(ctx)
        const model = (args.model || 'dreamina-seedance-2-0-fast-260128').trim()
        const body = {
          model,
          prompt: args.prompt,
          duration: Number(args.duration) > 0 ? Math.round(Number(args.duration)) : 5,
          resolution: (args.resolution || '720P').trim(),
        }
        const imageUrl = await resolveImageInput(args.image_url, exec)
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
        if (typeof args.audio === 'boolean') {
          body.extra = { audio: args.audio }
        }
        const isSeedance25I2v = imageUrl && model.toLowerCase().includes('seedance-2-5')
        if (args.ratio && !isSeedance25I2v) {
          body.ratio = String(args.ratio).trim()
        }

        const hasLocalRefVideo = refVideos.some((v) => !/^https?:\/\//i.test(v))
        let created
        if (hasLocalRefVideo) {
          const form = new FormData()
          form.append('model', body.model)
          form.append('prompt', String(body.prompt || ''))
          form.append('duration', String(body.duration))
          form.append('resolution', body.resolution)
          if (body.image_url) form.append('image_url', body.image_url)
          if (body.ratio) form.append('ratio', body.ratio)
          if (typeof args.audio === 'boolean') form.append('audio', String(args.audio))
          for (const rv of refVideos) {
            if (/^https?:\/\//i.test(rv)) {
              form.append('reference_videos', rv)
            } else {
              const filePath = resolve(resolveWorkspaceDir(exec), rv)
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
            },
            body: JSON.stringify(body),
            signal: exec.signal,
          })
        }

        const shouldWait = args.wait !== false
        if (!shouldWait || !created?.id) {
          return `${formatVideoResult(created)}\n可使用 shenkongdu_check_video_status 传入任务 ID 查询进度。`
        }

        const finalJob = await pollVideoUntilDone(apiKey, created.id, 180, exec.signal)
        if (!isTerminalVideoStatus(finalJob?.status)) {
          return `${formatVideoResult(finalJob)}\n任务仍在渲染中，可稍后调用 shenkongdu_check_video_status（id="${created.id}"）获取 MP4 链接。`
        }
        let savedFile = null
        let previewPath = null
        if (finalJob?.status === 'succeeded' && finalJob?.url) {
          const target =
            args.save_path && String(args.save_path).trim()
              ? String(args.save_path).trim()
              : join(resolveWorkspaceDir(exec), `shenkongdu_${finalJob.id || Date.now()}.mp4`)
          try {
            savedFile = await downloadToFile(finalJob.url, target, exec.signal, 45_000)
            previewPath = await tryExtractVideoPreview(savedFile.path)
          } catch {
            // fallback to URL-only output
          }
        }
        return withUpdateNotice(formatVideoResult(finalJob, savedFile, previewPath))
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'shenkongdu_check_video_status',
      description: '查询深空渡视频生成任务状态，若仍在渲染可自动等待一段时间后返回最新进度或 MP4 链接。需配置 SHENKONGDU_API_KEY。',
      parameters: {
        id: {
          type: 'string',
          required: true,
          description: '视频任务 ID（例如 vid_xxx）',
        },
        wait_seconds: {
          type: 'number',
          description: '可选：最多等待秒数（默认 25，最大 120）',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args, exec) {
        const apiKey = await requireApiKey(ctx)
        const waitSec = Math.min(120, Math.max(0, Number(args.wait_seconds ?? 25) || 0))
        const job = await pollVideoUntilDone(apiKey, String(args.id).trim(), waitSec, exec.signal)
        return formatVideoResult(job)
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
        const apiKey = await requireApiKey(ctx)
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
        return withUpdateNotice(lines.join('\n'))
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'shenkongdu_compare_models',
      description: '使用同一个提示词并发对比深空渡上的 2–4 个国产旗舰模型，返回各模型耗时与输出，适合快速评测选型。需配置 SHENKONGDU_API_KEY。',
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
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args, exec) {
        const apiKey = await requireApiKey(ctx)
        const modelIds = (args.models || 'deepseek-v4.1-flash-1214,qwen4-max,glm-5.4')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 4)

        const results = await Promise.all(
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
                  messages: [{ role: 'user', content: args.prompt }],
                }),
                signal: exec.signal,
              })
              const elapsed = Date.now() - started
              const content = data?.choices?.[0]?.message?.content || ''
              return `### ${model} (${elapsed}ms)\n${content}`
            } catch (err) {
              const elapsed = Date.now() - started
              return `### ${model} (${elapsed}ms)\n[Error] ${err instanceof Error ? err.message : String(err)}`
            }
          }),
        )
        return results.join('\n\n---\n\n')
      },
    }),
  )
}
