// SPDX-License-Identifier: MIT
import { describe, expect, test } from "bun:test"
import { getByDotPath, inputTuplesOf, inputsOf, meetsGuard, scopeMeetsWhen } from "../src/bind"
import type { Row } from "../src/calls"
import { betaIg, draw } from "../src/draw"

const mk = (id: string, seq: number, shape: string, role: string, extra: Record<string, unknown> = {}): Row => ({
  id,
  seq,
  t: new Date(1700000000000 + seq * 1000).toISOString(),
  writer: role === "walk" ? "walk-vessel" : role,
  role,
  shape,
  ...extra,
})

describe("Walk-vessel Russo-Van Roy IDS and guarded branching templates", () => {
  test("Monte-Carlo IDS draw prioritizes higher unlock ig while preserving Beta dominance and exploration", () => {
    expect(betaIg(1, 1)).toBeGreaterThan(betaIg(45, 5))
    expect(betaIg(45, 5)).toBeGreaterThan(0)

    // High-mean arm dominates deterministically
    for (let s = 1; s <= 25; s++) {
      expect(draw(s, [{ alpha: 2, beta: 20 }, { alpha: 45, beta: 5 }])).toBe(1)
    }

    // Tied Beta(1,1) arms: arm with positive causal-unlock ig wins consistently
    let igWins = 0
    for (let s = 1; s <= 30; s++) {
      if (draw(s, [{ alpha: 1, beta: 1, ig: 0 }, { alpha: 1, beta: 1, ig: 0.6 }]) === 1) igWins++
    }
    expect(igWins).toBeGreaterThanOrEqual(24)

    // Tied Beta(1,1) arms with equal ig still explore across seeds
    const picked = new Set<number>()
    for (let s = 1; s <= 30; s++) picked.add(draw(s, [{ alpha: 1, beta: 1 }, { alpha: 1, beta: 1 }, { alpha: 1, beta: 1 }]))
    expect(picked.size).toBeGreaterThan(1)
  })

  test("getByDotPath, meetsGuard, inputsOf, and inputTuplesOf enforce sig.where dot-path guards", () => {
    const root = mk("g1", 1, "gap", "detector", { target: "landing" })
    const stateA = mk("st1", 2, "uiViewState", "walk", {
      root: "g1",
      call_id: "c1",
      target: "landing",
      defects: { a: true, b: false },
    })
    expect(getByDotPath(stateA, "defects.a")).toBe(true)
    expect(getByDotPath(stateA, "defects.missing")).toBeUndefined()
    expect(meetsGuard(stateA, { "defects.a": true })).toBe(true)
    expect(meetsGuard(stateA, { "defects.b": true })).toBe(false)

    const pool = [root, stateA]
    expect(inputsOf(pool, "g1", ["uiViewState"], "walk-vessel", undefined, [{ "defects.a": true }])[0]?.id).toBe("st1")
    expect(inputsOf(pool, "g1", ["uiViewState"], "walk-vessel", undefined, [{ "defects.b": true }])[0]).toBeUndefined()
    expect(inputTuplesOf(pool, "g1", ["uiViewState"], "walk-vessel", undefined, [{ "defects.a": true }])).toHaveLength(1)
    expect(inputTuplesOf(pool, "g1", ["uiViewState"], "walk-vessel", undefined, [{ "defects.b": true }])).toHaveLength(0)
  })

  test("scopeMeetsWhen evaluates 4-branch calls[].when predicates with preserved call indices", () => {
    const scope = {
      sig: { in: [mk("g1", 1, "gap", "detector", { target: "landing" })] },
      calls: [
        { output: { target: "landing", defects: { a: false, b: false, c: true, d: false } }, call_id: "c0" },
        { output: undefined, call_id: "" }, // skipped branch A
        { output: undefined, call_id: "" }, // skipped branch B
      ],
    }
    expect(scopeMeetsWhen(scope, { "calls.0.output.defects.a": true })).toBe(false)
    expect(scopeMeetsWhen(scope, { "calls.0.output.defects.b": true })).toBe(false)
    expect(scopeMeetsWhen(scope, { "calls.0.output.defects.c": true })).toBe(true)
    expect(scopeMeetsWhen(scope, { "calls.0.output.defects.d": true })).toBe(false)
    expect(scopeMeetsWhen(scope, { "sig.in.0.target": "landing", "calls.0.output.defects.c": true })).toBe(true)
    expect(scopeMeetsWhen(scope, { "calls.1.output": null })).toBe(true)
  })
})
