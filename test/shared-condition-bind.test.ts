// SPDX-License-Identifier: MIT
import { describe, expect, test } from "bun:test"
import { inputTuplesOf, inputsOf } from "../src/bind"

describe("binding shared ambient detector condition rows and operator rows", () => {
  test("[MUST-FAIL] inputsOf and inputTuplesOf bind shared_condition detector rows with sig.where guards across roots while excluding unshared foreign detector rows", () => {
    const arm = { shape: "arm", id: "arm-1", seq: 1, role: "owner" } as any
    const cond = {
      shape: "cond_row",
      id: "cond-1",
      seq: 2,
      role: "detector",
      writer: "cond-vessel",
      shared_condition: true,
      exploration: { unprobed_count: 2 },
    } as any
    const foreignDet = {
      shape: "other_det",
      id: "det-foreign",
      seq: 3,
      role: "detector",
      writer: "other-vessel",
      input_refs: ["other-root"],
    } as any
    const opChild = {
      shape: "op_note",
      id: "op-child-1",
      seq: 4,
      role: "operator",
      input_refs: ["op-root"],
    } as any
    const pool = [arm, cond, foreignDet, opChild]

    expect(inputsOf(pool, "arm-1", ["cond_row"], "walk-test").map((r) => r?.id)).toEqual(["cond-1"])
    expect(
      inputsOf(pool, "arm-1", ["cond_row"], "walk-test", undefined, [{ "exploration.unprobed_count": 2 }]).map((r) => r?.id),
    ).toEqual(["cond-1"])
    expect(
      inputsOf(pool, "arm-1", ["cond_row"], "walk-test", undefined, [{ "exploration.unprobed_count": 0 }]).map((r) => r?.id),
    ).toEqual([undefined])
    expect(inputTuplesOf(pool, "arm-1", ["cond_row"], "walk-test").map((t) => t.map((r) => r?.id))).toEqual([["cond-1"]])
    expect(inputsOf(pool, "arm-1", ["other_det"], "walk-test")).toEqual([undefined])
    expect(inputsOf(pool, "op-root", ["op_note"], "walk-test").map((r) => r?.id)).toEqual(["op-child-1"])
  })
})
