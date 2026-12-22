// SPDX-License-Identifier: MIT
import { beforeAll, describe, expect, test } from "bun:test"

let choose: typeof import("../src/loop").choose

describe("intra-move latency floor for sibling channels", () => {
  beforeAll(async () => {
    process.env.WALK_VESSEL_ID ??= "walk-test"
    process.env.WALK_PORT ??= "1"
    process.env.DISCOVERY_URL ??= "http://discovery.test"
    process.env.WALK_ENDPOINT ??= "http://walk.test"
    process.env.METABOB_API_KEY ??= "test-node-key"
    ;({ choose } = await import("../src/loop"))
  })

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

    expect(slowWins / draws).toBeGreaterThan(0.15)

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
