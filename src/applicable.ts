// SPDX-License-Identifier: MIT
import { type Scope, bind, inputsOf, placeholders, repoOf } from "./bind"
import { type Cand, type ChildTemplate, ENDED, type Inner, MAX_RUN_DEPTH, type Row, STARTED, declaredConsumes, declaredInputs, exists, liveVessels } from "./calls"
import { SHAPE, VESSEL_ID } from "./config"
import { callProblem, shownValue } from "./inputs"

const BOOKKEEPING = new Set<string>([SHAPE.SELECTION, SHAPE.HOP, SHAPE.FAILURE]), base = { pointer: {}, calls: [] as Inner[], t: "" }
const shapeOf = (e: unknown): string => typeof e === "object" && e !== null ? String((e as { shape?: unknown }).shape) : String(e)
const informs = (r: Row): boolean => r.shape === SHAPE.HOP && r.phase === ENDED && (r.kind === SHAPE.CALL || r.kind === SHAPE.RUN)
const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon) : typeof v === "object" && v !== null ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])])) : v
const callKey = (shape: string, args: unknown): string => JSON.stringify([shape, canon(args)])
const argsOf = (p: Record<string, unknown>): Record<string, unknown> => { const { writer: _w, role: _r, type: _t, ...a } = p; return a }

export type Skipped = { id: string; unserved: string[]; of?: "request" | "produce"; unbound?: string[]; against_refs?: string[] }
export type Seen = { overdue?: boolean; awaits?: boolean; dues?: number[]; shared?: ReadonlySet<string>; root?: string; head?: number; openCaps?: string[] }
export const installsRepoOrWalk = (xs: Row[], repo: unknown): boolean => xs.flatMap((x) => x.shape === SHAPE.INFRA_WINDOW && x.role === SHAPE.OWNER ? [x.installed].flat().map((i) => (i ?? {}) as { repo?: unknown; vessel?: unknown }) : []).some((e) => (typeof e.repo === "string" && e.repo === repo) || e.vessel === VESSEL_ID)

export const applicable = async (pool: Row[], skipped: Skipped[] = [], now = Date.now(), note: Seen = {}, answers: Record<string, string> = {}): Promise<Cand[]> => {
  const have = new Set(pool.map((r) => r.shape)), byId = new Map(pool.map((r) => [r.id, r])), bySeq = (a: Row, b: Row) => a.seq - b.seq
  const variant = (r: Row): string => String(r.variant ?? "")
  const schemas = [...new Map(pool.filter((r) => r.shape === SHAPE.SHAPE_SCHEMA).sort(bySeq).map((r) => [`${String(r.target)}|${variant(r)}`, r])).values()]
  const ts = (v: unknown): number => typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" ? Date.parse(v) : Number.NaN
  const chKey = (r: Row): string => { const m = Array.isArray(r.calls) && typeof r.calls[0] === "object" && r.calls[0] !== null ? (r.calls[0] as { pointer?: { model?: unknown } }).pointer?.model : undefined; return typeof m === "string" && m.length > 0 ? `model:${m}` : `calls:${JSON.stringify(r.calls ?? null)}` }
  const liveCh = [...new Map(pool.filter((r) => r.shape === SHAPE.CHANNEL).sort(bySeq).map((r) => [chKey(r), r])).values()].filter((r) => r.retired !== true), coolCh = new Set(pool.filter((f) => f.shape === SHAPE.FAILURE && f.unserved === "llm_completion" && now - ts(f.t) < 360_000).map((f) => String(byId.get(String(f.selection_ref))?.a ?? "").split("/").at(-1))), channels = liveCh.some((c) => !coolCh.has(c.id)) ? liveCh.filter((c) => !coolCh.has(c.id)) : liveCh

  const fieldMeets = (r: Row, k: string, v: unknown, ptr?: Record<string, unknown>): boolean => {
    if (typeof v === "object" && v !== null && !Array.isArray(v)) {
      if ("x-pointer" in v) { const p = ptr?.[String((v as Record<string, unknown>)["x-pointer"])]; return p !== undefined && fieldMeets(r, k, p, ptr) }
      if ("x-max-age-s" in v) { const t = ts(r[k]), s = Number((v as Record<string, unknown>)["x-max-age-s"]); return Number.isFinite(t) && Number.isFinite(s) && s >= 0 && now - t <= s * 1000 }
    }
    return v === null ? (r[k] === undefined || r[k] === null) : Array.isArray(v) ? v.includes(r[k]) : v !== undefined && JSON.stringify(r[k]) === JSON.stringify(v)
  }
  const latestPer = (rows: Row[], by: unknown): Row[] => { if (typeof by !== "string") return rows; const m = new Map<string, Row>(); for (const r of rows.filter((x) => x[by] !== undefined).sort(bySeq)) m.set(JSON.stringify(r[by]), r); return [...m.values()] }
  const entryHere = (e: unknown): boolean => {
    const w = typeof e === "object" && e !== null ? (e as { where?: unknown }).where : undefined
    return typeof w !== "object" || w === null ? have.has(shapeOf(e)) : latestPer(pool.filter((r) => r.shape === shapeOf(e)), (e as { latest_by?: unknown }).latest_by).some((r) => Object.entries(w as Record<string, unknown>).every(([k, v]) => fieldMeets(r, k, v)))
  }
  const ready = schemas.filter((s) => [s.inputs].flat().every(entryHere))
  const reqs = [...pool.filter((r) => r.shape === SHAPE.REQUIRES && r.role === SHAPE.OWNER).sort(bySeq).reduce((m, r) => m.set(JSON.stringify([String(r.for), String(r.needs)]), r), new Map<string, Row>()).values()].filter((r) => r.retired !== true)
  const latestOf = (q: Row): Row[] => { const by = typeof q.latest_by === "string" ? q.latest_by : undefined, m = new Map<string, Row>(); for (const x of pool.filter((r) => r.shape === String(q.needs)).sort(bySeq)) m.set(by ? JSON.stringify(x[by]) : "", x); return [...m.values()] }
  const behindOf = new Map<string, Set<string>>(), refsOfReasons = (ts: string[]): string[] => [...new Set(ts.flatMap((t) => [...(behindOf.get(t) ?? [])]))]
  const unmet = (shape: string, ptr?: Record<string, unknown>): string[] => {
    const groups = new Map<string, Row[]>(), want = (v: unknown) => typeof v === "object" && v !== null && !Array.isArray(v) && "x-pointer" in v ? ptr?.[String((v as Record<string, unknown>)["x-pointer"])] : v
    for (const q of reqs.filter((x) => String(x.for) === shape)) groups.set(String(q.group ?? ""), [...(groups.get(String(q.group ?? "")) ?? []), q])
    return [...groups.values()].filter((rs) => !rs.some((q) => latestOf(q).some((x) => Object.entries((q.where ?? {}) as Record<string, unknown>).every(([k, v]) => fieldMeets(x, k, v, ptr))))).map((rs) => {
      const pairs = rs.flatMap((q) => latestOf(q).flatMap((x): Array<[string, string]> => { for (const [k, v] of Object.entries((q.where ?? {}) as Record<string, unknown>)) if (!fieldMeets(x, k, v, ptr)) return [[`${k}: required ${shownValue(want(v), 60)}${x[k] === undefined ? `, and ${String(q.needs)} names none` : ` ≠ ${String(q.needs)}'s ${shownValue(x[k], 60)}`}`, x.id]]; return [] }))
      const why = [...new Set(pairs.map(([r]) => r))].slice(0, 3), text = `${shape} (requires ${[...new Set(rs.map((q) => String(q.needs)))].join(" or ")}${why.length > 0 ? `; ${why.join("; ")}` : ""})`
      const ids = pairs.filter(([r]) => why.includes(r)).map(([, id]) => id); if (ids.length > 0) behindOf.set(text, new Set([...(behindOf.get(text) ?? []), ...ids]))
      return text
    })
  }

  const toolSel = (r: Row): boolean => [SHAPE.CALL, SHAPE.RUN].some((k) => String(byId.get(String(r.selection_ref))?.a ?? "").startsWith(`${k}/`))
  const isUnservedFailure = (r: Row): boolean => r.shape === SHAPE.FAILURE && r.role === SHAPE.WALK && r.kind === undefined && r.waits_for !== "person" && typeof r.unserved === "string" && r.unserved !== "" && toolSel(r)
  const spoke = (r: Row): boolean => isUnservedFailure(r) || (r.shape === SHAPE.FAILURE && r.role === SHAPE.WALK && r.blames === "request" && toolSel(r))
  const readable = new Set(schemas.flatMap((x) => [x.inputs, x.context ?? []].flat().map(shapeOf)))
  const learned = (r: Row): boolean => r.role !== SHAPE.WALK && r.role !== SHAPE.DESCRIBED && readable.has(String(r.shape)) && note.shared?.has(r.id) !== true
  const heldNew = new Set<string>(), told = new Set<string>()
  for (const r of [...pool].sort(bySeq)) {
    if (r.shape === SHAPE.FAILURE && r.role === SHAPE.WALK && r.request_ref !== undefined) { const k = JSON.stringify([r.unserved].flat().map(String).sort()); if (!told.has(k)) heldNew.add(r.id); told.add(k) }
    else if (learned(r)) told.clear()
  }

  const refs = (r: Row | undefined, k: string): string[] => [r?.[k]].flat().filter((x) => x !== undefined).map(String)
  const graded = new Set(pool.filter((r) => r.shape === SHAPE.OUTCOME).flatMap((o) => [...refs(o, "input_refs"), ...refs(o, "evidence_refs")].filter((id) => o.role === SHAPE.PERSON || Number(o.r) === 0 || refs(o, "input_refs").some((x) => !new Set([id, ...refs(byId.get(id), "input_refs")]).has(x)))))
  const seen = (s: Row) => {
    const entries = [s.inputs, s.context ?? []].flat(), older = new Set<string>()
    for (const e of entries) {
      const by = typeof e === "object" && e !== null ? (e as { latest_by?: unknown }).latest_by : undefined
      if (typeof by !== "string") continue
      const newest = new Map<string, Row>()
      for (const r of pool.filter((x) => x.shape === shapeOf(e)).sort(bySeq)) { const k = JSON.stringify(r[by]); if (newest.has(k)) older.add(newest.get(k)!.id); newest.set(k, r) }
    }
    const takes = (r: Row): boolean => entries.some((e) => r.shape === shapeOf(e) && Object.entries(((typeof e === "object" && e !== null ? (e as { where?: unknown }).where : undefined) ?? {}) as Record<string, unknown>).every(([k, v]) => fieldMeets(r, k, v)))
    return (r: Row | undefined): boolean => r !== undefined && r.shape !== SHAPE.INFRA_WINDOW && entries.some((e) => r.shape === shapeOf(e)) && !older.has(r.id) &&
      !(r.role === SHAPE.WALK && BOOKKEEPING.has(r.shape) && !informs(r) && !spoke(r) && !heldNew.has(r.id) && !(r.shape === SHAPE.FAILURE && r.kind === SHAPE.STALL && r.selection_ref === undefined && takes(r)))
  }
  const endedProd = new Set(pool.filter((h) => h.shape === SHAPE.HOP && h.phase === ENDED && h.kind === SHAPE.PRODUCE).map((h) => String(h.selection_ref)))
  const failedProd = new Set(pool.filter((f) => f.shape === SHAPE.FAILURE && f.ends === undefined).map((f) => String(f.selection_ref)))
  const pending = (s: Row): boolean => {
    const target = String(s.target), sees = seen(s), ungraded = pool.filter((r) => r.shape === target && !graded.has(r.id)).sort(bySeq)
    const gradedMade = new Set(pool.filter((r) => r.shape === target && graded.has(r.id)).map((r) => String(r.selection_ref)))
    const made = pool.filter((x) => x.shape === SHAPE.SELECTION && String(x.a).startsWith(`${SHAPE.PRODUCE}/${target}/`) && endedProd.has(x.id) && !failedProd.has(x.id) && !gradedMade.has(x.id))
    const chose = [...made, ...ungraded.map((r) => byId.get(String(r.selection_ref))).filter((x): x is Row => x !== undefined)].sort(bySeq).at(-1)
    if (chose !== undefined) return !pool.some((x) => x.seq > chose.seq && x.shape !== target && String(x.selection_ref) !== chose.id && sees(x))
    const seesIds = pool.filter(sees).map((r) => r.id)
    return ungraded.some((r) => { const cited = new Set(refs(r, "input_refs")); return seesIds.every((id) => cited.has(id)) })
  }
  const judgeable = (s: Row): boolean => String(s.target) !== SHAPE.OUTCOME || pool.some((r) => r.role === SHAPE.DESCRIBED && r.shape !== SHAPE.OUTCOME && r.shape !== SHAPE.DUE && [s.context ?? []].flat().map(shapeOf).includes(r.shape)) || pool.some((r) => r.shape === SHAPE.DUE && r.role === SHAPE.DESCRIBED && typeof r.at === "number" && r.at <= now)

  const idleNow = note.awaits === false || (note.awaits === undefined && pool.some((x) => x.shape === SHAPE.ARM))
  const headNow = typeof note.head === "number" && Number.isFinite(note.head) ? note.head : undefined
  const paced = new Map<string, Row>()
  for (const r of pool.filter((x) => x.shape === SHAPE.RHYTHM && x.role === SHAPE.OWNER && typeof x.target === "string").sort(bySeq)) paced.set(String(r.target), r)
  const producedDue = (target: string): boolean => {
    const r = paced.get(target); if (!r || r.retired === true || !(typeof r.every_rows === "number" && r.every_rows >= 1) || !idleNow || headNow === undefined) return false
    return headNow - Math.max(pool.filter((x) => (x.shape === SHAPE.SELECTION && String(x.a).startsWith(`${SHAPE.PRODUCE}/${target}/`)) || x.shape === target).reduce((m, x) => Math.max(m, x.seq), 0), r.seq) >= Number(r.every_rows)
  }
  const rootRow = note.root === undefined ? undefined : byId.get(note.root), newestDec = pool.filter((r) => typeof r.wanted === "boolean" && (note.root === undefined || r.root === undefined || String(r.root) === note.root)).sort(bySeq).at(-1)
  const cleanWantedFalse = rootRow?.shape === "gap" && rootRow.goal_vector === undefined && newestDec?.wanted === false && !pool.some((r) => r.seq > newestDec.seq && r.role !== SHAPE.WALK && r.role !== SHAPE.DESCRIBED && note.shared?.has(r.id) !== true)
  const stability = pool.filter((r) => r.shape === SHAPE.STABILITY).sort(bySeq).at(-1), stabilityOk = stability === undefined || stability.keeps_up === true
  const vocab = declaredInputs(), isCleared = (u: string | undefined, seq: number, call?: unknown): boolean => u !== undefined && ((u === call && Boolean(vocab && u in vocab)) || pool.some((x) => x.seq > seq && x.role === SHAPE.DETECTOR && x.served === u)), isWantedSchema = (s: Row): boolean => variant(s) === "unscoped" || typeof ((s.schema as { properties?: Record<string, unknown> } | undefined)?.properties?.wanted) === "object"
  const produce = await Promise.all(ready.filter((s) => {
    const target = String(s.target)
    const unFails = pool.filter((f) => isUnservedFailure(f) && !isCleared(String(f.unserved), f.seq, f.call)), unParked = rootRow?.unserved === undefined && ((unFails.length > 0 && pool.some((r) => r.shape === SHAPE.REQUEST && r.seq > unFails[0]!.seq)) || Boolean(note.openCaps?.some((c) => pool.some((r) => r.shape === SHAPE.REQUEST && typeof r.none === "string" && r.none.includes(c))))), hasRepoDec = newestDec?.wanted === true && typeof newestDec.repo === "string" && newestDec.repo !== ""
    if ((cleanWantedFalse && target === SHAPE.REQUEST && variant(s) === "gap") || (unParked && (target === SHAPE.REQUEST || isWantedSchema(s))) || (variant(s) === "unscoped" && hasRepoDec) || (rootRow?.goal_vector !== undefined && isWantedSchema(s))) return false
    if (!(paced.has(target) ? producedDue(target) : !pending(s) && judgeable(s))) return false
    const why = unmet(target); if (why.length > 0) { const behind = refsOfReasons(why); skipped.push({ id: target, of: "produce", unserved: why, ...(behind.length > 0 ? { against_refs: behind } : {}) }); return false }
    return true
  }).map(async (s) => {
    const target = String(s.target), served = await exists(target), v = variant(s)
    return channels.filter(() => served).map((ch): Cand => ({ ...base, id: [SHAPE.PRODUCE, target, ...(v ? [v] : []), ch.id].join("/"), kind: SHAPE.PRODUCE, pointer: { type: target, shape: target, via_ref: ch.id, ...(v ? { variant: v } : {}) }, reads: [s.inputs, s.context ?? []].flat().map(shapeOf), ...(paced.has(target) ? { rhythm: true as const } : {}) }))
  }))

  const failedSel = new Set(pool.filter((r) => r.shape === SHAPE.FAILURE && r.role === SHAPE.WALK && r.kind !== "skip" && r.kind !== "too_big" && typeof r.selection_ref === "string").map((r) => String(r.selection_ref)))
  const ended = new Set(pool.filter((r) => r.shape === SHAPE.HOP && r.phase === ENDED && (r.kind === SHAPE.CALL || r.kind === SHAPE.RUN) && !failedSel.has(String(r.selection_ref))).map((r) => String(r.selection_ref)))
  for (const f of pool.filter(spoke)) ended.add(String(f.selection_ref))
  const answered = new Set(pool.filter((r) => r.shape === SHAPE.SELECTION && r.from !== undefined && ended.has(r.id)).map((r) => String(r.from)))
  const callsOfReq = (r: Row): Inner[] => Array.isArray(r.calls) ? (r.calls as unknown[]).filter((c): c is Inner => typeof c === "object" && c !== null && typeof (c as { shape?: unknown }).shape === "string" && (c as { shape: string }).shape !== "" && typeof (c as { pointer?: unknown }).pointer === "object" && (c as { pointer?: unknown }).pointer !== null && !Array.isArray((c as { pointer?: unknown }).pointer)) : []
  const callable = (r: Row): boolean => typeof (r.pointer as { type?: unknown } | undefined)?.type === "string" || callsOfReq(r).length > 0
  const requests = pool.filter((x) => x.shape === SHAPE.REQUEST).sort(bySeq), declined = requests.length > 0 && !callable(requests[requests.length - 1])
  const EPHEMERAL_REQ = "__ephemeral__", latestReq = new Map<string, Row>()
  for (const r of declined ? [] : requests.filter(callable)) latestReq.set(typeof (r.pointer as { type?: unknown } | undefined)?.type === "string" ? String((r.pointer as { type: string }).type) : EPHEMERAL_REQ, r)
  const refusedHere = (f: Row): boolean => (isUnservedFailure(f) && !(f.unserved === f.call && vocab && String(f.unserved) in vocab)) || (f.shape === SHAPE.FAILURE && f.role === SHAPE.WALK && (f.blames === "request" || f.kind === "too_big"))
  const startedOf = new Map(pool.filter((h) => h.shape === SHAPE.HOP && h.phase === STARTED).map((h) => [String(h.call_id), h]))
  const refused = pool.filter(refusedHere).sort(bySeq).flatMap((f) => {
    const sel = byId.get(String(f.selection_ref)), a = String(sel?.a ?? ""), unserved = isUnservedFailure(f) ? String(f.unserved) : undefined
    if (a.startsWith(`${SHAPE.RUN}/`)) {
      const fromReq = typeof sel?.from === "string" ? byId.get(sel.from) : undefined
      if (fromReq && Array.isArray(fromReq.calls)) return [{ seq: f.seq, kind: f.kind, unserved, key: callKey(EPHEMERAL_REQ, fromReq.calls) }]
      const h = startedOf.get(String(f.call_id)); return h ? [{ seq: f.seq, kind: f.kind, unserved, key: callKey(String(h.pointer_type), h.args) }] : []
    }
    const reqId = typeof sel?.from === "string" ? sel.from : sel === undefined && typeof f.request_ref === "string" ? f.request_ref : undefined
    if (reqId && (a.startsWith(`${SHAPE.CALL}/`) || sel === undefined)) {
      const p = (byId.get(reqId)?.pointer ?? {}) as Record<string, unknown>, type = typeof p.type === "string" ? p.type : a.startsWith(`${SHAPE.CALL}/`) ? a.slice(SHAPE.CALL.length + 1) : undefined
      return type ? [{ seq: f.seq, kind: f.kind, unserved, key: callKey(type, argsOf(p)) }] : []
    }
    return []
  })
  const servedDetector = (u: string | undefined) => (x: Row): boolean => u !== undefined && x.role === SHAPE.DETECTOR && typeof x.served === "string" && x.served === u
  const newsSince = (seq: number, also: (x: Row) => boolean = () => false): boolean => pool.some((x) => x.seq > seq && (informs(x) || learned(x) || also(x)))
  const settled = (k: string, also?: (x: Row) => boolean) => refused.filter((x) => x.key === k && !newsSince(x.seq, (row) => (also !== undefined && also(row)) || servedDetector(x.unserved)(row))).at(-1)
  const expandCall = async (type: string, ptr: Record<string, unknown>, extra: Partial<Cand>): Promise<Cand[]> => { const vs = await liveVessels(type); return vs.length <= 1 ? [{ ...base, id: `${SHAPE.CALL}/${type}`, kind: SHAPE.CALL, pointer: ptr, ...(vs[0] ? { vessel_id: vs[0] } : {}), ...extra }] : vs.map((v): Cand => ({ ...base, id: `${SHAPE.CALL}/${type}@${v}`, kind: SHAPE.CALL, pointer: { ...ptr, vessel_id: v }, vessel_id: v, ...extra })) }
  const producedTargets = new Set(schemas.map((s) => String(s.target)))
  const call = await Promise.all([...latestReq.entries()].map(async ([type, r]) => {
    if (type === EPHEMERAL_REQ) {
      const steps = callsOfReq(r), ok = (await Promise.all(steps.map((c) => exists(c.shape)))).every(Boolean)
      const stepGaps = steps.flatMap((c) => {
        if (c.shape === SHAPE.ACTIVITY_TEMPLATE) return [`${SHAPE.ACTIVITY_TEMPLATE}: nested template is not callable in ephemeral request`]
        if (producedTargets.has(c.shape) && !(c.pointer as { via_ref?: unknown }).via_ref) return [`${c.shape} (no channel)`]
        if (vocab !== undefined && !producedTargets.has(c.shape)) {
          if (vocab === null) return [`${c.shape}: the declared inputs could not be read, so no call is made`]
          if (!(c.shape in vocab)) return [`${c.shape}: no declared inputs`]
          if (!JSON.stringify(c.pointer).includes("{{")) { const p = callProblem(vocab, c.shape, c.pointer); if (p !== undefined) return [p] }
        }
        return []
      })
      const stepUnmet = (c: Inner, idx: number): string[] => idx > 0 && (JSON.stringify(c.pointer).includes("{{") || reqs.some((q) => String(q.for) === c.shape && steps.slice(0, idx).some((p) => answers[p.shape] === String(q.needs)))) ? [] : unmet(c.shape, c.pointer)
      const cut = steps.findIndex((c, idx) => stepUnmet(c, idx).length > 0), runSteps = cut > 0 && stepGaps.length === 0 ? steps.slice(0, cut) : steps, prior = settled(callKey(EPHEMERAL_REQ, runSteps))
      const gates = [...stepGaps, ...(cut === 0 || stepGaps.length > 0 ? steps.flatMap(stepUnmet) : []), ...(prior ? [prior.unserved ? `${runSteps[0]?.shape ?? "ephemeral"}: ${prior.unserved} was unserved here (row ${prior.seq}) and nothing new has come since` : `${runSteps[0]?.shape ?? "ephemeral"}: prior run was refused here (row ${prior.seq})`] : [])]
      if (ok && !answered.has(r.id) && gates.length > 0) skipped.push({ id: r.id, unserved: gates, of: "request", ...(refsOfReasons(gates).length > 0 ? { against_refs: refsOfReasons(gates) } : {}) })
      return ok && !answered.has(r.id) && gates.length === 0 ? [{ ...base, id: `${SHAPE.RUN}/ephemeral`, kind: SHAPE.RUN, pointer: { type: "ephemeral", calls: runSteps }, calls: runSteps, from: r.id, inputs: rootRow ? [rootRow] : [], reads: [r.shape], consumed_refs: [r.id] }] : []
    }
    const served = await exists(type), { writer: _w, role: _r, ...asked } = (r.pointer ?? {}) as Record<string, unknown>, takes = vocab === undefined ? undefined : callProblem(vocab, type, asked)
    const asKey = callKey(type, argsOf(asked)), lastRef = refused.filter((x) => x.key === asKey).at(-1)
    const prior = lastRef !== undefined && pool.some((x) => x.seq > lastRef.seq && x.seq < r.seq && servedDetector(lastRef.unserved)(x)) ? undefined : settled(asKey)
    const gate = [...unmet(type, r.pointer as Record<string, unknown> | undefined), ...(takes ? [takes] : []), ...(prior ? [prior.kind === "too_big" ? `${type}: this same call answered too_big here (row ${prior.seq}) and nothing new has come since; read or change it in parts (a call answering a line range)` : prior.unserved ? `${type}: ${prior.unserved} was unserved here (row ${prior.seq}) and nothing new has come since; a different pointer is a different call` : `${type}: this same call was refused here (row ${prior.seq}) and nothing new has come since; a different pointer is a different call`] : [])]
    if (served && !answered.has(r.id) && gate.length > 0) skipped.push({ id: r.id, unserved: gate, of: "request", ...(refsOfReasons(gate).length > 0 ? { against_refs: refsOfReasons(gate) } : {}) })
    return served && !answered.has(r.id) && gate.length === 0 ? expandCall(type, r.pointer as Record<string, unknown>, { from: r.id, reads: [r.shape], consumed_refs: [r.id] }) : []
  }))

  const madeShapes = new Set([...Object.values(answers), ...schemas.map((s) => String(s.target)), ...Object.values(declaredConsumes() ?? {}).flat().map((e) => e.shape)].filter((x) => x !== SHAPE.REQUEST))
  const ownPool = pool.filter((r) => note.shared?.has(r.id) !== true).sort(bySeq), frontierRow = ownPool.filter((r) => madeShapes.has(String(r.shape))).at(-1), askedIds = new Set(call.flat().map((c) => c.id))
  const chained = frontierRow === undefined ? [] : await Promise.all(Object.entries(declaredConsumes() ?? {}).sort(([a], [b]) => a.localeCompare(b)).map(async ([type, list]): Promise<Cand[]> => {
    const id = `${SHAPE.CALL}/${type}`, binders = list.filter((x) => Object.keys(x.binds).length > 0), gates = list.filter((x) => Object.keys(x.binds).length === 0)
    if (askedIds.has(id) || [...askedIds].some((x) => x.startsWith(`${id}@`)) || binders.length === 0 || !list.some((x) => x.shape === String(frontierRow.shape))) return []
    const src = binders.some((x) => x.shape === String(frontierRow.shape)) ? frontierRow : ownPool.filter((r) => binders.some((x) => x.shape === String(r.shape))).at(-1), be = src ? binders.find((x) => x.shape === String(src.shape)) : undefined
    const gateRows = src ? gates.map((g) => ownPool.filter((r) => r.shape === g.shape && r.seq > src.seq).at(-1)) : []
    if (!src || !be || !gateRows.every((lr) => lr !== undefined && lr.r !== 0)) return []
    const fields = Object.entries(be.binds).map(([k, from]) => [k, src[from]] as const); if (fields.some(([, v]) => v === undefined)) return []
    const pointer: Record<string, unknown> = { ...Object.fromEntries(fields), type }, { type: _t, ...args } = pointer
    if (pool.some((x) => x.shape === SHAPE.SELECTION && (x.a === id || String(x.a ?? "").startsWith(`${id}@`)) && [frontierRow.id, src.id].includes(String((x.frontier as { id?: unknown } | undefined)?.id))) || !(await exists(type)) || (vocab !== undefined && callProblem(vocab, type, args) !== undefined) || unmet(type, pointer).length > 0) return []
    return expandCall(type, pointer, { reads: [...new Set([String(src.shape), ...gates.map((g) => g.shape)])], frontier: { id: frontierRow.id, shape: String(frontierRow.shape) }, consumed_refs: [...new Set([src.id, frontierRow.id, ...gateRows.map((g) => g!.id)])] })
  }))

  const rhythms = new Map<string, Row>()
  for (const r of pool.filter((x) => x.shape === SHAPE.RHYTHM && x.role === SHAPE.OWNER && x.template !== undefined).sort(bySeq)) rhythms.set(String(r.template), r)
  const scheduled = new Set(rhythms.keys())
  for (const [t, r] of [...rhythms]) if (r.retired === true || !(typeof r.every_rows === "number" && r.every_rows >= 1)) rhythms.delete(t)
  const due = (t: Row): boolean => { const r = rhythms.get(t.id); return Boolean(r && idleNow && headNow !== undefined && headNow - Math.max(pool.filter((x) => x.shape === SHAPE.SELECTION && String(x.a) === `${SHAPE.RUN}/${t.id}`).reduce((m, x) => Math.max(m, x.seq), 0), r.seq) >= Number(r.every_rows)) }
  const byTplId = new Map(pool.filter((x) => x.shape === SHAPE.ACTIVITY_TEMPLATE).map((x) => [x.id, x]))
  const templates = pool.filter((r) => r.shape === SHAPE.ACTIVITY_TEMPLATE && (!scheduled.has(r.id) ? stabilityOk : due(r)) && (r.sig as { in: string[] }).in.every((x) => have.has(x)))
  const tplRefOf = (c: Inner): string | undefined => { const ref = (c.pointer as { template_ref?: unknown } | undefined)?.template_ref; return typeof ref === "string" && ref.length > 0 ? ref : undefined }
  const walkTpl = (calls: Inner[], seenSet: ReadonlySet<string>, depth: number): { leaves: Inner[]; invalid: boolean; refs: Set<string> } => {
    const leaves: Inner[] = [], refsOut = new Set<string>(); let invalid = false
    for (const c of calls) {
      if (c.shape === SHAPE.ACTIVITY_TEMPLATE) {
        const ref = tplRefOf(c), child = ref ? byTplId.get(ref) : undefined
        if (!ref || !child || seenSet.has(ref) || depth >= MAX_RUN_DEPTH) { invalid = true; continue }
        refsOut.add(ref); const sub = walkTpl(child.calls as Inner[], new Set([...seenSet, ref]), depth + 1)
        leaves.push(...sub.leaves); if (sub.invalid) invalid = true; for (const k of sub.refs) refsOut.add(k)
      } else leaves.push(c)
    }
    return { leaves, invalid, refs: refsOut }
  }
  const walked = templates.map((r) => walkTpl(r.calls as Inner[], new Set([r.id]), 0))
  const unserved = await Promise.all(templates.map(async (_r, i) => {
    const { leaves, invalid } = walked[i], shapes = [...new Set(leaves.map((c) => c.shape))], srv = await Promise.all(shapes.map(exists))
    const channelless = [...new Set(leaves.filter((c) => producedTargets.has(c.shape) && !(c.pointer as { via_ref?: unknown }).via_ref).map((c) => `${c.shape} (no channel)`))]
    const undeclared = vocab === undefined ? [] : [...new Set(leaves.filter((c) => !producedTargets.has(c.shape) && (vocab === null || !(c.shape in vocab))).map((c) => vocab === null ? `${c.shape}: the declared inputs could not be read, so no call is made` : `${c.shape}: no declared inputs`))]
    return [...(invalid ? ["activity_template (invalid, cyclic, or max-depth template_ref)"] : []), ...shapes.filter((_, j) => !srv[j]), ...channelless, ...undeclared, ...new Set(leaves.flatMap((c) => unmet(c.shape, c.pointer)))]
  }))
  const inputs = templates.map((r) => note.root === undefined ? [] : inputsOf(pool, note.root, (r.sig as { in: string[] }).in, VESSEL_ID, repoOf(r.calls as Inner[])))
  const childInputsOf = (ch: Row): Array<Row | undefined> | undefined => { const s = Array.isArray((ch.sig as { in?: unknown } | undefined)?.in) ? (ch.sig as { in: string[] }).in : []; return note.root === undefined || s.length === 0 ? undefined : inputsOf(pool, note.root, s, VESSEL_ID, repoOf(ch.calls as Inner[])) }
  const childrenOf = templates.map((_r, i): Record<string, ChildTemplate> | undefined => { if (walked[i].refs.size === 0) return undefined; const out = Object.create(null) as Record<string, ChildTemplate>; for (const ref of walked[i].refs) { const ch = byTplId.get(ref); if (ch) { const ci = childInputsOf(ch); out[ref] = { calls: ch.calls as Inner[], ...(ci ? { inputs: ci } : {}) } } }; return Object.keys(out).length > 0 ? out : undefined })
  const unboundIn = (calls: Inner[], scopeIn: Array<Row | undefined>, seenSet: ReadonlySet<string>, depth: number): string[] => {
    const scope: Scope = { sig: { in: scopeIn }, calls: [] }, out: string[] = []
    for (const c of calls) {
      for (const p of placeholders(c.pointer)) if (!/^calls[.[]/.test(p) && bind(`{{${p}}}`, scope).unbound.length > 0) out.push(p)
      if (c.shape === SHAPE.ACTIVITY_TEMPLATE) { const ref = tplRefOf(c), ch = ref ? byTplId.get(ref) : undefined; if (ref && ch && !seenSet.has(ref) && depth < MAX_RUN_DEPTH && (c.pointer as { inputs?: unknown }).inputs === undefined) out.push(...unboundIn(ch.calls as Inner[], childInputsOf(ch) ?? scopeIn, new Set([...seenSet, ref]), depth + 1)) }
    }
    return [...new Set(out)]
  }
  const unbound = templates.map((r, i) => unboundIn(r.calls as Inner[], inputs[i], new Set([r.id]), 0))
  templates.forEach((r, i) => {
    const why = [...unserved[i], ...unbound[i].map((p) => `unbound {{ ${p} }}: this request has no such field`)]
    if (why.length > 0) skipped.push({ id: r.id, unserved: why, ...(unbound[i].length > 0 ? { unbound: unbound[i] } : {}), ...(refsOfReasons(why).length > 0 ? { against_refs: refsOfReasons(why) } : {}) })
  })
  const takesIn = (r: Row) => { const s = new Set((r.sig as { in: string[] }).in); return (x: Row): boolean => s.has(x.shape) && x.role !== SHAPE.WALK }
  const endedCallIds = new Set(pool.filter((h) => h.shape === SHAPE.HOP && h.phase === ENDED).map((h) => String(h.call_id)))
  const answeredRuns = new Map<string, number>()
  for (const s of pool.filter((x) => x.shape === SHAPE.SELECTION && String(x.a).startsWith(`${SHAPE.RUN}/`) && !failedSel.has(x.id)).sort(bySeq)) {
    const starts = pool.filter((h) => h.shape === SHAPE.HOP && h.phase === STARTED && String(h.selection_ref) === s.id).sort(bySeq)
    if (starts.length > 0 && starts.every((h) => endedCallIds.has(String(h.call_id)))) answeredRuns.set(JSON.stringify(starts.map((h) => callKey(String(h.pointer_type), h.args))), s.seq)
  }
  const ranOrDone = (r: Row, i: number): boolean => {
    const last = pool.filter((x) => x.shape === SHAPE.SELECTION && x.a === `${SHAPE.RUN}/${r.id}`).sort(bySeq).at(-1)
    if (last) {
      const failed = pool.filter((x) => x.shape === SHAPE.FAILURE && x.role === SHAPE.WALK && String(x.selection_ref) === last.id && x.kind === undefined)
      if (failed.some(refusedHere)) { const us = [...new Set(failed.filter(isUnservedFailure).map((f) => String(f.unserved)))]; if (!newsSince(Math.max(...failed.map((f) => f.seq)), (x) => takesIn(r)(x) || us.some((u) => servedDetector(u)(x)))) return true }
      else if (failed.length === 0 && !pool.some((x) => x.seq > last.seq && takesIn(r)(x))) return true
    }
    const calls = r.calls as Inner[]; if (calls.length === 0) return false
    const b0 = bind(calls[0].pointer, { sig: { in: inputs[i] }, calls: [] })
    if (b0.unbound.length === 0 && settled(callKey(calls[0].shape, b0.value), takesIn(r)) !== undefined) return true
    const bs = calls.map((c) => bind(c.pointer, { sig: { in: inputs[i] }, calls: [] }))
    if (bs.some((b) => b.unbound.length > 0)) return false
    const lastSeq = answeredRuns.get(JSON.stringify(calls.map((c, k) => callKey(c.shape, bs[k].value))))
    return lastSeq !== undefined && !pool.some((x) => x.seq > lastSeq && takesIn(r)(x))
  }
  const run = templates.map((r, i) => ({ r, i })).filter(({ r, i }) => unserved[i].length === 0 && unbound[i].length === 0 && (scheduled.has(r.id) || !ranOrDone(r, i)))
    .map(({ r, i }): Cand => { const rw = rhythms.get(r.id)?.weight, refs = inputs[i].filter((x): x is Row => x !== undefined).map((x) => x.id); return { ...base, id: `${SHAPE.RUN}/${r.id}`, kind: SHAPE.RUN, calls: r.calls as Inner[], reads: [...(r.sig as { in: string[] }).in], inputs: inputs[i], ...(refs.length > 0 ? { consumed_refs: refs } : {}), ...(childrenOf[i] ? { children: childrenOf[i] } : {}), ...(scheduled.has(r.id) ? { rhythm: true as const, ...(typeof rw === "number" && Number.isFinite(rw) && rw > 0 ? { weight: rw } : {}) } : {}) } })

  const dues = note.dues ?? [], ahead = dues.filter((at) => at > now), chainedFlat = chained.flat()
  if (dues.some((at) => at <= now) && ahead.length === 0 && produce.flat().some((c) => c.pointer.type === SHAPE.OUTCOME)) note.overdue = true
  const waitFor: Cand[] = idleNow || ahead.length > 0 ? [{ ...base, id: SHAPE.WAIT_FOR, kind: SHAPE.WAIT_FOR, pointer: { shapes: [], ...(ahead.length > 0 ? { until: Math.min(...ahead) } : {}) } }] : []
  return [...(chainedFlat.length > 0 ? produce.flat().filter((c) => c.pointer.type !== SHAPE.REQUEST) : produce.flat()), ...(chainedFlat.length > 0 && frontierRow ? call.flat().filter((c) => (byId.get(String(c.from))?.seq ?? Infinity) > frontierRow.seq) : call.flat()), ...chainedFlat, ...run, ...waitFor]
}
