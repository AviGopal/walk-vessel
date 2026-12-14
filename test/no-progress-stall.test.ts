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
})
