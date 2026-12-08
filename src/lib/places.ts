/** 船员常见护照签发地／出生地。只用于纠正已有 OCR 候选，不凭空补空字段。 */
const COMMON_PLACES = [
  // 印度尼西亚
  'TANJUNG PRIOK', 'TANJUNG UBAN', 'PEMALANG', 'JAKARTA', 'MEDAN', 'MADURA', 'BALO BALO',
  'SURABAYA', 'BATAM', 'MAKASSAR', 'SEMARANG', 'BELAWAN', 'CILACAP', 'BANJARMASIN', 'PONTIANAK', 'AMBON',
  // 越南
  'HO CHI MINH', 'HA NOI', 'HAI PHONG', 'DA NANG', 'CAN THO', 'QUANG NINH', 'NGHE AN', 'THANH HOA',
  'BINH DINH', 'DONG NAI', 'BA RIA VUNG TAU',
  // 缅甸
  'YANGON', 'MANDALAY', 'NAYPYIDAW', 'PATHEIN', 'MYEIK', 'DAWEI',
  // 马来西亚
  'KUALA LUMPUR', 'JOHOR BAHRU', 'PENANG', 'KOTA KINABALU', 'KUCHING', 'MIRI', 'SIBU', 'SANDAKAN', 'TAWAU',
] as const

const normalize = (s: string) => s.toUpperCase().replace(/[^A-Z]/g, '')

function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[b.length]
}

/** 精确命中统一格式；形近命中必须唯一且至多 1 个字符错误（长地名可 2 个），否则保留原值。 */
export function normalizeCommonPlace(value: string): string {
  const raw = value.trim()
  const key = normalize(raw)
  if (key.length < 5 || !/^[A-Za-z][A-Za-z\s.'-]+$/.test(raw)) return raw
  const ranked = COMMON_PLACES.map((place) => ({ place, d: distance(key, normalize(place)) })).sort((a, b) => a.d - b.d)
  const [best, second] = ranked
  if (!best || best.d > (key.length >= 10 ? 2 : 1)) return raw
  if (second?.d === best.d) return raw
  return best.place
}
