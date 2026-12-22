// SPDX-License-Identifier: MIT
import { afterAll, beforeAll, describe, expect, test } from "bun:test"

const realFetch = globalThis.fetch
const sent: Array<Record<string, any>> = []

describe("realignment invariants in walk-vessel", () => {
  beforeAll(() => {
    Object.assign(process.env, {
      WALK_VESSEL_ID: "walk-test", WALK_PORT: "1", DISCOVERY_URL: "http://discovery.test",
      WALK_ENDPOINT: "http://walk.test", METABOB_API_KEY: "k-test",
    })
  })
  afterAll(() => { globalThis.fetch = realFetch })

  test("exact input_refs on RUN tool steps cites bound source A and root, never unused pool impulse B", async () => {
    sent.length = 0
    let seq = 10
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      sent.push(pointer)
      if (pointer.type === "record_write") return Response.json({ ...pointer.row, id: `w-${seq++}`, seq })
      if (pointer.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "tools" }] } })
      if (pointer.type === "step_a") return Response.json({ shape: "outA", val: "hello" })
      if (pointer.type === "step_b") return Response.json({ shape: "outB", echoed: pointer.msg })
      return Response.json({ ok: true })
    }) as unknown as typeof fetch

    const { execute, forgetDeclaredInputs } = await import("../src/calls")
    forgetDeclaredInputs()
    const sel = { shape: "selection", id: "sel-1", seq: 5, root: "root-1", pool_refs: ["root-1", "unused-B"] }
    await execute({
      id: "run/tpl-1", kind: "run", pointer: {}, t: "",
      inputs: [{ shape: "inA", id: "impulse-A", seq: 2, text: "from-A" }],
      calls: [
        { shape: "step_a", pointer: { q: "{{ sig.in[0].text }}" } },
        { shape: "step_b", pointer: { msg: "{{ calls.0.output.val }}" } },
      ],
    }, sel, ["root-1", "impulse-A", "unused-B"])

    const written = sent.filter((p) => p.type === "record_write").map((p) => p.row)
    const outA = written.find((r) => r.shape === "outA")
    const outB = written.find((r) => r.shape === "outB")
    expect(outA?.input_refs).toContain("root-1")
    expect(outA?.input_refs).toContain("impulse-A")
    expect(outA?.input_refs).not.toContain("unused-B")
    expect(outB?.input_refs).toContain("root-1")
    expect(outB?.input_refs).not.toContain("unused-B")
  })

  test("leaf rhythm { target } schedules direct CALL/<target> with zero wrapper activity_template", async () => {
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      if (pointer.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "tools" }] } })
      return Response.json({ ok: true })
    }) as unknown as typeof fetch
    const { applicable } = await import("../src/applicable")
    const arm = { shape: "arm", id: "arm-1", seq: 1, role: "owner" }
    const rhythm = { shape: "rhythm", id: "rh-1", seq: 2, role: "owner", target: "trace_compile", every_rows: 60, weight: 8 }
    const cands = await applicable([arm, rhythm], [], Date.now(), { awaits: false, root: "arm-1", head: 100 })
    const leaf = cands.find((c) => c.id === "call/trace_compile")
    expect(leaf).toBeDefined()
    expect(leaf?.rhythm).toBe(true)
    expect(leaf?.weight).toBe(8)
  })

  test("declared shape_answers records array record_read as recordReadResult and posterior as posteriorResult", async () => {
    sent.length = 0
    let seq = 20
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      sent.push(pointer)
      if (pointer.type === "shapeDescriptions") {
        return Response.json({
          shape_inputs: { record_read: { type: "object" }, posterior: { type: "object" } },
          shape_answers: { record_read: "recordReadResult", posterior: "posteriorResult" },
        })
      }
      if (pointer.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "records-vessel" }] } })
      if (pointer.type === "record_write") return Response.json({ ...pointer.row, id: `w-${seq++}`, seq })
      if (pointer.type === "record_read") return Response.json([{ id: "r1", shape: "gap" }])
      if (pointer.type === "posterior") return Response.json({ at_seq: 50, posts: [{ cell: "c1", alpha: 2, beta: 1 }] })
      return Response.json({ ok: true })
    }) as unknown as typeof fetch

    const { execute, shapeAnswers, forgetDeclaredInputs } = await import("../src/calls")
    try {
      await shapeAnswers()
      const sel = { shape: "selection", id: "sel-2", seq: 10, root: "root-2", pool_refs: ["root-2"] }
      await execute({ id: "call/record_read", kind: "call", pointer: { type: "record_read", shape: "gap" }, calls: [], t: "" }, sel)
      await execute({ id: "call/posterior", kind: "call", pointer: { type: "posterior", cells: ["c1"], as_of_seq: 50 }, calls: [], t: "" }, sel)

      const written = sent.filter((p) => p.type === "record_write").map((p) => p.row)
      const rr = written.find((r) => r.shape === "recordReadResult")
      const pr = written.find((r) => r.shape === "posteriorResult")
      expect(rr?.count).toBe(1)
      expect(Array.isArray(rr?.rows)).toBe(true)
      expect(pr?.at_seq).toBe(50)
    } finally {
      forgetDeclaredInputs()
    }
  })

  test("PRODUCE reads expands answers_a_call to call-answer shapes present in pool", async () => {
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      if (pointer.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "described-shape-vessel" }] } })
      return Response.json({ ok: true })
    }) as unknown as typeof fetch
    const { applicable } = await import("../src/applicable")
    const ch = { shape: "channel", id: "ch1", seq: 1, role: "owner", calls: [] }
    const ansSchema = { shape: "shape_schema", id: "sc1", seq: 2, role: "owner", target: "answer", inputs: ["world_changed"], context: [{ answers_a_call: true, keep: true }] }
    const ask = { shape: "world_changed", id: "w1", seq: 3, role: "person", what: "check" }

    const before = await applicable([ch, ansSchema, ask], [], Date.now(), { root: "w1" })
    const ansBefore = before.find((c) => c.id === "produce/answer/ch1")
    expect(ansBefore?.reads).toEqual(["world_changed"])

    const fc = { shape: "fileContent", id: "fc1", seq: 4, role: "walk", call_id: "c1", input_refs: ["w1"] }
    const after = await applicable([ch, ansSchema, ask, fc], [], Date.now(), { root: "w1" })
    const ansAfter = after.find((c) => c.id === "produce/answer/ch1")
    expect(ansAfter?.reads).toContain("world_changed")
    expect(ansAfter?.reads).toContain("fileContent")
  })

  test("running a composed parent template marks its child template_ref ranOrDone in that episode", async () => {
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      if (pointer.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "tools" }] } })
      return Response.json({ ok: true })
    }) as unknown as typeof fetch
    const { applicable } = await import("../src/applicable")
    const ask = { shape: "world_changed", id: "w1", seq: 1, role: "person", what: "go" }
    const child = { shape: "activity_template", id: "tpl-child", seq: 2, role: "walk", sig: { in: ["world_changed"], out: ["fileContent"] }, calls: [{ shape: "fs_read", pointer: { path: "a" } }] }
    const parent = { shape: "activity_template", id: "tpl-parent", seq: 3, role: "walk", sig: { in: ["world_changed"], out: ["fileContent"] }, calls: [{ shape: "activity_template", pointer: { template_ref: "tpl-child" } }, { shape: "fs_read", pointer: { path: "b" } }] }
    const sel = { shape: "selection", id: "sel-p", seq: 4, role: "walk", root: "w1", a: "run/tpl-parent" }
    const childHop = { shape: "hop", id: "h-ch", seq: 5, role: "walk", phase: "ended", kind: "run", selection_ref: "sel-p", pointer_type: "activity_template", template_ref: "tpl-child", call_id: "c-ch" }
    const cands = await applicable([ask, child, parent, sel, childHop], [], Date.now(), { root: "w1" })
    expect(cands.map((c) => c.id)).not.toContain("run/tpl-parent")
    expect(cands.map((c) => c.id)).not.toContain("run/tpl-child")
  })

  test("[MUST-FAIL] declined request suppresses unscheduled RUN/<tpl> until external input arrives", async () => {
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      if (pointer.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "tools" }] } })
      return Response.json({ ok: true })
    }) as unknown as typeof fetch
    const { applicable } = await import("../src/applicable")
    const ask = { shape: "world_changed", id: "w1", seq: 1, role: "person", what: "check" }
    const tpl = { shape: "activity_template", id: "tpl-read", seq: 2, role: "walk", sig: { in: ["world_changed"], out: ["fileContent"] }, calls: [{ shape: "fs_read", pointer: { path: "/a" } }] }
    const beforeDecline = await applicable([ask, tpl], [], Date.now(), { root: "w1", awaits: false })
    expect(beforeDecline.map((c) => c.id)).toContain("run/tpl-read")
    const declined = { shape: "request", id: "req-none", seq: 5, role: "described", none: "already answered", root: "w1" }
    const quiet = await applicable([ask, tpl, declined], [], Date.now(), { root: "w1", awaits: false })
    expect(quiet.map((c) => c.id)).not.toContain("run/tpl-read")
    expect(quiet.map((c) => c.id)).toEqual(["wait-for"])

    const newAsk = { shape: "world_changed", id: "w2", seq: 8, role: "person", what: "follow-up" }
    const woken = await applicable([ask, tpl, declined, newAsk], [], Date.now(), { root: "w1", awaits: false })
    expect(woken.map((c) => c.id)).toContain("run/tpl-read")
  })

  test("[MUST-FAIL] newly minted composed template is ranOrDone when all constituent steps already completed on the root", async () => {
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      if (pointer.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "tools" }] } })
      return Response.json({ ok: true })
    }) as unknown as typeof fetch
    const { applicable } = await import("../src/applicable")
    const ask = { shape: "world_changed", id: "w1", seq: 1, role: "person", what: "go" }
    const tplA = { shape: "activity_template", id: "tpl-a", seq: 2, role: "walk", sig: { in: ["world_changed"], out: ["fileContent"] }, calls: [{ shape: "fs_read", pointer: { path: "a" } }] }
    const selA = { shape: "selection", id: "sel-a", seq: 3, role: "walk", root: "w1", a: "run/tpl-a" }
    const hAs = { shape: "hop", id: "h-as", seq: 4, role: "walk", phase: "started", kind: "run", selection_ref: "sel-a", call_id: "c-a", pointer_type: "fs_read", args: { path: "a" } }
    const hAe = { shape: "hop", id: "h-ae", seq: 5, role: "walk", phase: "ended", kind: "run", selection_ref: "sel-a", call_id: "c-a", output: { shape: "fileContent", content: "A" } }
    const selB = { shape: "selection", id: "sel-b", seq: 6, role: "walk", root: "w1", a: "run/ephemeral" }
    const hBs = { shape: "hop", id: "h-bs", seq: 7, role: "walk", phase: "started", kind: "run", selection_ref: "sel-b", call_id: "c-b", pointer_type: "fs_read", args: { path: "b" } }
    const hBe = { shape: "hop", id: "h-be", seq: 8, role: "walk", phase: "ended", kind: "run", selection_ref: "sel-b", call_id: "c-b", output: { shape: "fileContent", content: "B" } }
    const tplComp = { shape: "activity_template", id: "tpl-comp", seq: 9, role: "walk", sig: { in: ["world_changed"], out: ["fileContent"] }, calls: [{ shape: "activity_template", pointer: { template_ref: "tpl-a" } }, { shape: "fs_read", pointer: { path: "b" } }] }
    const cands = await applicable([ask, tplA, selA, hAs, hAe, selB, hBs, hBe, tplComp], [], Date.now(), { root: "w1" })
    expect(cands.map((c) => c.id)).not.toContain("run/tpl-comp")
  })

  test("[MUST-FAIL] topology_expansion skips request/gap, and earned projection schema sequences ahead of request/RUN with unboundIn $0 filtering and failure fallback", async () => {
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      if (pointer.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "v1" }] } })
      return Response.json({ ok: true })
    }) as unknown as typeof fetch
    const { applicable } = await import("../src/applicable")
    const ch = { shape: "channel", id: "ch1", seq: 1, role: "owner", calls: [{ pointer: { type: "llm_completion", model: "m1" } }] }
    const reqGapSchema = { shape: "shape_schema", id: "ss-req-gap", seq: 2, role: "owner", target: "request", variant: "gap", inputs: ["gap"], schema: { type: "object" } }
    const openSchema = { shape: "shape_schema", id: "ss-open", seq: 3, role: "owner", target: "shape_schema", variant: "open", inputs: [{ shape: "gap", latest_by: "gap_id", where: { status: "open", category: "topology_expansion" } }], schema: { type: "object" } }
    const topGap = { shape: "gap", id: "g-top", seq: 4, role: "detector", gap_id: "topology:superposed:world_changed", status: "open", category: "topology_expansion", walkable: true }
    const topCands = await applicable([ch, reqGapSchema, openSchema, topGap], [], Date.now(), { root: "g-top" })
    expect(topCands.map((c) => c.id)).toContain("produce/shape_schema/open/ch1")
    expect(topCands.map((c) => c.id)).not.toContain("produce/request/gap/ch1")

    // Earned coined schemas collapse into ONE conditional produce/interpolate/<input>/<ch> competing with request & RUN (zero openProjectionTargets lock)
    const reqSchema = { shape: "shape_schema", id: "ss-req", seq: 5, role: "owner", target: "request", inputs: ["world_changed"], schema: { type: "object" } }
    const projSchema = { shape: "shape_schema", id: "ss-proj", seq: 6, role: "described", target: "wc_proj", inputs: ["world_changed"], schema: { type: "object", properties: { dir_1: { type: "string" }, wal_1: { type: "string" } } } }
    const projSchema2 = { shape: "shape_schema", id: "ss-proj-2", seq: 6.5, role: "described", target: "wc_other", inputs: ["world_changed"], schema: { type: "object", properties: { coord: { type: "string" } } } }
    const tplArch = { shape: "activity_template", id: "tpl-arch", seq: 7, role: "walk", sig: { in: ["wc_proj"], out: ["fileContent"] }, calls: [{ shape: "fs_read", pointer: { path: "{{ sig.in[0].dir_1 }}/package.json" } }] }
    const tplGov = { shape: "activity_template", id: "tpl-gov", seq: 8, role: "walk", sig: { in: ["wc_proj"], out: ["recordSummary"] }, calls: [{ shape: "record_summary", pointer: { shape: "{{ sig.in[0].wal_1 }}" } }] }
    const tplOldUnparam = { shape: "activity_template", id: "tpl-old", seq: 9, role: "walk", sig: { in: ["world_changed"], out: ["recordSummary"] }, calls: [{ shape: "record_summary", pointer: { shape: "rhythm" } }] }
    const ask = { shape: "world_changed", id: "w-ask", seq: 10, role: "person", what: "Inspect /vessels/horizon-vessel" }

    // Tick 1: ONE multi-shape produce/interpolate/world_changed/ch1 sequences ahead of request and RUN (no separate produce/wc_proj or produce/wc_other)
    const t1 = await applicable([ch, reqSchema, projSchema, projSchema2, tplArch, tplGov, tplOldUnparam, ask], [], Date.now(), { root: "w-ask" })
    expect(t1.map((c) => c.id)).toEqual(["produce/interpolate/world_changed/ch1"])
    expect(t1.find((c) => c.id === "produce/interpolate/world_changed/ch1")?.targets).toEqual(["wc_other", "wc_proj"])

    // Tick 2: interpolate ended and wrote wc_proj with dir_1 only -> tplArch runs, tplGov skipped by unboundIn, interpolate does not re-run
    const sProj = { shape: "selection", id: "sel-proj", seq: 11, role: "walk", root: "w-ask", a: "produce/interpolate/world_changed/ch1" }
    const hProj = { shape: "hop", id: "h-proj", seq: 12, role: "walk", phase: "ended", kind: "produce", selection_ref: "sel-proj", call_id: "c-p" }
    const projRow = { shape: "wc_proj", id: "row-proj", seq: 13, role: "described", root: "w-ask", selection_ref: "sel-proj", dir_1: "/vessels/horizon-vessel", input_refs: ["w-ask"] }
    const t2 = await applicable([ch, reqSchema, projSchema, projSchema2, tplArch, tplGov, tplOldUnparam, ask, sProj, hProj, projRow], [], Date.now(), { root: "w-ask" })
    expect(t2.map((c) => c.id)).toContain("run/tpl-arch")
    expect(t2.map((c) => c.id)).not.toContain("run/tpl-gov")
    expect(t2.map((c) => c.id)).not.toContain("produce/interpolate/world_changed/ch1")

    // Failure fallback: if produce/interpolate fails on ch1, ch1 is suppressed while sibling ch2 remains available until ch2 ends or fails
    const ch2 = { shape: "channel", id: "ch2", seq: 1, role: "owner", calls: [{ pointer: { type: "llm_completion", model: "m2" } }] }
    const fProj = { shape: "failure", id: "f-proj", seq: 14, role: "walk", selection_ref: "sel-proj", status: 422, blames: "request" }
    const tFail = await applicable([ch, reqSchema, projSchema, ask, sProj, fProj], [], Date.now(), { root: "w-ask" })
    expect(tFail.map((c) => c.id)).toContain("produce/request/ch1")
    expect(tFail.map((c) => c.id)).not.toContain("produce/interpolate/world_changed/ch1")
    const tFailSibling = await applicable([ch, ch2, reqSchema, projSchema, ask, sProj, fProj], [], Date.now(), { root: "w-ask" })
    expect(tFailSibling.map((c) => c.id)).not.toContain("produce/interpolate/world_changed/ch1")
    expect(tFailSibling.map((c) => c.id)).toContain("produce/interpolate/world_changed/ch2")
    const sProj2 = { shape: "selection", id: "sel-proj-2", seq: 15, role: "walk", root: "w-ask", a: "produce/interpolate/world_changed/ch2" }
    const hProj2 = { shape: "hop", id: "h-proj-2", seq: 16, role: "walk", phase: "ended", kind: "produce", selection_ref: "sel-proj-2", call_id: "c-p2" }
    const tEnded2 = await applicable([ch, ch2, reqSchema, projSchema, ask, sProj, fProj, sProj2, hProj2], [], Date.now(), { root: "w-ask" })
    expect(tEnded2.map((c) => c.id)).not.toContain("produce/interpolate/world_changed/ch2")
  })

  test("[MUST-FAIL] tick-1 answer defers when request is ready (even after projection) and multi-tuple inputTuplesOf steps sequentially", async () => {
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      if (pointer.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "v1" }] } })
      return Response.json({ ok: true })
    }) as unknown as typeof fetch
    const { applicable } = await import("../src/applicable")
    const ch = { shape: "channel", id: "ch1", seq: 1, role: "owner", calls: [{ pointer: { type: "llm_completion", model: "m1" } }] }
    const reqSchema = { shape: "shape_schema", id: "ss-req", seq: 2, role: "owner", target: "request", inputs: ["world_changed"], schema: { type: "object" } }
    const ansSchema = { shape: "shape_schema", id: "ss-ans", seq: 3, role: "owner", target: "answer", inputs: ["world_changed"], context: [{ answers_a_call: true }], schema: { type: "object" } }
    const projSchema = { shape: "shape_schema", id: "ss-proj", seq: 4, role: "described", target: "vessel_proj", inputs: ["world_changed"], schema: { type: "object", properties: { dir: { type: "string" } } } }
    const tplArch = { shape: "activity_template", id: "tpl-arch", seq: 5, role: "walk", sig: { in: ["vessel_proj"], out: ["fileContent"] }, calls: [{ shape: "fs_read", pointer: { path: "{{ sig.in[0].dir }}/package.json" } }] }
    const tplGov = { shape: "activity_template", id: "tpl-gov", seq: 7, role: "walk", sig: { in: ["world_changed"], out: ["recordReadResult"] }, calls: [{ shape: "record_read", pointer: { shape: "rhythm" } }] }
    const ask = { shape: "world_changed", id: "w-1", seq: 8, role: "person", what: "Compare two vessels" }

    // Tick 1 without projection schema: answer is deferred because request is ready and no observation exists
    const t0 = await applicable([ch, reqSchema, ansSchema, ask], [], Date.now(), { root: "w-1" })
    expect(t0.map((c) => c.id)).toContain("produce/request/ch1")
    expect(t0.map((c) => c.id)).not.toContain("produce/answer/ch1")

    // Unexecuted callable request does NOT unblock answer, while a declined request DOES unblock answer
    const reqCallable = { shape: "request", id: "req-c", seq: 9, role: "described", root: "w-1", pointer: { type: "fs_read", path: "/a" } }
    const tCallReq = await applicable([ch, reqSchema, ansSchema, ask, reqCallable], [], Date.now(), { root: "w-1" })
    expect(tCallReq.map((c) => c.id)).toContain("call/fs_read")
    expect(tCallReq.map((c) => c.id)).not.toContain("produce/answer/ch1")
    const reqDeclined = { shape: "request", id: "req-d", seq: 10, role: "described", root: "w-1", none: "no tool needed" }
    const tDecReq = await applicable([ch, reqSchema, ansSchema, ask, reqDeclined], [], Date.now(), { root: "w-1" })
    expect(tDecReq.map((c) => c.id)).toContain("produce/answer/ch1")

    // After projection emits 2 items:
    // - answer is STILL deferred (bare projection is not an observation)
    // - tplGov stays eligible by pure set-inclusion
    // - tplArch selects p-1 first
    const sProj = { shape: "selection", id: "sel-p", seq: 9, role: "walk", root: "w-1", a: "produce/vessel_proj/ch1" }
    const hProj = { shape: "hop", id: "h-p", seq: 10, role: "walk", phase: "ended", kind: "produce", selection_ref: "sel-p", call_id: "cp" }
    const p1 = { shape: "vessel_proj", id: "p-1", seq: 11, role: "described", root: "w-1", selection_ref: "sel-p", dir: "/vessels/a", input_refs: ["w-1"] }
    const p2 = { shape: "vessel_proj", id: "p-2", seq: 12, role: "described", root: "w-1", selection_ref: "sel-p", dir: "/vessels/b", input_refs: ["w-1"] }
    const t2 = await applicable([ch, reqSchema, ansSchema, projSchema, tplArch, tplGov, ask, sProj, hProj, p1, p2], [], Date.now(), { root: "w-1" })
    expect(t2.map((c) => c.id)).not.toContain("produce/answer/ch1")
    expect(t2.map((c) => c.id)).toContain("run/tpl-gov")
    const run1 = t2.find((c) => c.id === "run/tpl-arch")
    expect(run1?.consumed_refs).toEqual(["p-1"])

    // After tplArch runs on p-1, answer stays deferred until request { none } AND tplArch advances to p-2
    const sR1 = { shape: "selection", id: "sel-r1", seq: 14, role: "walk", root: "w-1", a: "run/tpl-arch", input_refs: ["p-1"] }
    const fc1 = { shape: "fileContent", id: "fc-1", seq: 15, role: "walk", root: "w-1", selection_ref: "sel-r1", call_id: "c-r1", input_refs: ["w-1", "p-1"] }
    const t3 = await applicable([ch, reqSchema, ansSchema, projSchema, tplArch, tplGov, ask, sProj, hProj, p1, p2, sR1, fc1], [], Date.now(), { root: "w-1" })
    expect(t3.map((c) => c.id)).not.toContain("produce/answer/ch1")
    const run2 = t3.find((c) => c.id === "run/tpl-arch")
    expect(run2?.consumed_refs).toEqual(["p-2"])

    // After tplArch runs on p-2, tplArch is done; request { none } unlocks produce/answer
    const sR2 = { shape: "selection", id: "sel-r2", seq: 16, role: "walk", root: "w-1", a: "run/tpl-arch", input_refs: ["p-2"] }
    const fc2 = { shape: "fileContent", id: "fc-2", seq: 17, role: "walk", root: "w-1", selection_ref: "sel-r2", call_id: "c-r2", input_refs: ["w-1", "p-2"] }
    const t4 = await applicable([ch, reqSchema, ansSchema, projSchema, tplArch, tplGov, ask, sProj, hProj, p1, p2, sR1, fc1, sR2, fc2], [], Date.now(), { root: "w-1" })
    expect(t4.map((c) => c.id)).not.toContain("run/tpl-arch")
    expect(t4.map((c) => c.id)).not.toContain("produce/answer/ch1")
    const reqDone = { shape: "request", id: "req-done", seq: 18, role: "described", root: "w-1", none: "both observed" }
    const t5 = await applicable([ch, reqSchema, ansSchema, projSchema, tplArch, tplGov, ask, sProj, hProj, p1, p2, sR1, fc1, sR2, fc2, reqDone], [], Date.now(), { root: "w-1" })
    expect(t5.map((c) => c.id)).toContain("produce/answer/ch1")
    expect(t5.map((c) => c.id)).not.toContain("produce/request/ch1")
  })

  test("[MUST-FAIL] multi-hop goalVectorOf propagates through activity_template + shape_schema, saturates present shapes, and places cat before asker", async () => {
    const { choices, goalVectorOf } = await import("../src/loop")
    const ask = { shape: "world_changed", id: "w-g", seq: 1, role: "person" }
    const outSchema = { shape: "shape_schema", id: "ss-out", seq: 2, role: "owner", target: "outcome", evidence: [{ shape: "answer" }] }
    const ansSchema = { shape: "shape_schema", id: "ss-ans", seq: 3, role: "owner", target: "answer", inputs: ["world_changed"], context: [{ answers_a_call: true }, "hop", "failure"] }
    const tpl = { shape: "activity_template", id: "tpl-g", seq: 4, role: "walk", sig: { in: ["vessel_proj"], out: ["fileContent"] }, calls: [] }
    const gBefore = goalVectorOf(ask, [outSchema, ansSchema, tpl], [ask])
    expect(gBefore.answer).toBe(1)
    expect(gBefore.fileContent).toBeCloseTo(0.6, 5)
    expect(gBefore.vessel_proj).toBeCloseTo(0.42, 5)
    expect(gBefore.hop).toBeUndefined()
    expect(gBefore.failure).toBeUndefined()
    const gAfter = goalVectorOf(ask, [outSchema, ansSchema, tpl], [ask, { shape: "fileContent", id: "fc-1", seq: 5 }])
    expect(gAfter.fileContent).toBeCloseTo(0.6, 5)
    const freshCoined = { shape: "shape_schema", id: "ss-fresh", seq: 5, role: "described", target: "vessel_proj", inputs: ["world_changed"] }
    expect(goalVectorOf(ask, [outSchema, ansSchema, freshCoined], [ask]).vessel_proj).toBe(1)

    // cat:<category> appears before asker:<role> (asker stays last)
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      if (pointer.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "v1" }] } })
      return Response.json({ ok: true })
    }) as unknown as typeof fetch
    const gap = { shape: "gap", id: "g-1", seq: 1, role: "detector", category: "topology_expansion", status: "open" }
    const ch = { shape: "channel", id: "ch1", seq: 2, role: "owner", calls: [] }
    const openSch = { shape: "shape_schema", id: "ss-open", seq: 3, role: "owner", target: "shape_schema", variant: "open", inputs: ["gap"] }
    const opts = await choices([ch, openSch], [{ root: gap, rows: [gap] }], Date.now())
    const opt = opts.find((o) => o.cand.id === "produce/shape_schema/open/ch1")
    expect(opt?.context.slice(-2)).toEqual(["cat:topology_expansion", "asker:detector"])
    expect(opt?.out).toEqual(["shape_schema"])

    // Positive epExtraShapes tags RUN/<tpl> context when a projection row is present
    const askP = { shape: "world_changed", id: "w-d", seq: 10, role: "person", what: "check vessel" }
    const projSch = { shape: "shape_schema", id: "ss-vp", seq: 11, role: "described", target: "vessel_proj", inputs: ["world_changed"] }
    const tplGov = { shape: "activity_template", id: "tpl-gov-d", seq: 12, role: "walk", sig: { in: ["world_changed"], out: ["recordReadResult"] }, calls: [{ shape: "record_read", pointer: { shape: "rhythm" } }] }
    const projRow = { shape: "vessel_proj", id: "vp-1", seq: 13, role: "described", root: "w-d", dir: "/vessels/a", input_refs: ["w-d"] }
    const optsP = await choices([ch, projSch, tplGov], [{ root: askP, rows: [askP, projRow] }], Date.now())
    const runOpt = optsP.find((o) => o.cand.id === "run/tpl-gov-d")
    expect(runOpt?.context).toEqual(["vessel_proj", "world_changed", "asker:person"])
  })

  test("[MUST-FAIL] ungraded terminal answer rests in wait-for, and outcome r=0 wakes request/RUN while deferring answer until post-rejection observation", async () => {
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      if (pointer.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "v1" }] } })
      return Response.json({ ok: true })
    }) as unknown as typeof fetch
    const { applicable } = await import("../src/applicable")
    const ch = { shape: "channel", id: "ch1", seq: 1, role: "owner", calls: [{ pointer: { type: "llm_completion", model: "m1" } }] }
    const reqSchema = { shape: "shape_schema", id: "ss-req", seq: 2, role: "owner", target: "request", inputs: ["world_changed"], context: [{ answers_a_call: true }, "answer", "outcome", "hop", "failure"] }
    const ansSchema = { shape: "shape_schema", id: "ss-ans", seq: 3, role: "owner", target: "answer", inputs: ["world_changed"], context: [{ answers_a_call: true }, "answer", "outcome", "hop", "failure"] }
    const outSchema = { shape: "shape_schema", id: "ss-out", seq: 4, role: "owner", target: "outcome", inputs: ["world_changed"], context: ["answer", "due"] }
    const projSchema = { shape: "shape_schema", id: "ss-proj", seq: 5, role: "described", target: "vessel_proj", inputs: ["world_changed"], schema: { type: "object", properties: { dir: { type: "string" } } } }
    const tpl = { shape: "activity_template", id: "tpl-v", seq: 6, role: "walk", sig: { in: ["vessel_proj"], out: ["fileContent"] }, calls: [{ shape: "fs_read", pointer: { path: "{{ sig.in[0].dir }}/package.json" } }] }
    const ask = { shape: "world_changed", id: "w-tr", seq: 10, role: "person", what: "Inspect vessels" }
    const sProj = { shape: "selection", id: "sel-p", seq: 11, role: "walk", root: "w-tr", a: "produce/vessel_proj/ch1" }
    const hProj = { shape: "hop", id: "h-p", seq: 12, role: "walk", phase: "ended", kind: "produce", selection_ref: "sel-p", call_id: "cp" }
    const p1 = { shape: "vessel_proj", id: "p-1", seq: 13, role: "described", root: "w-tr", selection_ref: "sel-p", dir: "/vessels/a", input_refs: ["w-tr"] }
    const p2 = { shape: "vessel_proj", id: "p-2", seq: 14, role: "described", root: "w-tr", selection_ref: "sel-p", dir: "/vessels/b", input_refs: ["w-tr"] }
    const sR1 = { shape: "selection", id: "sel-r1", seq: 15, role: "walk", root: "w-tr", a: "run/tpl-v", input_refs: ["p-1"] }
    const fc1 = { shape: "fileContent", id: "fc-1", seq: 16, role: "walk", root: "w-tr", selection_ref: "sel-r1", call_id: "c-r1", input_refs: ["w-tr", "p-1"] }
    const sAns1 = { shape: "selection", id: "sel-a1", seq: 17, role: "walk", root: "w-tr", a: "produce/answer/ch1" }
    const ans1 = { shape: "answer", id: "ans-1", seq: 18, role: "described", root: "w-tr", selection_ref: "sel-a1", text: "Only vessel a", input_refs: ["w-tr", "fc-1"] }
    const hAns1 = { shape: "hop", id: "h-a1", seq: 19, role: "walk", phase: "ended", kind: "produce", selection_ref: "sel-a1", call_id: "ca1" }

    // Transition #1: ungraded terminal answer holds request, interpolation, and unscheduled RUN (resting in wait-for) AND pauses stall clock
    const rest = await applicable([ch, reqSchema, ansSchema, projSchema, tpl, ask, sProj, hProj, p1, p2, sR1, fc1, sAns1, ans1, hAns1], [], Date.now(), { root: "w-tr", awaits: false })
    expect(rest.map((c) => c.id)).toEqual(["wait-for"])
    const { stalls } = await import("../src/loop")
    const stallRule = { shape: "stall_rule", id: "sr-1", seq: 1, role: "owner", after_rows: 50, ends_after: 3 }
    const stallRows = stalls([stallRule], [{ root: ask, rows: [ask, sAns1, ans1, hAns1] }], [], 500, Date.now())
    expect(stallRows).toEqual([])

    // Outcome schema remains eligible when judgeable on an ungraded answer
    const withOut = await applicable([ch, reqSchema, ansSchema, outSchema, ask, sAns1, ans1, hAns1], [], Date.now(), { root: "w-tr" })
    expect(withOut.map((c) => c.id)).toContain("produce/outcome/ch1")
    expect(withOut.map((c) => c.id)).not.toContain("produce/request/ch1")

    // An answer with next_act OR a follow-up world_changed wakes produce/request
    const ansInterim = { ...ans1, next_act: { tool: "fs_read", target: "/vessels/b" } }
    const interimCands = await applicable([ch, reqSchema, ansSchema, ask, sR1, fc1, sAns1, ansInterim, hAns1], [], Date.now(), { root: "w-tr" })
    expect(interimCands.map((c) => c.id)).toContain("produce/request/ch1")
    const followUp = { shape: "world_changed", id: "w-follow", seq: 20, role: "person", what: "Also check b", input_refs: ["ans-1"] }
    const followCands = await applicable([ch, reqSchema, ansSchema, ask, sR1, fc1, sAns1, ans1, hAns1, followUp], [], Date.now(), { root: "w-tr" })
    expect(followCands.map((c) => c.id)).toContain("produce/request/ch1")

    // Transition #2: outcome { r: 0 } clears pre-r:0 declined request, wakes request + unrun RUN/<tpl>, and defers answer until post-r:0 observation
    const oldDecline = { shape: "request", id: "req-old-none", seq: 16.5, role: "described", root: "w-tr", none: "done" }
    const r0 = { shape: "outcome", id: "out-0", seq: 21, role: "person", r: 0, input_refs: ["w-tr", "ans-1"] }
    const afterR0 = await applicable([ch, reqSchema, ansSchema, projSchema, tpl, ask, sProj, hProj, p1, p2, sR1, fc1, oldDecline, sAns1, ans1, hAns1, r0], [], Date.now(), { root: "w-tr" })
    expect(afterR0.map((c) => c.id)).toContain("produce/request/ch1")
    expect(afterR0.map((c) => c.id)).toContain("run/tpl-v")
    expect(afterR0.map((c) => c.id)).not.toContain("produce/answer/ch1")

    // New tool observation after r=0 keeps produce/answer deferred until post-r:0 request { none } confirms completion
    const fc2 = { shape: "fileContent", id: "fc-2", seq: 22, role: "walk", root: "w-tr", call_id: "c-r2", input_refs: ["w-tr", "p-2"] }
    const afterObs = await applicable([ch, reqSchema, ansSchema, ask, sR1, fc1, sAns1, ans1, hAns1, r0, fc2], [], Date.now(), { root: "w-tr" })
    expect(afterObs.map((c) => c.id)).not.toContain("produce/answer/ch1")
    expect(afterObs.map((c) => c.id)).toContain("produce/request/ch1")

    // A post-r:0 declined request ("none") unlocks produce/answer
    const newDecline = { shape: "request", id: "req-new-none", seq: 23, role: "described", root: "w-tr", none: "all data already in context" }
    const afterNewDecline = await applicable([ch, reqSchema, ansSchema, ask, sR1, fc1, sAns1, ans1, hAns1, r0, fc2, newDecline], [], Date.now(), { root: "w-tr" })
    expect(afterNewDecline.map((c) => c.id)).toContain("produce/answer/ch1")
    expect(afterNewDecline.map((c) => c.id)).not.toContain("produce/request/ch1")
  })

  test("[MUST-FAIL] 3-step cold walk never unlocks produce/answer before request { none } and never penalizes step 2/3", async () => {
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      if (pointer.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "v1" }] } })
      return Response.json({ ok: true })
    }) as unknown as typeof fetch
    const { applicable } = await import("../src/applicable")
    const ch = { shape: "channel", id: "ch1", seq: 1, role: "owner", calls: [{ pointer: { type: "llm_completion", model: "m1" } }] }
    const reqSchema = { shape: "shape_schema", id: "ss-req", seq: 2, role: "owner", target: "request", inputs: ["world_changed"], context: [{ answers_a_call: true }] }
    const ansSchema = { shape: "shape_schema", id: "ss-ans", seq: 3, role: "owner", target: "answer", inputs: ["world_changed"], context: [{ answers_a_call: true }] }
    const ask = { shape: "world_changed", id: "w-cold", seq: 10, role: "person", what: "Make soup" }
    const pool: any[] = [ch, reqSchema, ansSchema, ask]
    let seq = 10
    for (const step of ["chop_aromatics", "sweat_in_fat", "simmer_liquid"]) {
      const beforeReq = await applicable(pool, [], Date.now(), { root: ask.id })
      expect(beforeReq.map((c) => c.id)).toContain("produce/request/ch1")
      expect(beforeReq.map((c) => c.id)).not.toContain("produce/answer/ch1")

      const sReq = { shape: "selection", id: `sr-${step}`, seq: ++seq, role: "walk", root: ask.id, a: "produce/request/ch1" }
      const req = { shape: "request", id: `req-${step}`, seq: ++seq, role: "described", root: ask.id, selection_ref: sReq.id, pointer: { type: step } }
      const hReq = { shape: "hop", id: `hr-${step}`, seq: ++seq, role: "walk", phase: "ended", kind: "produce", selection_ref: sReq.id, call_id: `cr-${step}` }
      pool.push(sReq, req, hReq)

      const beforeCall = await applicable(pool, [], Date.now(), { root: ask.id })
      expect(beforeCall.map((c) => c.id)).toContain(`call/${step}`)
      expect(beforeCall.map((c) => c.id)).not.toContain("produce/answer/ch1")

      const sCall = { shape: "selection", id: `sc-${step}`, seq: ++seq, role: "walk", root: ask.id, a: `call/${step}`, from: req.id }
      const hCall = { shape: "hop", id: `hc-${step}`, seq: ++seq, role: "walk", phase: "ended", kind: "call", selection_ref: sCall.id, call_id: `cc-${step}` }
      const out = { shape: `${step}Out`, id: `out-${step}`, seq: ++seq, role: "walk", root: ask.id, selection_ref: sCall.id, call_id: `cc-${step}` }
      pool.push(sCall, hCall, out)
    }
    const sNone = { shape: "selection", id: "sr-none", seq: ++seq, role: "walk", root: ask.id, a: "produce/request/ch1" }
    const reqNone = { shape: "request", id: "req-none", seq: ++seq, role: "described", root: ask.id, selection_ref: sNone.id, none: "all steps complete" }
    const hNone = { shape: "hop", id: "hr-none", seq: ++seq, role: "walk", phase: "ended", kind: "produce", selection_ref: sNone.id, call_id: "cr-none" }
    pool.push(sNone, reqNone, hNone)

    const readyAns = await applicable(pool, [], Date.now(), { root: ask.id })
    expect(readyAns.map((c) => c.id)).toEqual(["produce/answer/ch1"])
  })

  test("[MUST-FAIL] Stage-2 channel thompsonDraw explores untried siblings, prefers faster channels by ms, and replays selectionRow identically", async () => {
    const { choose, selectionRow } = await import("../src/loop")
    const optFast = {
      root: "w-1",
      cand: { id: "produce/request/ch-fast", kind: "produce", pointer: { type: "request", via_ref: "ch-fast" }, calls: [], t: "" },
      context: ["world_changed", "asker:person"],
      cell: "produce/request/ch-fast|world_changed,asker:person",
      pool: [],
      skipped: [],
    }
    const optSlow = {
      root: "w-1",
      cand: { id: "produce/request/ch-slow", kind: "produce", pointer: { type: "request", via_ref: "ch-slow" }, calls: [], t: "" },
      context: ["world_changed", "asker:person"],
      cell: "produce/request/ch-slow|world_changed,asker:person",
      pool: [],
      skipped: [],
    }
    const opts = [optSlow, optFast]

    // 1. Untried Beta(1, 1) sibling gets explored (>15%) against Beta(2.4, 1) instead of 0% IDS lock-in
    let fastUntried = 0
    for (let s = 1; s <= 200; s++) {
      if (choose(s * 977 + 7, opts as any, [{ alpha: 2.4, beta: 1 }, { alpha: 1, beta: 1 }]) === 1) fastUntried++
    }
    expect(fastUntried / 200).toBeGreaterThan(0.15)

    // 2. Once both channels have measured hop durations (135s vs 8s), fast channel wins >80% and replays from selectionRow alone
    const posts = [{ alpha: 2.4, beta: 1, ms: 135_000 }, { alpha: 2.4, beta: 1, ms: 8_000 }]
    let fastTimed = 0
    for (let s = 1; s <= 100; s++) {
      const seed = (s * 1319 + 17) >>> 0
      const i = choose(seed, opts as any, posts)
      if (i === 1) fastTimed++
      const row = selectionRow("treated", opts as any, { at_seq: 10, posts }, seed, i, { episodes_ms: 1, episodes_reads: 1, choices_ms: 1, posterior_ms: 1, posterior_reads: 1, draw_ms: 1, cands: 2, cells: 2 }) as any
      const replayed = choose(row.seed, row.cands, row.posts)
      expect(replayed).toBe(i)
    }
    expect(fastTimed / 100).toBeGreaterThan(0.8)

    // 3. boostsOf preserves 2.0 boost on produce/interpolate for a newly coined target s2 even when psi only holds superseded s1
    const { boostsOf } = await import("../src/loop")
    const askRoot = { shape: "world_changed", id: "w-sup", seq: 1, role: "person" }
    const s1 = { shape: "shape_schema", id: "ss-1", seq: 2, role: "described", target: "old_coord", inputs: ["world_changed"] }
    const s2 = { shape: "shape_schema", id: "ss-2", seq: 3, role: "described", target: "new_coord", supersedes: "old_coord", inputs: ["world_changed"] }
    const bSup = boostsOf(
      [{ root: askRoot.id, out: ["old_coord", "new_coord"] }],
      [{ alpha: 2, beta: 1, psi: { old_coord: 1 } }],
      [{ root: askRoot as any }],
      [s1 as any, s2 as any],
    )!
    expect(bSup[0]).toBeCloseTo(2.0, 5)
  })

  test("[MUST-FAIL] invalid legacy described schemas on bookkeeping/tool/gap/hex or shared-only inputs produce 0 interpolateCands and never veto produce/request", async () => {
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      if (pointer.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "v1" }] } })
      return Response.json({ ok: true })
    }) as unknown as typeof fetch
    const { applicable } = await import("../src/applicable")
    const ch = { shape: "channel", id: "ch1", seq: 1, role: "owner", calls: [{ pointer: { type: "llm_completion", model: "m1" } }] }
    const reqGap = { shape: "shape_schema", id: "ss-req-gap", seq: 2, role: "owner", target: "request", variant: "gap", inputs: ["gap"] }
    const badSchemas = [
      { shape: "shape_schema", id: "ss-hop", seq: 3, role: "described", target: "hop_execution_lane", inputs: ["hop"] },
      { shape: "shape_schema", id: "ss-sel", seq: 4, role: "described", target: "selection_strand_digest", inputs: ["selection"] },
      { shape: "shape_schema", id: "ss-tpl", seq: 5, role: "described", target: "activity_template_lane", inputs: ["activity_template"] },
      { shape: "shape_schema", id: "ss-gap", seq: 6, role: "described", target: "unscoped_triage", inputs: [{ shape: "gap" }] },
      { shape: "shape_schema", id: "ss-hex", seq: 7, role: "described", target: "hex_lane", inputs: ["6aa83b8971f493d126807fb2613e0c9b926320b55a67e6d85e39761e10fbb2bf"] },
      { shape: "shape_schema", id: "ss-llm", seq: 8, role: "described", target: "llm_completion", inputs: ["world_changed"] },
    ]
    const gap = { shape: "gap", id: "g-repo-1", seq: 10, role: "detector", gap_id: "pull-sync-test-regression-local-tools-vessel", status: "open", repo: "local-tools-vessel" }
    const sel = { shape: "selection", id: "sel-prev", seq: 11, role: "walk", root: gap.id, a: "produce/interpolate/hop/ch1" }
    const hop = { shape: "hop", id: "hop-prev", seq: 12, role: "walk", phase: "ended", kind: "produce", selection_ref: sel.id, call_id: "c1" }
    const tpl = { shape: "activity_template", id: "tpl-shared", seq: 13, role: "walk", sig: { in: ["world_changed"], out: ["fileContent"] }, calls: [] }
    const cands = await applicable([ch, reqGap, ...badSchemas, tpl, gap, sel, hop], [], Date.now(), { root: gap.id, shared: new Set([ch.id, reqGap.id, ...badSchemas.map((s) => s.id), tpl.id]) })
    expect(cands.some((c) => c.id.startsWith("produce/interpolate/"))).toBe(false)
    expect(cands.map((c) => c.id)).toContain("produce/request/gap/ch1")
  })

  test("[MUST-FAIL] unserved llm_completion quiesces produce/* to wait-for, 502 callee outage pauses stall clock, and local rhythms skip federated @peer vessels", async () => {
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      if (pointer.type === "vesselCapability") {
        if (pointer.shape === "llm_completion") return Response.json({ content: { vessels: [] } })
        if (pointer.shape === "surface_watch") return Response.json({ content: { vessels: [{ vesselId: "human-surface-vessel" }, { vesselId: "human-surface-vessel@syzygy-hub" }] } })
        return Response.json({ content: { vessels: [{ vesselId: "v1" }] } })
      }
      return Response.json({ ok: true })
    }) as unknown as typeof fetch
    const { applicable } = await import("../src/applicable")
    const { stalls } = await import("../src/loop")
    const ch = { shape: "channel", id: "ch1", seq: 1, role: "owner", calls: [{ pointer: { type: "llm_completion", model: "m1" } }] }
    const reqSchema = { shape: "shape_schema", id: "ss-req", seq: 2, role: "owner", target: "request", inputs: ["world_changed"] }
    const ask = { shape: "world_changed", id: "w-outage", seq: 3, role: "person", what: "check" }
    const cands = await applicable([ch, reqSchema, ask], [], Date.now(), { root: ask.id, awaits: false })
    expect(cands.map((c) => c.id)).toEqual(["wait-for"])

    const arm = { shape: "arm", id: "arm-1", seq: 1, role: "owner", arm: "treated", as_of_seq: 1 }
    const rhy = { shape: "rhythm", id: "rhy-sw", seq: 2, role: "owner", target: "surface_watch", every_rows: 1 }
    const rhyCands = await applicable([arm, rhy], [], Date.now(), { root: arm.id, awaits: false, head: 100 })
    expect(rhyCands.map((c) => c.id)).toContain("call/surface_watch")
    expect(rhyCands.some((c) => c.id.includes("@syzygy-hub"))).toBe(false)

    const stallRule = { shape: "stall_rule", id: "sr-1", seq: 1, role: "owner", after_rows: 50, ends_after: 2 }
    const s1 = { shape: "selection", id: "sel-1", seq: 4, role: "walk", root: ask.id, a: "produce/request/ch1" }
    const f502 = { shape: "failure", id: "f-502", seq: 5, role: "walk", root: ask.id, selection_ref: s1.id, status: 502, blames: "callee" }
    expect(stalls([stallRule], [{ root: ask, rows: [ask, s1, f502] }], [], 500, Date.now())).toEqual([])
  })

  test("[MUST-FAIL] passive exposure row does not wake answered, declined, or no_progress-stalled person roots, and detector novelty roots gate uiViewState/uiView_write", async () => {
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      if (pointer.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "v1" }] } })
      return Response.json({ ok: true })
    }) as unknown as typeof fetch
    const { applicable } = await import("../src/applicable")
    const ch = { shape: "channel", id: "ch1", seq: 1, role: "owner", calls: [{ pointer: { type: "llm_completion", model: "m1" } }] }
    const reqSchema = { shape: "shape_schema", id: "ss-req", seq: 2, role: "owner", target: "request", inputs: ["world_changed"] }
    const ansSchema = { shape: "shape_schema", id: "ss-ans", seq: 3, role: "owner", target: "answer", inputs: ["world_changed"] }
    const ask = { shape: "world_changed", id: "w-person", seq: 4, role: "person", what: "explain" }
    const reqDecl = { shape: "request", id: "rq-1", seq: 5, role: "described", root: ask.id, none: "answered" }
    const ans = { shape: "answer", id: "ans-1", seq: 6, role: "described", root: ask.id, text: "done", input_refs: [ask.id] }
    const exp = { shape: "exposure", id: "exp-1", seq: 7, role: "person", shown: [{ id: ans.id, shape: "answer" }], input_refs: [ask.id, ans.id] }

    const answeredCands = await applicable([ch, reqSchema, ansSchema, ask, reqDecl, ans, exp], [], Date.now(), { root: ask.id, awaits: false })
    expect(answeredCands.map((c) => c.id)).not.toContain("produce/request/ch1")

    const stallEnd = { shape: "failure", id: "f-np", seq: 8, role: "walk", root: ask.id, ends: "stall", reason: "no_progress" }
    const expAfterStall = { shape: "exposure", id: "exp-2", seq: 9, role: "person", shown: [{ id: ask.id, shape: "world_changed" }], input_refs: [ask.id] }
    const stalledCands = await applicable([ch, reqSchema, ask, stallEnd, expAfterStall], [], Date.now(), { root: ask.id, awaits: false })
    expect(stalledCands.map((c) => c.id)).toEqual(["wait-for"])

    const detAsk = { shape: "world_changed", id: "w-det", seq: 10, role: "detector", bound_shape: "hz_feed", what: "updated" }
    const uiReq = { shape: "request", id: "rq-ui", seq: 11, role: "described", root: detAsk.id, pointer: { type: "uiView_write", region: "landing" } }
    const { shapeAnswers, forgetDeclaredInputs } = await import("../src/calls")
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      if (pointer.type === "shapeDescriptions") {
        return Response.json({
          shape_inputs: {
            uiView_write: {
              type: "object",
              required: ["region"],
              "x-mutates": true,
              "x-requires-any": [{ role: "person" }, { role: "owner" }, { shape: "gap" }],
              properties: { region: { type: "string" } },
            },
          },
          shape_answers: { uiView_write: "uiViewState" },
        })
      }
      if (pointer.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "v1" }] } })
      return Response.json({ ok: true })
    }) as unknown as typeof fetch
    try {
      await shapeAnswers()
      const detCands = await applicable([ch, reqSchema, detAsk, uiReq], [], Date.now(), { root: detAsk.id })
      expect(detCands.map((c) => c.id)).not.toContain("call/uiView_write")

      const pAsk = { shape: "world_changed", id: "w-p2", seq: 12, role: "person", what: "update view" }
      const pReq = { shape: "request", id: "rq-ui-p", seq: 13, role: "described", root: pAsk.id, pointer: { type: "uiView_write", region: "landing" } }
      const pCands = await applicable([ch, reqSchema, pAsk, pReq], [], Date.now(), { root: pAsk.id })
      expect(pCands.map((c) => c.id)).toContain("call/uiView_write")
    } finally {
      forgetDeclaredInputs()
    }
  })

  test("[MUST-FAIL] anti-cheating: walk-vessel has zero tool-name blocklists and suppresses LLM self-verdict schemas", async () => {
    const { readFileSync } = await import("node:fs")
    const { join } = await import("node:path")
    for (const f of ["applicable.ts", "calls.ts", "loop.ts", "bind.ts", "draw.ts"]) {
      const src = readFileSync(join(import.meta.dir, "..", "src", f), "utf8")
      expect(src).not.toMatch(/DETECTOR_NOVELTY_BLOCKED|READ_ONLY_CALLS|["'`](uiView_write|fs_edit|bounded_shell)["'`]/)
    }
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      if (pointer.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "v1" }] } })
      return Response.json({ ok: true })
    }) as unknown as typeof fetch
    const { applicable } = await import("../src/applicable")
    const ch = { shape: "channel", id: "ch1", seq: 1, role: "owner", calls: [{ pointer: { type: "llm_completion", model: "m1" } }] }
    const selfVerdictSchema = {
      shape: "shape_schema", id: "ss-lv", seq: 2, role: "owner", target: "self_grade_target",
      inputs: ["gap"], schema: { type: "object", required: ["r"], properties: { r: { enum: [0, 1] } } },
    }
    const gap = { shape: "gap", id: "g-1", seq: 3, role: "detector", gap_id: "G1", status: "open" }
    const cands = await applicable([ch, selfVerdictSchema, gap], [], Date.now(), { root: gap.id })
    expect(cands.some((c) => c.id.startsWith("produce/self_grade_target"))).toBe(false)
  })

  test("[MUST-FAIL] choices() appends valid bound:<bound_shape> before asker and applicable() suppresses gap-variant schemas on non-gap roots", async () => {
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      if (pointer.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "v1" }] } })
      return Response.json({ ok: true })
    }) as unknown as typeof fetch
    const { choices } = await import("../src/loop")
    const { applicable } = await import("../src/applicable")
    const ch = { shape: "channel", id: "ch1", seq: 1, role: "owner", calls: [{ pointer: { type: "llm_completion", model: "m1" } }] }
    const reqSchema = { shape: "shape_schema", id: "ss-req", seq: 2, role: "owner", target: "request", inputs: ["world_changed"] }
    const reqGapSchema = { shape: "shape_schema", id: "ss-rg", seq: 3, role: "owner", target: "request", variant: "gap", inputs: ["gap"] }

    const askA = { shape: "world_changed", id: "w-ba", seq: 10, role: "detector", bound_shape: "hz_feed_alpha" }
    const askB = { shape: "world_changed", id: "w-bb", seq: 11, role: "detector", bound_shape: "hz_feed_beta" }
    const askPlain = { shape: "world_changed", id: "w-bp", seq: 12, role: "person" }
    const askBadBound = { shape: "world_changed", id: "w-bad", seq: 13, role: "detector", bound_shape: "bad,delim|val" }

    const opts = await choices(
      [ch as any, reqSchema as any],
      [
        { root: askA as any, rows: [askA as any] },
        { root: askB as any, rows: [askB as any] },
        { root: askPlain as any, rows: [askPlain as any] },
        { root: askBadBound as any, rows: [askBadBound as any] },
      ],
      Date.now(),
    )
    const optA = opts.find((o) => o.root === "w-ba" && o.cand.id === "produce/request/ch1")!
    const optB = opts.find((o) => o.root === "w-bb" && o.cand.id === "produce/request/ch1")!
    const optPlain = opts.find((o) => o.root === "w-bp" && o.cand.id === "produce/request/ch1")!
    const optBad = opts.find((o) => o.root === "w-bad" && o.cand.id === "produce/request/ch1")!

    expect(optA.context.slice(-2)).toEqual(["bound:hz_feed_alpha", "asker:detector"])
    expect(optA.cell).toBe("produce/request/ch1|world_changed,bound:hz_feed_alpha,asker:detector")
    expect(optB.context.slice(-2)).toEqual(["bound:hz_feed_beta", "asker:detector"])
    expect(optB.cell).toBe("produce/request/ch1|world_changed,bound:hz_feed_beta,asker:detector")
    expect(optB.cell).not.toBe(optA.cell)
    expect(optPlain.cell).toBe("produce/request/ch1|world_changed,asker:person")
    expect(optPlain.context.some((t) => t.startsWith("bound:"))).toBe(false)
    expect(optBad.context.some((t) => t.startsWith("bound:"))).toBe(false)
    expect(optBad.cell.split("|")).toHaveLength(2)

    const citedGap = { shape: "gap", id: "g-cited", seq: 9, role: "detector", gap_id: "G1", status: "open" }
    const askCitingGap = { shape: "world_changed", id: "w-cg", seq: 14, role: "person", input_refs: [citedGap.id] }
    const nonGapCands = await applicable([ch as any, reqSchema as any, reqGapSchema as any, askCitingGap as any, citedGap as any], [], Date.now(), { root: askCitingGap.id })
    expect(nonGapCands.map((c) => c.id)).toContain("produce/request/ch1")
    expect(nonGapCands.map((c) => c.id)).not.toContain("produce/request/gap/ch1")

    const gapCands = await applicable([ch as any, reqSchema as any, reqGapSchema as any, citedGap as any], [], Date.now(), { root: citedGap.id })
    expect(gapCands.map((c) => c.id)).toContain("produce/request/gap/ch1")
  })

  test("[MUST-FAIL] recursive tplDoneOf subsumes multi-level composed wrappers, execTemplate deduplicates diamond children, and choices() deduplicates vesselCapability per call without cross-call staleness", async () => {
    const readCounts = new Map<string, number>()
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      if (pointer.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "tools" }] } })
      if (pointer.type === "record_write") return Response.json({ ...pointer.row, id: `w-${Math.random()}`, seq: 999 })
      if (pointer.type === "fs_read") {
        const p = String(pointer.path)
        readCounts.set(p, (readCounts.get(p) ?? 0) + 1)
        return Response.json(p === "a" ? { next: "c-resolved" } : { ok: true })
      }
      return Response.json({ ok: true })
    }) as unknown as typeof fetch

    const { applicable } = await import("../src/applicable")
    const { execute } = await import("../src/calls")
    const { choices } = await import("../src/loop")

    const ask = { shape: "world_changed", id: "w-dag", seq: 1, role: "detector", bound_shape: "hz_lob" }
    const tplCb8d = { shape: "activity_template", id: "tpl-cb8d", seq: 2, role: "walk", sig: { in: ["world_changed"], out: ["fileContent"] }, calls: [{ shape: "fs_read", pointer: { path: "a" } }] }
    const tpl0586 = { shape: "activity_template", id: "tpl-0586", seq: 3, role: "walk", sig: { in: ["world_changed"], out: ["fileContent"] }, calls: [{ shape: "fs_read", pointer: { path: "b" } }] }
    const tpl608f = { shape: "activity_template", id: "tpl-608f", seq: 4, role: "walk", sig: { in: ["world_changed"], out: ["fileContent"] }, calls: [{ shape: "activity_template", pointer: { template_ref: "tpl-cb8d" } }, { shape: "activity_template", pointer: { template_ref: "tpl-0586" } }] }
    const tpl87e9 = { shape: "activity_template", id: "tpl-87e9", seq: 5, role: "walk", sig: { in: ["world_changed"], out: ["fileContent"] }, calls: [{ shape: "activity_template", pointer: { template_ref: "tpl-cb8d" } }, { shape: "activity_template", pointer: { template_ref: "tpl-0586" } }, { shape: "fs_read", pointer: { path: "{{ calls.0.output.next }}" } }] }
    const tpl84f5 = { shape: "activity_template", id: "tpl-84f5", seq: 6, role: "walk", sig: { in: ["world_changed"], out: ["fileContent"] }, calls: [{ shape: "activity_template", pointer: { template_ref: "tpl-cb8d" } }, { shape: "activity_template", pointer: { template_ref: "tpl-87e9" } }] }
    const tpl891d = { shape: "activity_template", id: "tpl-891d", seq: 7, role: "walk", sig: { in: ["world_changed"], out: ["fileContent"] }, calls: [{ shape: "activity_template", pointer: { template_ref: "tpl-608f" } }, { shape: "activity_template", pointer: { template_ref: "tpl-87e9" } }] }
    const tpls = [tplCb8d, tpl0586, tpl608f, tpl87e9, tpl84f5, tpl891d]

    // Part A: after tpl-87e9 runs (no direct selection/hop for tpl-608f, tpl-84f5, tpl-891d), none of the 6 are offered
    const sel = { shape: "selection", id: "sel-87e9", seq: 10, role: "walk", root: "w-dag", a: "run/tpl-87e9" }
    const hCb = { shape: "hop", id: "h-cb", seq: 11, role: "walk", phase: "ended", kind: "run", selection_ref: "sel-87e9", pointer_type: "activity_template", template_ref: "tpl-cb8d", call_id: "c-cb", output: { next: "c-resolved" } }
    const h05 = { shape: "hop", id: "h-05", seq: 12, role: "walk", phase: "ended", kind: "run", selection_ref: "sel-87e9", pointer_type: "activity_template", template_ref: "tpl-0586", call_id: "c-05", output: { ok: true } }
    const hCs = { shape: "hop", id: "h-cs", seq: 13, role: "walk", phase: "started", kind: "run", selection_ref: "sel-87e9", pointer_type: "fs_read", call_id: "c-c", args: { path: "c-resolved" } }
    const hCe = { shape: "hop", id: "h-ce", seq: 14, role: "walk", phase: "ended", kind: "run", selection_ref: "sel-87e9", pointer_type: "fs_read", call_id: "c-c", output: { ok: true } }
    const afterCands = await applicable([ask as any, ...(tpls as any), sel as any, hCb as any, h05 as any, hCs as any, hCe as any], [], Date.now(), { root: "w-dag" })
    for (const id of ["tpl-cb8d", "tpl-0586", "tpl-608f", "tpl-87e9", "tpl-84f5", "tpl-891d"]) {
      expect(afterCands.map((c) => c.id)).not.toContain(`run/${id}`)
    }

    // Part B: executing diamond tpl-891d on a fresh root invokes shared leaves "a" and "b" once each, plus "c-resolved"
    const freshAsk = { shape: "world_changed", id: "w-dia", seq: 1, role: "detector", bound_shape: "hz_lob" }
    const freshCands = await applicable([freshAsk as any, ...(tpls as any)], [], Date.now(), { root: "w-dia" })
    const diaCand = freshCands.find((c) => c.id === "run/tpl-891d")
    expect(diaCand).toBeDefined()
    readCounts.clear()
    await execute(diaCand!, { shape: "selection", id: "sel-dia", seq: 20, root: "w-dia" } as any, ["w-dia"])
    expect(readCounts.get("a")).toBe(1)
    expect(readCounts.get("b")).toBe(1)
    expect(readCounts.get("c-resolved")).toBe(1)

    // Part C: choices() deduplicates vesselCapability per shape within one call, but refreshes on the next call
    let capCalls = 0
    let served = true
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      if (pointer.type === "vesselCapability") {
        capCalls++
        return Response.json({ content: { vessels: served ? [{ vesselId: "tools" }] : [] } })
      }
      return Response.json({ ok: true })
    }) as unknown as typeof fetch

    const sharedTpls = Array.from({ length: 20 }, (_, i) => ({
      shape: "activity_template", id: `tpl-cap-${i}`, seq: 10 + i, role: "walk",
      sig: { in: ["world_changed"], out: ["out"] },
      calls: [{ shape: "tool_x", pointer: { i } }, { shape: "tool_y", pointer: { i } }],
    }))
    const roots = Array.from({ length: 5 }, (_, i) => {
      const r = { shape: "world_changed", id: `w-cap-${i}`, seq: 100 + i, role: "detector" }
      return { root: r as any, rows: [r as any] }
    })
    const now = Date.now()
    const opts1 = await choices(sharedTpls as any, roots, now)
    expect(capCalls).toBeLessThanOrEqual(4)
    expect(opts1.some((o) => o.cand.id === "run/tpl-cap-0")).toBe(true)

    served = false
    capCalls = 0
    const opts2 = await choices([...(sharedTpls as any), { shape: "prior", id: "p-bust", seq: 999, role: "owner", cell: "x", alpha0: 1, beta0: 1 } as any], roots, now + 1)
    expect(capCalls).toBeGreaterThanOrEqual(2)
    expect(opts2.some((o) => o.cand.id === "run/tpl-cap-0")).toBe(false)
  })

  test("external non-reserved tool answer shapes are eligible open projection inputs for produce/interpolate while remaining excluded as targets", async () => {
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      if (pointer.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "v1" }] } })
      return Response.json({ ok: true })
    }) as unknown as typeof fetch
    const { applicable } = await import("../src/applicable")
    const ch = { shape: "channel", id: "ch1", seq: 1, role: "owner", calls: [{ pointer: { type: "llm_completion", model: "m1" } }] }
    const extSchema = { shape: "shape_schema", id: "ss-ext-feed", seq: 2, role: "described", target: "summary_digest", inputs: ["hz_feedOut"] }
    const reservedSchema = { shape: "shape_schema", id: "ss-res-file", seq: 3, role: "described", target: "file_digest", inputs: ["fileContent"] }
    const invalidTargetSchema = { shape: "shape_schema", id: "ss-inv-tgt", seq: 4, role: "described", target: "hz_feedOut", inputs: ["custom_input"] }
    const gap = { shape: "gap", id: "g1", seq: 10, role: "detector", gap_id: "test-gap", status: "open", repo: "walk-vessel" }
    const feedRow = { shape: "hz_feedOut", id: "feed-1", seq: 11, role: "walk", root: gap.id, content: "sample articles" }
    const fileRow = { shape: "fileContent", id: "fc-1", seq: 12, role: "walk", root: gap.id, content: "sample file" }
    const customRow = { shape: "custom_input", id: "ci-1", seq: 13, role: "walk", root: gap.id, val: 123 }
    const answers = { hz_feed: "hz_feedOut", file_read: "fileContent" }

    const cands = await applicable(
      [ch, extSchema, reservedSchema, invalidTargetSchema, gap, feedRow, fileRow, customRow],
      [],
      Date.now(),
      { root: gap.id, shared: new Set([ch.id, extSchema.id, reservedSchema.id, invalidTargetSchema.id]) },
      answers,
    )

    expect(cands.some((c) => c.id === "produce/interpolate/hz_feedOut/ch1")).toBe(true)
    expect(cands.some((c) => c.id === "produce/interpolate/fileContent/ch1")).toBe(false)
    expect(cands.some((c) => c.id === "produce/interpolate/custom_input/ch1")).toBe(false)
  })
})
