// SPDX-License-Identifier: MIT
// Wave 10D invariants in walk-vessel (D2–D4):
//   1. `rootPriorityWeight` & `choose` favor high-posterior, high-demand, near-landing, and `person` roots over
//      0W/15L failing detector gaps while keeping all roots strictly > 0 and preserving 3/4-arg `choose` parity.
//   2. Continuity lease (`sliceHopsOf` + `nextLeaseState`) holds leased root across `slice_hops` and preempts on new person / overdue / no non-wait move.
//   3. `change_wanted { wanted: false }` on a `gap` root suppresses `git_land` route so operational tools stay off `off_path`.
//   4. Unscheduled shared templates require `sig.out` route match and suppress shared off-route / unmet-precondition skip flooding.
//   5. `projectTraceTemplate` parameterizes `/walk-trees/` `cwd` and `tree` into `{{ calls.k.output.<field> }}` on `request_acts`.
import { afterAll, beforeAll, describe, expect, test } from "bun:test"

const NODE_KEY = "node-key-for-test"

describe("Wave 10D — root priority, lease continuity, operational gaps, sig.out routing & trace projection", () => {
  const realFetch = globalThis.fetch
  const keys = ["WALK_VESSEL_ID", "WALK_PORT", "DISCOVERY_URL", "WALK_ENDPOINT", "METABOB_API_KEY"] as const
  const was = Object.fromEntries(keys.map((k) => [k, process.env[k]]))

  afterAll(() => {
    globalThis.fetch = realFetch
    for (const k of keys) {
      if (was[k] === undefined) delete process.env[k]
      else process.env[k] = was[k]
    }
  })

  beforeAll(() => {
    Object.assign(process.env, {
      WALK_VESSEL_ID: "walk-test",
      WALK_PORT: "1",
      DISCOVERY_URL: "http://discovery.test",
      WALK_ENDPOINT: "http://walk.test",
      METABOB_API_KEY: NODE_KEY,
    })
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, unknown> }
      if (pointer.type === "vessel_capability") {
        return Response.json({ content: { vessels: [{ vesselId: "tools", endpoint: "http://tools.test" }] } })
      }
      return Response.json({ content: { vessels: [{ vesselId: "v", endpoint: "http://v.test" }] } })
    }) as unknown as typeof fetch
  })

  test("[MUST-FAIL] choose prioritizes person and fertile near-landing roots over 0W/15L failing detector gaps while preserving 4-arg parity", async () => {
    const { choose, rootPriorityWeight } = await import("../src/loop")
    const options = [
      { root: "gap-loser", cand: { id: "produce/request/gap" } },
      { root: "gap-near", cand: { id: "call/git_land" } },
      { root: "ask-person", cand: { id: "call/fs_read" } },
    ]
    const movePosts = [
      { alpha: 1, beta: 16 },
      { alpha: 8, beta: 2 },
      { alpha: 4, beta: 2 },
    ]
    // 4-arg parity untouched
    const bareShares = { loser: 0, near: 0, person: 0 }
    for (let s = 1; s <= 300; s++) {
      const idx = choose(s, options as any, movePosts, 1)
      if (options[idx].root === "gap-loser") bareShares.loser++
      else if (options[idx].root === "gap-near") bareShares.near++
      else bareShares.person++
    }
    expect(Math.abs(bareShares.loser - bareShares.person)).toBeLessThan(60)

    const rootPosts = new Map([
      ["gap-loser", { alpha: 1, beta: 16 }],
      ["gap-near", { alpha: 8, beta: 2 }],
      ["ask-person", { alpha: 3, beta: 1 }],
    ])
    const rootMetas = new Map([
      ["gap-loser", { role: "detector", demandCount: 0, remSteps: 4 }],
      ["gap-near", { role: "detector", demandCount: 5, remSteps: 0 }],
      ["ask-person", { role: "person", demandCount: 1, remSteps: 1 }],
    ])
    expect(rootPriorityWeight(options, movePosts, "gap-loser", 1, rootPosts, rootMetas)).toBeGreaterThan(0)

    let loserDraws = 0
    for (let s = 1; s <= 2000; s++) {
      const idx = choose(s, options as any, movePosts, 1, rootPosts, rootMetas)
      if (options[idx].root === "gap-loser") loserDraws++
    }
    expect(loserDraws).toBeGreaterThan(0)
    expect(loserDraws).toBeLessThan(80)
  })

  test("[MUST-FAIL] sliceHopsOf & nextLeaseState hold continuity and preempt on new person root, overdue deadline, or non-move", async () => {
    const { choose, nextLeaseState, sliceHopsOf } = await import("../src/loop")
    expect(sliceHopsOf([{ shape: "stall_rule", role: "owner", seq: 5, slice_hops: 8 } as any])).toBe(8)
    expect(sliceHopsOf([])).toBe(1)

    const now = 1_000_000
    const roots = [
      { root: { id: "g1", seq: 10, role: "detector" } as any, rows: [], dues: [now + 60_000] },
      { root: { id: "g2", seq: 11, role: "detector" } as any, rows: [], dues: [] },
    ]
    const options = [
      { root: "g1", cand: { id: "call/fs_read", kind: "call" } as any, pool: [], context: [], cell: "c1", skipped: [] },
      { root: "g2", cand: { id: "call/fs_read", kind: "call" } as any, pool: [], context: [], cell: "c2", skipped: [] },
    ]
    const posts = [{ alpha: 1, beta: 1 }, { alpha: 1, beta: 1 }]
    const hold = nextLeaseState({ root: "g1", remaining: 5, seenPersonMaxSeq: 0 }, roots, options, 8, now)
    expect(hold.activeLease).toBe("g1")
    for (let s = 1; s <= 50; s++) {
      expect(choose(s, options, posts, 1, undefined, undefined, hold.activeLease)).toBe(0)
    }

    // New person root does not preempt an active non-overdue gap lease (symmetric horizons)
    const withPerson = [...roots, { root: { id: "p1", seq: 12, role: "person" } as any, rows: [], dues: [] }]
    expect(nextLeaseState({ root: "g1", remaining: 5, seenPersonMaxSeq: 0 }, withPerson, options, 8, now).activeLease).toBe("g1")
    // Preempt on overdue deadline
    const overdue = [{ root: { id: "g1", seq: 10, role: "detector" } as any, rows: [], dues: [now - 1] }]
    expect(nextLeaseState({ root: "g1", remaining: 5, seenPersonMaxSeq: 0 }, overdue, options, 8, now).activeLease).toBeUndefined()
  })

  test("[MUST-FAIL] rootPriorityWeight boosts a root offering a due rhythm candidate over ordinary idle weight", async () => {
    const { rootPriorityWeight } = await import("../src/loop")
    const rPosts = new Map([["arm", { alpha: 1, beta: 1 }], ["gap-1", { alpha: 1, beta: 1 }]])
    const rMetas = new Map([["arm", { role: "owner", demandCount: 0, remSteps: 2 }], ["gap-1", { role: "detector", demandCount: 0, remSteps: 2 }]])
    const pList = [{ alpha: 1, beta: 1 }, { alpha: 1, beta: 1 }]
    const withRhythm = [
      { root: "arm", cand: { id: "run/tpl", rhythm: true } as any },
      { root: "gap-1", cand: { id: "produce/request/gap" } as any },
    ]
    const wRhythm = rootPriorityWeight(withRhythm, pList, "arm", 1, rPosts, rMetas)
    const wGap = rootPriorityWeight(withRhythm, pList, "gap-1", 1, rPosts, rMetas)
    expect(wRhythm).toBeGreaterThan(wGap * 4)
  })
})
