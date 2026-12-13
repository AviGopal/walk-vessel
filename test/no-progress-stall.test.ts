// SPDX-License-Identifier: MIT
import { afterAll, beforeAll, describe, expect, test } from "bun:test"

const realFetch = globalThis.fetch
const keys = ["WALK_VESSEL_ID", "WALK_PORT", "DISCOVERY_URL", "WALK_ENDPOINT", "METABOB_API_KEY"] as const
const was = Object.fromEntries(keys.map((k) => [k, process.env[k]]))

let stalls: (shared: any[], roots: any[], options: Array<{ root: string }>, at: number, now: number) => Array<Record<string, unknown>>
let applicable: (pool: any[], skipped?: any[], now?: number, note?: any, answers?: Record<string, string>) => Promise<any[]>

beforeAll(async () => {
  Object.assign(process.env, {
    WALK_VESSEL_ID: "walk-test",
    WALK_PORT: "1",
    DISCOVERY_URL: "http://discovery.test",
    WALK_ENDPOINT: "http://walk.test",
    METABOB_API_KEY: "k",
  })
  globalThis.fetch = (async () => Response.json({ content: { vessels: [{ vesselId: "v" }] } })) as unknown as typeof fetch
  const loop = await import("../src/loop")
  const app = await import("../src/applicable")
  stalls = loop.stalls as unknown as typeof stalls
  applicable = app.applicable as unknown as typeof applicable
})

afterAll(() => {
  globalThis.fetch = realFetch
  for (const k of keys) if (was[k] === undefined) delete process.env[k]; else process.env[k] = was[k]
})

describe("endogenous no_progress state-transition horizon", () => {
  const shared = [
    { id: "sr", seq: 1, shape: "stall_rule", role: "owner", after_rows: 1000, ends_after: 2 },
    { id: "rh", seq: 2, shape: "rhythm", role: "owner", target: "stall", every_ms: 900_000, max_hops_without_progress: 4 },
  ]
  const root = { id: "r1", seq: 10, shape: "world_changed", role: "person", what: "fix bug", repo: "records-vessel" }

  test("[MUST-FAIL] repeated codeReadResult/boundedShellResult rows after first appearance do not reset no_progress, and final strike emits selection_ref debits", () => {
    const rows: any[] = [
      root,
      // First appearance of codeReadResult and boundedShellResult (initial progress)
      { id: "s0", seq: 11, shape: "selection", role: "walk", root: "r1", a: "produce/request/ch1" },
      { id: "cr0", seq: 12, shape: "codeReadResult", role: "walk", root: "r1", selection_ref: "s0", path: "src/store.ts" },
      { id: "s1", seq: 13, shape: "selection", role: "walk", root: "r1", a: "call/bounded_shell" },
      { id: "bs0", seq: 14, shape: "boundedShellResult", role: "walk", root: "r1", selection_ref: "s1", command: "git log" },
      // 4 more selections repeating already-seen read/shell shapes (no new episode state)
      { id: "s2", seq: 15, shape: "selection", role: "walk", root: "r1", a: "produce/request/ch1" },
      { id: "s3", seq: 16, shape: "selection", role: "walk", root: "r1", a: "call/code_read_lines" },
      { id: "cr1", seq: 17, shape: "codeReadResult", role: "walk", root: "r1", selection_ref: "s3", path: "src/store.ts" },
      { id: "s4", seq: 18, shape: "selection", role: "walk", root: "r1", a: "produce/request/ch1" },
      { id: "s5", seq: 19, shape: "selection", role: "walk", root: "r1", a: "call/bounded_shell" },
      { id: "bs1", seq: 20, shape: "boundedShellResult", role: "walk", root: "r1", selection_ref: "s5", command: "git log" },
    ]
    const strike1 = stalls(shared, [{ root, rows }], [{ root: "r1" }], 25, Date.now())
    expect(strike1).toHaveLength(1)
    expect(strike1[0]).toMatchObject({ shape: "failure", kind: "stall", reason: "no_progress", root: "r1", said: 1, ends_after: 2 })

    // Record Strike 1, then 4 more read/shell selections -> Strike 2 + terminal ends: "stall" with selection_ref
    const rows2 = [
      ...rows,
      { id: "st1", seq: 21, role: "walk", ...strike1[0] },
      { id: "s6", seq: 22, shape: "selection", role: "walk", root: "r1", a: "produce/request/ch1" },
      { id: "s7", seq: 23, shape: "selection", role: "walk", root: "r1", a: "call/code_read_lines" },
      { id: "cr2", seq: 24, shape: "codeReadResult", role: "walk", root: "r1", selection_ref: "s7" },
      { id: "s8", seq: 25, shape: "selection", role: "walk", root: "r1", a: "produce/request/ch1" },
      { id: "s9", seq: 26, shape: "selection", role: "walk", root: "r1", a: "call/bounded_shell" },
      { id: "bs2", seq: 27, shape: "boundedShellResult", role: "walk", root: "r1", selection_ref: "s9" },
    ]
    const strike2 = stalls(shared, [{ root, rows: rows2 }], [{ root: "r1" }], 30, Date.now())
    const says = strike2.filter((r) => r.kind === "stall")
    const ends = strike2.filter((r) => r.ends === "stall")
    expect(says).toHaveLength(1)
    expect(says[0]).toMatchObject({ reason: "no_progress", said: 2, ends_after: 2 })
    expect(ends.map((r) => r.selection_ref)).toEqual(["s6", "s8"])
    expect(ends.every((r) => r.reason === "no_progress")).toBe(true)

    // Once ended, stalls() stays quiet on subsequent ticks
    const rows3 = [...rows2, ...strike2.map((r, i) => ({ id: `end-${i}`, seq: 28 + i, role: "walk", ...r }))]
    expect(stalls(shared, [{ root, rows: rows3 }], [{ root: "r1" }], 40, Date.now())).toEqual([])
  })

  test("[MUST-FAIL] new state shape or new commit SHA after Strike 1 resets hops and strike count", () => {
    const rows: any[] = [
      root,
      { id: "cr0", seq: 11, shape: "codeReadResult", role: "walk", root: "r1" },
      { id: "st1", seq: 16, shape: "failure", kind: "stall", reason: "no_progress", role: "walk", root: "r1", said: 1, ends_after: 2 },
      // Genuine edit (new shape) + commit (new commit SHA)
      { id: "ed1", seq: 17, shape: "codeReplaceResult", role: "walk", root: "r1" },
      { id: "cm1", seq: 18, shape: "gitCommitResult", role: "walk", root: "r1", commit: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
      // Only 2 selections since cm1 -> no stall yet
      { id: "s1", seq: 19, shape: "selection", role: "walk", root: "r1", a: "produce/request/ch1" },
      { id: "s2", seq: 20, shape: "selection", role: "walk", root: "r1", a: "call/git_diff" },
    ]
    expect(stalls(shared, [{ root, rows }], [{ root: "r1" }], 25, Date.now())).toEqual([])

    // 2 more selections (total 4 since cm1) -> Strike 1 again (NOT Strike 2), because real progress reset the strike count
    const rows2 = [
      ...rows,
      { id: "s3", seq: 21, shape: "selection", role: "walk", root: "r1", a: "produce/request/ch1" },
      { id: "s4", seq: 22, shape: "selection", role: "walk", root: "r1", a: "call/code_read_lines" },
    ]
    const out = stalls(shared, [{ root, rows: rows2 }], [{ root: "r1" }], 25, Date.now())
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ kind: "stall", reason: "no_progress", said: 1, ends_after: 2 })
  })

  test("[MUST-FAIL] applicable() parks a root ended by no_progress and wakes it on person follow-up or matching infra_window", async () => {
    const schema = { id: "sch-req", seq: 1, shape: "shape_schema", role: "owner", target: "request", inputs: ["world_changed"], context: ["failure"] }
    const ch = { id: "ch1", seq: 2, shape: "channel", role: "owner", calls: [{ pointer: { type: "llm_completion", model: "m1" } }] }
    const req = { id: "q1", seq: 15, shape: "request", role: "described", root: "r1", pointer: { type: "code_read_lines", path: "src/store.ts" } }
    const endStall = { id: "end1", seq: 20, shape: "failure", role: "walk", ends: "stall", reason: "no_progress", root: "r1" }
    const sharedIds = new Set([schema.id, ch.id])

    // Ended by no_progress: parked despite callable request
    const parked = await applicable([schema, ch, root, req, endStall], [], Date.now(), { root: "r1", awaits: true, shared: sharedIds })
    expect(parked).toEqual([])

    // Idle single-root mode returns wait_for only
    const parkedIdle = await applicable([schema, ch, root, req, endStall], [], Date.now(), { root: "r1", awaits: false, shared: sharedIds })
    expect(parkedIdle.map((c) => c.kind)).toEqual(["wait-for"])

    // Person follow-up after endStall wakes the root
    const follow = { id: "p2", seq: 25, shape: "world_changed", role: "person", root: "r1", what: "try summary.ts" }
    const wokenPerson = await applicable([schema, ch, root, req, endStall, follow], [], Date.now(), { root: "r1", awaits: true, shared: sharedIds })
    expect(wokenPerson.length).toBeGreaterThan(0)

    // Matching infra_window after endStall wakes the root
    const iw = { id: "iw1", seq: 25, shape: "infra_window", role: "owner", installed: [{ repo: "records-vessel" }] }
    const wokenIw = await applicable([schema, ch, root, req, endStall, iw], [], Date.now(), { root: "r1", awaits: true, shared: new Set([...sharedIds, iw.id]) })
    expect(wokenIw.length).toBeGreaterThan(0)
  })
})
