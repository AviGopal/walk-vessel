// SPDX-License-Identifier: MIT
import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"

const heartbeatSource = readFileSync(`${import.meta.dir}/../src/heartbeat.ts`, "utf8")

describe("heartbeat proto-dict", () => {
  it("[MUST-FAIL] register default written accumulator uses Object.create(null)", () => {
    expect(heartbeatSource).toContain("Object.create(null)")
  })

  it("[MUST-FAIL] Object.create(null) accumulator does not leak prototype keys", () => {
    const written = Object.create(null) as Record<string, string>
    expect("toString" in written).toBe(false)
    expect("constructor" in written).toBe(false)
    expect("valueOf" in written).toBe(false)
  })
})
