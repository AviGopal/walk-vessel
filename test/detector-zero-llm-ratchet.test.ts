// SPDX-License-Identifier: MIT
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import type { Row } from "../src/calls"

let seq = 0
const row = (shape: string, role: string, rest: Record<string, unknown> = {}, id?: string): Row & { role: string } => {
  seq += 1
  return {
    shape,
    id: id ?? `${shape}-${seq}`,
    seq,
    role,
    t: new Date(1_700_000_000_000 + seq * 1000).toISOString(),
    ...rest,
  } as Row & { role: string }
}

describe("Stage 1 detector zero-LLM fast-path and sink parking ratchet", () => {
  const realFetch = globalThis.fetch
  const keys = ["WALK_VESSEL_ID", "WALK_PORT", "DISCOVERY_URL", "WALK_ENDPOINT", "METABOB_API_KEY"] as const
  const prevEnv = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
  let applicable: typeof import("../src/applicable").applicable
  let stalls: typeof import("../src/loop").stalls
  let shapeAnswers: typeof import("../src/calls").shapeAnswers
  let forgetDeclaredInputs: typeof import("../src/calls").forgetDeclaredInputs
  let descPayload: Record<string, unknown>

  beforeAll(async () => {
    Object.assign(process.env, {
      WALK_VESSEL_ID: "walk-test",
      WALK_PORT: "1",
      DISCOVERY_URL: "http://discovery.test",
      WALK_ENDPOINT: "http://walk.test",
      METABOB_API_KEY: "test-node-key",
    })
    ;({ applicable } = await import("../src/applicable"))
    ;({ stalls } = await import("../src/loop"))
    ;({ shapeAnswers, forgetDeclaredInputs } = await import("../src/calls"))
  })

  beforeEach(() => {
    descPayload = {
      shape_answers: {
        hz_hn_ingestor: "conceptStored",
        hz_webhook_push: "webhookResult",
      },
      shape_inputs: {
        hz_hn_ingestor: { type: "object", required: ["item_id"], properties: { item_id: { type: "integer" } }, additionalProperties: false },
        hz_webhook_push: { type: "object", "x-mutates": true, required: ["item_id"], properties: { item_id: { type: "integer" } }, additionalProperties: false },
      },
      shape_consumes: {
        hz_hn_ingestor: [{ shape: "world_changed", binds: { item_id: "delta.added.0" } }],
      },
    }
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body ?? "{}")) as { pointer?: { type?: string } }
      const t = b?.pointer?.type
      if (t === "vesselCapability") {
        return Response.json({ content: { vessels: [{ vesselId: "v1", endpoint: "http://v1.test" }] } })
      }
      if (t === "shapeDescriptions") {
        return Response.json(descPayload)
      }
      return Response.json({})
    }) as typeof fetch
  })

  afterEach(() => {
    globalThis.fetch = realFetch
    forgetDeclaredInputs()
  })

  afterAll(() => {
    for (const k of keys) {
      if (prevEnv[k] === undefined) delete process.env[k]
      else process.env[k] = prevEnv[k]
    }
  })

  const baseShared = () => [
    row("channel", "owner", { model: "test-model" }, "ch-1"),
    row("shape_schema", "owner", { target: "request", inputs: [{ shape: "world_changed", ask: true }], schema: { type: "object" } }, "sch-req"),
    row("shape_schema", "owner", { target: "answer", inputs: [{ shape: "world_changed", ask: true }], context: [{ answers_a_call: true }], schema: { type: "object" } }, "sch-ans"),
    row("stall_rule", "owner", { after_rows: 2, ends_after: 2 }, "sr-1"),
    row("rhythm", "owner", { target: "stall", every_ms: 1000 }, "rhy-stall"),
  ]

  test("[MUST-FAIL] cold start with no matching graduated consumes or template still offers produce/request", async () => {
    descPayload = { shape_answers: {}, shape_inputs: {}, shape_consumes: {} }
    await shapeAnswers()
    const shared = baseShared()
    const root = row("world_changed", "detector", { bound_shape: "hz_new_feed", what: "brand new feed", delta: { added: [101] } }, "wc-cold")
    const pool = [...shared, root]
    const cands = await applicable(pool, [], Date.now(), { root: root.id, shared: new Set(shared.map((r) => r.id)), awaits: false })
    expect(cands.some((c) => c.id.startsWith("produce/request/"))).toBe(true)
  })

  test("[MUST-FAIL] zero-LLM fast-path on detector world_changed offers $0 graduated call and omits produce/request and produce/answer", async () => {
    await shapeAnswers()
    const shared = baseShared()
    const root = row("world_changed", "detector", { bound_shape: "hz_hn", what: "new HN item 901", delta: { added: [901] } }, "wc-fast")
    const pool = [...shared, root]
    const cands = await applicable(pool, [], Date.now(), { root: root.id, shared: new Set(shared.map((r) => r.id)), awaits: false })
    expect(cands.some((c) => c.id.startsWith("call/hz_hn_ingestor"))).toBe(true)
    expect(cands.some((c) => c.id.startsWith("produce/request/"))).toBe(false)
    expect(cands.some((c) => c.id.startsWith("produce/answer/"))).toBe(false)
  })

  test("[MUST-FAIL] sink parking after conceptStored or x-mutates hop omits produce/request and produce/answer and emits 0 stalls", async () => {
    await shapeAnswers()
    const shared = baseShared()

    // Case A: conceptStored sink
    const root1 = row("world_changed", "detector", { bound_shape: "hz_hn", what: "new HN item 902", delta: { added: [902] } }, "wc-park-1")
    const sel1 = row("selection", "walk", { root: root1.id, a: "call/hz_hn_ingestor", frontier: { id: root1.id, shape: "world_changed" } }, "sel-park-1")
    const hop1 = row("hop", "walk", { phase: "ended", kind: "call", selection_ref: sel1.id, call_id: "c-902", pointer_type: "hz_hn_ingestor", output: { shape: "conceptStored", concept_id: "concept_902" } }, "hop-park-1")
    const stored1 = row("conceptStored", "walk", { root: root1.id, selection_ref: sel1.id, call_id: "c-902", concept_id: "concept_902", input_refs: [root1.id] }, "cs-park-1")
    const ep1 = [root1, sel1, hop1, stored1]
    const cands1 = await applicable([...shared, ...ep1], [], Date.now(), { root: root1.id, shared: new Set(shared.map((r) => r.id)), awaits: false })
    expect(cands1.some((c) => c.id.startsWith("produce/request/"))).toBe(false)
    expect(cands1.some((c) => c.id.startsWith("produce/answer/"))).toBe(false)
    expect(stalls(shared, [{ root: root1, rows: ep1 }], [], seq + 100, Date.now() + 60_000)).toEqual([])

    // Case B: x-mutates: true hop sink
    const root2 = row("world_changed", "detector", { bound_shape: "hz_hn", what: "new HN item 903", delta: { added: [903] } }, "wc-park-2")
    const sel2 = row("selection", "walk", { root: root2.id, a: "call/hz_webhook_push" }, "sel-park-2")
    const hop2 = row("hop", "walk", { phase: "ended", kind: "call", selection_ref: sel2.id, call_id: "c-903", pointer_type: "hz_webhook_push", output: { shape: "webhookResult", ok: true } }, "hop-park-2")
    const ep2 = [root2, sel2, hop2]
    const cands2 = await applicable([...shared, ...ep2], [], Date.now(), { root: root2.id, shared: new Set(shared.map((r) => r.id)), awaits: false })
    expect(cands2.some((c) => c.id.startsWith("produce/request/"))).toBe(false)
    expect(cands2.some((c) => c.id.startsWith("produce/answer/"))).toBe(false)
    expect(stalls(shared, [{ root: root2, rows: ep2 }], [], seq + 100, Date.now() + 60_000)).toEqual([])
  })

  test("[MUST-FAIL] failure on $0 graduated call re-enables produce/request for LLM recovery", async () => {
    await shapeAnswers()
    const shared = baseShared()
    const root = row("world_changed", "detector", { bound_shape: "hz_hn", what: "new HN item 904", delta: { added: [904] } }, "wc-fail")
    const sel = row("selection", "walk", { root: root.id, a: "call/hz_hn_ingestor", frontier: { id: root.id, shape: "world_changed" } }, "sel-fail")
    const fail = row("failure", "walk", { selection_ref: sel.id, call_id: "c-904", status: 500, blames: "callee", body: "upstream 500" }, "fail-904")
    const pool = [...shared, root, sel, fail]
    const cands = await applicable(pool, [], Date.now(), { root: root.id, shared: new Set(shared.map((r) => r.id)), awaits: false })
    expect(cands.some((c) => c.id.startsWith("produce/request/"))).toBe(true)
  })
})
