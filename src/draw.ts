// SPDX-License-Identifier: MIT
export type Post = { alpha: number; beta: number; from?: string; psi?: Record<string, number>; ms?: number }

export const pick = (seed: number, n: number): number => {
  let t = Math.imul((seed ^ 0x9e3779b9) | 0, 0x85ebca6b)
  t = Math.imul(t ^ (t >>> 13), 0xc2b2ae35)
  return Math.floor((((t ^ (t >>> 16)) >>> 0) / 4294967296) * n)
}

export const draw = (seed: number, posts: Post[], scales?: number[]): number => {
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
  let best = 0, bestVal = -Infinity
  for (let i = 0; i < posts.length; i++) {
    const sc = scales?.[i], mult = sc !== undefined && Number.isFinite(sc) && sc > 0 ? sc : 1
    const v = beta(posts[i]!.alpha, posts[i]!.beta) * mult
    if (v > bestVal) { bestVal = v; best = i }
  }
  return best
}
