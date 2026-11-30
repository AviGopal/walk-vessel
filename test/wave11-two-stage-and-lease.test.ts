// SPDX-License-Identifier: MIT
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import type { Seen, Skipped } from "../src/applicable"
import type { RootLease, RootMeta } from "../src/loop"
import type { Cand, Row } from "../src/calls"

let seq = 0
const row = (shape: string, role: string, rest: Record<string, unknown> = {}, id?: string): Row & { role: string } => {
  seq += 1
  return {
    shape,
    id: id ?? `${shape}-${seq}`,
    seq,
    role,
    t: new Date(1_700_000_000_000 + seq * 1000).toISOString(),
    ...rest,
  } as Row & { role: string }
}

describe("Wave 11E: x-max-age-s, stability gating, wanted:false stop, gap_recheck route, two-stage draw & lease", () => {
  const realFetch = globalThis.fetch
  const keys = ["WALK_VESSEL_ID", "WALK_PORT", "DISCOVERY_URL", "WALK_ENDPOINT", "METABOB_API_KEY"] as const
  const prevEnv = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
  let applicable: typeof import("../src/applicable").applicable
  let choose: typeof import("../src/loop").choose
  let selectionRow: typeof import("../src/loop").selectionRow
  let nextLeaseState: typeof import("../src/loop").nextLeaseState
  let rootPriorityWeight: typeof import("../src/loop").rootPriorityWeight
  let goalVectorOf: typeof import("../src/loop").goalVectorOf
  let boostsOf: typeof import("../src/loop").boostsOf
  let choices: typeof import("../src/loop").choices
  let forgetDeclaredInputs: typeof import("../src/calls").forgetDeclaredInputs
  let shapeAnswers: typeof import("../src/calls").shapeAnswers
  let recordSkipped: typeof import("../src/calls").recordSkipped
  let execute: typeof import("../src/calls").execute
  let postedWrites: Array<Record<string, unknown>> = []

  beforeAll(async () => {
    Object.assign(process.env, {
      WALK_VESSEL_ID: "walk-test",
      WALK_PORT: "1",
      DISCOVERY_URL: "http://discovery.test",
      WALK_ENDPOINT: "http://walk.test",
      METABOB_API_KEY: "test-node-key",
    })
    ;({ applicable } = await import("../src/applicable"))
    ;({ choose, selectionRow, nextLeaseState, rootPriorityWeight, goalVectorOf, boostsOf, choices } = await import("../src/loop"))
    ;({ forgetDeclaredInputs, shapeAnswers, recordSkipped, execute } = await import("../src/calls"))
  })

  beforeEach(() => {
    postedWrites = []
    Object.assign(process.env, {
      WALK_VESSEL_ID: "walk-test",
      WALK_PORT: "1",
      DISCOVERY_URL: "http://discovery.test",
      WALK_ENDPOINT: "http://walk.test",
      METABOB_API_KEY: "test-node-key",
    })
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body ?? "{}")) as { pointer?: { type?: string; row?: Record<string, unknown> } }
      const t = b?.pointer?.type
      if (t === "record_write") {
        const r = { id: `w-${postedWrites.length + 1}`, seq: postedWrites.length + 1, ...(b.pointer?.row ?? {}) }
        postedWrites.push(r)
        return Response.json(r)
      }
      if (t === "vesselCapability") {
        return Response.json({ content: { vessels: [{ vesselId: "v1", endpoint: "http://v1.test" }] } })
      }
      if (t === "shapeDescriptions") {
        return Response.json({
          shape_answers: { git_land: "gitLand", gap_recheck: "gapObservation" },
          shape_inputs: {
            git_worktree: { required: ["repo"], properties: { repo: { type: "string" } } },
            git_land: { required: ["cwd"], properties: { cwd: { type: "string" } } },
            gap_recheck: { required: ["call_id"], properties: { call_id: { type: "string" } } },
          },
          shape_consumes: {
            gap_recheck: [{ shape: "gitLand", binds: { call_id: "call_id" } }],
          },
        })
      }
      return Response.json({ ok: true })
    }) as unknown as typeof fetch
  })

  afterEach(() => {
    globalThis.fetch = realFetch
    forgetDeclaredInputs()
  })

  afterAll(() => {
    globalThis.fetch = realFetch
    forgetDeclaredInputs()
    for (const k of keys) {
      if (prevEnv[k] === undefined) delete process.env[k]
      else process.env[k] = prevEnv[k]
    }
  })

  test("[MUST-FAIL] requires gates produce activity_template on x-max-age-s + keeps_up: true stability row and recordSkipped writes produce_target", async () => {
    forgetDeclaredInputs()
    await shapeAnswers()
    const now = Date.parse("2026-11-28T12:00:00Z")
    const freshT = new Date(now - 600_000).toISOString()
    const staleT = new Date(now - 9000_000).toISOString()
    const ch = row("channel", "owner", { calls: [{ pointer: { type: "llm_completion", model: "m1" } }] })
    const tplSchema = row("shape_schema", "owner", {
      target: "activity_template",
      inputs: [{ shape: "outcome", where: { r: 1 }, latest_by: "shape" }],
      schema: { type: "object" },
    })
    const reqStab = row("requires", "owner", {
      for: "activity_template",
      needs: "stability",
      where: { keeps_up: true, window_end_t: { "x-max-age-s": 7200 } },
      latest_by: "shape",
    })
    const ask = row("world_changed", "person", { what: "do x" })
    const outOk = row("outcome", "person", { r: 1, root: ask.id, input_refs: [ask.id] })
    const basePool = [ch, tplSchema, reqStab, ask, outOk]

    // 1. Fresh + keeps_up: true -> activity_template offered
    const stFresh = row("stability", "records", { keeps_up: true, window_end_t: freshT })
    const cFresh = await applicable([...basePool, stFresh], [], now, { root: ask.id }, {})
    expect(cFresh.some((c) => c.id.startsWith("produce/activity_template/"))).toBe(true)

    // 2. keeps_up: false -> held
    const stFalse = row("stability", "records", { keeps_up: false, window_end_t: freshT })
    const skFalse: Skipped[] = []
    const cFalse = await applicable([...basePool, stFalse], skFalse, now, { root: ask.id }, {})
    expect(cFalse.some((c) => c.id.startsWith("produce/activity_template/"))).toBe(false)
    expect(skFalse.some((s) => s.id === "activity_template" && s.of === "produce")).toBe(true)

    // 3. Stale window_end_t (> 7200s) -> held even when keeps_up: true
    const stStale = row("stability", "records", { keeps_up: true, window_end_t: staleT })
    const skStale: Skipped[] = []
    const cStale = await applicable([...basePool, stStale], skStale, now, { root: ask.id }, {})
    expect(cStale.some((c) => c.id.startsWith("produce/activity_template/"))).toBe(false)
    expect(skStale.some((s) => s.id === "activity_template" && s.of === "produce")).toBe(true)

    // 4. Numeric epoch-ms window_end_t works identically and recordSkipped writes produce_target cleanly
    const stFreshNum = row("stability", "records", { keeps_up: true, window_end_t: now - 600_000 })
    const cFreshNum = await applicable([...basePool, stFreshNum], [], now, { root: ask.id }, {})
    expect(cFreshNum.some((c) => c.id.startsWith("produce/activity_template/"))).toBe(true)

    const stStaleNum = row("stability", "records", { keeps_up: true, window_end_t: now - 9000_000 })
    const skNum: Skipped[] = []
    await applicable([...basePool, stStaleNum], skNum, now, { root: ask.id }, {})
    const sel = row("selection", "walk", { arm: "treated", cell: "c", root: ask.id })
    await recordSkipped([], [...skNum, ...skNum], sel)
    expect(postedWrites.length).toBe(1)
    expect(postedWrites[0]?.produce_target).toBe("activity_template")
    expect(postedWrites[0]?.template_ref).toBeUndefined()
    expect(postedWrites[0]?.input_refs).toEqual([sel.id])
  })

  test("[MUST-FAIL] clean zero-LLM stop on gap roots after wanted: false, x-pointer requires gating, and frontier dedup on selectionRow", async () => {
    forgetDeclaredInputs()
    const answers = await shapeAnswers()
    const ch = row("channel", "owner", { calls: [{ pointer: { type: "llm_completion", model: "m1" } }] })
    const reqGapSchema = row("shape_schema", "owner", { target: "request", variant: "gap", inputs: ["gap"], schema: { type: "object" } })
    const cwSchema = row("shape_schema", "owner", { target: "change_wanted", variant: "unscoped", inputs: ["gap"], schema: { type: "object" } })
    const reqWorktreeGap = row("requires", "owner", { for: "git_worktree", needs: "gap", where: { status: "open", repo: { "x-pointer": "repo" } }, latest_by: "gap_id", group: "why" })
    const reqRecheckLand = row("requires", "owner", { for: "gap_recheck", needs: "gitLand", where: { call_id: { "x-pointer": "call_id" } }, latest_by: "call_id", group: "landed" })
    const gap = row("gap", "detector", { gap_id: "g-route", status: "open", repo: "demo" })
    const cwFalse = row("change_wanted", "described", { wanted: false, root: gap.id, input_refs: [gap.id] })

    // 1. wanted: false suppresses produce/request/gap
    const cStopped = await applicable([ch, reqGapSchema, cwSchema, gap, cwFalse], [], Date.now(), { root: gap.id }, answers)
    expect(cStopped.some((c) => c.id.startsWith("produce/request/gap/"))).toBe(false)

    // 2. x-pointer resolves request pointer repo for git_worktree (matching repo offered, mismatch held)
    const reqMatch = row("request", "described", { pointer: { type: "git_worktree", repo: "demo" }, root: gap.id })
    const reqWrong = row("request", "described", { pointer: { type: "git_worktree", repo: "other" }, root: gap.id })
    const cWtMatch = await applicable([ch, reqWorktreeGap, gap, reqMatch], [], Date.now(), { root: gap.id }, answers)
    expect(cWtMatch.some((c) => c.id === "call/git_worktree")).toBe(true)
    const cWtWrong = await applicable([ch, reqWorktreeGap, gap, reqWrong], [], Date.now(), { root: gap.id }, answers)
    expect(cWtWrong.some((c) => c.id === "call/git_worktree")).toBe(false)

    // 3. gitLand frontier chains call/gap_recheck once, and selectionRow records frontier to prevent infinite re-offer
    const cwTrue = row("change_wanted", "described", { wanted: true, repo: "demo", root: gap.id, input_refs: [gap.id] })
    const landAns = row("gitLand", "walk", { call_id: "c-land-9", repo: "demo", head: "a".repeat(40), root: gap.id, input_refs: [gap.id] })
    const seen: Seen = { root: gap.id }
    const cRecheck = await applicable([ch, reqGapSchema, cwSchema, reqRecheckLand, gap, cwTrue, landAns], [], Date.now(), seen, answers)
    const rc = cRecheck.find((c) => c.id === "call/gap_recheck")
    expect(rc).toBeDefined()
    expect(rc!.frontier).toEqual({ id: landAns.id, shape: "gitLand" })
    const selBuilt = selectionRow("treated", [{ cand: rc!, context: ["gap_id:g-route"], cell: "call/gap_recheck|gap", root: gap.id, pool: [], skipped: [] }], { at_seq: 10, posts: [{ alpha: 1, beta: 1 }] }, 7, 0, { episodes_ms: 1, episodes_reads: 1, choices_ms: 1, posterior_ms: 1, posterior_reads: 1, draw_ms: 1, cands: 1, cells: 1 })
    expect(selBuilt.frontier).toEqual({ id: landAns.id, shape: "gitLand" })
    const selRow = row("selection", "walk", { ...selBuilt, root: gap.id })
    const cAfterSel = await applicable([ch, reqGapSchema, cwSchema, reqRecheckLand, gap, cwTrue, landAns, selRow], [], Date.now(), { root: gap.id }, answers)
    expect(cAfterSel.some((c) => c.id === "call/gap_recheck")).toBe(false)
  })

  test("[MUST-FAIL] two-stage choose() prevents multi-channel dilution across identical logical moves", () => {
    const chCand = (ch: string): Cand => ({
      id: `produce/request/gap/${ch}`, kind: "produce", pointer: { type: "request", variant: "gap", via_ref: ch }, calls: [], t: "",
    })
    const callCand = (name: string): Cand => ({
      id: `call/${name}`, kind: "call", pointer: { type: name }, calls: [], t: "",
    })
    // Logical move A replicated across 5 equal channels; logical move B is 1 unique call. With identical posteriors,
    // two-stage (move -> channel) gives A ~50% vs B ~50%, NOT 5/6 = 83% for A!
    const options = [
      ...["c1", "c2", "c3", "c4", "c5"].map((ch) => ({ root: "r1", cand: chCand(ch) })),
      { root: "r1", cand: callCand("git_diff") },
    ]
    const posts = options.map(() => ({ alpha: 2, beta: 2 }))
    let moveACount = 0
    for (let s = 1; s <= 400; s++) {
      const idx = choose(s * 977 + 13, options, posts)
      if (idx < 5) moveACount++
    }
    const share = moveACount / 400
    expect(share).toBeGreaterThan(0.35)
    expect(share).toBeLessThan(0.65)
  })

  test("[MUST-FAIL] rootPriorityWeight diversifies self_check when non-self_check roots exist and nextLeaseState drops on wanted: false", () => {
    const movePosts = [{ alpha: 2, beta: 2 }, { alpha: 2, beta: 2 }]
    const opts = [{ root: "r-sc" }, { root: "r-op" }]
    const rPosts = new Map([["r-sc", { alpha: 2, beta: 2 }], ["r-op", { alpha: 2, beta: 2 }]])
    const rMetas = new Map<string, RootMeta>([
      ["r-sc", { role: "detector", category: "self_check", demandCount: 100, remSteps: 2 }],
      ["r-op", { role: "detector", category: "walk_failure", demandCount: 10, remSteps: 2 }],
    ])
    const wSc = rootPriorityWeight(opts, movePosts, "r-sc", 1, rPosts, rMetas)
    const wOp = rootPriorityWeight(opts, movePosts, "r-op", 1, rPosts, rMetas)
    expect(wSc).toBeLessThan(wOp)

    // wanted: false invalidates active RootLease immediately; normal open root preserves lease below ticksUsed < sliceHops*2.
    const rGap = row("gap", "detector", { gap_id: "g-lease", status: "open" })
    const cwFalse = row("change_wanted", "described", { wanted: false, root: rGap.id })
    const lease: RootLease = { root: rGap.id, remaining: 5, ticksUsed: 3, seenPersonMaxSeq: 0 }
    const sDropped = nextLeaseState(lease, [{ root: rGap, rows: [rGap, cwFalse] }], [{ cand: { id: "x", kind: "call", pointer: {}, calls: [], t: "" }, pool: [], context: [], cell: "c", skipped: [], root: rGap.id }], 8, Date.now())
    expect(sDropped.activeLease).toBeUndefined()

    const sActive = nextLeaseState(lease, [{ root: rGap, rows: [rGap] }], [{ cand: { id: "x", kind: "call", pointer: {}, calls: [], t: "" }, pool: [], context: [], cell: "c", skipped: [], root: rGap.id }], 8, Date.now())
    expect(sActive.activeLease).toBe(rGap.id)

    // Hard cap at ticksUsed >= sliceHops * 2 preempts even when remaining > 0
    const sCapped = nextLeaseState({ root: rGap.id, remaining: 5, ticksUsed: 16, seenPersonMaxSeq: 0 }, [{ root: rGap, rows: [rGap] }], [{ cand: { id: "x", kind: "call", pointer: {}, calls: [], t: "" }, pool: [], context: [], cell: "c", skipped: [], root: rGap.id }], 8, Date.now())
    expect(sCapped.activeLease).toBeUndefined()

    // Non-active arm root in rootMetas must NOT falsely trigger hasNonSelfCheck=true for active self_check roots
    const scMetas = new Map<string, RootMeta>([
      ["r-sc", { role: "detector", category: "self_check", demandCount: 1, remSteps: 2 }],
      ["arm-1", { role: "owner", demandCount: 0, remSteps: 2 }],
    ])
    const wScAlone = rootPriorityWeight([{ root: "r-sc" }], [{ alpha: 2, beta: 2 }], "r-sc", 1, new Map([["r-sc", { alpha: 2, beta: 2 }]]), scMetas)
    const wScNoArm = rootPriorityWeight([{ root: "r-sc" }], [{ alpha: 2, beta: 2 }], "r-sc", 1, new Map([["r-sc", { alpha: 2, beta: 2 }]]), new Map([["r-sc", { role: "detector", category: "self_check", demandCount: 1, remSteps: 2 }]]))
    expect(wScAlone).toBe(wScNoArm)
    // Owner rhythm weight overrides default 8; goalVectorOf distinguishes operational repo-less gaps
    expect(rootPriorityWeight([{ root: "r-op", cand: { rhythm: true, weight: 3 } }], [{ alpha: 2, beta: 2 }], "r-op")).toBe(3)
    expect(goalVectorOf(row("gap", "detector", { gap_id: "maintenance:walk-trees:x", status: "open" }))).toEqual({ walkTreesReclaim: 1, posteriorDriftReport: 0.8 })

    // Operational gap with explicit goal_vector keeps lease and produce/request/gap even after change_wanted wanted: false, and skips change_wanted/unscoped
    const rOpGap = row("gap", "detector", { gap_id: "maintenance:walk-trees:records-vessel", status: "open", goal_vector: { walkTreesReclaim: 1 } })
    const cwOpFalse = row("change_wanted", "described", { wanted: false, root: rOpGap.id })
    const opLease: RootLease = { root: rOpGap.id, remaining: 5, ticksUsed: 1, seenPersonMaxSeq: 0 }
    expect(nextLeaseState(opLease, [{ root: rOpGap, rows: [rOpGap, cwOpFalse] }], [{ cand: { id: "x", kind: "call", pointer: {}, calls: [], t: "" }, pool: [], context: [], cell: "c", skipped: [], root: rOpGap.id }], 8, Date.now()).activeLease).toBe(rOpGap.id)
  })

  test("[MUST-FAIL] chained enforces co-input gates (gitDiff + land_verdict -> git_land) and calls.ts preserves declared call_id for gap_recheck", async () => {
    const sent: Array<Record<string, unknown>> = []
    globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
      const p = JSON.parse(String(init?.body)).pointer as Record<string, unknown>
      if (p.type === "shapeDescriptions") {
        return Response.json({
          shape_answers: { git_diff: "gitDiff", git_land: "gitLand", gap_recheck: "gapObservation" },
          shape_inputs: {
            git_land: { type: "object", required: ["cwd"], properties: { cwd: { type: "string" } }, additionalProperties: false },
            gap_recheck: { type: "object", required: ["call_id"], properties: { call_id: { type: "string" } }, additionalProperties: false },
          },
          shape_consumes: {
            git_land: [{ shape: "gitDiff", binds: { cwd: "cwd" } }, { shape: "land_verdict", binds: {} }],
            gap_recheck: [{ shape: "gitLand", binds: { call_id: "call_id" } }],
          },
        })
      }
      if (p.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "lt-1" }] } })
      if (p.type === "record_write") return Response.json({ ...((p.row as Record<string, unknown>) ?? {}), id: `w-${sent.length + 1}`, seq: 100 + sent.length })
      sent.push(p)
      return Response.json({ shape: p.type === "gap_recheck" ? "gapObservation" : "gitLand", ok: true, call_id: p.call_id })
    }) as typeof fetch
    const answers = await shapeAnswers()
    const lvSchema = row("shape_schema", "owner", { target: "land_verdict" })
    const gap = row("gap", "detector", { gap_id: "g-chain", repo: "demo", status: "open" })
    const diff = row("gitDiff", "walk", { cwd: "/walk-trees/demo-1", tree: "t1", root: gap.id, input_refs: [gap.id] })
    // 1. On gitDiff alone (no land_verdict yet), call/git_land MUST NOT be offered
    const beforeVerdict = await applicable([lvSchema, gap, diff], [], Date.now(), { root: gap.id }, answers)
    expect(beforeVerdict.some((c) => c.id === "call/git_land")).toBe(false)
    // 2. Rejected land_verdict (r: 0) still withholds call/git_land
    const rej = row("land_verdict", "described", { r: 0, tree: "t1", root: gap.id, input_refs: [diff.id] })
    expect((await applicable([lvSchema, gap, diff, rej], [], Date.now(), { root: gap.id }, answers)).some((c) => c.id === "call/git_land")).toBe(false)
    // 3. Approved land_verdict (r: 1) offers call/git_land binding cwd from gitDiff and frontier from land_verdict
    const okV = row("land_verdict", "described", { r: 1, tree: "t1", root: gap.id, input_refs: [diff.id] })
    const afterVerdict = await applicable([lvSchema, gap, diff, okV], [], Date.now(), { root: gap.id }, answers)
    const landCand = afterVerdict.find((c) => c.id === "call/git_land")
    expect(landCand?.pointer).toEqual({ type: "git_land", cwd: "/walk-trees/demo-1" })
    expect(landCand?.frontier).toEqual({ id: okV.id, shape: "land_verdict" })
    // 3b. A later r: 0 veto revokes the earlier r: 1 approval and withholds call/git_land
    const veto = row("land_verdict", "person", { r: 0, tree: "t1", root: gap.id, input_refs: [diff.id] })
    expect((await applicable([lvSchema, gap, diff, okV, veto], [], Date.now(), { root: gap.id }, answers)).some((c) => c.id === "call/git_land")).toBe(false)
    // 4. execute() for call/gap_recheck and run/<tpl> preserves declared call_id without 422
    const sel = row("selection", "walk", { a: "call/gap_recheck", root: gap.id })
    await execute({ id: "call/gap_recheck", kind: "call", pointer: { type: "gap_recheck", call_id: "land-uuid-1" }, calls: [], t: "" }, sel, [gap.id])
    expect(sent.find((p) => p.type === "gap_recheck")?.call_id).toBe("land-uuid-1")
    sent.length = 0
    await execute({ id: "run/t-recheck", kind: "run", pointer: {}, calls: [{ shape: "git_land", pointer: { cwd: "/walk-trees/demo-1" } }, { shape: "gap_recheck", pointer: { call_id: "{{ calls.0.output.call_id }}" } }], inputs: [], t: "" }, sel, [gap.id])
    const landWire = sent.find((p) => p.type === "git_land"), rcWire = sent.find((p) => p.type === "gap_recheck")
    expect(typeof landWire?.call_id).toBe("string")
    expect(rcWire?.call_id).toBe(landWire?.call_id)
    // 5. Operational gap with goal_vector keeps produce/request/gap even after change_wanted wanted: false and skips change_wanted/unscoped
    const ch = row("channel", "owner", { calls: [{ shape: "llm_completion", pointer: { type: "llm_completion", model: "m1" } }] })
    const reqGapSchema = row("shape_schema", "owner", { target: "request", variant: "gap", inputs: ["gap"] })
    const cwUnscopedSchema = row("shape_schema", "owner", { target: "change_wanted", variant: "unscoped", inputs: ["gap"] })
    const opGap = row("gap", "detector", { gap_id: "maintenance:walk-trees:records-vessel", status: "open", goal_vector: { walkTreesReclaim: 1 } })
    const cwFalse = row("change_wanted", "described", { wanted: false, root: opGap.id, input_refs: [opGap.id] })
    const opCands = await applicable([ch, reqGapSchema, cwUnscopedSchema, opGap, cwFalse], [], Date.now(), { root: opGap.id }, answers)
    expect(opCands.some((c) => c.id.startsWith("produce/request/gap/"))).toBe(true)
    expect(opCands.some((c) => c.id.startsWith("produce/change_wanted/"))).toBe(false)
    // 6. Declined request ({"none": ...}) after gitLand still offers deterministic SHAPE_CONSUMES call/gap_recheck once
    const landAns = row("gitLand", "walk", { call_id: "land-declined-1", repo: "demo", head: "b".repeat(40), root: gap.id, input_refs: [gap.id] })
    const oldReq = row("request", "described", { pointer: { type: "git_land", cwd: "/walk-trees/demo-1" }, root: gap.id })
    const declinedReq = row("request", "described", { none: "done, git_land ended", root: gap.id })
    const afterDecline = await applicable([ch, reqGapSchema, gap, oldReq, landAns, declinedReq], [], Date.now(), { root: gap.id }, answers)
    expect(afterDecline.some((c) => c.id === "call/git_land")).toBe(false)
    const rcDeclined = afterDecline.find((c) => c.id === "call/gap_recheck")
    expect(rcDeclined?.pointer).toEqual({ type: "gap_recheck", call_id: "land-declined-1" })
    expect(rcDeclined?.frontier).toEqual({ id: landAns.id, shape: "gitLand" })
    const selDeclined = row("selection", "walk", { a: "call/gap_recheck", root: gap.id, frontier: { id: landAns.id, shape: "gitLand" } })
    const afterSelDeclined = await applicable([ch, reqGapSchema, gap, oldReq, landAns, declinedReq, selDeclined], [], Date.now(), { root: gap.id }, answers)
    expect(afterSelDeclined.some((c) => c.id === "call/gap_recheck")).toBe(false)

    // 7. Active deterministic SHAPE_CONSUMES frontier suppresses stale pre-frontier EPHEMERAL_REQ & produce/request/gap while keeping compiled run/* templates
    const preLandEph = row("request", "described", { calls: [{ shape: "git_land", pointer: { cwd: "/walk-trees/demo-1" } }], root: gap.id })
    const freshLand = row("gitLand", "walk", { call_id: "land-ch-1", repo: "demo", head: "c".repeat(40), root: gap.id, input_refs: [gap.id] })
    const tplLandRecheck = row("activity_template", "walk", {
      sig: { in: ["gitDiff", "land_verdict"], out: ["gitLand", "gapObservation"] },
      calls: [{ shape: "git_land", pointer: { cwd: "{{ sig.in[0].cwd }}" } }, { shape: "gap_recheck", pointer: { call_id: "{{ calls.0.output.call_id }}" } }],
    })
    const diffForTpl = row("gitDiff", "walk", { writer: "walk-test", call_id: "c-diff-7", cwd: "/walk-trees/demo-1", repo: "demo", tree: "t1", root: gap.id, input_refs: [gap.id] })
    const okVForTpl = row("land_verdict", "described", { r: 1, tree: "t1", root: gap.id, input_refs: [diffForTpl.id] })
    const postLandCands = await applicable([ch, reqGapSchema, gap, preLandEph, freshLand], [], Date.now(), { root: gap.id }, answers)
    expect(postLandCands.map((c) => c.id)).toEqual(["call/gap_recheck"])
    const postVerdictCands = await applicable([ch, reqGapSchema, lvSchema, tplLandRecheck, gap, preLandEph, diffForTpl, okVForTpl], [], Date.now(), { root: gap.id }, answers)
    expect(postVerdictCands.some((c) => c.id === "call/git_land")).toBe(true)
    expect(postVerdictCands.some((c) => c.id === `run/${tplLandRecheck.id}`)).toBe(true)
    expect(postVerdictCands.some((c) => c.id === "run/ephemeral")).toBe(false)
    expect(postVerdictCands.some((c) => c.id.startsWith("produce/request/"))).toBe(false)

    // 8. choices() populates declared output shapes for boostsOf (even with empty psi) and nextLeaseState holds activeLease on remaining=0 when cand.frontier is pending
    const optsLand = await choices([ch, reqGapSchema, lvSchema, tplLandRecheck], [{ root: gap, rows: [gap, diffForTpl, okVForTpl] }], Date.now(), answers)
    const optsRecheck = await choices([ch, reqGapSchema], [{ root: gap, rows: [gap, freshLand] }], Date.now(), answers)
    const bLand = boostsOf(optsLand, optsLand.map(() => ({ alpha: 1, beta: 4 })), [{ root: gap }])!
    const bRecheck = boostsOf(optsRecheck, optsRecheck.map(() => ({ alpha: 1, beta: 4 })), [{ root: gap }])!
    expect(bLand[optsLand.findIndex((o) => o.cand.id === "call/git_land")]).toBeCloseTo(1.6, 5)
    expect(bLand[optsLand.findIndex((o) => o.cand.id === `run/${tplLandRecheck.id}`)]).toBeCloseTo(2.6, 5)
    expect(bRecheck[optsRecheck.findIndex((o) => o.cand.id === "call/gap_recheck")]).toBeCloseTo(2.0, 5)
    const expLease: RootLease = { root: gap.id, remaining: 0, ticksUsed: 8, seenPersonMaxSeq: 0 }
    expect(nextLeaseState(expLease, [{ root: gap, rows: [gap, freshLand] }], optsRecheck, 8, Date.now()).activeLease).toBe(gap.id)
    expect(nextLeaseState({ ...expLease, ticksUsed: 16 }, [{ root: gap, rows: [gap, freshLand] }], optsRecheck, 8, Date.now()).activeLease).toBeUndefined()
  })
})
