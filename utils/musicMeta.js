// 音乐元数据：MBIN 歌词/封面解析、歌词 JSON → 内部行结构、FLAC 内嵌封面读取
// MBIN：0-3 "MBIN"，4 flags(bit0=gzip)，5 保留，6 u32LE 歌词长度，10 u32LE 封面长度，14 歌词 JSON，其后封面字节

const MBIN_MAGIC = 'MBIN'
const MBIN_HEADER = 14
const MBIN_FLAG_GZIP = 0x01

export function detectImageMime(bytes) {
  if (!bytes || bytes.length < 4) return ''
  const b = bytes
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg'
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp'
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif'
  return ''
}

export function bytesToDataUrl(bytes, mime) {
  if (!bytes || !bytes.length) return ''
  const chunk = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk))
  }
  return `data:${mime || 'image/jpeg'};base64,${btoa(binary)}`
}

async function gunzip(bytes) {
  if (typeof DecompressionStream === 'undefined') throw new Error('DecompressionStream unsupported')
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

/**
 * 解析 MBIN
 * @param {ArrayBuffer|Uint8Array} input
 * @returns {Promise<{ lyric: object|null, lyricText: string, cover: { bytes: Uint8Array, mime: string }|null, gzipped: boolean, flags: number }>}
 */
export async function parseMbin(input) {
  const buffer = input instanceof Uint8Array
    ? input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength)
    : input
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < MBIN_HEADER) {
    throw new Error('BIN 文件长度不足')
  }
  const bytes = new Uint8Array(buffer)
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3])
  if (magic !== MBIN_MAGIC) throw new Error('不是有效的 MBIN 文件')

  const flags = bytes[4]
  const view = new DataView(buffer)
  const lyricLength = view.getUint32(6, true)
  const coverLength = view.getUint32(10, true)
  if (MBIN_HEADER + lyricLength + coverLength > buffer.byteLength) {
    throw new Error('BIN 文件长度与头部声明不一致')
  }

  let lyricBytes = bytes.slice(MBIN_HEADER, MBIN_HEADER + lyricLength)
  const gzipped = (flags & MBIN_FLAG_GZIP) !== 0
  if (gzipped) lyricBytes = await gunzip(lyricBytes)

  const lyricText = new TextDecoder('utf-8').decode(lyricBytes)
  let lyric = null
  try { lyric = lyricText ? JSON.parse(lyricText) : null } catch { lyric = null }

  const coverStart = MBIN_HEADER + lyricLength
  const coverBytes = coverLength > 0 ? bytes.slice(coverStart, coverStart + coverLength) : null
  const cover = coverBytes && coverBytes.length
    ? { bytes: coverBytes, mime: detectImageMime(coverBytes) || 'image/jpeg' }
    : null

  return { lyric, lyricText, cover, gzipped, flags }
}

function toSeconds(ms) {
  const n = Number(ms)
  return Number.isFinite(n) && n > 0 ? n / 1000 : 0
}

function findTranslationTarget(lines, start) {
  for (let i = lines.length - 1; i >= 0; i--) {
    if (Math.abs(lines[i].time - start) < 0.05) return lines[i]
  }
  return lines[lines.length - 1] || null
}

/**
 * 歌词 JSON → 内部行结构（秒）
 * 输入 { type:'word'|'line', lines:[{ start,end,text,words?,translated? }] }（毫秒）
 * 输出 [{ time,endTime,text:[..],lineText,words:[{time,duration,end,text}],translations:[..] }]
 */
export function convertLyricsJson(json) {
  if (!json || !Array.isArray(json.lines)) return []
  const out = []
  for (const raw of json.lines) {
    if (!raw || typeof raw !== 'object') continue
    const start = toSeconds(raw.start)
    const end = toSeconds(raw.end)
    const text = String(raw.text ?? '').trim()

    if (raw.translated) {
      const target = findTranslationTarget(out, start)
      if (target && text && !target.translations.includes(text) && text !== target.lineText) {
        target.translations.push(text)
      }
      continue
    }

    const words = Array.isArray(raw.words)
      ? raw.words
        .filter(w => w && String(w.text ?? '') !== '')
        .map(w => {
          const ws = toSeconds(w.start)
          const we = toSeconds(w.end)
          return { time: ws, duration: Math.max(we - ws, 0), end: we, text: String(w.text) }
        })
      : []

    const lineText = text || words.map(w => w.text).join('')
    if (!lineText && !words.length) continue
    out.push({
      time: start,
      endTime: Math.max(end, start),
      text: [lineText],
      lineText,
      words,
      translations: [],
    })
  }
  out.sort((a, b) => a.time - b.time)
  return out
}
