// SPDX-License-Identifier: MIT
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Skipped } from "../src/applicable"
import type { Row } from "../src/calls"
import type { Post } from "../src/draw"

describe("A4 Ephemeral Floor multi-step execution & A2 psi scoring", () => {
  const keys = ["WALK_VESSEL_ID", "WALK_PORT", "DISCOVERY_URL", "WALK_ENDPOINT", "METABOB_API_KEY"] as const
  const prevEnv = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
  let applicable: typeof import("../src/applicable").applicable
  let execute: typeof import("../src/calls").execute
  let forgetDeclaredInputs: typeof import("../src/calls").forgetDeclaredInputs
  let shapeAnswers: typeof import("../src/calls").shapeAnswers
  let boostsOf: typeof import("../src/loop").boostsOf
  let drawn: typeof import("../src/loop").drawn
  let goalVectorOf: typeof import("../src/loop").goalVectorOf

  beforeAll(async () => {
    Object.assign(process.env, {
      WALK_VESSEL_ID: "walk-test",
      WALK_PORT: "1",
      DISCOVERY_URL: "http://discovery.test",
      WALK_ENDPOINT: "http://walk.test",
      METABOB_API_KEY: "test-node-key",
    })
    ;({ applicable } = await import("../src/applicable"))
    ;({ execute, forgetDeclaredInputs, shapeAnswers } = await import("../src/calls"))
    ;({ boostsOf, drawn, goalVectorOf } = await import("../src/loop"))
  })

  afterAll(() => {
    for (const k of keys) {
      if (prevEnv[k] === undefined) delete process.env[k]
      else process.env[k] = prevEnv[k]
    }
  })

  test("[MUST-FAIL] retires run/ephemeral (legacy request.calls not callable), executes RUN/<tpl> with mid-chain halt, preserves CALL too_big, and scores empirical psi*g cleanly for V1", async () => {
    forgetDeclaredInputs()
    const gap = { shape: "gap", role: "detector", writer: "det", id: "gap-1", seq: 1, gap_id: "g-floor", status: "open", repo: "walk-vessel", input_refs: [] }
    const legacyCallsReq = {
      shape: "request", role: "described", writer: "ds", id: "req-legacy", seq: 2, input_refs: ["gap-1"],
      calls: [
        { shape: "fs_edit", pointer: { path: "/walk-trees/walk-1/src/a.ts", old_string: "a", new_string: "b" } },
      ],
    }
    const tpl = {
      shape: "activity_template", role: "walk", writer: "walk-test", id: "tpl-floor", seq: 2,
      sig: { in: ["gap"], out: ["gitDiff"] },
      calls: [
        { shape: "fs_edit", pointer: { path: "/walk-trees/walk-1/src/a.ts", old_string: "a", new_string: "b" } },
        { shape: "fs_edit", pointer: { path: "/walk-trees/walk-1/src/a.test.ts", old_string: "x", new_string: "y" } },
        { shape: "git_commit", pointer: { cwd: "{{ calls.0.output.cwd }}", message: "fix" } },
        { shape: "git_diff", pointer: { cwd: "{{ calls.2.output.cwd }}" } },
      ],
    }
    const ch = { shape: "channel", role: "owner", writer: "owner", id: "ch-1", seq: 3, input_refs: [] }
    const origFetch = globalThis.fetch
    let seq = 10
    const writes: Row[] = []
    const called: string[] = []
    let failStep2 = true
    let inputs503 = false
    let declaredMap: Record<string, unknown> = { fs_edit: {}, git_commit: {}, git_diff: {}, fs_read: {} }

    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const ptr = JSON.parse(String(init?.body ?? "{}")).pointer as Record<string, unknown>
      if (ptr.type === "shapeDescriptions") {
        if (inputs503) return new Response("unavailable", { status: 503 })
        return Response.json({ shape_inputs: declaredMap, shape_consumes: {}, shape_answers: { fs_edit: "fileEditResult", git_commit: "gitCommitResult", git_diff: "gitDiff" } })
      }
      if (ptr.type === "shapeProducers") return Response.json({ vesselIds: ["local-tools-vessel"] })
      if (ptr.type === "vesselCapability") return Response.json({ content: { vessels: ["local-tools-vessel"] } })
      if (ptr.type === "record_write") {
        const row = { ...(ptr.row as Record<string, unknown>), id: `row-${++seq}`, seq, writer: "walk-vessel", role: "walk" } as unknown as Row
        writes.push(row)
        return Response.json(row)
      }
      if (ptr.type === "fs_edit") {
        called.push(`fs_edit:${String(ptr.path)}`)
        if (failStep2 && String(ptr.path).endsWith("a.test.ts")) {
          return new Response(JSON.stringify({ error: "anchor mismatch" }), { status: 422 })
        }
        return Response.json({ shape: "fileEditResult", ok: true, cwd: "/walk-trees/walk-1" })
      }
      if (ptr.type === "git_commit") {
        called.push(`git_commit:${String(ptr.cwd)}`)
        return Response.json({ shape: "gitCommitResult", cwd: String(ptr.cwd), sha: "abc" })
      }
      if (ptr.type === "git_diff") {
        called.push(`git_diff:${String(ptr.cwd)}`)
        return Response.json({ shape: "gitDiff", cwd: String(ptr.cwd), tree: "t1" })
      }
      return Response.json({})
    }) as typeof fetch

    try {
      // Legacy request.calls without pointer is NEVER offered as run/ephemeral.
      await shapeAnswers()
      const legacyCands = await applicable([gap, legacyCallsReq, ch], [], Date.now(), { root: gap.id })
      expect(legacyCands.find((c) => c.id === "run/ephemeral")).toBeUndefined()

      // Guard: when declaredInputs() === null (shapeInputs 503), RUN/<tpl> fails closed.
      inputs503 = true
      await shapeAnswers()
      const skipped503: Skipped[] = []
      const cands503 = await applicable([gap, tpl, ch], skipped503, Date.now(), { root: gap.id })
      expect(cands503.find((c) => c.id === "run/tpl-floor")).toBeUndefined()
      expect(skipped503.some((s) => s.id === tpl.id && s.unserved.some((u) => u.includes("could not be read")))).toBe(true)

      // Earned RUN/<tpl> offer.
      inputs503 = false
      forgetDeclaredInputs()
      await shapeAnswers()
      const cands = await applicable([gap, tpl, ch], [], Date.now(), { root: gap.id })
      const runCand = cands.find((c) => c.id === "run/tpl-floor")
      expect(runCand).toBeDefined()
      expect(runCand!.kind).toBe("run")
      expect(runCand!.calls.length).toBe(4)

      // Mid-chain halt at step 2.
      const selA = { shape: "selection", id: "sel-a", seq: 4, a: "run/tpl-floor", input_refs: [gap.id] }
      await execute(runCand!, selA, [gap.id])
      expect(called).toEqual([
        "fs_edit:/walk-trees/walk-1/src/a.ts",
        "fs_edit:/walk-trees/walk-1/src/a.test.ts",
      ])
      expect(writes.some((r) => r.shape === "failure" && r.selection_ref === selA.id)).toBe(true)

      // Full 4-step success marks tpl-floor done on this root and stops re-offering.
      failStep2 = false
      called.length = 0
      const selB = { shape: "selection", id: "sel-b", seq: 5, a: "run/tpl-floor", input_refs: [gap.id] }
      await execute(runCand!, selB, [gap.id])
      expect(called).toEqual([
        "fs_edit:/walk-trees/walk-1/src/a.ts",
        "fs_edit:/walk-trees/walk-1/src/a.test.ts",
        "git_commit:/walk-trees/walk-1",
        "git_diff:/walk-trees/walk-1",
      ])
      const poolAfter: Row[] = [gap, tpl, ch, selB, ...writes.filter((r) => r.selection_ref === selB.id)]
      const candsAfter = await applicable(poolAfter, [], Date.now(), { root: gap.id })
      expect(candsAfter.find((c) => c.id === "run/tpl-floor")).toBeUndefined()

      // Guard: regular CALL request ending in kind:"too_big" after HOP ENDED keeps q1 answered with 0 duplicate skips.
      const q1 = { shape: "request", role: "described", id: "q1", seq: 60, pointer: { type: "fs_read", path: "/walk-trees/walk-1/huge.txt" }, input_refs: [gap.id] }
      const selTb = { shape: "selection", role: "walk", id: "sel-tb", seq: 61, a: "call/fs_read", from: "q1", input_refs: [gap.id] }
      const hsTb = { shape: "hop", role: "walk", id: "hs-tb", seq: 62, phase: "started", kind: "call", call_id: "c-tb", selection_ref: selTb.id, pointer_type: "fs_read", input_refs: [selTb.id] }
      const heTb = { shape: "hop", role: "walk", id: "he-tb", seq: 63, phase: "ended", kind: "call", call_id: "c-tb", selection_ref: selTb.id, output: {}, input_refs: [selTb.id] }
      const tbFail = { shape: "failure", role: "walk", id: "f-tb", seq: 64, kind: "too_big", call_id: "c-tb", selection_ref: selTb.id, request_ref: "q1", unserved: ["too big"], input_refs: [selTb.id] }
      const skippedTb: Skipped[] = []
      await applicable([gap, q1, ch, selTb, hsTb, heTb, tbFail], skippedTb, Date.now(), { root: gap.id })
      expect(skippedTb.filter((s) => s.id === "q1")).toEqual([])

      // Empirical psi overrides declared out once observed; falls back to out only when psi is empty.
      expect(goalVectorOf(gap)).toEqual({ gapObservation: 1 })
      const opt1 = { cand: runCand!, pool: [gap, tpl], context: ["gap"], cell: "c1", skipped: [], root: gap.id, out: ["gapObservation"] }
      const opt2 = { cand: { ...runCand!, id: "run/other" }, pool: [gap, tpl], context: ["gap"], cell: "c2", skipped: [], root: gap.id, out: ["gapObservation"] }
      const boostEmp = boostsOf([opt1, opt2], [{ alpha: 2, beta: 2, psi: { gapObservation: 0.2 } }, { alpha: 2, beta: 2 }], [{ root: gap }])
      expect(boostEmp?.[0]).toBeCloseTo(1.2, 5)
      expect(boostEmp?.[1]).toBeCloseTo(2.0, 5)
      const post: { at_seq: number; posts: Post[] } = {
        at_seq: 10,
        posts: [
          { alpha: 2, beta: 2, psi: { other: 0.5 } as Record<string, number> },
          { alpha: 2, beta: 2, psi: { gapObservation: 2.0, gitLand: 1.0 } as Record<string, number> },
        ],
      }
      const boosts = boostsOf([opt1, opt2], post.posts, [{ root: gap }])
      expect(boosts![0]).toBe(1)
      expect(boosts![1]).toBeCloseTo(3.0, 5)
      let picked1 = 0
      for (let seed = 1; seed <= 40; seed++) {
        const d = drawn("treated", [ch], [opt1, opt2], post, seed, {
          episodes_ms: 1, episodes_reads: 1, choices_ms: 1, posterior_ms: 1, posterior_reads: 1, cands: 2, cells: 2,
        }, performance.now(), { boosts })
        expect(d.row.posts).toEqual([
          { alpha: 2, beta: 2 },
          { alpha: 2, beta: 2 },
        ])
        if (d.i === 1) picked1++
      }
      expect(picked1).toBeGreaterThan(25)
    } finally {
      forgetDeclaredInputs()
      globalThis.fetch = origFetch
    }
  })
})
