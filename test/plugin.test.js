import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import {
  alignImageExt,
  detectImageExt,
  detectImageMime,
  detectVideoMime,
  downloadWithFallback,
  extractVideoLastFrame,
  makeIdempotencyKey,
  normalizeImageInputs,
  parseIdList,
  resolveImageInput,
  resolveSafeSavePath,
  tryCreateImageGrid,
  tryExtractVideoGrid,
  tryExtractVideoPreview,
} from '../lib/media.js'

const execFileAsync = promisify(execFile)

async function hasFfmpeg() {
  try {
    await execFileAsync('ffmpeg', ['-version'], { timeout: 5000, windowsHide: true })
    return true
  } catch {
    return false
  }
}

test('bundle manifest declares cordis patch, lib helpers, and native DSH skill', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.name, '@sinogate/dsh-plugin-shenkongdu')
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml')
  assert.ok(pkg.files.includes('index.js'))
  assert.ok(pkg.files.includes('lib'))
  assert.ok(pkg.files.includes('.dsh'))
  assert.ok(pkg.files.includes('cordis.patch.yml'))

  const skill = await readFile(
    new URL('../.dsh/skills/shenkongdu-multimodal-studio/SKILL.md', import.meta.url),
    'utf8',
  )
  assert.match(skill, /^---\r?\nname:\s*shenkongdu-multimodal-studio/m)
  assert.match(skill, /shenkongdu_ask_model/)
  assert.match(skill, /shenkongdu_batch_generate_images/)
  assert.match(skill, /from_last_frame_of/)
})

test('magic-byte detection aligns extensions and rejects non-image local files', async () => {
  const jpgBuf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
  const pngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const webpBuf = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')])
  const mp4Buf = Buffer.concat([Buffer.alloc(4), Buffer.from('ftypisom')])
  const webmBuf = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01])

  assert.equal(detectImageExt(jpgBuf), '.jpg')
  assert.equal(detectImageExt(pngBuf), '.png')
  assert.equal(detectImageExt(webpBuf), '.webp')
  assert.equal(detectImageMime(jpgBuf, 'fake.png'), 'image/jpeg')
  assert.equal(alignImageExt('/tmp/out.png', '.jpg'), '/tmp/out.jpg')
  assert.equal(detectVideoMime(mp4Buf, 'clip.mp4'), 'video/mp4')
  assert.equal(detectVideoMime(webmBuf, 'clip.webm'), 'video/webm')

  const dir = await mkdtemp(join(tmpdir(), 'dsh-skd-img-'))
  try {
    const secretFile = join(dir, 'secret.txt')
    await writeFile(secretFile, 'API_KEY=sk-secret-not-an-image', 'utf8')
    await assert.rejects(() => resolveImageInput(secretFile, { cwd: dir }), /有效图片格式/)

    const validJpg = join(dir, 'cat.png')
    await writeFile(validJpg, jpgBuf)
    const dataUrl = await resolveImageInput('cat.png', { cwd: dir })
    assert.ok(dataUrl.startsWith('data:image/jpeg;base64,'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('normalizeImageInputs, parseIdList, and makeIdempotencyKey handle multi-item inputs', () => {
  assert.deepEqual(
    normalizeImageInputs('a.png', ['b.jpg', '  ', 'https://example.com/c.webp'], 6),
    ['a.png', 'b.jpg', 'https://example.com/c.webp'],
  )
  assert.deepEqual(
    normalizeImageInputs(null, 'a.png, b.jpg\nc.webp', 2),
    ['a.png', 'b.jpg'],
  )
  assert.deepEqual(parseIdList('vid_1, vid_2，vid_1  vid_3'), ['vid_1', 'vid_2', 'vid_3'])
  assert.match(makeIdempotencyKey('dsh_img'), /^dsh_img_[0-9a-f-]{36}$/)
})

test('resolveSafeSavePath blocks relative traversal outside workspace', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-skd-ws-'))
  try {
    const ok = await resolveSafeSavePath('sub/out.png', dir, 'default.png')
    assert.equal(ok, join(dir, 'sub', 'out.png'))
    await assert.rejects(() => resolveSafeSavePath('../escape.png', dir, 'default.png'), /越出工作区/)
    await assert.rejects(
      () => resolveSafeSavePath(join(tmpdir(), 'outside.png'), dir, 'default.png', { strictWorkspace: true }),
      /越出工作区/,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('downloadWithFallback switches to upstream_url when primary fails and aligns extension', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-skd-dl-'))
  const jpgBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46])
  const calls = []
  const mockFetch = async (url) => {
    calls.push(url)
    if (url.includes('primary')) {
      return { ok: false, status: 504 }
    }
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => jpgBytes.buffer.slice(jpgBytes.byteOffset, jpgBytes.byteOffset + jpgBytes.byteLength),
    }
  }
  try {
    const res = await downloadWithFallback(
      ['https://cdn.example/primary.png', 'https://upstream.example/origin.jpeg'],
      join(dir, 'result.png'),
      undefined,
      5000,
      { matchImageExt: true, fetchImpl: mockFetch },
    )
    assert.deepEqual(calls, ['https://cdn.example/primary.png', 'https://upstream.example/origin.jpeg'])
    assert.equal(res.usedFallback, true)
    assert.ok(res.path.endsWith('result.jpg'))
    assert.equal(res.bytes, jpgBytes.length)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('ffmpeg last-frame extraction, 2x2 video grid, and batch image grid work end-to-end', async (t) => {
  if (!(await hasFfmpeg())) {
    t.skip('ffmpeg not installed on test host')
    return
  }
  const dir = await mkdtemp(join(tmpdir(), 'dsh-skd-ff-'))
  try {
    const sampleMp4 = join(dir, 'clip.mp4')
    await execFileAsync(
      'ffmpeg',
      ['-y', '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x240:rate=10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', sampleMp4],
      { timeout: 15_000, windowsHide: true },
    )

    const lastFrame = await extractVideoLastFrame(sampleMp4, join(dir, 'anchor.jpg'))
    const lastBuf = await readFile(lastFrame)
    assert.equal(detectImageExt(lastBuf), '.jpg')

    const preview = await tryExtractVideoPreview(sampleMp4)
    assert.ok(preview && preview.endsWith('_preview.jpg'))
    assert.equal(detectImageExt(await readFile(preview)), '.jpg')

    const grid = await tryExtractVideoGrid(sampleMp4)
    assert.ok(grid && grid.endsWith('_grid.jpg'))
    assert.equal(detectImageExt(await readFile(grid)), '.jpg')

    const imgGrid = await tryCreateImageGrid([lastFrame, preview], join(dir, 'batch_grid.jpg'))
    assert.ok(imgGrid && imgGrid.endsWith('batch_grid.jpg'))
    assert.equal(detectImageExt(await readFile(imgGrid)), '.jpg')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
