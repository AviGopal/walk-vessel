// SPDX-License-Identifier: MIT
import type { Row } from "./calls"

export type Scope = { sig: { in: Array<Row | undefined> }; calls: Array<{ output: unknown; call_id: string; row_id?: string }>; each?: { name: string; value: unknown; from: string; index: number } }
export type Source = { placeholder: string; from: string }
export type Bound = { value: unknown; sources: Source[]; unbound: string[] }

const PLACEHOLDER = /\{\{([^{}]*)\}\}/g, WHOLE = /^\{\{([^{}]*)\}\}$/
const isPath = (inner: string): boolean => /^(sig|calls)[.[]/.test(inner.trim())
const isScopePath = (inner: string, scope?: Scope): boolean => {
  const t = inner.trim()
  if (isPath(t)) return true
  const nm = scope?.each?.name
  return typeof nm === "string" && nm !== "" && (t === nm || t.startsWith(`${nm}.`) || t.startsWith(`${nm}[`))
}
const steps = (p: string): string[] => p.trim().replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean)

const lookup = (scope: Scope, path: string): { found: boolean; value?: unknown; from?: string } => {
  const keys = steps(path)
  if (scope.each !== undefined && keys.length >= 1 && keys[0] === scope.each.name) {
    let cur: unknown = scope.each.value
    for (const k of keys.slice(1)) {
      if (typeof cur !== "object" || cur === null || !Object.hasOwn(cur, k)) return { found: false }
      cur = (cur as Record<string, unknown>)[k]
    }
    return cur === undefined || cur === null || cur === "" ? { found: false } : { found: true, value: cur, from: scope.each.from }
  }
  if (keys.length < 3 || !((keys[0] === "sig" && keys[1] === "in") || keys[0] === "calls")) return { found: false }
  const isSig = keys[0] === "sig", idx = isSig ? keys[2] : keys[1], head = isSig ? scope.sig.in[Number(idx)] : scope.calls[Number(idx)], rest = keys.slice(isSig ? 3 : 2)
  if (head === undefined || !/^\d+$/.test(idx) || rest.length === 0) return { found: false }
  let cur: unknown = head
  for (const k of rest) { if (typeof cur !== "object" || cur === null || !Object.hasOwn(cur, k)) return { found: false }; cur = (cur as Record<string, unknown>)[k] }
  return cur === undefined || cur === null || cur === "" ? { found: false } : { found: true, value: cur, from: isSig ? String((head as Row).id) : String((head as { row_id?: string; call_id: string }).row_id ?? (head as { call_id: string }).call_id) }
}
export const lookupArray = (scope: Scope, path: string): { found: boolean; items: unknown[]; from: string } => {
  const r = lookup(scope, path)
  return r.found && Array.isArray(r.value) && r.value.length > 0 ? { found: true, items: r.value, from: String(r.from ?? "") } : { found: false, items: [], from: "" }
}

export const placeholders = (v: unknown): string[] => typeof v === "string" ? [...v.matchAll(PLACEHOLDER)].map((m) => m[1].trim()).filter(isPath)
  : Array.isArray(v) ? v.flatMap(placeholders) : typeof v === "object" && v !== null ? Object.values(v).flatMap(placeholders) : []

export const bind = (value: unknown, scope: Scope): Bound => {
  const sources: Source[] = [], unbound: string[] = []
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") {
      if (!v.includes("{{")) return v
      const whole = WHOLE.exec(v)
      if (whole && isScopePath(whole[1], scope)) {
        const r = lookup(scope, whole[1]); if (!r.found) { unbound.push(whole[1].trim()); return v }
        sources.push({ placeholder: whole[1].trim(), from: String(r.from) }); return r.value
      }
      return v.replace(PLACEHOLDER, (m, path: string) => {
        if (!isScopePath(path, scope)) return m
        const r = lookup(scope, path); if (!r.found) { unbound.push(path.trim()); return m }
        sources.push({ placeholder: path.trim(), from: String(r.from) }); return typeof r.value === "string" ? r.value : JSON.stringify(r.value)
      })
    }
    return Array.isArray(v) ? v.map(walk) : typeof v === "object" && v !== null ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v
  }
  return { value: walk(value), sources, unbound }
}

const ALLOWED_BIND_ROLES = new Set(["walk", "owner", "detector", "described", "person", "operator"])
const matchPoolRow = (poolById: Map<string, Row>, root: string, walk: string) => (r: Row): boolean => {
  if (typeof r.r === "number" && r.r === 0) return false
  if (r.id === root) return true
  if (r.role === "owner" || (r.role === "detector" && r.shared_condition === true && r.root === undefined)) return true
  if (typeof r.role === "string" && !ALLOWED_BIND_ROLES.has(r.role)) return false
  if (r.role === "walk" && !(r.writer === walk && typeof r.call_id === "string")) return false
  const refs = [r.input_refs].flat().map(String)
  if (r.root === root || refs.includes(root)) return true
  if (r.role === "person" || r.role === "operator") {
    return refs.some((id) => { const t = poolById.get(id); return t !== undefined && (t.root === root || [t.input_refs].flat().map(String).includes(root)) })
  }
  return false
}
export const getByDotPath = (obj: unknown, path: string): unknown => {
  const keys = steps(path)
  if (keys.length === 0) return undefined
  let cur: unknown = obj
  for (const k of keys) {
    if (typeof cur !== "object" || cur === null || !Object.hasOwn(cur, k)) return undefined
    cur = (cur as Record<string, unknown>)[k]
  }
  return cur
}

const valMatches = (actual: unknown, expected: unknown): boolean => {
  if (expected === null) return actual === undefined || actual === null
  if (Array.isArray(expected)) return expected.some((v) => JSON.stringify(actual) === JSON.stringify(v))
  return actual !== undefined && JSON.stringify(actual) === JSON.stringify(expected)
}

export const meetsGuard = (row: unknown, guard: Record<string, unknown> | null | undefined): boolean => {
  if (!guard || typeof guard !== "object" || Array.isArray(guard)) return true
  for (const [k, expected] of Object.entries(guard)) {
    if (!valMatches(getByDotPath(row, k), expected)) return false
  }
  return true
}

export const scopeMeetsWhen = (scope: Scope, when: Record<string, unknown> | undefined): boolean => {
  if (!when || typeof when !== "object" || Array.isArray(when)) return true
  for (const [path, expected] of Object.entries(when)) {
    const keys = steps(path)
    if (keys.length < 3 || !((keys[0] === "sig" && keys[1] === "in") || keys[0] === "calls")) return false
    const isSig = keys[0] === "sig", idx = isSig ? keys[2] : keys[1]
    if (!/^\d+$/.test(idx)) return false
    const head = isSig ? scope.sig.in[Number(idx)] : scope.calls[Number(idx)], rest = keys.slice(isSig ? 3 : 2)
    let cur: unknown = head
    for (const k of rest) {
      if (typeof cur !== "object" || cur === null || !Object.hasOwn(cur, k)) { cur = undefined; break }
      cur = (cur as Record<string, unknown>)[k]
    }
    if (!valMatches(cur, expected)) return false
  }
  return true
}

export const inputsOf = (pool: Row[], roots: string | string[], sigIn: string[], walk: string, repo?: string, sigWhere?: Array<Record<string, unknown> | null>): Array<Row | undefined> => {
  const poolById = new Map(pool.map((r) => [r.id, r]))
  return sigIn.map((shape, idx) => {
    const guard = Array.isArray(sigWhere) ? sigWhere[idx] : undefined
    const of = (root: string): Row[] => pool.filter((r) => r.shape === shape && matchPoolRow(poolById, root, walk)(r) && meetsGuard(r, guard)).sort((a, b) => a.seq - b.seq)
    const rows = [roots].flat().map(of).find((rs) => rs.length > 0) ?? [], repos = new Set(rows.map((r) => r.repo).filter((x) => typeof x === "string"))
    return repos.size <= 1 ? rows.at(-1) : repo === undefined ? undefined : rows.filter((r) => r.repo === repo).at(-1)
  })
}
export const inputTuplesOf = (pool: Row[], roots: string | string[], sigIn: string[], walk: string, repo?: string, sigWhere?: Array<Record<string, unknown> | null>): Array<Array<Row | undefined>> => {
  if (sigIn.length === 0) return [[]]
  const poolById = new Map(pool.map((r) => [r.id, r]))
  const slots: Row[][] = []
  for (let idx = 0; idx < sigIn.length; idx++) {
    const shape = sigIn[idx]!, guard = Array.isArray(sigWhere) ? sigWhere[idx] : undefined
    const of = (root: string): Row[] => pool.filter((r) => r.shape === shape && matchPoolRow(poolById, root, walk)(r) && meetsGuard(r, guard)).sort((a, b) => a.seq - b.seq)
    const raw = [roots].flat().map(of).find((rs) => rs.length > 0) ?? [], repos = new Set(raw.map((r) => r.repo).filter((x) => typeof x === "string"))
    const filtered = repos.size <= 1 ? raw : repo === undefined ? [] : raw.filter((r) => r.repo === repo)
    if (filtered.length === 0) return []
    slots.push(filtered.slice(-6))
  }
  let tuples: Array<Array<Row | undefined>> = [[]]
  for (const slot of slots) {
    const next: Array<Array<Row | undefined>> = []
    for (const prefix of tuples) {
      for (const r of slot) {
        next.push([...prefix, r])
        if (next.length >= 6) break
      }
      if (next.length >= 6) break
    }
    tuples = next
  }
  return tuples
}
export const repoOf = (calls: Array<{ pointer: Record<string, unknown> }>): string | undefined => {
  const named = new Set(calls.map((c) => c.pointer?.repo).filter((x): x is string => typeof x === "string" && !x.includes("{{")))
  return named.size === 1 ? [...named][0] : undefined
}
