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
