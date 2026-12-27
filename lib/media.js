import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export function makeIdempotencyKey(prefix = 'dsh') {
  return `${prefix}_${randomUUID()}`
}

export function resolveWorkspaceDir(exec) {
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
      return resolve(c.trim())
    }
  }
  return resolve(process.cwd())
}

function isSubPath(parentDir, childPath) {
  const rel = relative(parentDir, childPath)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

async function resolveExistingAncestorRealpath(targetPath) {
  let cur = resolve(targetPath)
  const suffix = []
  while (true) {
    try {
      const rp = await realpath(cur)
      return suffix.length ? join(rp, ...suffix.reverse()) : rp
    } catch {
      const parent = dirname(cur)
      if (parent === cur) return resolve(targetPath)
      suffix.push(cur.slice(parent.length).replace(/^[/\\]+/, ''))
      cur = parent
    }
  }
}

/**
 * 解析并校验本地保存路径：
 * - 相对路径严格限制在 workspaceDir 内部，阻止 ../ 与符号链接逃逸；
 * - 若未指定 savePath，默认落到 workspaceDir 下的 defaultFileName；
 * - 绝对路径在 strictWorkspace=true 时亦校验必须在 workspaceDir 内部。
 */
export async function resolveSafeSavePath(rawSavePath, workspaceDir, defaultFileName, opts = {}) {
  const wsRoot = resolve(workspaceDir || process.cwd())
  const wsReal = await realpath(wsRoot).catch(() => wsRoot)
  const raw = rawSavePath ? String(rawSavePath).trim() : ''
  if (!raw) {
    return join(wsRoot, defaultFileName)
  }

  const explicitAbs = isAbsolute(raw)
  const resolved = explicitAbs ? resolve(raw) : resolve(wsRoot, raw)

  if (!explicitAbs || opts.strictWorkspace) {
    if (!isSubPath(wsRoot, resolved)) {
      throw new Error(`保存路径不允许越出工作区目录：${raw}`)
    }
    const realTarget = await resolveExistingAncestorRealpath(resolved)
    if (!isSubPath(wsReal, realTarget)) {
      throw new Error(`保存路径指向工作区之外的符号链接目标：${raw}`)
    }
    try {
      const st = await lstat(resolved)
      if (st.isSymbolicLink()) {
        throw new Error(`保存路径不允许覆盖符号链接：${raw}`)
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err
    }
  }
  return resolved
}

export function detectImageExt(buf) {
  if (!buf || buf.length < 2) return ''
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg'
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return '.png'
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return '.webp'
  if (buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === 'GIF8') return '.gif'
  if (buf[0] === 0x42 && buf[1] === 0x4d) return '.bmp'
  return ''
}

export function detectImageMime(buf, filePath = '') {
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

export function alignImageExt(filePath, actualExt) {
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

export function detectVideoMime(buf, filePath = '') {
  if (buf && buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'video/webm'
  if (buf && buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('ascii').toLowerCase()
    if (brand.startsWith('qt') || extname(filePath).toLowerCase() === '.mov') return 'video/quicktime'
    return 'video/mp4'
  }
  const ext = extname(filePath).toLowerCase()
  if (ext === '.webm') return 'video/webm'
  if (ext === '.mov') return 'video/quicktime'
  return 'video/mp4'
}

export function normalizeImageInputs(singleUrl, multiUrls, maxCount = 6) {
  const list = []
  const pushVal = (v) => {
    const s = String(v || '').trim()
    if (s) list.push(s)
  }
  if (singleUrl) pushVal(singleUrl)
  if (Array.isArray(multiUrls)) {
    for (const item of multiUrls) pushVal(item)
  } else if (typeof multiUrls === 'string' && multiUrls.trim()) {
    const trimmed = multiUrls.trim()
    if (/^data:/i.test(trimmed)) {
      pushVal(trimmed)
    } else {
      for (const part of trimmed.split(/[\r\n,]+/)) pushVal(part)
    }
  }
  return list.slice(0, maxCount)
}

export function parseIdList(rawId, maxCount = 10) {
  if (Array.isArray(rawId)) {
    return [...new Set(rawId.map((s) => String(s || '').trim()).filter(Boolean))].slice(0, maxCount)
  }
  return [...new Set(String(rawId || '').split(/[\s,;，]+/).map((s) => s.trim()).filter(Boolean))].slice(0, maxCount)
}

export async function resolveImageInput(rawInput, exec, opts = {}) {
  const val = rawInput ? String(rawInput).trim() : ''
  if (!val) return ''
  if (/^(https?:\/\/|data:)/i.test(val)) return val
  const filePath = resolve(resolveWorkspaceDir(exec), val)
  const buf = await readFile(filePath)
  const maxBytes = opts.maxBytes || 20 * 1024 * 1024
  if (buf.length > maxBytes) {
    throw new Error(`本地图片超过 ${Math.round(maxBytes / 1024 / 1024)}MB 上限：${filePath}`)
  }
  const magicExt = detectImageExt(buf)
  if (!magicExt) {
    throw new Error(`本地文件不是有效图片格式（PNG/JPG/WebP/GIF/BMP）：${filePath}`)
  }
  const mime = detectImageMime(buf, filePath)
  return `data:${mime};base64,${buf.toString('base64')}`
}

export async function downloadToFile(url, savePath, signal, timeoutMs = 45_000, opts = {}) {
  let target = resolve(String(savePath).trim())
  const fetchImpl = opts.fetchImpl || fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error(`下载超时（>${Math.round(timeoutMs / 1000)}s）`)), timeoutMs)
  const onAbort = () => controller.abort(signal.reason)
  if (signal?.aborted) {
    clearTimeout(timer)
    throw signal.reason || new Error('Aborted')
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const res = await fetchImpl(url, { signal: controller.signal })
    if (!res.ok) {
      throw new Error(`下载失败（HTTP ${res.status}）`)
    }
    const buf = Buffer.from(await res.arrayBuffer())
    if (!buf.length) {
      throw new Error('下载内容为空')
    }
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

/**
 * 依次尝试候选下载链接（如加速直链 url → 原厂链接 upstream_url），主链超时或 5xx 时自动容灾切换。
 */
export async function downloadWithFallback(candidateUrls, savePath, signal, timeoutMs = 45_000, opts = {}) {
  const urls = [...new Set((candidateUrls || []).map((u) => String(u || '').trim()).filter(Boolean))]
  if (!urls.length) {
    throw new Error('缺少可用下载链接')
  }
  let lastErr = null
  for (let i = 0; i < urls.length; i += 1) {
    if (signal?.aborted) throw signal.reason || new Error('Aborted')
    try {
      const saved = await downloadToFile(urls[i], savePath, signal, timeoutMs, opts)
      return { ...saved, sourceUrl: urls[i], usedFallback: i > 0 }
    } catch (err) {
      lastErr = err
      if (signal?.aborted) throw err
    }
  }
  throw lastErr || new Error('下载失败')
}

export async function probeVideoDurationSec(videoPath, signal) {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', videoPath],
      { timeout: 10_000, windowsHide: true, signal },
    )
    const sec = Number.parseFloat(String(stdout || '').trim())
    return Number.isFinite(sec) && sec > 0 ? sec : 0
  } catch {
    return 0
  }
}

export async function tryExtractVideoPreview(videoPath, signal) {
  const previewPath = videoPath.replace(/\.mp4$/i, '_preview.jpg')
  if (previewPath === videoPath) return null
  try {
    await execFileAsync(
      'ffmpeg',
      ['-y', '-ss', '00:00:01.0', '-i', videoPath, '-frames:v', '1', '-q:v', '2', previewPath],
      { timeout: 15_000, windowsHide: true, signal },
    )
    return previewPath
  } catch {
    return null
  }
}

/**
 * 自动从视频中均匀抽取 4 帧并拼成 2x2 验收宫格图（_grid.jpg），方便 Agent 单次 read_image 验收动作连贯性与画风。
 */
export async function tryExtractVideoGrid(videoPath, signal) {
  const gridPath = videoPath.replace(/\.mp4$/i, '_grid.jpg')
  if (gridPath === videoPath) return null
  try {
    const duration = await probeVideoDurationSec(videoPath, signal)
    const effectiveDur = duration > 0.4 ? duration : 4.0
    const fpsExpr = (4 / effectiveDur).toFixed(4)
    const vf = `fps=${fpsExpr},scale=480:-2:flags=lanczos,tile=2x2:padding=4:margin=4:color=black`
    await execFileAsync(
      'ffmpeg',
      ['-y', '-i', videoPath, '-vf', vf, '-frames:v', '1', '-q:v', '2', gridPath],
      { timeout: 25_000, windowsHide: true, signal },
    )
    return gridPath
  } catch {
    return null
  }
}

/**
 * 从本地视频提取最后一帧作为下一段视频的首帧锚点，实现连续多镜头续拍。
 */
export async function extractVideoLastFrame(videoPath, outPath, signal) {
  const absVideo = resolve(videoPath)
  const absOut = resolve(outPath)
  await mkdir(dirname(absOut), { recursive: true })
  const offsets = ['-0.12', '-0.4']
  let lastErr = null
  for (const offset of offsets) {
    try {
      await execFileAsync(
        'ffmpeg',
        ['-y', '-sseof', offset, '-i', absVideo, '-update', '1', '-frames:v', '1', '-q:v', '2', absOut],
        { timeout: 20_000, windowsHide: true, signal },
      )
      const buf = await readFile(absOut)
      if (buf.length > 0 && detectImageExt(buf)) {
        return absOut
      }
    } catch (err) {
      lastErr = err
      if (signal?.aborted) throw err
    }
  }
  throw new Error(
    `无法从视频抽取尾帧（请确认本机已安装 ffmpeg 且视频有效）：${lastErr instanceof Error ? lastErr.message : String(lastErr)}`,
  )
}

/**
 * 将多张批量生成的图片拼为一张 2 列网格预览图（_grid.jpg），优先使用 ffmpeg，不可用时跳过。
 */
export async function tryCreateImageGrid(imagePaths, outPath, signal) {
  const valid = (imagePaths || []).filter(Boolean)
  if (valid.length < 2) return null
  const cols = valid.length <= 2 ? 2 : valid.length <= 4 ? 2 : 3
  const rows = Math.ceil(valid.length / cols)
  const absOut = resolve(outPath)
  await mkdir(dirname(absOut), { recursive: true })

  const inputs = []
  const filterParts = []
  for (let i = 0; i < valid.length; i += 1) {
    inputs.push('-i', resolve(valid[i]))
    filterParts.push(
      `[${i}:v]scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x18181b[v${i}]`,
    )
  }
  const concatInputs = valid.map((_, i) => `[v${i}]`).join('')
  const filterComplex = `${filterParts.join(';')};${concatInputs}concat=n=${valid.length}:v=1:a=0,tile=${cols}x${rows}:padding=6:margin=6:color=0x111113[out]`
  try {
    await execFileAsync(
      'ffmpeg',
      ['-y', ...inputs, '-filter_complex', filterComplex, '-map', '[out]', '-frames:v', '1', '-q:v', '2', absOut],
      { timeout: 25_000, windowsHide: true, signal },
    )
    return absOut
  } catch {
    return null
  }
}
