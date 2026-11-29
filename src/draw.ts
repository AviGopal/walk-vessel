// SPDX-License-Identifier: MIT
export type Post = { alpha: number; beta: number; from?: string; psi?: Record<string, number> }

export const pick = (seed: number, n: number): number => {
  let t = Math.imul((seed ^ 0x9e3779b9) | 0, 0x85ebca6b)
  t = Math.imul(t ^ (t >>> 13), 0xc2b2ae35)
  return Math.floor((((t ^ (t >>> 16)) >>> 0) / 4294967296) * n)
}

export const draw = (seed: number, posts: Post[], boosts?: number[]): number => {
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
  if (posts.length <= 1) return 0
  const M = 64, n = posts.length, maxB = boosts !== undefined ? Math.max(1, ...boosts.map((b) => (Number.isFinite(b) && b > 0 ? b : 1))) : 1
  const scaleOf = (i: number): number => { const b = boosts?.[i]; return b !== undefined && Number.isFinite(b) && b > 0 ? b / maxB : 1 / maxB }
  const samples: number[][] = [], winCount = new Array<number>(n).fill(0)
  let thetaStarSum = 0
  for (let m = 0; m < M; m++) {
    const row = new Array<number>(n); let rowMax = -Infinity, rowArg = 0
    for (let i = 0; i < n; i++) { const x = beta(posts[i].alpha, posts[i].beta) * scaleOf(i); row[i] = x; if (x > rowMax) { rowMax = x; rowArg = i } }
    samples.push(row); winCount[rowArg]++; thetaStarSum += rowMax
  }
  const unanimous = winCount.indexOf(M)
  if (unanimous >= 0) return unanimous
  const thetaStarMean = thetaStarSum / M, binEntropy = (p: number): number => p <= 1e-12 || p >= 1 - 1e-12 ? 0 : -p * Math.log(p) - (1 - p) * Math.log(1 - p)
  let best = 0, bestPsi = Infinity, bestMu = -Infinity
  for (let i = 0; i < n; i++) {
    let muSum = 0, entSum = 0
    for (let m = 0; m < M; m++) { const x = samples[m][i]; muSum += x; entSum += binEntropy(x) }
    const mu = muSum / M, delta = Math.max(0, thetaStarMean - mu), ig = Math.max(0, binEntropy(mu) - entSum / M)
    const psi = delta <= 1e-12 ? 0 : ig <= 1e-12 ? Infinity : (delta * delta) / ig
    if (psi < bestPsi || (psi === bestPsi && mu > bestMu)) { best = i; bestPsi = psi; bestMu = mu }
  }
  return best
}
