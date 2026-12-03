// SPDX-License-Identifier: MIT
import { beforeAll, describe, expect, test } from "bun:test"
import type { Row } from "../src/calls"

const r = (shape: string, role: string, seq: number, rest: Record<string, unknown> = {}, id?: string): Row =>
  ({ shape, role, seq, id: id ?? `${shape}-${seq}`, t: new Date(1_700_000_000_000 + seq * 1000).toISOString(), ...rest }) as Row

describe("Track 1A/1B: continuity across gap_id, unserved stall hold, and disjoint conflictKey", () => {
  beforeAll(() => {
    Object.assign(process.env, {
      WALK_VESSEL_ID: "walk-test", WALK_PORT: "1", DISCOVERY_URL: "http://discovery.test",
      WALK_ENDPOINT: "http://walk.test", METABOB_API_KEY: "k",
    })
  })

  test("[MUST-FAIL] nextLeaseState survives gap_id row ID updates and produce/call alternations", async () => {
    const { nextLeaseState } = await import("../src/loop")
    const gNew = r("gap", "detector", 20, { gap_id: "g:1", status: "open" }, "gap-new")
    const opts = [
      { cand: { id: "produce/request/ch", kind: "produce", pointer: {}, calls: [], t: "" }, pool: [], context: [], cell: "c1", skipped: [], root: "gap-new" },
      { cand: { id: "call/other", kind: "call", pointer: {}, calls: [], t: "" }, pool: [], context: [], cell: "c2", skipped: [], root: "other" },
    ]
    const st = nextLeaseState({ root: "gap-old", gapId: "g:1", remaining: 5, ticksUsed: 2, seenPersonMaxSeq: 0 }, [{ root: gNew, rows: [gNew] }], opts, 8, Date.now())
    expect(st.activeLease).toBe("gap-new")
  })

  test("[MUST-FAIL] stalls suppresses unserved-blocked roots until detector served arrives", async () => {
    const { stalls, unmatchedUnservedOf } = await import("../src/loop")
    const rule = r("stall_rule", "owner", 1, { after_rows: 10, ends_after: 3, max_concurrent: 3 })
    const gap = r("gap", "detector", 5, { gap_id: "h:1", status: "open" }, "g-unserved")
    const fail = r("failure", "walk", 6, { unserved: "cap_z", root: "g-unserved", input_refs: ["g-unserved"] })
    expect(unmatchedUnservedOf([rule], gap, [gap, fail])).toBe("cap_z")
    expect(stalls([rule], [{ root: gap, rows: [gap, fail] }], [], 100, Date.now())).toEqual([])
    const served = r("capabilityObservation", "detector", 10, { served: "cap_z" })
    expect(unmatchedUnservedOf([rule, served], gap, [gap, fail])).toBeUndefined()
    expect(stalls([rule, served], [{ root: gap, rows: [gap, fail] }], [], 100, Date.now()).length).toBe(1)

    // A later llm_completion outage + shape_served:llm_completion must NOT mask an earlier unmatched tool capability hold
    const llmFail = r("failure", "walk", 6, { unserved: "llm_completion", root: "g-u" })
    const llmServed = r("shape_served", "detector", 7, { served: "llm_completion" })
    expect(unmatchedUnservedOf([rule, llmServed], gap, [gap, fail, llmFail])).toBe("cap_z")
    expect(stalls([rule, llmServed], [{ root: gap, rows: [gap, fail, llmFail] }], [], 100, Date.now())).toEqual([])
  })

  test("[MUST-FAIL] conflictKey groups same-repo roots and separates disjoint repos/targets", async () => {
    const { conflictKey, maxSlotsOf } = await import("../src/loop")
    const a = { root: r("gap", "detector", 1, { repo: "horizon-vessel" }), rows: [] }
    const b = { root: r("gap", "detector", 2, { gap_id: "wf:1" }), rows: [r("change_wanted", "described", 3, { repo: "horizon-vessel" })] }
    const c = { root: r("gap", "detector", 4, { target: "/bin/s1" }), rows: [] }
    const d = { root: r("gap", "detector", 5, { target: "/bin/s2" }), rows: [] }
    expect(conflictKey(a)).toBe("repo:horizon-vessel")
    expect(conflictKey(b)).toBe("repo:horizon-vessel")
    expect(conflictKey(c)).not.toBe(conflictKey(d))
    expect(maxSlotsOf([r("stall_rule", "owner", 1, { max_concurrent: 3 })])).toBe(3)
    expect(maxSlotsOf([])).toBe(1)
  })
})

describe("Multi-step unmet pre-flight and unservedParked hold", () => {
  test("[MUST-FAIL] multi-step ephemeral calls skip pre-flight unmet on later steps fed by earlier steps, while step 0 still enforces unmet", async () => {
    const { applicable } = await import("../src/applicable")
    const { shapeAnswers, forgetDeclaredInputs } = await import("../src/calls")
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
      const p = JSON.parse(String(init?.body)).pointer as Record<string, unknown>
      if (p.type === "shapeDescriptions") return Response.json({ shape_answers: { s_edit: "editOut", s_commit: "commitOut" }, shape_inputs: { s_edit: { type: "object", properties: { cwd: { type: "string" } } }, s_commit: { type: "object", properties: { cwd: { type: "string" } } } } })
      if (p.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "v1" }] } })
      return Response.json({})
    }) as typeof fetch
    try {
      const ans = await shapeAnswers()
      const reqRule = r("requires", "owner", 1, { for: "s_commit", needs: "editOut", where: { cwd: { "x-pointer": "cwd" } } })
      const gap = r("gap", "detector", 2, { gap_id: "g:ms", status: "open" }, "g-ms")
      const reqChain = r("request", "described", 3, { root: "g-ms", calls: [{ shape: "s_edit", pointer: { cwd: "/t/a" } }, { shape: "s_commit", pointer: { cwd: "{{ calls.0.output.cwd }}" } }] })
      const cChain = await applicable([reqRule, gap, reqChain], [], Date.now(), { root: "g-ms" }, ans)
      expect(cChain.some((c) => c.id === "run/ephemeral")).toBe(true)

      const reqSolo = r("request", "described", 4, { root: "g-ms", calls: [{ shape: "s_commit", pointer: { cwd: "/t/a" } }] })
      const skipped: any[] = []
      const cSolo = await applicable([reqRule, gap, reqSolo], skipped, Date.now(), { root: "g-ms" }, ans)
      expect(cSolo.some((c) => c.id === "run/ephemeral")).toBe(false)
      expect(skipped.length).toBeGreaterThan(0)
    } finally { globalThis.fetch = realFetch; forgetDeclaredInputs() }
  })

  test("[MUST-FAIL] unservedParked holds produce/request after post-unserved decline until detector served arrives", async () => {
    const { applicable } = await import("../src/applicable")
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () => Response.json({ content: { vessels: [{ vesselId: "v1" }] } })) as typeof fetch
    try {
      const ch = r("channel", "owner", 1, { calls: [{ pointer: { type: "llm_completion", model: "m1" } }] })
      const sc = r("shape_schema", "owner", 2, { target: "request", variant: "gap", inputs: ["gap"] })
      const gap = r("gap", "detector", 3, { gap_id: "h:s1", status: "open" }, "g-s1")
      const sel1 = r("selection", "walk", 4, { a: "call/probe", root: "g-s1" }, "sel-1")
      const fail1 = r("failure", "walk", 5, { selection_ref: "sel-1", unserved: "cap_q", root: "g-s1" })
      const decl = r("request", "described", 6, { none: "waiting on cap_q", root: "g-s1" })
      const iw = r("infra_window", "owner", 7, { installed: [{ vessel: "walk-vessel" }] })
      const held = await applicable([ch, sc, gap, sel1, fail1, decl, iw], [], Date.now(), { root: "g-s1" })
      expect(held.some((c) => c.id.startsWith("produce/request/"))).toBe(false)

      const served = r("capabilityObservation", "detector", 8, { served: "cap_q" })
      const woken = await applicable([ch, sc, gap, sel1, fail1, decl, iw, served], [], Date.now(), { root: "g-s1" })
      expect(woken.some((c) => c.id.startsWith("produce/request/"))).toBe(true)
    } finally { globalThis.fetch = realFetch }
  })
})

describe("Channel cooldown, post-unserved park, unscoped suppression, ephemeral prefix slice, and unblocks weight", () => {
  test("[MUST-FAIL] llm_completion 502 cools failing channel while keeping healthy sibling and single-channel fallback", async () => {
    const { applicable } = await import("../src/applicable")
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () => Response.json({ content: { vessels: [{ vesselId: "v1" }] } })) as typeof fetch
    try {
      const now = 1_700_000_200_000
      const ch1 = r("channel", "owner", 1, { calls: [{ pointer: { type: "llm_completion", model: "m-bad" } }] }, "ch-bad")
      const ch2 = r("channel", "owner", 2, { calls: [{ pointer: { type: "llm_completion", model: "m-ok" } }] }, "ch-ok")
      const sc = r("shape_schema", "owner", 3, { target: "request", variant: "gap", inputs: ["gap"] })
      const gap = r("gap", "detector", 4, { gap_id: "g:cc", status: "open" }, "g-cc")
      const selBad = r("selection", "walk", 5, { a: "produce/request/gap/ch-bad", root: "g-cc" }, "sel-bad")
      const failBad = { ...r("failure", "walk", 6, { selection_ref: "sel-bad", status: 502, unserved: "llm_completion", root: "g-cc" }), t: new Date(now - 10_000).toISOString() } as Row
      const cands = await applicable([ch1, ch2, sc, gap, selBad, failBad], [], now, { root: "g-cc" })
      expect(cands.map((c) => c.id)).toContain("produce/request/gap/ch-ok")
      expect(cands.map((c) => c.id)).not.toContain("produce/request/gap/ch-bad")
      // Single-channel fallback never drops the only channel
      const single = await applicable([ch1, sc, gap, selBad, failBad], [], now, { root: "g-cc" })
      expect(single.map((c) => c.id)).toContain("produce/request/gap/ch-bad")
    } finally { globalThis.fetch = realFetch }
  })

  test("[MUST-FAIL] unParked holds produce/request after any post-unserved request until detector served arrives", async () => {
    const { applicable } = await import("../src/applicable")
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () => Response.json({ content: { vessels: [{ vesselId: "v1" }] } })) as typeof fetch
    try {
      const ch = r("channel", "owner", 1, { calls: [{ pointer: { type: "llm_completion", model: "m1" } }] }, "ch1")
      const sc = r("shape_schema", "owner", 2, { target: "request", variant: "gap", inputs: ["gap"], context: ["capabilityObservation"] })
      const gap = r("gap", "detector", 3, { gap_id: "h:s2", status: "open" }, "g-s2")
      const sel1 = r("selection", "walk", 4, { a: "call/probe", root: "g-s2" }, "sel-p1")
      const fail1 = r("failure", "walk", 5, { selection_ref: "sel-p1", unserved: "cap_z", root: "g-s2" })
      const selProd = r("selection", "walk", 6, { a: "produce/request/gap/ch1", root: "g-s2" }, "sel-pr1")
      const req2 = r("request", "described", 7, { selection_ref: "sel-pr1", root: "g-s2", calls: [{ shape: "probe", pointer: { target: "x" } }] }, "req-2")
      const held = await applicable([ch, sc, gap, sel1, fail1, selProd, req2], [], Date.now(), { root: "g-s2" })
      expect(held.some((c) => c.id.startsWith("produce/request/"))).toBe(false)
      const served = r("capabilityObservation", "detector", 8, { served: "cap_z" })
      const woken = await applicable([ch, sc, gap, sel1, fail1, selProd, req2, served], [], Date.now(), { root: "g-s2" })
      expect(woken.some((c) => c.id.startsWith("produce/request/"))).toBe(true)
    } finally { globalThis.fetch = realFetch }
  })

  test("[MUST-FAIL] change_wanted/unscoped is suppressed once wanted:true with repo exists, and trailing unmet git_land slices prefix", async () => {
    const { applicable } = await import("../src/applicable")
    const { shapeAnswers, forgetDeclaredInputs } = await import("../src/calls")
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
      const p = JSON.parse(String(init?.body)).pointer as Record<string, unknown>
      if (p.type === "shapeDescriptions") return Response.json({ shape_answers: { fs_edit: "fileEditResult", git_commit: "gitCommitResult", git_land: "gitLand" }, shape_inputs: { fs_edit: { type: "object", properties: { path: { type: "string" } } }, git_commit: { type: "object", properties: { cwd: { type: "string" } } }, git_land: { type: "object", properties: { cwd: { type: "string" } } } } })
      if (p.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "v1" }] } })
      return Response.json({})
    }) as typeof fetch
    try {
      const ans = await shapeAnswers()
      const ch = r("channel", "owner", 1, { calls: [{ pointer: { type: "llm_completion", model: "m1" } }] }, "ch1")
      const cwSc = r("shape_schema", "owner", 2, { target: "change_wanted", variant: "unscoped", inputs: ["gap"], context: ["fileContent"] })
      const reqLand = r("requires", "owner", 3, { for: "git_land", needs: "land_verdict", where: { r: 1 } })
      const gap = r("gap", "detector", 4, { gap_id: "wf:u", status: "open" }, "g-u")
      const cw = r("change_wanted", "described", 5, { wanted: true, repo: "demo", root: "g-u" })
      const fc = r("fileContent", "walk", 6, { path: "/a", root: "g-u" })
      const reqBatch = r("request", "described", 7, { root: "g-u", calls: [{ shape: "fs_edit", pointer: { path: "/a" } }, { shape: "git_commit", pointer: { cwd: "/t" } }, { shape: "git_land", pointer: { cwd: "/t" } }] })
      const cands = await applicable([ch, cwSc, reqLand, gap, cw, fc, reqBatch], [], Date.now(), { root: "g-u" }, ans)
      expect(cands.some((c) => c.id.startsWith("produce/change_wanted/unscoped"))).toBe(false)
      const eph = cands.find((c) => c.id === "run/ephemeral")
      expect(eph).toBeDefined()
      expect(eph!.calls.map((c) => c.shape)).toEqual(["fs_edit", "git_commit"])
    } finally { globalThis.fetch = realFetch; forgetDeclaredInputs() }
  })

  test("[MUST-FAIL] rootPriorityWeight scales with unblocks contingency count", async () => {
    const { rootPriorityWeight } = await import("../src/loop")
    const opts = [{ root: "r-cap" }, { root: "r-plain" }]
    const posts = [{ alpha: 2, beta: 2 }, { alpha: 2, beta: 2 }]
    const rPosts = new Map([["r-cap", { alpha: 2, beta: 2 }], ["r-plain", { alpha: 2, beta: 2 }]])
    const rMetas = new Map([["r-cap", { role: "detector", demandCount: 5, remSteps: 2, unblocks: 7 }], ["r-plain", { role: "detector", demandCount: 5, remSteps: 2 }]])
    const wCap = rootPriorityWeight(opts, posts, "r-cap", 1, rPosts, rMetas)
    const wPlain = rootPriorityWeight(opts, posts, "r-plain", 1, rPosts, rMetas)
    expect(wCap / wPlain).toBeCloseTo(29, 5)
  })

  test("[MUST-FAIL] execute records answer row when shape_answers maps called to body.shape even if vesselCapability(body.shape) is empty", async () => {
    const { execute, shapeAnswers, forgetDeclaredInputs } = await import("../src/calls")
    const realFetch = globalThis.fetch
    const written: Array<Record<string, unknown>> = []
    globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
      const p = JSON.parse(String(init?.body)).pointer as Record<string, unknown>
      if (p.type === "shapeDescriptions") return Response.json({ shape_answers: { target_inspect: "targetDescriptor" }, shape_inputs: { target_inspect: { type: "object", properties: { target: { type: "string" } } } } })
      if (p.type === "vesselCapability") return Response.json({ content: { vessels: p.shape === "target_inspect" ? [{ vesselId: "horizon-vessel" }] : [] } })
      if (p.type === "record_write") { written.push(p.row as Record<string, unknown>); return Response.json({ ...(p.row as object), id: `w-${written.length}`, seq: written.length }) }
      return Response.json({ shape: "targetDescriptor", target: "/bin/sensor-a", kind: "cli" })
    }) as typeof fetch
    try {
      await shapeAnswers()
      await execute({ id: "run/ephemeral", kind: "run", pointer: {}, t: "", calls: [{ shape: "target_inspect", pointer: { target: "/bin/sensor-a" } }] },
        { shape: "selection", id: "sel-ti", seq: 10, root: "g-ti", pool_refs: ["g-ti"] })
      expect(written.some((w) => w.shape === "targetDescriptor" && w.target === "/bin/sensor-a")).toBe(true)
      const ended = written.find((w) => w.shape === "hop" && w.phase === "ended")
      expect(ended?.unrecorded).toBeUndefined()
    } finally { globalThis.fetch = realFetch; forgetDeclaredInputs() }
  })

  test("[MUST-FAIL] unParked and unmatchedUnservedOf clear call===unserved failures once registered in declaredInputs while holding internal capability failures", async () => {
    const { applicable } = await import("../src/applicable")
    const { unmatchedUnservedOf } = await import("../src/loop")
    const { shapeAnswers, forgetDeclaredInputs } = await import("../src/calls")
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
      const p = JSON.parse(String(init?.body)).pointer as Record<string, unknown>
      if (p.type === "shapeDescriptions") return Response.json({ shape_answers: { concept_write: "conceptStored", target_probe: "probeObservation" }, shape_inputs: { concept_write: { type: "object" }, target_probe: { type: "object" } } })
      if (p.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "v1" }] } })
      return Response.json({})
    }) as typeof fetch
    try {
      await shapeAnswers()
      const ch = r("channel", "owner", 1, { calls: [{ pointer: { type: "llm_completion", model: "m1" } }] }, "ch1")
      const sc = r("shape_schema", "owner", 2, { target: "request", variant: "gap", inputs: ["gap"], context: ["failure", "capabilityObservation"] })
      const gap = r("gap", "detector", 3, { gap_id: "hz:s", status: "open" }, "g-clr")
      const sel1 = r("selection", "walk", 4, { a: "call/target_probe", root: "g-clr" }, "sel-tp")
      const failCap = r("failure", "walk", 5, { selection_ref: "sel-tp", call: "target_probe", unserved: "cli_stdin" })
      const sel2 = r("selection", "walk", 6, { a: "call/concept_write", root: "g-clr" }, "sel-cw")
      const failReg = r("failure", "walk", 7, { selection_ref: "sel-cw", call: "concept_write", unserved: "concept_write" })
      const selPr = r("selection", "walk", 8, { a: "produce/request/gap/ch1", root: "g-clr" }, "sel-pr")
      const req = r("request", "described", 9, { selection_ref: "sel-pr", root: "g-clr", calls: [{ shape: "target_probe", pointer: {} }] }, "req-clr")
      const pool = [ch, sc, gap, sel1, failCap, sel2, failReg, selPr, req]
      // concept_write is in declaredInputs() so unmatchedUnservedOf skips it and reports cli_stdin; root stays parked.
      expect(unmatchedUnservedOf([], gap, pool)).toBe("cli_stdin")
      expect((await applicable(pool, [], Date.now(), { root: "g-clr" })).some((c) => c.id.startsWith("produce/request/"))).toBe(false)
      // Once detector serves cli_stdin, concept_write does NOT keep the root parked.
      const capObs = r("capabilityObservation", "detector", 10, { served: "cli_stdin" })
      expect(unmatchedUnservedOf([capObs], gap, pool)).toBeUndefined()
      expect((await applicable([...pool, capObs], [], Date.now(), { root: "g-clr" })).some((c) => c.id.startsWith("produce/request/"))).toBe(true)
    } finally { globalThis.fetch = realFetch; forgetDeclaredInputs() }
  })

  test("[MUST-FAIL] openCapsOf parks roots whose request.none names an open capability gap with 0 stalls and wakes them on detector served", async () => {
    const { applicable } = await import("../src/applicable")
    const { openCapsOf, stalls } = await import("../src/loop")
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
      const p = JSON.parse(String(init?.body)).pointer as Record<string, unknown>
      if (p.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "v1" }] } })
      return Response.json({})
    }) as typeof fetch
    try {
      const ch = r("channel", "owner", 1, { calls: [{ pointer: { type: "llm_completion", model: "m1" } }] }, "ch1")
      const sc = r("shape_schema", "owner", 2, { target: "request", variant: "gap", inputs: ["gap"], context: ["capabilityObservation", "failure"] })
      const rule = r("stall_rule", "owner", 3, { after_rows: 10, ends_after: 3 })
      const capGap = r("gap", "detector", 4, { gap_id: "wf:cap_z", status: "open", unserved: "cap_z" }, "g-cap")
      const depGap = r("gap", "detector", 5, { gap_id: "hz:dep", status: "open" }, "g-dep")
      const sel = r("selection", "walk", 6, { a: "produce/request/gap/ch1", root: "g-dep" }, "sel-d1")
      const decl = r("request", "described", 7, { selection_ref: "sel-d1", root: "g-dep", none: "blocked pending cap_z support" }, "req-d1")
      const shared = [ch, sc, rule]
      const roots = [{ root: capGap, rows: [capGap] }, { root: depGap, rows: [depGap, sel, decl] }]
      const oc = openCapsOf(shared, roots)
      expect(oc).toEqual(["cap_z"])
      expect((await applicable([...shared, depGap, sel, decl], [], Date.now(), { root: "g-dep", openCaps: oc })).some((c) => c.id.startsWith("produce/request/"))).toBe(false)
      expect(stalls(shared, roots, [{ root: "g-cap" }], 500, Date.now())).toEqual([])
      // Once detector emits served: cap_z, openCaps clears and depGap wakes immediately.
      const capObs = r("capabilityObservation", "detector", 20, { served: "cap_z" })
      const ocAfter = openCapsOf([...shared, capObs], roots)
      expect(ocAfter).toEqual([])
      expect((await applicable([...shared, capObs, depGap, sel, decl], [], Date.now(), { root: "g-dep", openCaps: ocAfter })).some((c) => c.id.startsWith("produce/request/"))).toBe(true)
    } finally { globalThis.fetch = realFetch }
  })
})
