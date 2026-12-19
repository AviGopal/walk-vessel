// SPDX-License-Identifier: MIT
import { describe, expect, test } from "bun:test"

process.env.WALK_VESSEL_ID ??= "walk-vessel"
process.env.WALK_PORT ??= "8530"
process.env.WALK_ENDPOINT ??= "http://127.0.0.1:8530"
process.env.DISCOVERY_URL ??= "http://127.0.0.1:8100"
process.env.METABOB_API_KEY ??= "mb-test-stall"

describe("walk-vessel rotating read-only anti-stall", () => {
  test("[MUST-FAIL] rotating across distinct exploratory read tools triggers no_progress stall while a new commit gitDiff resets progress", async () => {
    const { stalls } = await import("../src/loop")
    const shared = [
      { id: "sr", seq: 1, shape: "stall_rule", role: "owner", after_rows: 1000, ends_after: 2 },
      { id: "rh", seq: 2, shape: "rhythm", role: "owner", target: "stall", every_ms: 900_000, max_hops_without_progress: 4 },
    ] as any
    const root = { id: "r1", seq: 10, shape: "world_changed", role: "person", what: "fix bug" } as any
    const readTools = [
      { tool: "code_read", outShape: "codeReadResult" },
      { tool: "code_grep", outShape: "codeGrepResult" },
      { tool: "code_files", outShape: "codeFilesResult" },
      { tool: "record_read", outShape: "recordReadResult" },
      { tool: "git_status", outShape: "gitStatus" },
    ]
    const epRows: any[] = [root]
    let seq = 11
    for (let i = 0; i < readTools.length; i++) {
      const { tool, outShape } = readTools[i]!
      epRows.push(
        { id: `s-${i}`, seq: seq++, shape: "selection", role: "walk", root: "r1", a: `call/${tool}`, input_refs: ["r1"] },
        { id: `hs-${i}`, seq: seq++, shape: "hop", phase: "started", kind: "call", role: "walk", root: "r1", selection_ref: `s-${i}`, call_id: `c-${i}`, pointer_type: tool, input_refs: ["r1"] },
        { id: `o-${i}`, seq: seq++, shape: outShape, role: "walk", root: "r1", selection_ref: `s-${i}`, call_id: `c-${i}`, input_refs: ["r1"] },
        { id: `he-${i}`, seq: seq++, shape: "hop", phase: "ended", kind: "call", role: "walk", root: "r1", selection_ref: `s-${i}`, call_id: `c-${i}`, pointer_type: tool, output_shape: outShape, input_refs: ["r1"] },
      )
    }

    const out = stalls(shared, [{ root, rows: epRows }], [{ root: "r1" }], seq + 5, Date.now())
    expect(out.some((r) => r.kind === "stall" && r.reason === "no_progress")).toBe(true)

    // A gitDiff with a new tree resets progress so stall does not fire
    const epWithCommit = [
      ...epRows,
      { id: "s-diff", seq: seq++, shape: "selection", role: "walk", root: "r1", a: "call/git_diff", input_refs: ["r1"] },
      { id: "o-diff", seq: seq++, shape: "gitDiff", role: "walk", root: "r1", selection_ref: "s-diff", tree: "abc123def456", input_refs: ["r1"] },
    ]
    const outAfterCommit = stalls(shared, [{ root, rows: epWithCommit }], [{ root: "r1" }], seq + 5, Date.now())
    expect(outAfterCommit.some((r) => r.kind === "stall" && r.reason === "no_progress")).toBe(false)
  })

  test("[MUST-FAIL] a detector's reopened gap row after a no_progress end wakes nothing, while a person's change does", async () => {
    const { stalls } = await import("../src/loop")
    const shared = [
      { id: "sr", seq: 1, shape: "stall_rule", role: "owner", after_rows: 1000, ends_after: 2 },
      { id: "rh", seq: 2, shape: "rhythm", role: "owner", target: "stall", every_ms: 900_000, max_hops_without_progress: 4 },
    ] as any
    const root = { id: "g1", seq: 10, shape: "gap", role: "detector", gap_id: "walk-failure:x", repo: "walk-vessel", status: "open" } as any
    const readTools = [
      { tool: "code_read", outShape: "codeReadResult" },
      { tool: "code_grep", outShape: "codeGrepResult" },
      { tool: "code_files", outShape: "codeFilesResult" },
      { tool: "record_read", outShape: "recordReadResult" },
      { tool: "git_status", outShape: "gitStatus" },
    ]
    const readRows = (from: number): any[] => {
      const xs: any[] = []
      let q = from
      for (let i = 0; i < 5; i++) {
        const { tool, outShape } = readTools[i % readTools.length]!
        const s = `s${from}-${i}`, c = `c${from}-${i}`
        xs.push(
          { id: s, seq: q++, shape: "selection", role: "walk", root: "g1", a: `call/${tool}`, input_refs: ["g1"] },
          { id: `hs${from}-${i}`, seq: q++, shape: "hop", phase: "started", kind: "call", role: "walk", root: "g1", selection_ref: s, call_id: c, pointer_type: tool, input_refs: ["g1"] },
          { id: `o${from}-${i}`, seq: q++, shape: outShape, role: "walk", root: "g1", selection_ref: s, call_id: c, input_refs: ["g1"] },
          { id: `he${from}-${i}`, seq: q++, shape: "hop", phase: "ended", kind: "call", role: "walk", root: "g1", selection_ref: s, call_id: c, pointer_type: tool, output_shape: outShape, input_refs: ["g1"] },
        )
      }
      return xs
    }
    const endRow = { id: "end-1", seq: 60, shape: "failure", role: "walk", ends: "stall", reason: "no_progress", root: "g1", input_refs: ["g1"] } as any
    const reopen = { id: "g1-2", seq: 61, shape: "gap", role: "detector", gap_id: "walk-failure:x", repo: "walk-vessel", status: "open", reopened: 1 } as any
    const person = { id: "p1", seq: 61, shape: "world_changed", role: "person", what: "try again" } as any
    const fires = (rows: any[]): boolean => stalls(shared, [{ root, rows } as any], [], 200, Date.now()).some((r) => r.kind === "stall" && r.reason === "no_progress")
    expect(fires([root, ...readRows(11), endRow, reopen, ...readRows(70)])).toBe(false)
    expect(fires([root, ...readRows(11), endRow, person, ...readRows(70)])).toBe(true)
  })

  test("[MUST-FAIL] a detector's reopened gap row does not re-arm applicable's no-progress wait, while a person's change does", async () => {
    const { applicable } = await import("../src/applicable")
    const root = { id: "g1", seq: 10, shape: "gap", role: "detector", gap_id: "walk-failure:x", repo: "walk-vessel", status: "open" } as any
    const endRow = { id: "end-1", seq: 60, shape: "failure", role: "walk", ends: "stall", reason: "no_progress", root: "g1", input_refs: ["g1"] } as any
    const reopen = { id: "g1-2", seq: 61, shape: "gap", role: "detector", gap_id: "walk-failure:x", repo: "walk-vessel", status: "open", reopened: 1 } as any
    const person = { id: "p1", seq: 61, shape: "world_changed", role: "person", what: "try again" } as any
    const note = { root: "g1", awaits: false, dues: [500] } as any
    const parkedWait = [{ pointer: { shapes: [] }, calls: [], t: "", id: "wait-for", kind: "wait-for" }]
    expect(await applicable([root, endRow, reopen] as any, [], 200, note)).toEqual(parkedWait)
    expect(await applicable([root, endRow, person] as any, [], 200, note)).not.toEqual(parkedWait)
  })
})


test("[MUST-FAIL] a passive exposure or horizonObservation row after a stall end does not re-arm the recurring stall, while a person's change does", async () => {
  const { stalls } = await import("../src/loop")
  const shared = [{ id: "sr", seq: 1, shape: "stall_rule", role: "owner", after_rows: 20 } as any]
  const root = { id: "r1", seq: 10, shape: "world_changed", role: "person", what: "fix bug" } as any
  const endRow = { id: "end-1", seq: 20, shape: "failure", role: "walk", ends: "stall", reason: "no_progress", root: "r1", input_refs: ["r1"] } as any
  const passiveRows = [
    { id: "ex-1", seq: 21, shape: "exposure", role: "horizon", root: "r1", input_refs: ["r1"] } as any,
    { id: "ho-1", seq: 21, shape: "horizonObservation", role: "horizon", root: "r1", input_refs: ["r1"] } as any,
  ]
  const person = { id: "p-1", seq: 22, shape: "world_changed", role: "person", what: "try again", root: "r1", input_refs: ["r1"] } as any
  const fires = (rows: any[]): boolean => stalls(shared, [{ root, rows } as any], [], 200, Date.now()).some((r) => r.kind === "stall")
  for (const p of passiveRows) expect(fires([root, endRow, p])).toBe(false)
  expect(fires([root, endRow, person])).toBe(true)
})

test("[MUST-FAIL] a passive exposure or horizonObservation row after a stall end does not re-arm stalls()' max-hops wake, while a person's change does", async () => {
  const { stalls } = await import("../src/loop")
  const shared = [
    { id: "sr", seq: 1, shape: "stall_rule", role: "owner", after_rows: 1000, ends_after: 2 },
    { id: "rh", seq: 2, shape: "rhythm", role: "owner", target: "stall", every_ms: 900_000, max_hops_without_progress: 4 },
  ] as any
  const root = { id: "r1", seq: 10, shape: "world_changed", role: "person", what: "fix bug" } as any
  const endRow = { id: "end-1", seq: 60, shape: "failure", role: "walk", ends: "stall", reason: "no_progress", root: "r1", input_refs: ["r1"] } as any
  const passive = (shape: string): any => ({ id: `x-${shape}`, seq: 61, shape, role: "horizon", root: "r1", input_refs: ["r1"] })
  const person = { id: "p-1", seq: 61, shape: "world_changed", role: "person", what: "try again", root: "r1", input_refs: ["r1"] } as any
  const sels = [1, 2, 3, 4].map((i): any => ({ id: `s-${i}`, seq: 61 + i, shape: "selection", role: "walk", root: "r1", a: "call/code_read", input_refs: ["r1"] }))
  const fires = (rows: any[]): boolean => stalls(shared, [{ root, rows } as any], [], 200, Date.now()).some((r) => r.kind === "stall" && r.reason === "no_progress")
  for (const p of [passive("exposure"), passive("horizonObservation")]) expect(fires([root, endRow, p, ...sels])).toBe(false)
  expect(fires([root, endRow, person, ...sels])).toBe(true)
})

test("[MUST-FAIL] walk-vessel infra_window does not wake no_progress-ended person asks or other-repo gaps, while still waking walk-vessel repo gaps", async () => {
  const { applicable } = await import("../src/applicable")
  const { stalls } = await import("../src/loop")
  const shared = [
    { id: "sr", seq: 1, shape: "stall_rule", role: "owner", after_rows: 1000, ends_after: 2 },
    { id: "rh", seq: 2, shape: "rhythm", role: "owner", target: "stall", every_ms: 900_000, max_hops_without_progress: 4 },
  ] as any
  const iwWalk = { id: "iw-w", seq: 61, shape: "infra_window", role: "owner", installed: [{ repo: "walk-vessel", vessel: "walk-vessel" }] } as any
  const parkedWait = [{ pointer: { shapes: [] }, calls: [], t: "", id: "wait-for", kind: "wait-for" }]

  const personRoot = { id: "p-root", seq: 10, shape: "world_changed", role: "person", what: "check host" } as any
  const pEnd = { id: "p-end", seq: 60, shape: "failure", role: "walk", ends: "stall", reason: "no_progress", root: "p-root", input_refs: ["p-root"] } as any
  const pSels = [1, 2, 3, 4].map((i): any => ({ id: `ps-${i}`, seq: 61 + i, shape: "selection", role: "walk", root: "p-root", a: "call/target_inspect", input_refs: ["p-root"] }))
  const sharedIds = new Set(["iw-w"])
  expect(await applicable([personRoot, pEnd, iwWalk] as any, [], 200, { root: "p-root", awaits: false, dues: [500], shared: sharedIds } as any)).toEqual(parkedWait)
  expect(stalls([...shared, iwWalk], [{ root: personRoot, rows: [personRoot, pEnd, ...pSels] } as any], [], 200, Date.now())).toEqual([])

  const hzGap = { id: "g-hz", seq: 10, shape: "gap", role: "detector", gap_id: "hz:1", repo: "horizon-vessel", status: "open" } as any
  const hzEnd = { id: "hz-end", seq: 60, shape: "failure", role: "walk", ends: "stall", reason: "no_progress", root: "g-hz", input_refs: ["g-hz"] } as any
  const hzSels = [1, 2, 3, 4].map((i): any => ({ id: `hzs-${i}`, seq: 61 + i, shape: "selection", role: "walk", root: "g-hz", a: "call/code_read", input_refs: ["g-hz"] }))
  expect(await applicable([hzGap, hzEnd, iwWalk] as any, [], 200, { root: "g-hz", awaits: false, dues: [500], shared: sharedIds } as any)).toEqual(parkedWait)
  expect(stalls([...shared, iwWalk], [{ root: hzGap, rows: [hzGap, hzEnd, ...hzSels] } as any], [], 200, Date.now())).toEqual([])

  const walkGap = { id: "g-wk", seq: 10, shape: "gap", role: "detector", gap_id: "wk:1", repo: "walk-vessel", status: "open" } as any
  const wkEnd = { id: "wk-end", seq: 60, shape: "failure", role: "walk", ends: "stall", reason: "no_progress", root: "g-wk", input_refs: ["g-wk"] } as any
  const wkSels = [1, 2, 3, 4].map((i): any => ({ id: `wks-${i}`, seq: 61 + i, shape: "selection", role: "walk", root: "g-wk", a: "call/code_read", input_refs: ["g-wk"] }))
  expect(await applicable([walkGap, wkEnd, iwWalk] as any, [], 200, { root: "g-wk", awaits: false, dues: [500], shared: sharedIds } as any)).not.toEqual(parkedWait)
  expect(stalls([...shared, iwWalk], [{ root: walkGap, rows: [walkGap, wkEnd, ...wkSels] } as any], [], 200, Date.now()).some((r) => r.kind === "stall" && r.reason === "no_progress")).toBe(true)
})