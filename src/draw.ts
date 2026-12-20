// SPDX-License-Identifier: MIT
export type Post = { alpha: number; beta: number; from?: string; psi?: Record<string, number>; ms?: number; usd?: number; ig?: number }

const USD_UNIT = 0.001, WAIT_RESERVATION = 0.10, WAIT_IG = 0.02
const costUnitsOf = (u: number | undefined): number => typeof u === "number" && Number.isFinite(u) && u >= 0 ? 1 + u / USD_UNIT : 1

const digamma = (x: number): number => {
  let v = x, r = 0
  while (v < 6) { r -= 1 / v; v += 1 }
  const inv = 1 / v, inv2 = inv * inv
  return r + Math.log(v) - 0.5 * inv - inv2 * (1 / 12 - inv2 * (1 / 120 - inv2 / 252))
}

const h2 = (p: number): number => p <= 0 || p >= 1 ? 0 : -(p * Math.log(p) + (1 - p) * Math.log(1 - p))

export const betaIg = (a: number, b: number): number => {
  if (!(a > 0 && b > 0)) return 0
  const s = a + b, p = a / s, ps = digamma(s + 1)
  const expectedH = -(a / s) * (digamma(a + 1) - ps) - (b / s) * (digamma(b + 1) - ps)
  return Math.max(0, h2(p) - expectedH)
}

export const pick = (seed: number, n: number): number => {
  let t = Math.imul((seed ^ 0x9e3779b9) | 0, 0x85ebca6b)
  t = Math.imul(t ^ (t >>> 13), 0xc2b2ae35)
  return Math.floor((((t ^ (t >>> 16)) >>> 0) / 4294967296) * n)
}

export const draw = (seed: number, posts: Post[], scales?: number[], idleRes?: Array<number | undefined>): number => {
  if (posts.length <= 1) return 0
  let s = seed | 0
  const u = (): number => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  const normal = (): number => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u())
  const gamma = (a: number): number => {
    if (a < 1) return gamma(a + 1) * Math.pow(u(), 1 / a)
    const d = a - 1 / 3, c = 1 / Math.sqrt(9 * d)
    while (true) {
      const x = normal(), v = Math.pow(1 + c * x, 3)
      if (v <= 0) continue
      const w = u()
      if (w < 1 - 0.0331 * x * x * x * x || Math.log(w) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v
    }
  }
  const beta = (a: number, b: number): number => { const x = gamma(a); return x / (x + gamma(b)) }
  const n = posts.length, M = 16
  const mults = posts.map((_, i) => { const sc = scales?.[i]; return sc !== undefined && Number.isFinite(sc) && sc > 0 ? sc : 1 })
  const hasCostOrIg = posts.some((p) => (typeof p.ig === "number" && Number.isFinite(p.ig) && p.ig > 0) || (typeof p.usd === "number" && Number.isFinite(p.usd) && p.usd > 0))
  if (!hasCostOrIg) {
    let best = 0, bestVal = -Infinity
    for (let i = 0; i < n; i++) {
      const r = idleRes?.[i], v = r !== undefined ? r : beta(posts[i]!.alpha, posts[i]!.beta) * mults[i]!
      if (v > bestVal) { bestVal = v; best = i }
    }
    return best
  }
  const sums = new Float64Array(n)
  let maxSum = 0
  for (let m = 0; m < M; m++) {
    let mMax = -Infinity
    for (let i = 0; i < n; i++) {
      const r = idleRes?.[i], v = r !== undefined ? r : beta(posts[i]!.alpha, posts[i]!.beta) * mults[i]!
      sums[i] += v
      if (v > mMax) mMax = v
    }
    maxSum += mMax
  }
  const muStar = maxSum / M
  let best = 0, bestRatio = Infinity, bestIg = -Infinity
  for (let i = 0; i < n; i++) {
    const p = posts[i]!, r = idleRes?.[i], delta = Math.max(0, muStar - sums[i]! / M)
    const extraIg = typeof p.ig === "number" && Number.isFinite(p.ig) && p.ig > 0 ? p.ig : 0
    const ig = r !== undefined ? (r > 0 ? WAIT_IG : 1e-12) : betaIg(p.alpha, p.beta) + extraIg
    const ratio = r === 0 && delta > 0 ? Infinity : (delta * delta * (r !== undefined ? 1 : costUnitsOf(p.usd))) / Math.max(1e-12, ig)
    if (ratio < bestRatio - 1e-12 || (Math.abs(ratio - bestRatio) <= 1e-12 && ig > bestIg)) {
      bestRatio = ratio; bestIg = ig; best = i
    }
  }
  return best
}
