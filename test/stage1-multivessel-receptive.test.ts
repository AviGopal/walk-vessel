// SPDX-License-Identifier: MIT
import { afterAll, beforeAll, describe, expect, test } from "bun:test"

const NODE_KEY = "k-stage1-test"
let realFetch: typeof globalThis.fetch
let vesselsByShape: Record<string, string[]> = {}

beforeAll(() => {
  Object.assign(process.env, {
    WALK_VESSEL_ID: process.env.WALK_VESSEL_ID ?? "walk-test",
    WALK_PORT: process.env.WALK_PORT ?? "1",
    DISCOVERY_URL: process.env.DISCOVERY_URL ?? "http://discovery.test",
    WALK_ENDPOINT: process.env.WALK_ENDPOINT ?? "http://walk.test",
    METABOB_API_KEY: process.env.METABOB_API_KEY ?? NODE_KEY,
  })
  realFetch = globalThis.fetch
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const { pointer } = JSON.parse(String(init?.body ?? "{}")) as { pointer?: Record<string, unknown> }
    if (pointer?.type === "vesselCapability") {
      const vs = vesselsByShape[String(pointer.shape)] ?? ["default-vessel"]
      return Response.json({ content: { vessels: vs.map((vesselId) => ({ vesselId })) } })
    }
    if (pointer?.type === "shapeDescriptions") {
      return Response.json({ shape_answers: { z_op: "z_res" }, shape_inputs: { z_op: { type: "object", properties: { arg: { type: "string" } }, additionalProperties: false } } })
    }
    return Response.json({ ok: true })
  }) as unknown as typeof fetch
})

afterAll(async () => {
  globalThis.fetch = realFetch
  const { forgetDeclaredInputs } = await import("../src/calls")
  forgetDeclaredInputs()
})

describe("Stage 1 walk-vessel multi-vessel, receptive-field, and lineage", () => {
  test("[MUST-FAIL] multi-vessel call expansion stamps call/<type>@<vessel> and pointer.vessel_id, while single vessel keeps call/<type>", async () => {
    const { applicable } = await import("../src/applicable")
    const { choose, selectionRow } = await import("../src/loop")
    const { forgetDeclaredInputs, shapeAnswers } = await import("../src/calls")
    forgetDeclaredInputs()
    await shapeAnswers()

    const root = { shape: "z_ask", id: "r1", seq: 1, writer: "sensor", role: "detector" }
    const req = { shape: "request", id: "q1", seq: 2, writer: "desc", role: "described", pointer: { type: "z_op", arg: "hello" }, root: "r1" }

    vesselsByShape = { z_op: ["spoke-good", "spoke-noisy"] }
    const multi = await applicable([root, req], [], Date.now(), { root: "r1" })
    const callCands = multi.filter((c) => c.kind === "call")
    expect(callCands.map((c) => c.id)).toEqual(["call/z_op@spoke-good", "call/z_op@spoke-noisy"])
    expect(callCands.map((c) => c.pointer.vessel_id)).toEqual(["spoke-good", "spoke-noisy"])
    expect(callCands[0]!.consumed_refs).toEqual(["q1"])

    const opts = [
      { cand: callCands[0]!, pool: [root, req], context: ["request", "asker:detector"], cell: "call/z_op@spoke-good|request,asker:detector", skipped: [], root: "r1" },
      { cand: callCands[1]!, pool: [root, req], context: ["request", "asker:detector"], cell: "call/z_op@spoke-noisy|request,asker:detector", skipped: [], root: "r1" },
    ]
    const posts = [{ alpha: 20, beta: 1 }, { alpha: 1, beta: 20 }]
    const picked = choose(42, opts, posts)
    expect(picked).toBe(0)
    const sel = selectionRow("treated", opts, { at_seq: 2, posts }, 42, picked, { episodes_ms: 1, episodes_reads: 1, choices_ms: 1, posterior_ms: 1, posterior_reads: 1, draw_ms: 1, cands: 2, cells: 2 })
    expect(sel.vessel_id).toBe("spoke-good")
    expect(sel.input_refs).toEqual(["r1", "q1"])

    vesselsByShape = { z_op: ["spoke-only"] }
    const single = await applicable([root, req], [], Date.now(), { root: "r1" })
    expect(single.filter((c) => c.kind === "call").map((c) => [c.id, c.vessel_id])).toEqual([["call/z_op", "spoke-only"]])
  })

  test("[MUST-FAIL] receptive-field state includes walk-recorded tool outputs and !shape negative polarity without age:", async () => {
    const { choices } = await import("../src/loop")
    const { VESSEL_ID } = await import("../src/config")
    vesselsByShape = { answer: ["desc-vessel"] }
    const shared = [
      { shape: "channel", id: "ch1", seq: 1, writer: "owner", role: "owner", calls: [] },
      { shape: "shape_schema", id: "s1", seq: 2, writer: "owner", role: "owner", target: "answer", inputs: ["z_ask"], context: ["z_res"] },
    ]
    const root = { shape: "z_ask", id: "r1", seq: 3, writer: "sensor", role: "detector", t: new Date().toISOString() }
    const walkOutBad = { shape: "z_res", id: "o1", seq: 4, writer: VESSEL_ID, role: "walk", ok: false, root: "r1" }
    const optsBad = await choices(shared, [{ root, rows: [root, walkOutBad] }], Date.now())
    const prodBad = optsBad.find((o) => o.cand.id.startsWith("produce/answer/"))!
    expect(prodBad.context).toEqual(["z_ask", "!z_res", "asker:detector"])
    expect(prodBad.context.some((t) => t.startsWith("age:"))).toBe(false)

    const walkOutGood = { shape: "z_res", id: "o2", seq: 5, writer: VESSEL_ID, role: "walk", ok: true, root: "r1" }
    const optsGood = await choices(shared, [{ root, rows: [root, walkOutBad, walkOutGood] }], Date.now())
    const prodGood = optsGood.find((o) => o.cand.id.startsWith("produce/answer/"))!
    expect(prodGood.context).toEqual(["z_ask", "z_res", "asker:detector"])
  })

  test("[MUST-FAIL] mergeEpisodes merges after_seq deltas and choices cache skips unchanged roots", async () => {
    const { choices, mergeEpisodes } = await import("../src/loop")
    const r1 = { shape: "z_ask", id: "r1", seq: 1, writer: "sensor", role: "detector", t: new Date().toISOString() }
    const r2 = { shape: "z_res", id: "o1", seq: 2, writer: "walk-test", role: "walk", ok: true, root: "r1" }
    const epCache = new Map<string, typeof r1[]>()
    const m1 = mergeEpisodes(epCache, { at_seq: 1, shared: [], roots: [{ root: r1, rows: [r1], delta: false }] })
    expect(m1.roots[0]!.rows.map((r) => r.id)).toEqual(["r1"])
    const m2 = mergeEpisodes(epCache, { at_seq: 2, shared: [], roots: [{ root: r1, rows: [r2], delta: true }] })
    expect(m2.roots[0]!.rows.map((r) => r.id)).toEqual(["r1", "o1"])
    const m3 = mergeEpisodes(epCache, { at_seq: 2, shared: [], roots: [] })
    expect(m3.roots.length).toBe(0)
    expect(epCache.size).toBe(0)

    const cCache = new Map()
    const now = Date.now()
    const shared = [{ shape: "shape_schema", id: "s1", seq: 1, writer: "owner", role: "owner", target: "answer", inputs: ["z_ask"] }]
    vesselsByShape = { answer: ["desc-vessel"] }
    const a1 = await choices(shared, [{ root: r1, rows: [r1] }], now, {}, undefined, undefined, undefined, cCache)
    expect(cCache.has("r1")).toBe(true)
    const a2 = await choices(shared, [{ root: r1, rows: [r1] }], now + 50, {}, undefined, undefined, undefined, cCache)
    expect(a2.map((o) => o.cell)).toEqual(a1.map((o) => o.cell))
    const stab1 = { shape: "stability", id: "st1", seq: 100, writer: "records", role: "records", keeps_up: true }
    const stab2 = { shape: "stability", id: "st2", seq: 101, writer: "records", role: "records", keeps_up: true }
    const b1 = await choices([...shared, stab1], [{ root: r1, rows: [r1] }], now + 100, {}, undefined, undefined, undefined, cCache)
    const keyAfter1 = cCache.get("r1")?.key
    const b2 = await choices([...shared, stab2], [{ root: r1, rows: [r1] }], now + 150, {}, undefined, undefined, undefined, cCache)
    expect(cCache.get("r1")?.key).toBe(keyAfter1)
    expect(b2.map((o) => o.cell)).toEqual(b1.map((o) => o.cell))

    const { nextLeaseState } = await import("../src/loop")
    const rGap = { shape: "gap", id: "g1", seq: 1, writer: "d", role: "detector" }
    const rAsk = { shape: "z_ask", id: "a1", seq: 2, writer: "s", role: "detector" }
    const optsLease = [
      { cand: { id: "produce/request/ch", kind: "produce", pointer: {}, calls: [], t: "" }, pool: [], context: [], cell: "c1", skipped: [], root: "g1" },
      { cand: { id: "call/z_op", kind: "call", pointer: {}, calls: [], t: "" }, pool: [], context: [], cell: "c2", skipped: [], root: "a1" },
    ]
    const ls = nextLeaseState({ root: "g1", remaining: 5, ticksUsed: 1, seenPersonMaxSeq: 0 }, [{ root: rGap, rows: [rGap] }, { root: rAsk, rows: [rAsk] }], optsLease, 8, now)
    expect(ls.activeLease).toBeUndefined()
  })
})
