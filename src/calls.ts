// SPDX-License-Identifier: MIT
import { AsyncLocalStorage } from "node:async_hooks"
import type { Skipped } from "./applicable"
import { type Scope, type Source, bind, lookupArray, scopeMeetsWhen } from "./bind"
import { DISCOVERY_URL, KEY, ROUTE, SHAPE, VESSEL_ID } from "./config"
import { callProblem } from "./inputs"

export const MAX_RUN_DEPTH = 4, STARTED = "started", ENDED = "ended", READ_AGAIN_MS = 2_000, READ_WAIT_MS = 60_000
export type Row = { shape: string; id: string; seq: number; [k: string]: unknown }
export type ForEachSpec = { over: string; as?: string; max_items?: number }
export type Inner = { shape: string; pointer: Record<string, unknown>; when?: Record<string, unknown>; for_each?: ForEachSpec }
export type ChildTemplate = { calls: Inner[]; inputs?: Array<Row | undefined> }
export type Consume = { shape: string; binds: Record<string, string> }
export type Cand = { id: string; kind: string; pointer: Record<string, unknown>; calls: Inner[]; t: string; from?: string; inputs?: Array<Row | undefined>; children?: Record<string, ChildTemplate>; reads?: string[]; targets?: string[]; frontier?: { id: string; shape: string }; off_path?: true; rhythm?: true; weight?: number; vessel_id?: string; consumed_refs?: string[] }
type Runner = (c: Cand, sel: Row, pool: string[]) => Promise<{ transientCalleeFailure?: boolean } | void>
type Answer = { ok: boolean; status: number; body: unknown; text: string; infra?: true; unsent?: true }

const NEVER_CONNECTED = new Set(["ConnectionRefused", "ECONNREFUSED"]), OWN_FIELDS = new Set(["id", "seq", "t", "writer", "role", "shape", "r", "refused"]), TRANSPORT = new Set(["selection_ref", "input_refs", "call_id"])
const HOP_OUTPUT_MAX = 16 * 1024, RECORDED_MAX = 96 * 1024, CLASS_MAX = 64

export const gateUndecided = (status: number, text: string): boolean => { if (status !== 503) return false; try { return (JSON.parse(text) as { error?: { code?: unknown } } | null)?.error?.code === "IDENTITY_UNAVAILABLE" } catch { return false } }
const resolve = async (pointer: object): Promise<Answer> => {
  try {
    const r = await fetch(new URL(ROUTE.RESOLVE, DISCOVERY_URL).href, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `${ROUTE.AUTH} ${KEY}` }, body: JSON.stringify({ pointer }), timeout: false })
    if (!r.ok) { const text = await r.text(); return { ok: false, status: r.status, body: null, text, ...(gateUndecided(r.status, text) ? { infra: true as const, unsent: true as const } : {}) } }
    return { ok: true, status: r.status, body: (await r.json()) as unknown, text: "" }
  } catch (e) {
    const code = String((e as { code?: unknown })?.code ?? (e as { name?: unknown })?.name ?? "")
    return { ok: false, status: 0, body: null, text: `no answer: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`, infra: true, ...(NEVER_CONNECTED.has(code) ? { unsent: true as const } : {}) }
  }
}
export const loopCall = async (shape: string, pointer: object, pause: (ms: number) => Promise<unknown> = (ms) => Bun.sleep(ms), now: () => number = Date.now, repeatable = true): Promise<unknown> => {
  const start = now()
  for (;;) {
    const r = await resolve({ ...pointer, type: shape })
    if (r.ok) return r.body
    if (r.infra === true && (repeatable || r.unsent === true) && now() - start < READ_WAIT_MS) { console.error(`${shape}: ${r.text}; asking again`); await pause(READ_AGAIN_MS); continue }
    console.error(`${shape} answered ${r.status}: ${r.text}`); process.exit(1)
  }
}
export const writeRow = async (row: object): Promise<Row> => (await loopCall(SHAPE.RECORD_WRITE, { row, writer: VESSEL_ID, role: SHAPE.WALK }, undefined, undefined, false)) as Row

let declared: Record<string, unknown> | null | undefined, consumes: Record<string, Consume[]> | null | undefined, lastAnswers: Record<string, string> = {}
export const declaredInputs = (): Record<string, unknown> | null | undefined => declared
export const declaredConsumes = (): Record<string, Consume[]> | null | undefined => consumes
export const declaredAnswers = (): Record<string, string> => lastAnswers
export const forgetDeclaredInputs = (): void => { declared = undefined; consumes = undefined; lastAnswers = {} }
const consumesOf = (raw: unknown): Record<string, Consume[]> | null => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const out: Record<string, Consume[]> = {}
  for (const [call, list] of Object.entries(raw as Record<string, unknown>)) {
    const kept = (Array.isArray(list) ? list : []).flatMap((e): Consume[] => {
      const { shape, binds } = (e ?? {}) as { shape?: unknown; binds?: unknown }
      return typeof shape === "string" && shape !== "" ? [{ shape, binds: Object.fromEntries((binds && typeof binds === "object" && !Array.isArray(binds) ? Object.entries(binds as Record<string, unknown>) : []).filter(([, from]) => typeof from === "string")) as Record<string, string> }] : []
    })
    if (kept.length > 0) out[call] = kept
  }
  return Object.keys(out).length > 0 ? out : null
}
export const shapeAnswers = async (): Promise<Record<string, string>> => {
  try {
    const res = await resolve({ type: SHAPE.SHAPE_DESCRIPTIONS })
    if (!res.ok) { declared = null; consumes = null; return {} }
    const r = res.body as { shape_answers?: unknown; shape_inputs?: unknown; shape_consumes?: unknown; content?: { shape_answers?: unknown; shape_inputs?: unknown; shape_consumes?: unknown } } | null
    consumes = consumesOf(r?.shape_consumes ?? r?.content?.shape_consumes)
    const i = r?.shape_inputs ?? r?.content?.shape_inputs, a = r?.shape_answers ?? r?.content?.shape_answers
    declared = i && typeof i === "object" && !Array.isArray(i) && Object.keys(i).length > 0 ? i as Record<string, unknown> : null
    lastAnswers = a && typeof a === "object" && !Array.isArray(a) ? Object.fromEntries(Object.entries(a as Record<string, unknown>).filter(([, v]) => typeof v === "string")) as Record<string, string> : {}
    return lastAnswers
  } catch { declared = null; consumes = null; return {} }
}
type CapStore = { exists: Map<string, Promise<boolean>>; live: Map<string, Promise<string[]>>; servers: Map<string, Promise<Set<string> | null>> }
const capScope = new AsyncLocalStorage<CapStore>()
export const withCapabilityScope = <T>(fn: () => Promise<T>): Promise<T> => capScope.getStore() !== undefined ? fn() : capScope.run({ exists: new Map(), live: new Map(), servers: new Map() }, fn)
const existsUncached = async (shape: string): Promise<boolean> => ((await loopCall(SHAPE.VESSEL_CAPABILITY, { shape })) as { content: { vessels: unknown[] } }).content.vessels.length > 0
export const exists = (shape: string): Promise<boolean> => {
  const st = capScope.getStore(); if (st === undefined) return existsUncached(shape)
  const hit = st.exists.get(shape); if (hit !== undefined) return hit
  const p = existsUncached(shape); st.exists.set(shape, p); return p
}
const serversUncached = async (shape: string): Promise<Set<string> | null> => {
  const r = await resolve({ type: SHAPE.VESSEL_CAPABILITY, shape }), vessels = (r.body as { content?: { vessels?: Array<{ vesselId?: unknown }> } } | null)?.content?.vessels
  return r.ok && Array.isArray(vessels) ? new Set(vessels.map((v) => String(v.vesselId))) : null
}
export const servers = (shape: string): Promise<Set<string> | null> => {
  const st = capScope.getStore(); if (st === undefined) return serversUncached(shape)
  const hit = st.servers.get(shape); if (hit !== undefined) return hit
  const p = serversUncached(shape); st.servers.set(shape, p); return p
}
const liveVesselsUncached = async (shape: string): Promise<string[]> => {
  const r = await resolve({ type: SHAPE.VESSEL_CAPABILITY, shape })
  const vs = (r.body as { content?: { vessels?: Array<{ vesselId?: unknown; egress_unreachable?: unknown; metadata?: { egress_unreachable?: unknown } }> } } | null)?.content?.vessels
  return r.ok && Array.isArray(vs)
    ? [...new Set(vs.filter((v) => v?.egress_unreachable !== true && v?.metadata?.egress_unreachable !== true).map((v) => typeof v?.vesselId === "string" ? v.vesselId : "").filter(Boolean))].sort()
    : []
}
export const liveVessels = (shape: string): Promise<string[]> => {
  const st = capScope.getStore(); if (st === undefined) return liveVesselsUncached(shape)
  const hit = st.live.get(shape); if (hit !== undefined) return hit
  const p = liveVesselsUncached(shape); st.live.set(shape, p); return p
}

type Served = { shape: string; mine: Set<string> | null; its: Set<string> | null; body: Record<string, unknown> }
const sharedServer = (s: Served | undefined): boolean => Boolean(s?.mine && s.its && [...s.its].some((v) => s.mine!.has(v)))
const answerServed = async (called: string, rawBody: unknown): Promise<Served | undefined> => {
  const decl = lastAnswers[called]
  if (Array.isArray(rawBody)) {
    if (!decl) return undefined
    const mine = await servers(called)
    return { shape: decl, mine, its: mine, body: { rows: rawBody, count: rawBody.length } }
  }
  if (typeof rawBody !== "object" || rawBody === null) return undefined
  const body = rawBody as Record<string, unknown>
  if ("seq" in body || "writer" in body) return undefined
  if (typeof body.shape === "string" && body.shape !== called) {
    if (decl && decl !== body.shape) {
      const mine = await servers(called)
      return { shape: decl, mine, its: mine, body: { ...body, queried_shape: body.shape } }
    }
    const [mine, rawIts] = await Promise.all([servers(called), servers(body.shape)])
    return { shape: body.shape, mine, its: decl === body.shape ? mine : rawIts, body }
  }
  if (decl && decl !== called) {
    const mine = await servers(called)
    return { shape: decl, mine, its: mine, body }
  }
  return undefined
}
const recordFields = (sel: Row, shape: string, raw: Record<string, unknown>, callId: string, stepRefs?: string[]) => {
  const fields = Object.fromEntries(Object.entries(raw).filter(([k]) => !OWN_FIELDS.has(k)))
  const baseRefs = stepRefs !== undefined ? stepRefs : [...(typeof sel.root === "string" ? [sel.root] : [sel.pool_refs].flat().map(String)), ...(Array.isArray(sel.input_refs) ? sel.input_refs.map(String) : [])]
  return { fields, row: { ...fields, shape, selection_ref: sel.id, call_id: callId, input_refs: [...new Set(baseRefs)] } }
}
const recordAnswer = async (sel: Row, s: Served | undefined, callId: string, stepRefs?: string[]): Promise<Row | undefined> => {
  if (!sharedServer(s)) return undefined
  const { fields, row } = recordFields(sel, s!.shape, s!.body, callId, stepRefs), whole = JSON.stringify(fields), bytes = whole.length
  if (bytes <= RECORDED_MAX) return await writeRow(row)
  const metaKeys = ["path", "cwd", "command", "repo", "tree", "head", "exit_code", "timed_out"] as const
  const meta = Object.fromEntries(metaKeys.filter((k) => s!.body[k] !== undefined && (typeof s!.body[k] === "string" || typeof s!.body[k] === "number" || typeof s!.body[k] === "boolean")).map((k) => [k, typeof s!.body[k] === "string" ? (s!.body[k] as string).slice(0, 400) : s!.body[k]]))
  const boundedRow = {
    shape: s!.shape, ...meta, truncated: true, bytes, head: whole.slice(0, 4 * 1024), tail: whole.slice(-2 * 1024),
    pointer_ref: callId, selection_ref: sel.id, call_id: callId, input_refs: row.input_refs,
  }
  return await writeRow(boundedRow)
}
const recordRefreshed = async (sel: Row, called: string, body: Record<string, unknown>, callId: string, stepRefs?: string[]): Promise<void> => {
  const extras: Record<string, unknown>[] = []
  const r = body.clone ?? body.refreshed
  if (typeof r === "object" && r !== null && typeof (r as { shape?: unknown }).shape === "string") extras.push(r as Record<string, unknown>)
  if (Array.isArray(body.impulses)) {
    for (const item of body.impulses.slice(0, 8)) {
      if (typeof item === "object" && item !== null && !Array.isArray(item) && typeof (item as { shape?: unknown }).shape === "string") extras.push(item as Record<string, unknown>)
    }
  }
  if (extras.length === 0) return
  const mine = await servers(called).catch(() => null)
  for (const item of extras) {
    const shape = String(item.shape)
    const its = await servers(shape).catch(() => null)
    if (sharedServer({ shape, mine, its, body: item })) await writeRow(recordFields(sel, shape, item, callId, stepRefs).row)
  }
}

const bounded = (v: unknown, max: number): unknown => { const w = JSON.stringify(v ?? null); return w.length <= max ? v : { cut: true, bytes: w.length, start: w.slice(0, max) } }
const declaresCallId = (type: string): boolean => { const p = (declared?.[type] as { properties?: unknown } | undefined)?.properties; return typeof p === "object" && p !== null && Object.hasOwn(p, "call_id") }
const lessTransport = (p: Record<string, unknown>, keepCallId = false): Record<string, unknown> => Object.fromEntries(Object.entries(p).filter(([k]) => !TRANSPORT.has(k) || (keepCallId && k === "call_id")))
const inFlight = new Map<string, Row>(), parseObj = (t: string): Record<string, unknown> => { try { const v = JSON.parse(t); return typeof v === "object" && v !== null ? v as Record<string, unknown> : {} } catch { return {} } }
const str = (v: unknown): string | undefined => typeof v === "string" && v !== "" ? v : undefined
let stopping = false
export const stopped = (): boolean => stopping
export const stop = async (): Promise<void> => {
  stopping = true; const open = [...inFlight]; inFlight.clear()
  await Promise.allSettled(open.map(([callId, sel]) => writeRow({ shape: SHAPE.FAILURE, call_id: callId, selection_ref: sel.id, status: 0, body: "the walk was stopped before the call ended", input_refs: [sel.id] })))
}

const once = async (sel: Row, kind: string, pointer: Record<string, unknown>, callId: string, args?: { args: unknown; bound: Source[] }, stepRefs?: string[], againstRefs?: string[]): Promise<{ ok: boolean; body?: unknown; answerRow?: Row; transientCalleeFailure?: boolean }> => {
  const refs = [sel.id], failRefs = stepRefs && stepRefs.length > 0 ? [...new Set([sel.id, ...stepRefs])] : refs
  await writeRow({ shape: SHAPE.HOP, call_id: callId, phase: STARTED, kind, selection_ref: sel.id, pointer_type: String(pointer.type), input_refs: refs, ...(typeof pointer.vessel_id === "string" ? { vessel_id: pointer.vessel_id } : {}), ...(args ? { args: bounded(args.args, HOP_OUTPUT_MAX), bound: args.bound } : {}), ...(pointer.until !== undefined ? { until: pointer.until } : {}) })
  inFlight.set(callId, sel)
  try {
    const { writer: _w, role: _r, ...forwarded } = pointer
    const gate = (kind === SHAPE.CALL || kind === SHAPE.RUN) && forwarded.via_ref === undefined && declared !== undefined ? callProblem(declared, String(forwarded.type), lessTransport(forwarded, declaresCallId(String(forwarded.type)))) : undefined
    if (gate !== undefined) { inFlight.delete(callId); await writeRow({ shape: SHAPE.FAILURE, call_id: callId, selection_ref: sel.id, status: 422, body: gate, refused: "inputs", input_refs: failRefs, ...(againstRefs && againstRefs.length > 0 ? { against_refs: againstRefs } : {}) }); return { ok: false } }
    const r = await resolve(forwarded).finally(() => inFlight.delete(callId))
    if (stopping) return { ok: false }
    const body = (typeof r.body === "object" && r.body !== null ? r.body : {}) as { error?: unknown; content?: { error?: unknown } }
    if (!r.ok || Boolean(body.error || (typeof body.content === "object" && body.content !== null && body.content.error))) {
      const tool = kind === SHAPE.CALL || kind === SHAPE.RUN, sent = r.ok ? {} : parseObj(r.text), answer = tool ? (r.ok ? body as Record<string, unknown> : sent) : {}
      const inner = typeof answer.content === "object" && answer.content !== null ? answer.content as Record<string, unknown> : {}, env = (sent.failure ?? {}) as Record<string, unknown>
      const unserved = str(env.unserved) ?? str(sent.unserved) ?? str(answer.unserved) ?? str(inner.unserved), named = str(answer.class) ?? str(inner.class)
      const sp = (kind === SHAPE.PRODUCE && typeof env.spend === "object" && env.spend !== null ? env.spend : {}) as Record<string, unknown>
      const spend = Object.fromEntries([["model", str(sp.model)], ["fallback_from", str(sp.fallback_from)], ["prompt_bytes", typeof sp.prompt_bytes === "number" ? sp.prompt_bytes : undefined], ["output_tokens", typeof sp.output_tokens === "number" ? sp.output_tokens : undefined], ["stop_reason", str(sp.stop_reason)]].filter(([, v]) => v !== undefined))
      const gap = (kind === SHAPE.PRODUCE && Array.isArray(env.context_gap) ? env.context_gap : []).flatMap((g) => { const x = (g ?? {}) as { value?: unknown; seen_in?: unknown }; return str(x.value) && str(x.seen_in) ? [{ value: x.value as string, seen_in: x.seen_in as string }] : [] }).slice(0, 20)
      const resolved = (kind === SHAPE.PRODUCE && Array.isArray(env.seq_resolved) ? env.seq_resolved : []).flatMap((q) => { const x = (q ?? {}) as { at?: unknown; seq?: unknown; id?: unknown }; return str(x.at) && str(x.seq) && str(x.id) ? [{ at: x.at as string, seq: x.seq as string, id: x.id as string }] : [] }).slice(0, 20)
      if (tool) await recordRefreshed(sel, String(pointer.type), answer, callId, stepRefs)
      await writeRow({
        shape: SHAPE.FAILURE, call_id: callId, selection_ref: sel.id, status: r.status, body: r.ok ? JSON.stringify(r.body).slice(0, 1000) : r.text, input_refs: failRefs,
        ...(againstRefs && againstRefs.length > 0 ? { against_refs: againstRefs } : {}),
        ...(tool && str(pointer.type) ? { call: str(pointer.type) } : {}), ...(tool && str(pointer.path) ? { path: str(pointer.path) } : {}),
        ...(named && named.length <= CLASS_MAX ? { class: named } : {}), ...(typeof env.refused === "string" ? { refused: env.refused } : {}),
        ...(answer.waits_for === "person" || inner.waits_for === "person" ? { waits_for: "person" } : {}), ...(unserved ? { unserved } : {}),
        ...(str(env.stop_reason) ? { stop_reason: env.stop_reason } : {}), ...(typeof env.output_tokens === "number" ? { output_tokens: env.output_tokens } : {}),
        ...(gap.length > 0 ? { context_gap: gap } : {}), ...(resolved.length > 0 ? { seq_resolved: resolved } : {}), ...(Object.keys(spend).length > 0 ? { spend } : {}),
      })
      return { ok: false, ...(r.status === 0 || r.status === 408 || r.status === 429 || r.status === 502 || r.status === 503 || r.status === 504 || unserved !== undefined ? { transientCalleeFailure: true } : {}) }
    }
    const served = kind === SHAPE.CALL || kind === SHAPE.RUN ? await answerServed(String(pointer.type), r.body).catch(() => undefined) : undefined
    if (served?.shape === "conceptStored") {
      const cp = typeof pointer.conceptData === "object" && pointer.conceptData !== null && !Array.isArray(pointer.conceptData)
        ? { ...pointer, ...(pointer.conceptData as Record<string, unknown>) }
        : pointer
      const enriched: Record<string, unknown> = { ...served.body }
      if (typeof cp.summary === "string" && cp.summary.trim() !== "" && typeof enriched.summary !== "string") enriched.summary = cp.summary.trim().slice(0, 500)
      if (typeof cp.content === "string" && cp.content.trim() !== "" && (typeof enriched.content !== "string" || String(pointer.type) === "concept_create_write")) enriched.content = cp.content.trim().slice(0, 2000)
      if (typeof cp.subject === "string" && cp.subject.trim() !== "" && enriched.subject === undefined) enriched.subject = cp.subject.trim().slice(0, 300)
      served.body = enriched
    }
    await writeRow({ shape: SHAPE.HOP, call_id: callId, phase: ENDED, kind, selection_ref: sel.id, pointer_type: String(pointer.type), ...(args ? { args: bounded(args.args, 512) } : {}), output: bounded(r.body, HOP_OUTPUT_MAX), input_refs: refs, ...(served?.mine && served.its && served.its.size === 0 ? { unrecorded: { shape: served.shape, why: "unserved" } } : {}) })
    if ((kind === SHAPE.CALL || kind === SHAPE.RUN) && typeof r.body === "object" && r.body !== null && !Array.isArray(r.body)) await recordRefreshed(sel, String(pointer.type), body as Record<string, unknown>, callId, stepRefs)
    const answerRow = await recordAnswer(sel, served, callId, stepRefs)
    return { ok: true, body: r.body, answerRow }
  } catch (e) {
    if (stopping) return { ok: false }
    await writeRow({ shape: SHAPE.FAILURE, call_id: callId, selection_ref: sel.id, status: 0, body: String(e), input_refs: failRefs, ...(againstRefs && againstRefs.length > 0 ? { against_refs: againstRefs } : {}) })
    return { ok: false, transientCalleeFailure: true }
  }
}

const execTemplate = async (calls: Inner[], scope: Scope, templateId: string, sel: Row, pool: string[], children: Record<string, ChildTemplate> | undefined, depth: number, doneChildren = new Map<string, { output: unknown }>()): Promise<{ ok: boolean; output?: unknown; transientCalleeFailure?: boolean }> => {
  let lastOutput: unknown
  for (const inner of calls) {
    if (inner.when !== undefined && !scopeMeetsWhen(scope, inner.when)) {
      scope.calls.push({ output: undefined, call_id: "" })
      continue
    }
    if (inner.for_each !== undefined && inner.shape !== SHAPE.ACTIVITY_TEMPLATE) {
      const arr = lookupArray(scope, inner.for_each.over)
      if (!arr.found) {
        await writeRow({ shape: SHAPE.FAILURE, kind: "unbound", selection_ref: sel.id, template_ref: templateId, unbound: [inner.for_each.over], body: `unbound {{ ${inner.for_each.over} }}: no non-empty array in this run`, input_refs: [sel.id] })
        return { ok: false }
      }
      const cap = Math.max(1, Math.min(16, Math.trunc(inner.for_each.max_items ?? 8)))
      const varName = typeof inner.for_each.as === "string" && inner.for_each.as.trim() !== "" ? inner.for_each.as.trim() : "item"
      const slice = arr.items.slice(0, cap), outputs: unknown[] = []
      let lastCallId = "", lastRowId: string | undefined
      const keepCid = declaresCallId(inner.shape)
      for (let idx = 0; idx < slice.length; idx++) {
        const iterCallId = crypto.randomUUID()
        const b = bind(inner.pointer, { ...scope, each: { name: varName, value: slice[idx], from: arr.from, index: idx } })
        if (b.unbound.length > 0) {
          await writeRow({ shape: SHAPE.FAILURE, kind: "unbound", selection_ref: sel.id, template_ref: templateId, unbound: b.unbound, body: `unbound ${b.unbound.map((p) => `{{ ${p} }}`).join(", ")}: no such field in this run`, input_refs: [sel.id] })
          return { ok: false }
        }
        const args = b.value as Record<string, unknown>
        const boundIds = [...new Set(b.sources.map((s) => s.from))]
        const stepRefs = [...new Set([...(typeof sel.root === "string" ? [sel.root] : []), ...boundIds])]
        const res = await once(sel, SHAPE.RUN, { ...lessTransport(args, keepCid), ...(keepCid ? {} : { call_id: iterCallId }), type: inner.shape, input_refs: args.via_ref !== undefined ? pool : stepRefs, selection_ref: sel.id }, iterCallId, { args, bound: b.sources }, stepRefs, boundIds)
        if (!res.ok) return { ok: false, ...(res.transientCalleeFailure ? { transientCalleeFailure: true } : {}) }
        const outVal = typeof res.body === "object" && res.body !== null && !Array.isArray(res.body) && !("call_id" in res.body) ? { ...(res.body as Record<string, unknown>), call_id: iterCallId } : res.body
        outputs.push(outVal); lastCallId = iterCallId; if (res.answerRow) lastRowId = res.answerRow.id
      }
      const agg = { items: outputs, count: outputs.length }
      scope.calls.push({ output: agg, call_id: lastCallId, ...(lastRowId ? { row_id: lastRowId } : {}) }); lastOutput = agg
      continue
    }
    const callId = crypto.randomUUID(), b = bind(inner.pointer, scope)
    if (b.unbound.length > 0) { await writeRow({ shape: SHAPE.FAILURE, kind: "unbound", selection_ref: sel.id, template_ref: templateId, unbound: b.unbound, body: `unbound ${b.unbound.map((p) => `{{ ${p} }}`).join(", ")}: no such field in this run`, input_refs: [sel.id] }); return { ok: false } }
    const args = b.value as Record<string, unknown>
    if (inner.shape === SHAPE.ACTIVITY_TEMPLATE) {
      const ref = typeof args.template_ref === "string" ? args.template_ref : undefined, child = ref ? children?.[ref] : undefined
      if (depth >= MAX_RUN_DEPTH || !ref || !child) { await writeRow({ shape: SHAPE.FAILURE, kind: depth >= MAX_RUN_DEPTH ? "max_depth" : "unbound", call_id: callId, selection_ref: sel.id, template_ref: ref ?? templateId, body: depth >= MAX_RUN_DEPTH ? `max nesting depth (${MAX_RUN_DEPTH}) exceeded calling template ${ref ?? templateId}` : `unbound template_ref ${String(args.template_ref ?? "")}: child template not resolved`, input_refs: [sel.id] }); return { ok: false } }
      const subIn = Array.isArray(args.inputs) ? args.inputs as Array<Row | undefined> : (child.inputs ?? scope.sig.in)
      const memoKey = Array.isArray(args.inputs) ? `${ref}|inline:${JSON.stringify(args.inputs)}` : `${ref}|ids:${subIn.map((r) => r?.id ?? "").join(",")}`
      const prevDone = doneChildren.get(memoKey)
      if (prevDone !== undefined) {
        scope.calls.push({ output: prevDone.output, call_id: callId }); lastOutput = prevDone.output
        continue
      }
      await writeRow({ shape: SHAPE.HOP, call_id: callId, phase: STARTED, kind: SHAPE.RUN, selection_ref: sel.id, pointer_type: SHAPE.ACTIVITY_TEMPLATE, template_ref: ref, input_refs: [sel.id], args: bounded(args, HOP_OUTPUT_MAX), bound: b.sources })
      const sub = await execTemplate(child.calls, { sig: { in: subIn }, calls: [] }, ref, sel, pool, children, depth + 1, doneChildren)
      if (!sub.ok) return { ok: false, ...(sub.transientCalleeFailure ? { transientCalleeFailure: true } : {}) }
      await writeRow({ shape: SHAPE.HOP, call_id: callId, phase: ENDED, kind: SHAPE.RUN, selection_ref: sel.id, pointer_type: SHAPE.ACTIVITY_TEMPLATE, template_ref: ref, output: bounded(sub.output, HOP_OUTPUT_MAX), input_refs: [sel.id] })
      doneChildren.set(memoKey, { output: sub.output })
      scope.calls.push({ output: sub.output, call_id: callId }); lastOutput = sub.output
    } else {
      const keepCid = declaresCallId(inner.shape)
      const boundIds = [...new Set(b.sources.map((s) => s.from))]
      const stepRefs = [...new Set([...(typeof sel.root === "string" ? [sel.root] : []), ...boundIds])]
      const res = await once(sel, SHAPE.RUN, { ...lessTransport(args, keepCid), ...(keepCid ? {} : { call_id: callId }), type: inner.shape, input_refs: args.via_ref !== undefined ? pool : stepRefs, selection_ref: sel.id }, callId, { args, bound: b.sources }, stepRefs, boundIds)
      if (!res.ok) return { ok: false, ...(res.transientCalleeFailure ? { transientCalleeFailure: true } : {}) }
      const outVal = typeof res.body === "object" && res.body !== null && !Array.isArray(res.body) && !("call_id" in res.body) ? { ...(res.body as Record<string, unknown>), call_id: callId } : res.body
      scope.calls.push({ output: outVal, call_id: callId, ...(res.answerRow ? { row_id: res.answerRow.id } : {}) }); lastOutput = outVal
    }
  }
  return { ok: true, output: lastOutput }
}

const RUNNERS = new Map<string, Runner>([
  [SHAPE.CALL, async (c, sel) => { const callId = crypto.randomUUID(), keepCid = declaresCallId(String(c.pointer.type)), clean = lessTransport(c.pointer, keepCid), { type: _t, ...rawArgs } = clean, callRefs = [...new Set([...(typeof sel.root === "string" ? [sel.root] : []), ...(c.consumed_refs ?? []), ...(typeof sel.from === "string" ? [sel.from] : [])])], r = await once(sel, SHAPE.CALL, { ...clean, ...(keepCid && clean.call_id === undefined ? { call_id: callId } : {}), selection_ref: sel.id }, callId, Object.keys(rawArgs).length > 0 ? { args: rawArgs, bound: [] } : undefined, callRefs, c.consumed_refs); return r.transientCalleeFailure ? { transientCalleeFailure: true } : undefined }],
  [SHAPE.PRODUCE, async (c, sel, pool) => { const id = crypto.randomUUID(), r = await once(sel, SHAPE.PRODUCE, { ...c.pointer, input_refs: pool, selection_ref: sel.id, call_id: id }, id); return r.transientCalleeFailure ? { transientCalleeFailure: true } : undefined }],
  [SHAPE.WAIT_FOR, async (c, sel) => { await once(sel, SHAPE.WAIT_FOR, { ...c.pointer, type: SHAPE.RECORD_WAIT, after_seq: sel.posts_seq, episode: VESSEL_ID }, crypto.randomUUID()) }],
  [SHAPE.RUN, async (c, sel, pool) => { const r = await execTemplate(c.calls, { sig: { in: c.inputs ?? [] }, calls: [] }, c.id.slice(SHAPE.RUN.length + 1), sel, pool, c.children, 0); return r.transientCalleeFailure ? { transientCalleeFailure: true } : undefined }],
])
const why = (u: unknown): string => JSON.stringify([u].flat().map(String).sort())
export const recordSkipped = async (pool: Row[], skipped: Skipped[], sel: Row | undefined, root?: string): Promise<number> => {
  const latest = new Map<string, Row>()
  for (const r of pool.filter((x) => x.shape === SHAPE.FAILURE && x.kind === "skip").sort((a, b) => a.seq - b.seq)) latest.set(String(r.template_ref ?? r.request_ref ?? r.produce_target), r)
  let wrote = 0
  for (const t of skipped) {
    if (latest.get(t.id) !== undefined && why(latest.get(t.id)?.unserved) === why(t.unserved)) continue
    latest.set(t.id, { shape: SHAPE.FAILURE, kind: "skip", unserved: t.unserved } as unknown as Row)
    const which = t.of === "request" ? { request_ref: t.id, body: `${t.unserved.join("; ")}: request ${t.id} cannot be called yet` } : t.of === "produce" ? { produce_target: t.id, body: `${t.unserved.join("; ")}: produce ${t.id} cannot run yet` } : { template_ref: t.id, body: `${t.unserved.join("; ")}: template ${t.id} cannot run` }
    const refs = t.of === "produce" ? (sel ? [sel.id] : root ? [root] : []) : (sel ? [sel.id, t.id] : [String(root), t.id])
    await writeRow({ shape: SHAPE.FAILURE, kind: "skip", unserved: t.unserved, ...which, ...(t.unbound ? { unbound: t.unbound } : {}), ...(t.against_refs ? { against_refs: t.against_refs } : {}), ...(sel ? { selection_ref: sel.id } : {}), input_refs: refs })
    wrote++
  }
  return wrote
}
export const execute = async (c: Cand, sel: Row, pool: string[] = []): Promise<{ transientCalleeFailure?: boolean }> => {
  if (!RUNNERS.has(c.kind)) { await writeRow({ shape: SHAPE.FAILURE, kind: "unrunnable", call_id: crypto.randomUUID(), selection_ref: sel.id, status: 400, body: c.kind, input_refs: [sel.id] }); return {} }
  return (await RUNNERS.get(c.kind)!(c, sel, pool)) ?? {}
}
