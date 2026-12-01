// SPDX-License-Identifier: MIT
type Schema = Record<string, unknown>
const KNOWN = new Set(["type", "required", "properties", "additionalProperties", "items", "enum", "const", "minLength", "maxLength", "pattern", "minimum", "maximum", "minItems", "maxItems", "description", "title", "examples", "default"])
const FORWARDING = new Set(["type", "vessel_id", "target_vessel_id"]), RUN = /[A-Za-z0-9+/=_-]{16,}/g, UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const typeOf = (v: unknown): string => v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v
const keyLike = (j: string): boolean => UUID.test(j) || (j.match(RUN) ?? []).some((r) => (/[A-Z]/.test(r) && /[a-z0-9]/.test(r)) || r.split(/[-_./:+=]/).some((p) => p.length >= 20 && /[a-z]/.test(p) && /[0-9]/.test(p)))
export const shownValue = (v: unknown, cap: number): string => { const j = JSON.stringify(v) ?? String(v); return keyLike(j) ? `[value withheld, ${j.length} chars]` : j.length <= cap ? j : `${j.slice(0, cap - 3)}...` }
const shown = (v: unknown): string => shownValue(v, 80)
const fits = (want: unknown, v: unknown): boolean => { const t = typeOf(v); return [want].flat().map(String).some((w) => w === t || (w === "number" && t === "integer")) }

export const problem = (schema: unknown, value: unknown, at = ""): string | undefined => {
  if (typeof schema !== "object" || schema === null || Array.isArray(schema)) return `${at || "the pointer"}: its declared inputs are not a schema`
  const s = schema as Schema, unknown = Object.keys(s).filter((k) => !KNOWN.has(k)), where = at || "the pointer"
  if (unknown.length > 0) return `${where}: its declaration uses ${unknown.join(", ")}, which this check cannot judge`
  if (s.type !== undefined && !fits(s.type, value)) return `${where} is ${typeOf(value)}, not ${[s.type].flat().join(" or ")}`
  if (s.const !== undefined && JSON.stringify(s.const) !== JSON.stringify(value)) return `${where} is ${shown(value)}, not ${shown(s.const)}`
  if (Array.isArray(s.enum) && !s.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) return `${where} is ${shown(value)}, not one of ${shown(s.enum)}`
  if (typeof value === "string") {
    if (typeof s.minLength === "number" && value.length < s.minLength) return `${where} is shorter than ${s.minLength}`
    if (typeof s.maxLength === "number" && value.length > s.maxLength) return `${where} is longer than ${s.maxLength}`
    if (typeof s.pattern === "string") { let re: RegExp; try { re = new RegExp(s.pattern, "u") } catch { return `${where}: its declared pattern cannot be read` }; if (!re.test(value)) return `${where} is ${shown(value)}, which does not match its pattern ${s.pattern}` }
  }
  if (typeof value === "number") {
    if (typeof s.minimum === "number" && value < s.minimum) return `${where} is below ${s.minimum}`
    if (typeof s.maximum === "number" && value > s.maximum) return `${where} is above ${s.maximum}`
  }
  if (Array.isArray(value)) {
    if (typeof s.minItems === "number" && value.length < s.minItems) return `${where} has fewer than ${s.minItems} items`
    if (typeof s.maxItems === "number" && value.length > s.maxItems) return `${where} has more than ${s.maxItems} items`
    if (s.items !== undefined) for (let i = 0; i < value.length; i++) { const p = problem(s.items, value[i], `${where}[${i}]`); if (p) return p }
  }
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const v = value as Record<string, unknown>, props = (typeof s.properties === "object" && s.properties !== null ? s.properties : {}) as Record<string, unknown>
    for (const k of [s.required ?? []].flat().map(String)) if (v[k] === undefined) return `${where} lacks ${k}`
    for (const [k, sub] of Object.entries(props)) { if (v[k] === undefined) continue; const p = problem(sub, v[k], at ? `${at}.${k}` : k); if (p) return p }
    if (s.additionalProperties === false) { const extra = Object.keys(v).filter((k) => !(k in props) && !(at === "" && FORWARDING.has(k))); if (extra.length > 0) return `${where} has ${extra.join(", ")}, which it does not take` }
  }
  return undefined
}
export const callProblem = (inputs: Record<string, unknown> | null, type: string, pointer: Record<string, unknown>): string | undefined => {
  if (inputs === null) return `${type}: the declared inputs could not be read, so no call is made`
  if (!(type in inputs)) return `${type}: no declared inputs`
  const p = problem(inputs[type], pointer)
  return p === undefined ? undefined : `${type}: ${p}`
}
