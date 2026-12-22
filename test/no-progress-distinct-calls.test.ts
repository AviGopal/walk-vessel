// SPDX-License-Identifier: MIT
import { describe, expect, test } from "bun:test"

process.env.WALK_VESSEL_ID ??= "walk-vessel"
process.env.WALK_PORT ??= "8530"
process.env.WALK_ENDPOINT ??= "http://127.0.0.1:8530"
process.env.DISCOVERY_URL ??= "http://127.0.0.1:8100"
process.env.METABOB_API_KEY ??= "mb-test-stall"

describe("walk-vessel distinct-call progress", () => {
  test("[MUST-FAIL] consecutive distinct-argument non-pure-read calls with a repeated output shape do not stall, while identical repeats do", async () => {
    const { stalls } = await import("../src/loop")
    const shared = [
      { id: "sr", seq: 1, shape: "stall_rule", role: "owner", after_rows: 1000, ends_after: 2 },
      { id: "rh", seq: 2, shape: "rhythm", role: "owner", target: "stall", every_ms: 900_000, max_hops_without_progress: 4 },
    ] as any
    const root = { id: "r1", seq: 10, shape: "world_changed", role: "person", what: "fix bug" } as any
    const mkRows = (args: string[]): any[] => {
      const xs: any[] = []
      let q = 11
      args.forEach((arg, i) => {
        const s = `s-${i}`, c = `c-${i}`
        xs.push(
          { id: s, seq: q++, shape: "selection", role: "walk", root: "r1", a: `call/fs_edit@${arg}`, input_refs: ["r1"] },
          { id: `hs-${i}`, seq: q++, shape: "hop", phase: "started", kind: "call", role: "walk", root: "r1", selection_ref: s, call_id: c, pointer_type: "fs_edit", input_refs: ["r1"] },
          { id: `o-${i}`, seq: q++, shape: "recordReadResult", role: "walk", root: "r1", selection_ref: s, call_id: c, input_refs: ["r1"] },
          { id: `he-${i}`, seq: q++, shape: "hop", phase: "ended", kind: "call", role: "walk", root: "r1", selection_ref: s, call_id: c, pointer_type: "fs_edit", output_shape: "recordReadResult", input_refs: ["r1"] },
        )
      })
      return xs
    }
    const mkHopArgsRows = (cmds: string[]): any[] => {
      const xs: any[] = []
      let q = 11
      cmds.forEach((command, i) => {
        const s = `sh-s-${i}`, c = `sh-c-${i}`
        xs.push(
          { id: s, seq: q++, shape: "selection", role: "walk", root: "r1", a: "call/bounded_shell", input_refs: ["r1"] },
          { id: `sh-hs-${i}`, seq: q++, shape: "hop", phase: "started", kind: "call", role: "walk", root: "r1", selection_ref: s, call_id: c, pointer_type: "bounded_shell", args: { command, cwd: "/workspace" }, input_refs: ["r1"] },
          { id: `sh-o-${i}`, seq: q++, shape: "boundedShellResult", role: "walk", root: "r1", selection_ref: s, call_id: c, input_refs: ["r1"] },
          { id: `sh-he-${i}`, seq: q++, shape: "hop", phase: "ended", kind: "call", role: "walk", root: "r1", selection_ref: s, call_id: c, pointer_type: "bounded_shell", output_shape: "boundedShellResult", input_refs: ["r1"] },
        )
      })
      return xs
    }
    const fires = (rows: any[]): boolean =>
      stalls(shared, [{ root, rows }], [{ root: "r1" }], 200, Date.now()).some((r) => r.kind === "stall" && r.reason === "no_progress")
    expect(fires([root, ...mkRows(["a", "b", "c", "d", "e", "f"])])).toBe(false)
    expect(fires([root, ...mkRows(["a", "a", "a", "a", "a", "a"])])).toBe(true)
    expect(fires([root, ...mkHopArgsRows(["cmd1", "cmd2", "cmd3", "cmd4", "cmd5", "cmd6"])])).toBe(false)
    expect(fires([root, ...mkHopArgsRows(["cmd1", "cmd1", "cmd1", "cmd1", "cmd1", "cmd1"])])).toBe(true)
    // Read-only bounded_shell inspections rotating without any write DO trigger no_progress stall
    expect(fires([root, ...mkHopArgsRows(["grep -rn a src/", "git show HEAD", "git status", "bun test", "git log -n 5", "cat src/index.ts"])])).toBe(true)
  })

  test("[MUST-FAIL] applicable blocks duplicate read-only bounded_shell commands until a state-changing write runs", async () => {
    const { applicable } = await import("../src/applicable")
    const origFetch = globalThis.fetch
    globalThis.fetch = (async () => Response.json({ content: { vessels: [{ vesselId: "v" }] } })) as unknown as typeof fetch
    try {
      const root = { id: "g1", seq: 1, shape: "gap", role: "detector", gap_id: "op:1", status: "open" }
      const req1 = { id: "rq1", seq: 2, shape: "request", role: "described", root: "g1", pointer: { type: "bounded_shell", command: "grep -rn EXEC_TIMEOUT_MS src/", cwd: "/w" } }
      const sel1 = { id: "sl1", seq: 3, shape: "selection", role: "walk", root: "g1", from: "rq1", a: "call/bounded_shell" }
      const hs1 = { id: "hs1", seq: 4, shape: "hop", phase: "started", kind: "call", role: "walk", selection_ref: "sl1", call_id: "c1", pointer_type: "bounded_shell", args: { command: "grep -rn EXEC_TIMEOUT_MS src/", cwd: "/w" } }
      const he1 = { id: "he1", seq: 5, shape: "hop", phase: "ended", kind: "call", role: "walk", selection_ref: "sl1", call_id: "c1", pointer_type: "bounded_shell", output: { shape: "boundedShellResult", exit_code: 0 } }
      const reqDup = { id: "rq2", seq: 6, shape: "request", role: "described", root: "g1", pointer: { type: "bounded_shell", command: "grep -rn EXEC_TIMEOUT_MS src/", cwd: "/w" } }

      const sk1: any[] = []
      const cands1 = await applicable([root, req1, sel1, hs1, he1, reqDup], sk1, Date.now(), { root: "g1" })
      expect(cands1.filter((c) => c.kind === "call")).toHaveLength(0)
      expect(sk1.some((s) => s.id === "rq2" && String(s.unserved?.[0]).includes("identical read already answered"))).toBe(true)

      // After a state-changing call (fs_edit), re-running the read-only shell command (e.g. grep or bun test) is permitted again
      const selEdit = { id: "sl2", seq: 7, shape: "selection", role: "walk", root: "g1", a: "call/fs_edit" }
      const hsEdit = { id: "hs2", seq: 8, shape: "hop", phase: "started", kind: "call", role: "walk", selection_ref: "sl2", call_id: "c2", pointer_type: "fs_edit", args: { path: "/w/src/a.ts" } }
      const heEdit = { id: "he2", seq: 9, shape: "hop", phase: "ended", kind: "call", role: "walk", selection_ref: "sl2", call_id: "c2", pointer_type: "fs_edit", output: { shape: "fileEdited", ok: true } }
      const reqAfter = { id: "rq3", seq: 10, shape: "request", role: "described", root: "g1", pointer: { type: "bounded_shell", command: "grep -rn EXEC_TIMEOUT_MS src/", cwd: "/w" } }
      const sk2: any[] = []
      const cands2 = await applicable([root, req1, sel1, hs1, he1, selEdit, hsEdit, heEdit, reqAfter], sk2, Date.now(), { root: "g1" })
      expect(cands2.filter((c) => c.kind === "call").map((c) => c.id)).toEqual(["call/bounded_shell"])
      expect(sk2).toHaveLength(0)

      // Sliding window: after 5 newer answered reads of the same pointer_type, an earlier read is eligible again
      const readPool: any[] = [root, req1, sel1, hs1, he1]
      let seq = 11
      for (let i = 1; i <= 5; i++) {
        const rq = { id: `rq_w_${i}`, seq: seq++, shape: "request", role: "described", root: "g1", pointer: { type: "bounded_shell", command: `echo ${i}`, cwd: "/w" } }
        const sl = { id: `sl_w_${i}`, seq: seq++, shape: "selection", role: "walk", root: "g1", from: rq.id, a: "call/bounded_shell" }
        const hs = { id: `hs_w_${i}`, seq: seq++, shape: "hop", phase: "started", kind: "call", role: "walk", selection_ref: sl.id, call_id: `c_w_${i}`, pointer_type: "bounded_shell", args: { command: `echo ${i}`, cwd: "/w" } }
        const he = { id: `he_w_${i}`, seq: seq++, shape: "hop", phase: "ended", kind: "call", role: "walk", selection_ref: sl.id, call_id: `c_w_${i}`, pointer_type: "bounded_shell", output: { shape: "boundedShellResult", exit_code: 0 } }
        readPool.push(rq, sl, hs, he)
      }
      const reqEvicted = { id: "rq_evicted", seq: seq++, shape: "request", role: "described", root: "g1", pointer: { type: "bounded_shell", command: "grep -rn EXEC_TIMEOUT_MS src/", cwd: "/w" } }
      const sk3: any[] = []
      const cands3 = await applicable([...readPool, reqEvicted], sk3, Date.now(), { root: "g1" })
      expect(cands3.filter((c) => c.kind === "call").map((c) => c.id)).toEqual(["call/bounded_shell"])
      expect(sk3).toHaveLength(0)
    } finally {
      globalThis.fetch = origFetch
    }
  })
})
