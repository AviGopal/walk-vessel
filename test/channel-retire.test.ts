// SPDX-License-Identifier: MIT
// The newest channel row per key (calls[0].pointer.model when non-empty, else calls) supersedes older ones, and one
// marked retired drops the channel from produce candidates; a newer active row for the same key offers it again.
import { afterAll, beforeAll, describe, expect, test } from "bun:test"

const own = (x: Record<string, unknown>, seq: number) => ({ ...x, seq, role: "owner" })
const root = { shape: "world_changed", id: "w1", seq: 1, role: "person", what: "fix the failing test" }
const schema = own({ shape: "shape_schema", id: "s1", target: "answer", inputs: ["world_changed"] }, 2)
const llm = (model: string, extra: Record<string, unknown> = {}) => [{
  pointer: { type: "llm_completion", model, ...extra },
  input_field: "prompt",
  output_field: "content",
  producer_field: "model",
}]

describe("channel retirement and latest-per-channel superseding", () => {
  const realFetch = globalThis.fetch
  const keys = ["WALK_VESSEL_ID", "WALK_PORT", "DISCOVERY_URL", "WALK_ENDPOINT", "METABOB_API_KEY"] as const
  const was = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
  afterAll(() => {
    globalThis.fetch = realFetch
    for (const k of keys) if (was[k] === undefined) delete process.env[k]; else process.env[k] = was[k]
  })
  beforeAll(() => {
    Object.assign(process.env, {
      WALK_VESSEL_ID: "walk-test", WALK_PORT: "1", DISCOVERY_URL: "http://discovery.test",
      WALK_ENDPOINT: "http://walk.test", METABOB_API_KEY: "node-key-for-test",
    })
    globalThis.fetch = (async () => Response.json({ content: { vessels: [{ vesselId: "v" }] } })) as unknown as typeof fetch
  })

  const produceIds = async (pool: any[]): Promise<string[]> => {
    const { applicable } = await import("../src/applicable")
    return (await applicable(pool, [], Date.now(), { root: "w1" }))
      .filter((c) => c.kind === "produce")
      .map((c) => c.id)
      .sort()
  }

  test("[MUST-FAIL] a retired channel produces no candidates while non-retired sibling channels stay offered", async () => {
    const chA = own({ shape: "channel", id: "ch-a", calls: llm("model/alpha") }, 3)
    const chB = own({ shape: "channel", id: "ch-b", calls: llm("model/beta") }, 4)
    const retireA = own({ shape: "channel", id: "ch-a-ret", calls: llm("model/alpha"), retired: true }, 10)
    expect(await produceIds([root, schema, chA, chB, retireA])).toEqual(["produce/answer/ch-b"])
    // ordering in the pool array does not matter: seq decides
    expect(await produceIds([root, schema, retireA, chB, chA])).toEqual(["produce/answer/ch-b"])
  })

  test("[MUST-FAIL] a newer active channel row for the same model supersedes the older row instead of offering both", async () => {
    const chOld = own({ shape: "channel", id: "ch-a-old", calls: llm("model/alpha") }, 3)
    const chNew = own({ shape: "channel", id: "ch-a-new", calls: llm("model/alpha", { max_tokens: 16384 }) }, 8)
    const chB = own({ shape: "channel", id: "ch-b", calls: llm("model/beta") }, 4)
    expect(await produceIds([root, schema, chOld, chB, chNew])).toEqual(["produce/answer/ch-a-new", "produce/answer/ch-b"])
    expect(await produceIds([root, schema, chNew, chOld])).toEqual(["produce/answer/ch-a-new"])
  })

  test("[GUARD] a newer active row after a retired row re-enables the channel under the newest id", async () => {
    const ch1 = own({ shape: "channel", id: "ch-a-1", calls: llm("model/alpha") }, 3)
    const chRet = own({ shape: "channel", id: "ch-a-ret", calls: llm("model/alpha"), retired: true }, 6)
    const ch2 = own({ shape: "channel", id: "ch-a-2", calls: llm("model/alpha", { max_tokens: 16384 }) }, 9)
    expect(await produceIds([root, schema, ch1, chRet, ch2])).toEqual(["produce/answer/ch-a-2"])
  })

  test("[MUST-FAIL] channels without pointer.model key by calls and honour retirement", async () => {
    const callsA = [{ pointer: { type: "custom_channel", tag: "a" } }]
    const callsB = [{ pointer: { type: "custom_channel", tag: "b" } }]
    const chA = own({ shape: "channel", id: "ch-raw-a", calls: callsA }, 3)
    const chB = own({ shape: "channel", id: "ch-raw-b", calls: callsB }, 4)
    const retireA = own({ shape: "channel", id: "ch-raw-a-ret", calls: callsA, retired: true }, 7)
    expect(await produceIds([root, schema, chA, chB, retireA])).toEqual(["produce/answer/ch-raw-b"])

    // empty calls without role (legacy test shape) and empty model string both fall back cleanly to calls key
    const bare = { shape: "channel", id: "ch-bare", seq: 3, calls: [] }
    const bareRet = { shape: "channel", id: "ch-bare-ret", seq: 5, calls: [], retired: true }
    expect(await produceIds([root, schema, bare])).toEqual(["produce/answer/ch-bare"])
    expect(await produceIds([root, schema, bare, bareRet])).toEqual([])

    const emptyModelA = own({ shape: "channel", id: "ch-em-a", calls: llm("", { tag: "a" }) }, 3)
    const emptyModelB = own({ shape: "channel", id: "ch-em-b", calls: llm("", { tag: "b" }) }, 4)
    const emptyModelARet = own({ shape: "channel", id: "ch-em-a-ret", calls: llm("", { tag: "a" }), retired: true }, 6)
    expect(await produceIds([root, schema, emptyModelA, emptyModelB, emptyModelARet])).toEqual(["produce/answer/ch-em-b"])
  })

  test("[MUST-FAIL] spend.fallback_from cools down a failover channel for 360s while healthy siblings exist, and falls back if all channels fail over", async () => {
    const { applicable } = await import("../src/applicable")
    const now = 1_700_000_500_000
    const chPrimary = own({ shape: "channel", id: "ch-pri", calls: llm("model/primary") }, 3)
    const chFailover = own({ shape: "channel", id: "ch-fb", calls: llm("model/failover") }, 4)
    const selFb = { shape: "selection", id: "sel-fb-1", seq: 5, role: "walk", root: "w1", a: "produce/answer/ch-fb" }
    const recentT = new Date(now - 60_000).toISOString()
    const expiredT = new Date(now - 400_000).toISOString()
    const descFb = { shape: "request", id: "req-fb-1", seq: 6, role: "described", root: "w1", selection_ref: "sel-fb-1", t: recentT, none: "", spend: { model: "model/cheap", fallback_from: "model/failover" } }

    const idsAt = async (pool: any[], at = now): Promise<string[]> =>
      (await applicable(pool, [], at, { root: "w1" })).filter((c) => c.kind === "produce").map((c) => c.id).sort()

    // While ch-pri is healthy, ch-fb cools down after fallback_from
    expect(await idsAt([root, schema, chPrimary, chFailover, selFb, descFb])).toEqual(["produce/answer/ch-pri"])
    // After 360_000ms cooldown expires, ch-fb is probed again automatically
    expect(await idsAt([root, schema, chPrimary, chFailover, selFb, { ...descFb, t: expiredT }])).toEqual(["produce/answer/ch-fb", "produce/answer/ch-pri"])
    // If all live channels have recent fallback_from, none are starved
    const selPri = { shape: "selection", id: "sel-pri-1", seq: 7, role: "walk", root: "w1", a: "produce/answer/ch-pri" }
    const failPri = { shape: "failure", id: "fail-pri-1", seq: 8, role: "walk", selection_ref: "sel-pri-1", t: recentT, status: 422, spend: { model: "model/cheap", fallback_from: "model/primary" } }
    expect(await idsAt([root, schema, chPrimary, chFailover, selFb, descFb, selPri, failPri])).toEqual(["produce/answer/ch-fb", "produce/answer/ch-pri"])
  })

  test("[MUST-FAIL] activity_template supersedes retires unguarded predecessors, duplicate clones, and composite wrappers without spurious skips", async () => {
    const { applicable } = await import("../src/applicable")
    const gapHorizon = { shape: "gap", id: "g-hz", seq: 1, role: "detector", gap_id: "horizon:unmodeled:tcp-9479", status: "open", category: "unmodeled_horizon", kind: "tcp", target: "127.0.0.1:9479" }
    const gapLanding = { shape: "gap", id: "g-ui", seq: 2, role: "detector", gap_id: "surface:perception:landing", status: "open", category: "surface_perception" }
    const tBroad = { shape: "activity_template", id: "t-broad", seq: 3, role: "walk", sig: { in: ["gap"], out: ["fileContent"] }, calls: [{ shape: "fs_read", pointer: { path: "landing.ts" } }] }
    const tBroadClone = { ...tBroad, id: "t-broad-clone", seq: 4 }
    const tWrapper = { shape: "activity_template", id: "t-wrap", seq: 5, role: "walk", sig: { in: ["gap"], out: ["fileContent"] }, calls: [{ shape: "activity_template", pointer: { template_ref: "t-broad" } }] }
    const tGuarded = { shape: "activity_template", id: "t-guarded", seq: 6, role: "walk", supersedes: ["t-broad"], sig: { in: ["gap"], out: ["fileContent"], where: [{ gap_id: "surface:perception:landing" }] }, calls: tBroad.calls }

    const skHz: any[] = []
    const candsHz = await applicable([gapHorizon, tBroad, tBroadClone, tWrapper, tGuarded], skHz, Date.now(), { root: "g-hz" })
    expect(candsHz.filter((c) => c.kind === "run").map((c) => c.id)).toEqual([])
    expect(skHz.some((s) => ["t-broad", "t-broad-clone", "t-wrap"].includes(s.id))).toBe(false)

    const candsUi = await applicable([gapLanding, tBroad, tBroadClone, tWrapper, tGuarded], [], Date.now(), { root: "g-ui" })
    expect(candsUi.filter((c) => c.kind === "run").map((c) => c.id)).toEqual(["run/t-guarded"])
  })
})
