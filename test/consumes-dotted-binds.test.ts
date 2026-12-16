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

describe("Wave 12A: dotted-path and reversed consumes binds chain world_changed into graduated resolvers", () => {
  const realFetch = globalThis.fetch
  const keys = ["WALK_VESSEL_ID", "WALK_PORT", "DISCOVERY_URL", "WALK_ENDPOINT", "METABOB_API_KEY"] as const
  const prevEnv = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
  let applicable: typeof import("../src/applicable").applicable
  let shapeAnswers: typeof import("../src/calls").shapeAnswers
  let forgetDeclaredInputs: typeof import("../src/calls").forgetDeclaredInputs

  beforeAll(async () => {
    Object.assign(process.env, {
      WALK_VESSEL_ID: "walk-test",
      WALK_PORT: "1",
      DISCOVERY_URL: "http://discovery.test",
      WALK_ENDPOINT: "http://walk.test",
      METABOB_API_KEY: "test-node-key",
    })
    ;({ applicable } = await import("../src/applicable"))
    ;({ shapeAnswers, forgetDeclaredInputs } = await import("../src/calls"))
  })

  beforeEach(() => {
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body ?? "{}")) as { pointer?: { type?: string; row?: Record<string, unknown> } }
      const t = b?.pointer?.type
      if (t === "record_write") {
        return Response.json({ id: `w-1`, seq: 1, ...(b.pointer?.row ?? {}) })
      }
      if (t === "vesselCapability") {
        return Response.json({ content: { vessels: [{ vesselId: "v1", endpoint: "http://v1.test" }] } })
      }
      if (t === "shapeDescriptions") {
        return Response.json({
          shape_answers: { hz_hn_observed1_item_inspect: "targetDescriptor", hz_hn_item_inspect: "targetDescriptor" },
          shape_inputs: {
            hz_hn_observed1_item_inspect: { type: "object", required: ["item_id"], properties: { item_id: { type: "integer" } }, additionalProperties: false },
            hz_hn_item_inspect: { type: "object", required: ["item_id"], properties: { item_id: { type: "integer" } }, additionalProperties: false },
          },
          shape_consumes: {
            hz_hn_observed1_item_inspect: [{ shape: "world_changed", binds: { "observed.1": "item_id" } }],
            hz_hn_item_inspect: [{ shape: "world_changed", binds: { item_id: "delta.added.0" } }],
          },
        })
      }
      return Response.json({})
    }) as typeof fetch
  })

  afterEach(() => {
    globalThis.fetch = realFetch
    forgetDeclaredInputs()
  })

  afterAll(() => {
    Object.assign(process.env, prevEnv)
    forgetDeclaredInputs()
  })

  test("[MUST-FAIL] a world_changed frontier row chains into graduated resolvers via a reversed dotted bind (observed.1 -> item_id) and a forward dotted bind (item_id <- delta.added.0)", async () => {
    const answers = await shapeAnswers()
    const gap = row("gap", "detector", { gap_id: "graduation:5663b5af6f28127f", repo: "horizon-vessel", status: "open" })
    const wc = row("world_changed", "horizon", {
      bound_shape: "hz_https_hacker_news_firebaseio",
      observed: [50915801, 50915802],
      delta: { added: [50915803] },
      root: gap.id,
      input_refs: [gap.id],
    })
    const cands = await applicable([gap, wc], [], Date.now(), { root: gap.id }, answers)
    const obs = cands.find((c) => c.id === "call/hz_hn_observed1_item_inspect")
    expect(obs?.pointer).toEqual({ type: "hz_hn_observed1_item_inspect", item_id: 50915802 })
    const fwd = cands.find((c) => c.id === "call/hz_hn_item_inspect")
    expect(fwd?.pointer).toEqual({ type: "hz_hn_item_inspect", item_id: 50915803 })
  })

  test("[GUARD] a world_changed row missing the nested paths withholds the chained calls instead of binding undefined", async () => {
    const answers = await shapeAnswers()
    const gap = row("gap", "detector", { gap_id: "graduation:5663b5af6f28127f", repo: "horizon-vessel", status: "open" })
    const wc = row("world_changed", "horizon", { shape: "hz_https_hacker_news_firebaseio", observed: [], root: gap.id, input_refs: [gap.id] })
    const cands = await applicable([gap, wc], [], Date.now(), { root: gap.id }, answers)
    expect(cands.some((c) => c.id === "call/hz_hn_observed1_item_inspect")).toBe(false)
    expect(cands.some((c) => c.id === "call/hz_hn_item_inspect")).toBe(false)
  })
})
