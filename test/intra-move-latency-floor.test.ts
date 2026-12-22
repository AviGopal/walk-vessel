// SPDX-License-Identifier: MIT
import { describe, expect, test } from "bun:test"
import { choose } from "../src/loop"

describe("intra-move latency floor for sibling channels", () => {
  test("[MUST-FAIL] intra-group sibling channel selection uses 0.35-floored sqrt duration scaling allowing higher-posterior slower sibling to win", () => {
    const optSlow = {
      root: "gap-1",
      id: "produce/request/gap/ch-slow",
      kind: "produce",
      cand: { id: "produce/request/gap/ch-slow", kind: "produce", pointer: { type: "request", via_ref: "ch-slow" }, calls: [], t: "" },
      context: ["gap"],
      cell: "produce/request/gap/ch-slow|gap",
    }
    const optFast = {
      root: "gap-1",
      id: "produce/request/gap/ch-fast",
      kind: "produce",
      cand: { id: "produce/request/gap/ch-fast", kind: "produce", pointer: { type: "request", via_ref: "ch-fast" }, calls: [], t: "" },
      context: ["gap"],
      cell: "produce/request/gap/ch-fast|gap",
    }
    const opts = [optSlow, optFast]

    // When fast channel degrades to low posterior (mean ~0.18) while slower channel holds higher posterior (mean 0.40):
    // Fast: ms = 15_000, alpha = 1.06, beta = 4.94
    // Slow: ms = 106_000, alpha = 1, beta = 1.5
    // With zero-floor linear scaling ((15/106)^1 ~ 0.1415), the slow channel was discounted by ~0.14x and never won (0% in 40+ draws).
    // With 0.35-floored sqrt scaling (max(0.35, sqrt(15/106)) = max(0.35, 0.376) = 0.376), slow channel yields >0 selections and wins significant draws.
    const degradedPosts = [
      { alpha: 1, beta: 1.5, ms: 106_000 },
      { alpha: 1.06, beta: 4.94, ms: 15_000 },
    ]

    let slowWins = 0
    const draws = 100
    for (let s = 1; s <= draws; s++) {
      const i = choose(s * 7919 + 13, opts as any, degradedPosts)
      if (i === 0) slowWins++
    }

    // On base with zero-floor linear scaling ((15/106)^1 ~ 0.1415), slow channel wins 0% or <5%.
    // With 0.35-floored sqrt scaling, slow channel wins at least 15% of the draws.
    expect(slowWins / draws).toBeGreaterThan(0.15)

    // Also verify that an equally competent fast channel (8s vs 135s, equal posteriors) still wins >80% of draws:
    const equalPosts = [
      { alpha: 2.4, beta: 1, ms: 135_000 },
      { alpha: 2.4, beta: 1, ms: 8_000 },
    ]
    let fastWins = 0
    for (let s = 1; s <= draws; s++) {
      const i = choose(s * 1319 + 17, opts as any, equalPosts)
      if (i === 1) fastWins++
    }
    expect(fastWins / draws).toBeGreaterThan(0.8)
  })
})
