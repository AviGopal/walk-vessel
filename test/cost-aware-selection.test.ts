// SPDX-License-Identifier: MIT
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { draw } from "../src/draw"

let choose: typeof import("../src/loop").choose
let selectionRow: typeof import("../src/loop").selectionRow

describe("walk-vessel empirical usd cost-aware selection & removal of detector zero-LLM clamps", () => {
  beforeAll(async () => {
    process.env.WALK_VESSEL_ID ??= "walk-test"
    process.env.WALK_PORT ??= "1"
    process.env.DISCOVERY_URL ??= "http://discovery.test"
    process.env.WALK_ENDPOINT ??= "http://walk.test"
    process.env.METABOB_API_KEY ??= "test-node-key"
    ;({ choose, selectionRow } = await import("../src/loop"))
  })
  test("[MUST-FAIL] absence of usd preserves identical draw() and choose() behavior", () => {
    const posts = [{ alpha: 5, beta: 2 }, { alpha: 3, beta: 4 }]
    const opts = [
      { root: "r1", id: "call/a", kind: "call" },
      { root: "r1", id: "produce/request/ch1", kind: "produce" },
    ]
    for (let s = 1; s <= 20; s++) {
      expect(draw(s, posts)).toBe(draw(s, [{ alpha: 5, beta: 2, usd: undefined }, { alpha: 3, beta: 4, usd: undefined }]))
      expect(choose(s, opts, posts)).toBe(draw(s, posts))
    }
  })

  test("[MUST-FAIL] equal-posterior $0 tool & cheap channel beat expensive produce, while high-posterior paid produce still beats a failing $0 move", () => {
    const opts = [
      { root: "r1", id: "call/tool", kind: "call" },
      { root: "r1", id: "produce/request/ch-cheap", kind: "produce" },
      { root: "r1", id: "produce/request/ch-exp", kind: "produce" },
    ]
    // Equal posteriors: $0 call dominates expensive $0.015 produce
    let zeroWins = 0, expWins = 0
    for (let s = 1; s <= 200; s++) {
      const i = choose(s, opts, [
        { alpha: 4, beta: 2, usd: 0 },
        { alpha: 4, beta: 2, usd: 0.0004 },
        { alpha: 4, beta: 2, usd: 0.015 },
      ])
      if (i === 0) zeroWins++
      if (i === 2) expWins++
    }
    expect(zeroWins).toBeGreaterThan(expWins * 4)

    // High-posterior paid produce STILL overcomes a failing $0 move (no hard wall!)
    let paidWinsOverFailing = 0
    for (let s = 1; s <= 50; s++) {
      const i = choose(s, [opts[0]!, opts[2]!], [
        { alpha: 1, beta: 15, usd: 0 },
        { alpha: 24, beta: 2, usd: 0.005 },
      ])
      if (i === 1) paidWinsOverFailing++
    }
    expect(paidWinsOverFailing).toBeGreaterThan(45)
  })

  test("[MUST-FAIL] cost-weighted IDS prefers $0 probe over equally-informative $0.015 produce, and picks paid move when IG per dollar is higher", () => {
    const opts = [
      { root: "r1", id: "produce/request/ch-exp", kind: "produce" },
      { root: "r1", id: "call/probe", kind: "call" },
    ]
    // Via choose() (which applies usdScale + cost-weighted IDS), $0 wins unanimously over 20 seeds
    for (let s = 1; s <= 20; s++) {
      expect(choose(s, opts, [
        { alpha: 2, beta: 2, usd: 0.015, ig: 0.2 },
        { alpha: 2, beta: 2, usd: 0, ig: 0.2 },
      ])).toBe(1)
    }
    // Via raw draw() without external scales, $0 still wins the strong majority of Monte Carlo seeds
    let rawZeroWins = 0
    for (let s = 1; s <= 40; s++) {
      if (draw(s, [
        { alpha: 2, beta: 2, usd: 0.015, ig: 0.2 },
        { alpha: 2, beta: 2, usd: 0, ig: 0.2 },
      ]) === 1) rawZeroWins++
    }
    expect(rawZeroWins).toBeGreaterThanOrEqual(30)
    // High-IG paid move beats low-IG $0 move when IG per dollar dominates
    const pickedPaid = draw(7, [
      { alpha: 2, beta: 2, usd: 0, ig: 0.001 },
      { alpha: 4, beta: 2, usd: 0.002, ig: 0.8 },
    ])
    expect(pickedPaid).toBe(1)
  })

  test("[MUST-FAIL] selectionRow records usd on posts when present", () => {
    const row = selectionRow(
      "treated",
      [{ cand: { id: "call/a", kind: "call", pointer: {}, calls: [], t: "" }, pool: [], context: ["asker:person"], cell: "call/a|asker:person", skipped: [], root: "r1" }],
      { at_seq: 10, posts: [{ alpha: 2, beta: 1, ms: 50, usd: 0.0012 }] },
      123,
      0,
      { episodes_ms: 1, episodes_reads: 1, choices_ms: 1, posterior_ms: 1, posterior_reads: 1, draw_ms: 1, cands: 1, cells: 1 },
    )
    expect((row.posts as Array<{ usd?: number }>)[0]?.usd).toBe(0.0012)
  })

  describe("detector world_changed roots no longer hard-clamp produce/*", () => {
    const realFetch = globalThis.fetch
    let applicable: typeof import("../src/applicable").applicable
    let forgetDeclaredInputs: typeof import("../src/calls").forgetDeclaredInputs
    let shapeAnswers: typeof import("../src/calls").shapeAnswers

    beforeAll(async () => {
      Object.assign(process.env, {
        WALK_VESSEL_ID: "walk-test", WALK_PORT: "1", DISCOVERY_URL: "http://discovery.test", WALK_ENDPOINT: "http://walk.test", METABOB_API_KEY: "k",
      })
      globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
        const { pointer } = JSON.parse(String(init?.body ?? "{}")) as { pointer?: { type?: string } }
        if (pointer?.type === "shapeDescriptions") {
          return Response.json({
            shape_answers: { target_inspect: "targetDescriptor", concept_create_write: "conceptStored" },
            shape_inputs: {
              target_inspect: { type: "object", required: ["target"], "x-pure-read": true, properties: { target: { type: "string" } } },
              concept_create_write: { type: "object", "x-mutates": true, properties: {} },
            },
            shape_consumes: {
              target_inspect: [{ shape: "world_changed", binds: { target: "target" } }],
            },
          })
        }
        return Response.json({ content: { vessels: [{ vesselId: "v1", endpoint: "http://v1.test" }] } })
      }) as unknown as typeof fetch
      applicable = (await import("../src/applicable")).applicable
      const calls = await import("../src/calls")
      forgetDeclaredInputs = calls.forgetDeclaredInputs
      shapeAnswers = calls.shapeAnswers
    })
    afterAll(() => {
      forgetDeclaredInputs()
      globalThis.fetch = realFetch
    })

    test("[MUST-FAIL] applicable() keeps produce/request open on detector world_changed even with a ready chain or prior conceptStored sink", async () => {
      forgetDeclaredInputs()
      await shapeAnswers()
      const ch = { shape: "channel", id: "ch1", seq: 1, role: "owner", calls: [] }
      const sReq = { shape: "shape_schema", id: "s-req", seq: 2, role: "owner", target: "request", inputs: ["world_changed"], context: [{ answers_a_call: true }] }
      const wc = { shape: "world_changed", id: "wc1", seq: 3, role: "detector", target: "https://example.test/a" }
      const shared = new Set(["ch1", "s-req"])

      // Ready chain exists, yet produce/request is NOT hard-clamped
      const c1 = await applicable([ch, sReq, wc], [], Date.now(), { root: "wc1", shared })
      expect(c1.map((c) => c.id)).toContain("call/target_inspect")
      expect(c1.map((c) => c.id)).toContain("produce/request/ch1")

      // Prior conceptStored sink exists, yet produce/request is STILL not hard-clamped
      const selSink = { shape: "selection", id: "sel-sink", seq: 4, role: "walk", root: "wc1", a: "call/concept_create_write" }
      const hopSink = { shape: "hop", id: "h-sink", seq: 5, role: "walk", phase: "ended", kind: "call", selection_ref: "sel-sink", pointer_type: "concept_create_write", output: { shape: "conceptStored", concept_id: "c-1" } }
      const c2 = await applicable([ch, sReq, wc, selSink, hopSink], [], Date.now(), { root: "wc1", shared })
      expect(c2.map((c) => c.id)).toContain("produce/request/ch1")
    })

    test("[MUST-FAIL] detector world_changed competes against $0 wait-for: cold-start paid produce explores, collapsed paid produce sleeps at $0", async () => {
      const { choices } = await import("../src/loop")
      const ch = { shape: "channel", id: "ch1", seq: 1, role: "owner", calls: [] }
      const sReq = { shape: "shape_schema", id: "s-req", seq: 2, role: "owner", target: "request", inputs: ["world_changed"] }
      const wc = { shape: "world_changed", id: "wc-noise", seq: 3, role: "detector", summary: "passive feed tick" }
      const opts = await choices([ch as any, sReq as any], [{ root: wc as any, rows: [wc as any], awaits: true }], Date.now())
      const prodIdx = opts.findIndex((o) => o.cand.id === "produce/request/ch1")
      const waitIdx = opts.findIndex((o) => o.cand.kind === "wait-for")
      expect(prodIdx).toBeGreaterThanOrEqual(0)
      expect(waitIdx).toBeGreaterThanOrEqual(0)

      // Cold-start paid produce (Beta(1,1), $0.005) beats $0 wait-for to explore
      let coldExplore = 0
      for (let s = 1; s <= 40; s++) {
        const posts = opts.map((o) => o.cand.kind === "wait-for" ? { alpha: 1, beta: 1, usd: 0 } : { alpha: 1, beta: 1, usd: 0.005 })
        if (choose(s, opts, posts) === prodIdx) coldExplore++
      }
      expect(coldExplore).toBeGreaterThanOrEqual(36)

      // Collapsed paid produce (Beta(1,6), $0.005) loses to $0 wait-for (>90% sleep)
      let collapsedSleep = 0
      for (let s = 1; s <= 40; s++) {
        const posts = opts.map((o) => o.cand.kind === "wait-for" ? { alpha: 1, beta: 1, from: "none", usd: 0 } : { alpha: 1, beta: 6, from: "cell", usd: 0.005 })
        if (choose(s, opts, posts) === waitIdx) collapsedSleep++
      }
      expect(collapsedSleep).toBeGreaterThanOrEqual(36)

      // Brand-new unseen detector target inheriting coarse asker:detector losses (from: "asker", alpha=1.1, beta=4.9, usd=0.02) MUST still explore instead of prematurely sleeping!
      for (let s = 1; s <= 40; s++) {
        const posts = opts.map((o) => o.cand.kind === "wait-for" ? { alpha: 1, beta: 1, from: "none", usd: 0 } : { alpha: 1.1, beta: 4.9, from: "asker", usd: 0.02 })
        expect(choose(s, opts, posts)).toBe(prodIdx)
      }

      // Per-root detector wait-for stamps immediate until:now (never blocking global loop for 15m) and parks that passive tick once ended
      const now = 1_700_000_050_000
      const optsAtNow = await choices([ch as any, sReq as any], [{ root: wc as any, rows: [wc as any], awaits: true }], now)
      const waitOpt = optsAtNow.find((o) => o.cand.kind === "wait-for")!
      expect(waitOpt.cand.pointer.until).toBe(now)

      const selWait = { shape: "selection", id: "sel-w1", seq: 4, role: "walk", root: "wc-noise", a: "wait-for", t: new Date(now).toISOString() }
      const hopWait = { shape: "hop", id: "hop-w1", seq: 5, role: "walk", phase: "ended", kind: "wait-for", selection_ref: "sel-w1", pointer_type: "record_wait", t: new Date(now + 2).toISOString() }
      const parked = await applicable([ch, sReq, wc, selWait, hopWait], [], now + 100, { root: "wc-noise", shared: new Set(["ch1", "s-req"]) })
      expect(parked).toEqual([])

      // Multi-tick downstream loop invariant: parked detector tick NEVER triggers stallClock/tickStalls/stallDue (+100 rows, +20m),
      // while a detector root awaiting its own due deadline DOES still wake to evaluate outcome at due.at
      const { stalls, stallDue } = await import("../src/loop")
      const stallRule = { shape: "stall_rule", id: "sr-1", seq: 1, role: "owner", after_rows: 10, ends_after: 2 }
      const stallRhy = { shape: "rhythm", id: "rh-st", seq: 2, role: "owner", target: "stall", every_ms: 60_000, max_hops_without_progress: 24 }
      const sharedRows = [ch, sReq, stallRule, stallRhy] as any[]
      const epRows = [wc, selWait, hopWait] as any[]
      expect(stallDue(sharedRows, [{ root: wc as any, rows: epRows }], now + 20 * 60_000)).toBeUndefined()
      expect(stalls(sharedRows, [{ root: wc as any, rows: epRows }], [], 200, now + 20 * 60_000)).toEqual([])

      const sOut = { shape: "shape_schema", id: "s-out", seq: 2, role: "owner", target: "outcome", inputs: ["world_changed"], context: ["due"] }
      const dueRow = { shape: "due", id: "due-1", seq: 6, role: "described", root: "wc-noise", at: now + 5_000, input_refs: ["wc-noise"] }
      const noteDue: Record<string, unknown> = { root: "wc-noise", dues: [now + 5_000], shared: new Set(["ch1", "s-req", "s-out"]) }
      const dueCands = await applicable([ch, sReq, sOut, wc, selWait, hopWait, dueRow], [], now + 6_000, noteDue as any)
      expect(dueCands.some((c) => c.id === "produce/outcome/ch1")).toBe(true)
      expect(noteDue.overdue).toBe(true)
    })
  })
})
