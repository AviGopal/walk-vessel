// SPDX-License-Identifier: MIT
import { type Scope, bind, inputTuplesOf, inputsOf, lookupArray, meetsGuard, placeholders, repoOf, scopeMeetsWhen } from "./bind"
import { type Cand, type ChildTemplate, ENDED, type Inner, MAX_RUN_DEPTH, type Row, STARTED, declaredConsumes, declaredInputs, exists, liveVessels, withCapabilityScope } from "./calls"
import { SHAPE, VESSEL_ID } from "./config"
import { callProblem, shownValue } from "./inputs"

const BOOKKEEPING = new Set<string>([SHAPE.SELECTION, SHAPE.HOP, SHAPE.FAILURE]), base = { pointer: {}, calls: [] as Inner[], t: "" }
const NON_PROJECTABLE_INPUTS = new Set<string>([
  "answer", "due", "request", "request_acts", "owner_seeded", "owner_template_seed", "outcome", "activity_template", "gap", "gapObservation", "gap_observation",
  "stability", "person_wait", "ask_state", "authentication", "failure", "hop", "selection", "posterior", "record_lapsed", "record_read", "record_summary",
  "record_wait", "record_wait_exact", "record_write", "channel", "shape_schema", "shape_description", "arm", "prior", "requires", "credits", "repository",
  "rhythm", "failure_rule", "infra_window", "hold_fact", "wait_bound", "stall_rule", "suite_bound", "interpolate", "produce", "llm_completion",
  "shapeDescriptions", "shapeProducers", "vesselCapability", "vesselEndpoint", "vesselHealth", "vesselList", "vesselRegistry",
  "cwd", "event_ref", "string", "number", "integer", "boolean", "object", "array", "null", "undefined", "pool", "repo", "evidence_refs", "commit_message",
])
const RESERVED_TOOL_RESULTS = new Set<string>([
  "shellResult", "boundedShellResult", "fileContent", "fileWriteResult", "fileEditResult",
  "gitStatus", "git" + "Diff", "gitCommitResult", "gitWorktree", "git" + "Land",
  "walkTreesReclaim", "walkFailureReport", "traceCompileResult", "posteriorDriftReport",
  "codeSearchResult", "codeFindFunctionResult", "codeFindImportResult", "codeInsertResult",
  "codeReplaceResult", "codeReadResult", "codeAddImportResult", "codeTypecheckResult",
  "webSearchResult", "scriptRunResult", "recordReadResult", "recordSummary", "posteriorResult",
])
const SHAPE_ID_RE = /^[A-Za-z][A-Za-z0-9_-]{1,63}$/, TARGET_ID_RE = /^[a-z][a-z0-9_]{2,63}$/, HEX_ID_RE = /^[0-9a-f]{16,}$/i
const shapeOf = (e: unknown): string => typeof e === "object" && e !== null ? String((e as { shape?: unknown }).shape) : String(e)
const informs = (r: Row): boolean => r.shape === SHAPE.HOP && r.phase === ENDED && (r.kind === SHAPE.CALL || r.kind === SHAPE.RUN)
const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon) : typeof v === "object" && v !== null ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])])) : v
export const callKey = (shape: string, args: unknown): string => JSON.stringify([shape, canon(args)])
const RO_CMD_RE = /^(?:(?:grep|egrep|fgrep|rg|cat|head|tail|ls|find|wc|pwd|stat|echo|true)\b|git\s+(?:status|diff|log|show|rev-parse|branch)\b|bun\s+test\b)/
export const isReadOnlyShell = (args: unknown): boolean => {
  const cmd = typeof (args as { command?: unknown } | undefined)?.command === "string" ? String((args as { command: string }).command).trim() : ""
  if (cmd === "" || /(?:^|[^=])>|[`]|(?:\b(?:tee|rm|mv|cp|mkdir|touch)\b)|(?:\b(?:sed|perl)\s+-i\b)|\$\(/.test(cmd)) return false
  return cmd.split(/\s*(?:&&|\|\||;|\|)\s*/).filter(Boolean).every((seg) => RO_CMD_RE.test(seg.trim()))
}
const argsOf = (p: Record<string, unknown>): Record<string, unknown> => { const { writer: _w, role: _r, type: _t, ...a } = p; return a }

export type Skipped = { id: string; unserved: string[]; of?: "request" | "produce"; unbound?: string[]; against_refs?: string[] }
export type Seen = { overdue?: boolean; awaits?: boolean; dues?: number[]; shared?: ReadonlySet<string>; root?: string; head?: number; openCaps?: string[]; nextRhythmAt?: number }
export const installsRepoOrWalk = (xs: Row[], repo: unknown): boolean => typeof repo === "string" && repo !== "" && xs.flatMap((x) => x.shape === SHAPE.INFRA_WINDOW && x.role === SHAPE.OWNER ? [x.installed].flat().map((i) => (i ?? {}) as { repo?: unknown; vessel?: unknown }) : []).some((e) => e.repo === repo)

export const applicable = (pool: Row[], skipped: Skipped[] = [], now = Date.now(), note: Seen = {}, answers: Record<string, string> = {}): Promise<Cand[]> => withCapabilityScope(async () => {
  const have = new Set(pool.map((r) => r.shape)), byId = new Map(pool.map((r) => [r.id, r])), bySeq = (a: Row, b: Row) => a.seq - b.seq
  const variant = (r: Row): string => String(r.variant ?? "")
  const schemas = [...new Map(pool.filter((r) => r.shape === SHAPE.SHAPE_SCHEMA).sort(bySeq).map((r) => [`${String(r.target)}|${variant(r)}`, r])).values()]
  const ts = (v: unknown): number => typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" ? Date.parse(v) : Number.NaN
  const chKey = (r: Row): string => { const m = Array.isArray(r.calls) && typeof r.calls[0] === "object" && r.calls[0] !== null ? (r.calls[0] as { pointer?: { model?: unknown } }).pointer?.model : undefined; return typeof m === "string" && m.length > 0 ? `model:${m}` : `calls:${JSON.stringify(r.calls ?? null)}` }
  const chCallTypes = (r: Row): string[] => [...new Set((Array.isArray(r.calls) ? r.calls : []).map((c) => typeof c === "object" && c !== null ? (c as { pointer?: { type?: unknown } }).pointer?.type : undefined).filter((t): t is string => typeof t === "string" && t.length > 0))]
  const rawLiveCh = [...new Map(pool.filter((r) => r.shape === SHAPE.CHANNEL).sort(bySeq).map((r) => [chKey(r), r])).values()].filter((r) => r.retired !== true)
  const chServed = new Map(await Promise.all([...new Set(rawLiveCh.flatMap(chCallTypes))].map(async (t) => [t, await exists(t)] as const)))
  const liveCh = rawLiveCh.filter((c) => chCallTypes(c).every((t) => chServed.get(t) === true))
  const fbOf = (r: Row): string => { const o = r.output as { spend?: { fallback_from?: unknown }; content?: { spend?: { fallback_from?: unknown } } } | undefined, v = (r.spend as { fallback_from?: unknown } | undefined)?.fallback_from ?? o?.spend?.fallback_from ?? o?.content?.spend?.fallback_from; return typeof v === "string" ? v.trim() : "" }
  const coolUntilByCh = new Map<string, number>(), fbCoolByCh = new Map<string, number>()
  for (const f of pool) {
    const exp = ts(f.t) + 360_000, chId = String(byId.get(String(f.selection_ref))?.a ?? "").split("/").at(-1) ?? ""
    if (chId === "" || !Number.isFinite(exp) || exp <= now) continue
    if (f.shape === SHAPE.FAILURE && f.unserved === "llm_completion") coolUntilByCh.set(chId, Math.max(coolUntilByCh.get(chId) ?? 0, exp))
    else if (fbOf(f) !== "") fbCoolByCh.set(chId, Math.max(fbCoolByCh.get(chId) ?? 0, exp))
  }
  const nonCooling = liveCh.filter((c) => !coolUntilByCh.has(c.id)), primaryCh = nonCooling.filter((c) => !fbCoolByCh.has(c.id))
  const channels = primaryCh.length > 0 ? primaryCh : nonCooling
  if (liveCh.length > 0 && channels.length === 0) {
    const minExp = Math.min(...liveCh.map((c) => coolUntilByCh.get(c.id) ?? Infinity))
    if (Number.isFinite(minExp)) note.nextRhythmAt = Math.min(note.nextRhythmAt ?? Infinity, minExp)
  }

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
  const isRunFault = (r: Row): boolean => r.kind === "unbound" || r.kind === "max_depth"
  const isUnservedFailure = (r: Row): boolean => r.shape === SHAPE.FAILURE && r.role === SHAPE.WALK && r.kind === undefined && r.waits_for !== "person" && typeof r.unserved === "string" && r.unserved !== "" && toolSel(r)
  const spoke = (r: Row): boolean => isUnservedFailure(r) || (r.shape === SHAPE.FAILURE && r.role === SHAPE.WALK && (r.blames === "request" || isRunFault(r)) && toolSel(r))
  const answersACall = (e: unknown): boolean => typeof e === "object" && e !== null && (e as { answers_a_call?: unknown }).answers_a_call === true
  const NON_CALL_DESCRIBED = new Set<string>([SHAPE.REQUEST, SHAPE.SHAPE_SCHEMA, SHAPE.ACTIVITY_TEMPLATE, "answer", SHAPE.OUTCOME, SHAPE.DUE])
  const isCallAnswer = (r: Row, target?: string): boolean => (r.role === SHAPE.WALK && r.shape !== SHAPE.HOP && typeof r.call_id === "string") || (r.role === SHAPE.DESCRIBED && !NON_CALL_DESCRIBED.has(String(r.shape)) && r.shape !== target)
  const readable = new Set(schemas.flatMap((x) => [x.inputs, x.context ?? []].flat().filter((e) => !answersACall(e)).map(shapeOf)))
  const isPassiveObservation = (r: Row): boolean => r.shape === "exposure" || r.shape === "horizonObservation"
  const learned = (r: Row): boolean => r.role !== SHAPE.WALK && r.role !== SHAPE.DESCRIBED && !isPassiveObservation(r) && readable.has(String(r.shape)) && note.shared?.has(r.id) !== true
  const heldNew = new Set<string>(), told = new Set<string>()
  const normReason = (s: string): string => s.replace(/\s*\(row \d+\)/g, "").replace(/\bat seq \d+\b/g, "at seq")
  for (const r of [...pool].sort(bySeq)) {
    if (r.shape === SHAPE.FAILURE && r.role === SHAPE.WALK && r.request_ref !== undefined) { const k = JSON.stringify([r.unserved].flat().map((x) => normReason(String(x))).sort()); if (!told.has(k)) heldNew.add(r.id); told.add(k) }
    else if (learned(r) || informs(r)) told.clear()
  }

  const refs = (r: Row | undefined, k: string): string[] => [r?.[k]].flat().filter((x) => x !== undefined).map(String)
  const lastEndStallSeq = pool.filter((r) => r.shape === SHAPE.FAILURE && r.role === SHAPE.WALK && r.ends === SHAPE.STALL).reduce((m, r) => Math.max(m, r.seq), -1)
  const graded = new Set(pool.filter((r) => r.shape === SHAPE.OUTCOME).flatMap((o) => [...refs(o, "input_refs"), ...refs(o, "evidence_refs")].filter((id) => o.role === SHAPE.PERSON || Number(o.r) === 0 || refs(o, "input_refs").some((x) => !new Set([id, ...refs(byId.get(id), "input_refs")]).has(x)))))
  const seen = (s: Row) => {
    const target = String(s.target), entries = [s.inputs, s.context ?? []].flat(), older = new Set<string>()
    const entryMatches = (r: Row, e: unknown): boolean => answersACall(e) ? isCallAnswer(r, target) : r.shape === shapeOf(e)
    for (const e of entries) {
      const by = typeof e === "object" && e !== null ? (e as { latest_by?: unknown }).latest_by : undefined
      if (typeof by !== "string") continue
      const newest = new Map<string, Row>()
      for (const r of pool.filter((x) => entryMatches(x, e)).sort(bySeq)) { const k = JSON.stringify(r[by]); if (newest.has(k)) older.add(newest.get(k)!.id); newest.set(k, r) }
    }
    const takes = (r: Row): boolean => entries.some((e) => entryMatches(r, e) && Object.entries(((typeof e === "object" && e !== null ? (e as { where?: unknown }).where : undefined) ?? {}) as Record<string, unknown>).every(([k, v]) => fieldMeets(r, k, v)))
    return (r: Row | undefined): boolean => r !== undefined && r.shape !== SHAPE.INFRA_WINDOW && entries.some((e) => entryMatches(r, e)) && !older.has(r.id) &&
      !(r.role === SHAPE.WALK && BOOKKEEPING.has(r.shape) && !informs(r) && !spoke(r) && !heldNew.has(r.id) && !(r.shape === SHAPE.FAILURE && r.kind === SHAPE.STALL && r.selection_ref === undefined && r.seq > lastEndStallSeq && takes(r)))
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
  const rhythmDueOf = (r: Row | undefined, prev: Row[]): boolean => {
    if (!r || r.retired === true || !idleNow) return false
    const er = typeof r.every_rows === "number" && r.every_rows >= 1 ? r.every_rows : undefined, em = typeof r.every_ms === "number" && r.every_ms >= 1 ? r.every_ms : undefined
    if (er === undefined && em === undefined) return false
    const last = [...prev, r].sort(bySeq).at(-1)!, lastT = Date.parse(String(last.t ?? "")), dueAt = em !== undefined && Number.isFinite(lastT) ? lastT + em : undefined
    if (dueAt !== undefined && Number.isFinite(now) && dueAt > now) note.nextRhythmAt = Math.min(note.nextRhythmAt ?? Infinity, dueAt)
    return Boolean((er !== undefined && headNow !== undefined && headNow - last.seq >= er) || (dueAt !== undefined && Number.isFinite(now) && now >= dueAt))
  }
  const producedDue = (target: string): boolean => rhythmDueOf(paced.get(target), pool.filter((x) => (x.shape === SHAPE.SELECTION && String(x.a).startsWith(`${SHAPE.PRODUCE}/${target}/`)) || x.shape === target))
  const rootRow = note.root === undefined ? undefined : byId.get(note.root)
  const stability = pool.filter((r) => r.shape === SHAPE.STABILITY).sort(bySeq).at(-1), stabilityOk = stability === undefined || stability.keeps_up === true
  const vocab = declaredInputs(), isCleared = (u: string | undefined, seq: number, call?: unknown): boolean => u !== undefined && ((u === call && Boolean(vocab && u in vocab)) || schemas.some((s) => String(s.target) === u && s.retired !== true) || pool.some((x) => x.seq > seq && x.role === SHAPE.DETECTOR && x.served === u))
  const callable = (r: Row): boolean => typeof (r.pointer as { type?: unknown } | undefined)?.type === "string" && String((r.pointer as { type: string }).type).trim() !== ""
  const sameGap = (r: Row): boolean => rootRow !== undefined && rootRow.shape === "gap" && rootRow.gap_id !== undefined && r.shape === "gap" && r.role === rootRow.role && JSON.stringify(r.gap_id) === JSON.stringify(rootRow.gap_id)
  const onThisRoot = (r: Row): boolean => note.shared?.has(r.id) !== true && (note.root === undefined || r.root === undefined || String(r.root) === note.root || sameGap(r) || (typeof r.root === "string" && (() => { const rr = byId.get(r.root); return rr !== undefined && sameGap(rr) })()))
  const lastNoProgEndSeq = note.root === undefined || rootRow?.shape === SHAPE.ARM ? -1
    : pool.filter((r) => r.shape === SHAPE.FAILURE && r.role === SHAPE.WALK && r.ends === SHAPE.STALL && r.reason === "no_progress" && onThisRoot(r)).reduce((m, r) => Math.max(m, r.seq), -1)
  if (lastNoProgEndSeq >= 0) {
    const woken = pool.some((x) => x.seq > lastNoProgEndSeq && ((onThisRoot(x) && x.role !== SHAPE.WALK && x.role !== SHAPE.DESCRIBED && x.role !== SHAPE.DETECTOR && !isPassiveObservation(x)) || (x.shape === SHAPE.INFRA_WINDOW && x.role === SHAPE.OWNER && installsRepoOrWalk([x], rootRow?.repo))))
    if (!woken) return idleNow ? [{ ...base, id: SHAPE.WAIT_FOR, kind: SHAPE.WAIT_FOR, pointer: { shapes: [] } }] : []
  }
  const lastZeroOutcomeSeq = pool.filter((r) => (r.shape === SHAPE.OUTCOME || (r.role === SHAPE.PERSON && typeof r.r === "number" && r.r === 0)) && Number(r.r) === 0 && onThisRoot(r)).reduce((m, r) => Math.max(m, r.seq), -1)
  const betaUB95 = (a: number, b: number): number => {
    const s = a + b
    if (s <= 0) return 1
    const m = a / s, v = (a * b) / (s * s * (s + 1))
    return Math.min(1, m + 1.96 * Math.sqrt(Math.max(0, v)))
  }
  const isDecayedSchema = (s: Row): boolean => {
    const st = s.own_stats as { n?: unknown; alpha?: unknown; beta?: unknown } | undefined
    if (!st || typeof st.alpha !== "number" || typeof st.beta !== "number") return false
    const n = typeof st.n === "number" ? st.n : Math.max(0, (st.alpha - 1) + (st.beta - 1))
    return n >= 6 && betaUB95(st.alpha, st.beta) < 0.25
  }
  const isSelfVerdictSchema = (s: Row): boolean => {
    const rProp = ((s.schema as { properties?: Record<string, unknown> } | undefined)?.properties?.r) as { enum?: unknown } | undefined
    return Array.isArray(rProp?.enum) && rProp.enum.includes(0) && rProp.enum.includes(1)
  }
  const supersededTargets = new Set<string>(schemas.filter((s) => s.retired !== true).flatMap((s) => [s.supersedes ?? []].flat()).filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim()))
  const activeDescSchemas = schemas.filter((s) => s.role === SHAPE.DESCRIBED && s.retired !== true && !supersededTargets.has(String(s.target ?? "")) && !isDecayedSchema(s))
  const descProjTargets = new Set(activeDescSchemas.map((s) => String(s.target)))
  const isStallSignal = (x: Row): boolean => x.shape === SHAPE.FAILURE && x.kind === SHAPE.STALL && x.selection_ref === undefined && x.seq > lastEndStallSeq
  const failedSel = new Set(pool.filter((r) => r.shape === SHAPE.FAILURE && r.role === SHAPE.WALK && r.kind !== "skip" && r.kind !== "too_big" && typeof r.selection_ref === "string").map((r) => String(r.selection_ref)))
  const latestUngradedAnswer = pool.filter((r) => r.shape === "answer" && !graded.has(r.id) && r.next_act === undefined && onThisRoot(r)).sort(bySeq).at(-1)
  const awaitingAnswerOutcome = latestUngradedAnswer !== undefined && !pool.some((x) => x.seq > latestUngradedAnswer.seq && (informs(x) || spoke(x) || isStallSignal(x) || (isCallAnswer(x, "answer") && !descProjTargets.has(String(x.shape))) || (x.role !== SHAPE.WALK && x.role !== SHAPE.DESCRIBED && !isPassiveObservation(x) && onThisRoot(x))))
  const awaitingOutcome = awaitingAnswerOutcome
  const hasReadyRequest = ready.some((x) => String(x.target) === SHAPE.REQUEST)
  const requests = pool.filter((x) => x.shape === SHAPE.REQUEST).sort(bySeq), lastReq = requests[requests.length - 1]
  const hasNewAfterLastReq = lastReq !== undefined && pool.some((x) => x.seq > lastReq.seq && ((x.role !== SHAPE.WALK && x.role !== SHAPE.DESCRIBED && !isPassiveObservation(x) && onThisRoot(x)) || informs(x) || isStallSignal(x) || (x.shape === "answer" && x.next_act !== undefined && onThisRoot(x))))
  const declined = lastReq !== undefined && !callable(lastReq) && typeof lastReq.none === "string" && lastReq.none.trim() !== "" && lastReq.seq > lastZeroOutcomeSeq && !hasNewAfterLastReq
  const declinedSeq = declined ? lastReq.seq : -1
  const descByInput = new Map<string, Row[]>(), ansSet = new Set(Object.values(answers)), ownerTargets = new Set(schemas.filter((s) => s.role === SHAPE.OWNER).map((s) => String(s.target)))
  const isValidOpenInput = (sh: string): boolean => SHAPE_ID_RE.test(sh) && !HEX_ID_RE.test(sh) && !NON_PROJECTABLE_INPUTS.has(sh) && !ownerTargets.has(sh) && !(vocab && sh in vocab) && !RESERVED_TOOL_RESULTS.has(sh)
  const isValidOpenTarget = (tgt: string): boolean => TARGET_ID_RE.test(tgt) && !NON_PROJECTABLE_INPUTS.has(tgt) && !ownerTargets.has(tgt) && tgt !== "world_changed" && !(vocab && tgt in vocab) && !ansSet.has(tgt)
  for (const s of ready) {
    const tgt = typeof s.target === "string" ? s.target.trim() : ""
    if (s.role !== SHAPE.DESCRIBED || s.retired === true || !isValidOpenTarget(tgt) || supersededTargets.has(tgt) || isDecayedSchema(s)) continue
    const inList = [s.inputs ?? []].flat().map(shapeOf).filter(Boolean)
    if (inList.length !== 1) continue
    const inShape = inList[0]!
    if (!isValidOpenInput(inShape)) continue
    descByInput.set(inShape, [...(descByInput.get(inShape) ?? []), s])
  }
  const ended = new Set(pool.filter((r) => r.shape === SHAPE.HOP && r.phase === ENDED && (r.kind === SHAPE.CALL || r.kind === SHAPE.RUN) && !failedSel.has(String(r.selection_ref))).map((r) => String(r.selection_ref)))
  for (const f of pool.filter(spoke)) ended.add(String(f.selection_ref))
  const endedWait = new Set(pool.filter((r) => r.shape === SHAPE.HOP && r.phase === ENDED && r.kind === SHAPE.WAIT_FOR && !failedSel.has(String(r.selection_ref))).map((r) => String(r.selection_ref)))
  const hasNewOnDetAfter = (afterSeq: number): boolean => pool.some((x) => x.seq > afterSeq && ((x.role !== SHAPE.WALK && x.role !== SHAPE.DESCRIBED && !isPassiveObservation(x) && onThisRoot(x)) || spoke(x) || isStallSignal(x)))
  const isDetNonGap = rootRow?.role === SHAPE.DETECTOR && rootRow?.shape !== "gap"
  const lastDetWaitDoneSeq = isDetNonGap ? pool.filter((x) => x.shape === SHAPE.SELECTION && String(x.a ?? "") === SHAPE.WAIT_FOR && endedWait.has(x.id) && !failedSel.has(x.id) && onThisRoot(x)).reduce((m, x) => Math.max(m, x.seq), -1) : -1
  if (lastDetWaitDoneSeq >= 0 && lastZeroOutcomeSeq < lastDetWaitDoneSeq && !idleNow && (note.dues?.length ?? 0) === 0 && !hasNewOnDetAfter(lastDetWaitDoneSeq)) return []
  const lastDetRunDoneSeq = isDetNonGap ? pool.filter((x) => x.shape === SHAPE.SELECTION && String(x.a ?? "").startsWith(`${SHAPE.RUN}/`) && ended.has(x.id) && !failedSel.has(x.id) && onThisRoot(x)).reduce((m, x) => Math.max(m, x.seq), -1) : -1
  const detRunSettled = lastDetRunDoneSeq >= 0 && lastZeroOutcomeSeq < lastDetRunDoneSeq && !hasNewOnDetAfter(lastDetRunDoneSeq)
  const tplSigKey = (r: Row): string => JSON.stringify(canon({ sig: r.sig, calls: r.calls }))
  const rawSupIds = new Set<string>(pool.filter((r) => r.shape === SHAPE.ACTIVITY_TEMPLATE && r.retired !== true).flatMap((r) => [r.supersedes ?? []].flat()).filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim()))
  const supTplKeys = new Set<string>(); for (const id of rawSupIds) { const old = byId.get(id); if (old?.shape === SHAPE.ACTIVITY_TEMPLATE) supTplKeys.add(tplSigKey(old)) }
  const deadTplIds = new Set<string>(pool.filter((r) => r.shape === SHAPE.ACTIVITY_TEMPLATE && (r.retired === true || rawSupIds.has(r.id) || supTplKeys.has(tplSigKey(r)) || isDecayedSchema(r))).map((r) => r.id))
  for (let chg = true; chg;) { chg = false; for (const r of pool) if (r.shape === SHAPE.ACTIVITY_TEMPLATE && !deadTplIds.has(r.id) && Array.isArray(r.calls) && r.calls.some((c) => (c as Inner)?.shape === SHAPE.ACTIVITY_TEMPLATE && deadTplIds.has(String(((c as Inner).pointer as { template_ref?: unknown } | undefined)?.template_ref ?? "")))) { deadTplIds.add(r.id); chg = true } }
  const activeTplsAll = pool.filter((r) => r.shape === SHAPE.ACTIVITY_TEMPLATE && !deadTplIds.has(r.id) && typeof r.sig === "object" && r.sig !== null && Array.isArray((r.sig as { in?: unknown }).in))
  const interpolateCands = awaitingOutcome || detRunSettled ? [] : (await Promise.all([...descByInput.entries()].sort(([a], [b]) => a.localeCompare(b)).map(async ([inShape, group]): Promise<Cand[]> => {
    const inRows = pool.filter((r) => r.shape === inShape && onThisRoot(r) && (note.root === undefined || rootRow === undefined || inShape !== rootRow.shape || r.id === note.root || sameGap(r)))
    if (inRows.length === 0) return []
    const matchingGroup = group.filter((s) => {
      const e0 = [s.inputs ?? []].flat()[0]
      const w = typeof e0 === "object" && e0 !== null ? (e0 as { where?: unknown }).where : undefined
      if (typeof w === "object" && w !== null && !Array.isArray(w)) {
        if (!inRows.some((r) => Object.entries(w as Record<string, unknown>).every(([k, v]) => fieldMeets(r, k, v)))) return false
      }
      const tgt = String(s.target)
      const consumers = activeTplsAll.filter((t) => ((t.sig as { in: unknown[] }).in).map(String).includes(tgt))
      if (consumers.length > 0 && rootRow !== undefined) {
        const anyCompatible = consumers.some((t) => {
          const sw = (t.sig as { where?: unknown }).where
          if (!Array.isArray(sw)) return true
          const sigIn = ((t.sig as { in: unknown[] }).in).map(String)
          return sigIn.every((sh, idx) => {
            const g = sw[idx] as Record<string, unknown> | null | undefined
            if (!g || typeof g !== "object") return true
            if (sh === inShape) return inRows.some((r) => meetsGuard(r, g))
            if (sh === tgt && "bound_shape" in g) return meetsGuard(rootRow, { bound_shape: g.bound_shape })
            return true
          })
        })
        if (!anyCompatible) return false
      }
      return true
    })
    if (matchingGroup.length === 0) return []
    const newestInSeq = Math.max(-1, ...inRows.map((r) => r.seq))
    const targets = [...new Set(matchingGroup.map((s) => String(s.target)))].sort(), prefix = `${SHAPE.PRODUCE}/${SHAPE.INTERPOLATE}/${inShape}/`
    const alreadyEnded = pool.some((x) => ((x.shape === SHAPE.SELECTION && String(x.a).startsWith(prefix) && endedProd.has(x.id)) || targets.includes(String(x.shape))) && x.seq > newestInSeq)
    const failedChs = new Set(pool.filter((x) => x.shape === SHAPE.SELECTION && String(x.a).startsWith(prefix) && x.seq > newestInSeq && failedProd.has(x.id)).map((x) => String(x.a).slice(prefix.length)))
    const workStartedAfterIn = pool.some((x) => x.seq > newestInSeq && (x.shape === SHAPE.REQUEST || informs(x)))
    const availChannels = channels.filter((ch) => !failedChs.has(ch.id))
    if (alreadyEnded || workStartedAfterIn || availChannels.length === 0 || !((await exists(SHAPE.INTERPOLATE)) || (await exists(targets[0]!)))) return []
    return availChannels.map((ch): Cand => ({ ...base, id: `${SHAPE.PRODUCE}/${SHAPE.INTERPOLATE}/${inShape}/${ch.id}`, kind: SHAPE.PRODUCE, pointer: { type: SHAPE.INTERPOLATE, shape: SHAPE.INTERPOLATE, variant: inShape, allowed_targets: targets, via_ref: ch.id }, reads: [inShape], targets }))
  }))).flat()
  const produce = await Promise.all(ready.filter((s) => {
    if (s.role === SHAPE.DESCRIBED || isSelfVerdictSchema(s)) return false
    const target = String(s.target)
    if (awaitingOutcome && !paced.has(target) && target !== "answer" && target !== SHAPE.OUTCOME && target !== SHAPE.DUE) return false
    if (detRunSettled && !paced.has(target) && (target === SHAPE.REQUEST || target === "answer")) return false
    if (target === "answer" && hasReadyRequest && !declined) return false
    if (target === SHAPE.REQUEST && (declined || interpolateCands.length > 0)) return false
    const unFails = pool.filter((f) => isUnservedFailure(f) && f.unserved !== "llm_completion" && !isCleared(String(f.unserved), f.seq, f.call))
    const unParked = rootRow?.unserved === undefined && ((unFails.length > 0 && lastReq !== undefined && lastReq.seq > unFails[0]!.seq && !callable(lastReq) && typeof lastReq.none === "string" && lastReq.none.trim() !== "") || Boolean(note.openCaps?.some((c) => lastReq !== undefined && !callable(lastReq) && typeof lastReq.none === "string" && lastReq.none.includes(c))))
    if ((rootRow !== undefined && rootRow.shape !== "gap" && variant(s) === "gap") || (rootRow?.shape === "gap" && rootRow?.category === "topology_expansion" && target === SHAPE.REQUEST && variant(s) === "gap") || (unParked && target === SHAPE.REQUEST)) return false
    if (!(paced.has(target) ? producedDue(target) : !pending(s) && judgeable(s))) return false
    const why = unmet(target); if (why.length > 0) { const behind = refsOfReasons(why); skipped.push({ id: target, of: "produce", unserved: why, ...(behind.length > 0 ? { against_refs: behind } : {}) }); return false }
    return true
  }).map(async (s) => {
    const target = String(s.target), served = await exists(target), v = variant(s)
    const readShapes = [...new Set([s.inputs, s.context ?? []].flat().flatMap((e) => answersACall(e) ? pool.filter((r) => isCallAnswer(r, target)).map((r) => String(r.shape)) : [shapeOf(e)]))]
    return channels.filter(() => served).map((ch): Cand => ({ ...base, id: [SHAPE.PRODUCE, target, ...(v ? [v] : []), ch.id].join("/"), kind: SHAPE.PRODUCE, pointer: { type: target, shape: target, via_ref: ch.id, ...(v ? { variant: v } : {}) }, reads: readShapes, ...(paced.has(target) ? { rhythm: true as const } : {}) }))
  }))

  const answered = new Set(pool.filter((r) => r.shape === SHAPE.SELECTION && r.from !== undefined && ended.has(r.id)).map((r) => String(r.from)))
  const latestReq = new Map<string, Row>()
  for (const r of declined ? [] : requests.filter(callable)) latestReq.set(String((r.pointer as { type: string }).type), r)
  const refusedHere = (f: Row): boolean => (isUnservedFailure(f) && !(f.unserved === f.call && vocab && String(f.unserved) in vocab)) || (f.shape === SHAPE.FAILURE && f.role === SHAPE.WALK && (f.blames === "request" || f.kind === "too_big" || isRunFault(f)))
  const startedOf = new Map(pool.filter((h) => h.shape === SHAPE.HOP && h.phase === STARTED).map((h) => [String(h.call_id), h]))
  const refused = pool.filter(refusedHere).sort(bySeq).flatMap((f) => {
    const sel = byId.get(String(f.selection_ref)), a = String(sel?.a ?? ""), unserved = isUnservedFailure(f) ? String(f.unserved) : undefined
    if (a.startsWith(`${SHAPE.RUN}/`)) {
      const h = startedOf.get(String(f.call_id)); return h ? [{ seq: f.seq, kind: f.kind, unserved, key: callKey(String(h.pointer_type), h.args) }] : []
    }
    const reqId = typeof sel?.from === "string" ? sel.from : sel === undefined && typeof f.request_ref === "string" ? f.request_ref : undefined
    if (reqId && (a.startsWith(`${SHAPE.CALL}/`) || sel === undefined)) {
      const p = (byId.get(reqId)?.pointer ?? {}) as Record<string, unknown>, type = typeof p.type === "string" ? p.type : a.startsWith(`${SHAPE.CALL}/`) ? a.slice(SHAPE.CALL.length + 1) : undefined
      return type ? [{ seq: f.seq, kind: f.kind, unserved, key: callKey(type, argsOf(p)) }] : []
    }
    return []
  })
  const schemaMeta = (pt: string): Record<string, unknown> | undefined =>
    vocab && typeof vocab[pt] === "object" && vocab[pt] !== null ? (vocab[pt] as Record<string, unknown>) : undefined
  const isPureReadCall = (pt: string): boolean => {
    const m = schemaMeta(pt)
    return m !== undefined && (m["x-pure-read"] === true || (m["x-introspection"] === true && m["x-mutates"] !== true))
  }
  const isReadCall = (pt: string, args?: unknown): boolean => isPureReadCall(pt) || isReadOnlyShell(args)
  const isStateChangingCall = (pt: string, args?: unknown): boolean => pt !== "" && !isReadCall(pt, args)
  const epScopeRows = pool.filter((x) => onThisRoot(x) || (rootRow !== undefined && x.id === rootRow.id))
  const unmetDeclaredScope = (pt: string): string[] => {
    const reqAny = schemaMeta(pt)?.["x-requires-any"]
    if (!Array.isArray(reqAny) || reqAny.length === 0) return []
    const ok = reqAny.some((raw) => {
      if (typeof raw !== "object" || raw === null) return false
      const c = raw as { shape?: unknown; role?: unknown }
      if (typeof c.shape !== "string") {
        return typeof c.role === "string" && rootRow?.role === c.role
      }
      return epScopeRows.some((x) =>
        x.shape === c.shape && (typeof c.role !== "string" || x.role === c.role),
      )
    })
    return ok ? [] : [`${pt}: requires episode context matching ${JSON.stringify(reqAny)}`]
  }
  const anyFailedCallIds = new Set(pool.filter((f) => f.shape === SHAPE.FAILURE && typeof f.call_id === "string").map((f) => String(f.call_id)))
  const anyFailedSels = new Set(pool.filter((f) => f.shape === SHAPE.FAILURE && typeof f.selection_ref === "string").map((f) => String(f.selection_ref)))
  const lastStateChangeSeq = pool.reduce((m, r) => {
    if (learned(r)) return Math.max(m, r.seq)
    if (r.shape === SHAPE.HOP && r.phase === ENDED && (r.kind === SHAPE.CALL || r.kind === SHAPE.RUN) && !anyFailedSels.has(String(r.selection_ref)) && !anyFailedCallIds.has(String(r.call_id))) {
      const st = startedOf.get(String(r.call_id)), pt = String(r.pointer_type ?? st?.pointer_type ?? "")
      const sel = byId.get(String(r.selection_ref)), req = sel?.from ? byId.get(String(sel.from)) : undefined, ptr = (req?.pointer ?? {}) as Record<string, unknown>
      const rawArgs = Object.keys(ptr).length > 0 ? argsOf(ptr) : st?.args
      if (isStateChangingCall(pt, rawArgs)) return Math.max(m, r.seq)
    }
    return m
  }, lastZeroOutcomeSeq)
  const answeredReadEntriesByPt = new Map<string, Array<{ key: string; seq: number }>>()
  for (const h of pool.filter((r) => r.shape === SHAPE.HOP && r.phase === ENDED && r.kind === SHAPE.CALL && !anyFailedSels.has(String(r.selection_ref)) && !anyFailedCallIds.has(String(r.call_id))).sort(bySeq)) {
    if (h.seq <= lastStateChangeSeq) continue
    const st = startedOf.get(String(h.call_id))
    const pt = String(h.pointer_type ?? st?.pointer_type ?? "")
    const sel = byId.get(String(h.selection_ref)), req = sel?.from ? byId.get(String(sel.from)) : undefined
    const ptr = (req?.pointer ?? {}) as Record<string, unknown>
    const rawArgs = Object.keys(ptr).length > 0 ? argsOf(ptr) : (st?.args as Record<string, unknown> | undefined)
    if (rawArgs !== undefined && isReadCall(pt, rawArgs)) {
      const entries = answeredReadEntriesByPt.get(pt) ?? []
      entries.push({ key: callKey(pt, rawArgs), seq: h.seq })
      if (entries.length > 5) entries.shift()
      answeredReadEntriesByPt.set(pt, entries)
    }
  }
  const answeredReadByKey = new Map<string, number>()
  for (const entries of answeredReadEntriesByPt.values()) {
    for (const entry of entries) answeredReadByKey.set(entry.key, entry.seq)
  }
  const servedDetector = (u: string | undefined) => (x: Row): boolean => u !== undefined && x.role === SHAPE.DETECTOR && typeof x.served === "string" && x.served === u
  const stateChanged = (x: Row): boolean => {
    if (!(x.shape === SHAPE.HOP && x.phase === ENDED && (x.kind === SHAPE.CALL || x.kind === SHAPE.RUN))) return false
    const st = startedOf.get(String(x.call_id)), pt = String(x.pointer_type ?? st?.pointer_type ?? "")
    return isStateChangingCall(pt, st?.args)
  }
  const newsSince = (seq: number, also: (x: Row) => boolean = () => false, writeOnly = false): boolean => pool.some((x) => x.seq > seq && ((writeOnly ? stateChanged(x) : informs(x)) || learned(x) || also(x)))
  const settled = (k: string, also?: (x: Row) => boolean, writeOnly = false) => refused.filter((x) => x.key === k && !newsSince(x.seq, (row) => (also !== undefined && also(row)) || servedDetector(x.unserved)(row), writeOnly)).at(-1)
  const expandCall = async (type: string, ptr: Record<string, unknown>, extra: Partial<Cand>): Promise<Cand[]> => {
    if (typeof ptr.vessel_id === "string" && ptr.vessel_id !== "") {
      return [{ ...base, id: `${SHAPE.CALL}/${type}@${ptr.vessel_id}`, kind: SHAPE.CALL, pointer: ptr, vessel_id: ptr.vessel_id, ...extra }]
    }
    const rawVs = await liveVessels(type), vs = rawVs.some((v) => !v.includes("@")) ? rawVs.filter((v) => !v.includes("@")) : rawVs
    return vs.length <= 1
      ? [{ ...base, id: `${SHAPE.CALL}/${type}`, kind: SHAPE.CALL, pointer: ptr, ...(vs[0] ? { vessel_id: vs[0] } : {}), ...extra }]
      : vs.map((v): Cand => ({ ...base, id: `${SHAPE.CALL}/${type}@${v}`, kind: SHAPE.CALL, pointer: { ...ptr, vessel_id: v }, vessel_id: v, ...extra }))
  }
  const producedTargets = new Set(schemas.map((s) => String(s.target)))
  const byTplId = new Map(pool.filter((x) => x.shape === SHAPE.ACTIVITY_TEMPLATE && !deadTplIds.has(x.id)).map((x) => [x.id, x]))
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
  const sigWhereOf = (r: Row): Array<Record<string, unknown> | null> | undefined => Array.isArray((r.sig as { where?: unknown } | undefined)?.where) ? (r.sig as { where: Array<Record<string, unknown> | null> }).where : undefined
  const hasActiveWhere = (r: Row): boolean => { const w = sigWhereOf(r); return Array.isArray(w) && w.some((g) => g !== null && typeof g === "object" && Object.keys(g).length > 0) }
  const childInputsOf = (ch: Row): Array<Row | undefined> | undefined => { const s = Array.isArray((ch.sig as { in?: unknown } | undefined)?.in) ? (ch.sig as { in: string[] }).in : []; return note.root === undefined || s.length === 0 ? undefined : inputsOf(pool, note.root, s, VESSEL_ID, repoOf(ch.calls as Inner[]), sigWhereOf(ch)) }
  const buildChildren = (refsSet: ReadonlySet<string>): Record<string, ChildTemplate> | undefined => { if (refsSet.size === 0) return undefined; const out = Object.create(null) as Record<string, ChildTemplate>; for (const ref of refsSet) { const ch = byTplId.get(ref); if (ch) { const ci = childInputsOf(ch); out[ref] = { calls: ch.calls as Inner[], ...(ci ? { inputs: ci } : {}) } } }; return Object.keys(out).length > 0 ? out : undefined }
  const call = await Promise.all([...latestReq.entries()].map(async ([type, r]) => {
    const served = await exists(type), { writer: _w, role: _r, ...asked } = (r.pointer ?? {}) as Record<string, unknown>, takes = vocab === undefined ? undefined : callProblem(vocab, type, asked)
    const asKey = callKey(type, argsOf(asked)), lastRef = refused.filter((x) => x.key === asKey).at(-1)
    const prior = lastRef !== undefined && pool.some((x) => x.seq > lastRef.seq && x.seq < r.seq && servedDetector(lastRef.unserved)(x)) ? undefined : settled(asKey, undefined, isStateChangingCall(type, argsOf(asked)))
    const dupReadSeq = isReadCall(type, argsOf(asked)) ? answeredReadByKey.get(asKey) : undefined
    const dupReason = prior === undefined && dupReadSeq !== undefined ? [`${type}: identical read already answered at seq ${dupReadSeq} with no intervening write; advance to the next step or emit {"none": "<why>"}`] : []
    const scopeGate = unmetDeclaredScope(type)
    const gate = [...scopeGate, ...unmet(type, r.pointer as Record<string, unknown> | undefined), ...(takes ? [takes] : []), ...dupReason, ...(prior ? [prior.kind === "too_big" ? `${type}: this same call answered too_big here (row ${prior.seq}) and nothing new has come since; read or change it in parts (a call answering a line range)` : prior.unserved ? `${type}: ${prior.unserved} was unserved here (row ${prior.seq}) and nothing new has come since; a different pointer is a different call` : `${type}: this same call was refused here (row ${prior.seq}) and nothing new has come since; a different pointer is a different call`] : [])]
    if (served && !answered.has(r.id) && gate.length > 0) skipped.push({ id: r.id, unserved: gate, of: "request", ...(refsOfReasons(gate).length > 0 ? { against_refs: refsOfReasons(gate) } : {}) })
    return served && !answered.has(r.id) && gate.length === 0 ? expandCall(type, r.pointer as Record<string, unknown>, { from: r.id, reads: [r.shape], consumed_refs: [r.id] }) : []
  }))

  const madeShapes = new Set([...Object.values(answers), ...schemas.map((s) => String(s.target)), ...Object.values(declaredConsumes() ?? {}).flat().map((e) => e.shape)].filter((x) => x !== SHAPE.REQUEST))
  const ownPool = pool.filter((r) => note.shared?.has(r.id) !== true).sort(bySeq), frontierRow = ownPool.filter((r) => madeShapes.has(String(r.shape))).at(-1), askedIds = new Set(call.flat().map((c) => c.id))
  const chained = frontierRow === undefined ? [] : await Promise.all(Object.entries(declaredConsumes() ?? {}).sort(([a], [b]) => a.localeCompare(b)).map(async ([type, list]): Promise<Cand[]> => {
    if (type === "gap_recheck" && rootRow?.shape !== "gap") return []
    const id = `${SHAPE.CALL}/${type}`, binders = list.filter((x) => Object.keys(x.binds).length > 0), gates = list.filter((x) => Object.keys(x.binds).length === 0)
    if (askedIds.has(id) || [...askedIds].some((x) => x.startsWith(`${id}@`)) || binders.length === 0 || !list.some((x) => x.shape === String(frontierRow.shape))) return []
    const binderMatches = (r: Row): boolean => binders.some((x) => x.shape === String(r.shape))
    const citedSrc = gates.some((g) => g.shape === String(frontierRow.shape))
      ? refs(frontierRow, "input_refs").map((ref) => byId.get(ref)).filter((r): r is Row => r !== undefined && binderMatches(r)).sort(bySeq).at(-1)
        ?? (typeof frontierRow.tree === "string" ? ownPool.filter((r) => binderMatches(r) && r.tree === frontierRow.tree).at(-1) : undefined)
      : undefined
    const src = binderMatches(frontierRow) ? frontierRow : citedSrc ?? ownPool.filter(binderMatches).at(-1), be = src ? binders.find((x) => x.shape === String(src.shape)) : undefined
    const gateRows = src ? gates.map((g) => ownPool.filter((r) => r.shape === g.shape && r.seq > src.seq).at(-1)) : []
    if (!src || !be || !gateRows.every((lr) => lr !== undefined && lr.r !== 0)) return []
    const at = (path: string): unknown => path.split(".").reduce<unknown>((v, seg) => { if (Array.isArray(v)) { const i = Number(seg); return Number.isInteger(i) ? v[i] : undefined } return v !== null && typeof v === "object" ? (v as Record<string, unknown>)[seg] : undefined }, src)
    const fields = Object.entries(be.binds).map(([k, from]) => { const fwd = at(from); if (fwd !== undefined) return [k, fwd] as const; const rev = at(k); return rev !== undefined ? ([from, rev] as const) : ([k, undefined] as const) }); if (fields.some(([, v]) => v === undefined)) return []
    const pointer: Record<string, unknown> = { ...Object.fromEntries(fields), type }, { type: _t, ...args } = pointer
    const transientOnlyFail = (sid: string): boolean => {
      const fs = pool.filter((f) => f.shape === SHAPE.FAILURE && String(f.selection_ref) === sid && f.kind !== "skip")
      return fs.length > 0 && fs.every((f) => f.blames !== "request" && f.refused === undefined && (f.status === 0 || f.status === 408 || f.status === 429 || f.status === 502 || f.status === 503 || f.status === 504))
    }
    if (pool.some((x) => x.shape === SHAPE.SELECTION && (x.a === id || String(x.a ?? "").startsWith(`${id}@`)) && [frontierRow.id, src.id].includes(String((x.frontier as { id?: unknown } | undefined)?.id)) && !transientOnlyFail(x.id)) || !(await exists(type)) || (vocab !== undefined && callProblem(vocab, type, args) !== undefined) || unmet(type, pointer).length > 0) return []
    return expandCall(type, pointer, { reads: [...new Set([String(src.shape), ...gates.map((g) => g.shape)])], frontier: { id: frontierRow.id, shape: String(frontierRow.shape) }, consumed_refs: [...new Set([src.id, frontierRow.id, ...gateRows.map((g) => g!.id)])] })
  }))

  const leafRhythms = await Promise.all([...paced.entries()].filter(([target, r]) => {
    if (target === SHAPE.STALL || producedTargets.has(target)) return false
    return rhythmDueOf(r, pool.filter((x) => x.shape === SHAPE.SELECTION && (x.a === `${SHAPE.CALL}/${target}` || String(x.a ?? "").startsWith(`${SHAPE.CALL}/${target}@`))))
  }).map(async ([target, r]): Promise<Cand[]> => {
    if (!(await exists(target)) || unmet(target, { type: target }).length > 0) return []
    const rw = r.weight
    return expandCall(target, { type: target }, { rhythm: true as const, ...(typeof rw === "number" && Number.isFinite(rw) && rw > 0 ? { weight: rw } : {}) })
  }))

  const rhythms = new Map<string, Row>()
  for (const r of pool.filter((x) => x.shape === SHAPE.RHYTHM && x.role === SHAPE.OWNER && x.template !== undefined).sort(bySeq)) rhythms.set(String(r.template), r)
  const scheduled = new Set(rhythms.keys())
  for (const [t, r] of [...rhythms]) if (r.retired === true || !((typeof r.every_rows === "number" && r.every_rows >= 1) || (typeof r.every_ms === "number" && r.every_ms >= 1))) rhythms.delete(t)
  const due = (t: Row): boolean => rhythmDueOf(rhythms.get(t.id), pool.filter((x) => x.shape === SHAPE.SELECTION && String(x.a) === `${SHAPE.RUN}/${t.id}`))
  const templates = pool.filter((r) => r.shape === SHAPE.ACTIVITY_TEMPLATE && r.retired !== true && (scheduled.has(r.id) || !deadTplIds.has(r.id)) && typeof r.sig === "object" && r.sig !== null && Array.isArray((r.sig as { in?: unknown }).in) && (!scheduled.has(r.id) ? stabilityOk : due(r)) && (r.sig as { in: string[] }).in.every((x) => have.has(x)))
  const walked = templates.map((r) => walkTpl(r.calls as Inner[], new Set([r.id]), 0))
  const unserved = await Promise.all(templates.map(async (_r, i) => {
    const { leaves, invalid } = walked[i], shapes = [...new Set(leaves.map((c) => c.shape))], srv = await Promise.all(shapes.map(exists))
    const channelless = [...new Set(leaves.filter((c) => producedTargets.has(c.shape) && !(c.pointer as { via_ref?: unknown }).via_ref).map((c) => `${c.shape} (no channel)`))]
    const undeclared = vocab === undefined ? [] : [...new Set(leaves.filter((c) => !producedTargets.has(c.shape) && (vocab === null || !(c.shape in vocab))).map((c) => vocab === null ? `${c.shape}: the declared inputs could not be read, so no call is made` : `${c.shape}: no declared inputs`))]
    return [...(invalid ? ["activity_template (invalid, cyclic, or max-depth template_ref)"] : []), ...shapes.filter((_, j) => !srv[j]), ...channelless, ...undeclared, ...new Set(leaves.flatMap((c) => [...unmetDeclaredScope(c.shape), ...unmet(c.shape, c.pointer)]))]
  }))
  const inputTuples = templates.map((r) => {
    const sig = r.sig as { in: string[] }
    return note.root === undefined ? [[]] : inputTuplesOf(pool, note.root, sig.in, VESSEL_ID, repoOf(r.calls as Inner[]), sigWhereOf(r))
  })
  const childrenOf = templates.map((_r, i): Record<string, ChildTemplate> | undefined => buildChildren(walked[i].refs))
  const unboundIn = (calls: Inner[], scopeIn: Array<Row | undefined>, seenSet: ReadonlySet<string>, depth: number): string[] => {
    const scope: Scope = { sig: { in: scopeIn }, calls: [] }, out: string[] = []
    for (const c of calls) {
      if (c.for_each?.over !== undefined && !/^calls[.[]/.test(c.for_each.over)) {
        if (!lookupArray(scope, c.for_each.over).found) out.push(c.for_each.over)
      }
      const eachName = c.for_each !== undefined ? (typeof c.for_each.as === "string" && c.for_each.as.trim() !== "" ? c.for_each.as.trim() : "item") : undefined
      for (const p of placeholders(c.pointer)) {
        if (/^calls[.[]/.test(p)) continue
        if (eachName !== undefined && (p === eachName || p.startsWith(`${eachName}.`) || p.startsWith(`${eachName}[`))) continue
        if (bind(`{{${p}}}`, scope).unbound.length > 0) out.push(p)
      }
      if (c.shape === SHAPE.ACTIVITY_TEMPLATE) { const ref = tplRefOf(c), ch = ref ? byTplId.get(ref) : undefined; if (ref && ch && !seenSet.has(ref) && depth < MAX_RUN_DEPTH && (c.pointer as { inputs?: unknown }).inputs === undefined) out.push(...unboundIn(ch.calls as Inner[], childInputsOf(ch) ?? scopeIn, new Set([...seenSet, ref]), depth + 1)) }
    }
    return [...new Set(out)]
  }
  const unboundByTuple = templates.map((r, i) => inputTuples[i].map((tup) => unboundIn(r.calls as Inner[], tup, new Set([r.id]), 0)))
  templates.forEach((r, i) => {
    const sig = r.sig as { in: string[] }
    if (inputTuples[i]!.length === 0 && hasActiveWhere(r)) {
      if (unserved[i]!.length > 0) skipped.push({ id: r.id, unserved: unserved[i]!, ...(refsOfReasons(unserved[i]!).length > 0 ? { against_refs: refsOfReasons(unserved[i]!) } : {}) })
      return
    }
    const allUnbound = inputTuples[i]!.length === 0 ? unboundIn(r.calls as Inner[], inputsOf(pool, note.root ?? "", sig.in, VESSEL_ID, repoOf(r.calls as Inner[]), sigWhereOf(r)), new Set([r.id]), 0) : (unboundByTuple[i]!.some((u) => u.length === 0) ? [] : unboundByTuple[i]![0] ?? [])
    const why = [...unserved[i]!, ...allUnbound.map((p) => `unbound {{ ${p} }}: this request has no such field`)]
    if (why.length > 0) skipped.push({ id: r.id, unserved: why, ...(allUnbound.length > 0 ? { unbound: allUnbound } : {}), ...(refsOfReasons(why).length > 0 ? { against_refs: refsOfReasons(why) } : {}) })
  })
  const takesIn = (r: Row) => { const s = new Set((r.sig as { in: string[] }).in); return (x: Row): boolean => s.has(x.shape) && x.role !== SHAPE.WALK }
  const endedCallIds = new Set(pool.filter((h) => h.shape === SHAPE.HOP && h.phase === ENDED).map((h) => String(h.call_id)))
  const endedHopByCallId = new Map(pool.filter((h) => h.shape === SHAPE.HOP && h.phase === ENDED && typeof h.call_id === "string").map((h) => [String(h.call_id), h]))
  const failedCallIds = new Set(pool.filter((f) => f.shape === SHAPE.FAILURE && f.role === SHAPE.WALK && typeof f.call_id === "string").map((f) => String(f.call_id)))
  const answeredRuns = new Map<string, number>()
  const endedLeafByKey = new Map<string, { seq: number; out: unknown }>()
  for (const h of pool.filter((x) => x.shape === SHAPE.HOP && x.phase === STARTED && (x.kind === SHAPE.CALL || x.kind === SHAPE.RUN) && endedCallIds.has(String(x.call_id)) && !failedSel.has(String(x.selection_ref)) && !failedCallIds.has(String(x.call_id))).sort(bySeq)) {
    const rawArgs = h.args !== undefined ? h.args : (() => { const fr = byId.get(String(byId.get(String(h.selection_ref))?.from ?? "")); return fr?.pointer ? argsOf(fr.pointer as Record<string, unknown>) : undefined })()
    if (rawArgs === undefined) continue
    const ck = callKey(String(h.pointer_type), rawArgs), prev = endedLeafByKey.get(ck)
    if (prev === undefined || h.seq >= prev.seq) endedLeafByKey.set(ck, { seq: h.seq, out: endedHopByCallId.get(String(h.call_id))?.output })
  }
  for (const s of pool.filter((x) => x.shape === SHAPE.SELECTION && String(x.a).startsWith(`${SHAPE.RUN}/`) && !failedSel.has(x.id)).sort(bySeq)) {
    const starts = pool.filter((h) => h.shape === SHAPE.HOP && h.phase === STARTED && String(h.selection_ref) === s.id).sort(bySeq)
    if (starts.length > 0 && starts.every((h) => endedCallIds.has(String(h.call_id)))) answeredRuns.set(JSON.stringify(starts.map((h) => callKey(String(h.pointer_type), h.args))), s.seq)
  }
  const tplDoneMemo = new Map<string, { seq: number; out: unknown } | null>()
  const directTplDoneOf = (tplId: string): { seq: number; out: unknown } | undefined => {
    let best: { seq: number; out: unknown } | undefined
    for (const x of pool) {
      if (x.shape === SHAPE.SELECTION && x.a === `${SHAPE.RUN}/${tplId}` && !failedSel.has(x.id)) {
        const starts = pool.filter((h) => h.shape === SHAPE.HOP && h.phase === STARTED && String(h.selection_ref) === x.id).sort(bySeq)
        if (starts.length > 0 && starts.every((h) => endedCallIds.has(String(h.call_id)) && !failedCallIds.has(String(h.call_id)))) {
          const lastStart = starts[starts.length - 1]!, eh = endedHopByCallId.get(String(lastStart.call_id))
          if (best === undefined || x.seq > best.seq) best = { seq: x.seq, out: eh?.output }
        }
      } else if (x.shape === SHAPE.HOP && x.phase === ENDED && x.pointer_type === SHAPE.ACTIVITY_TEMPLATE && x.template_ref === tplId && !failedSel.has(String(x.selection_ref)) && !failedCallIds.has(String(x.call_id))) {
        if (best === undefined || x.seq > best.seq) best = { seq: x.seq, out: x.output }
      }
    }
    return best
  }
  const simSteps = (calls: Inner[], scopeIn: Array<Row | undefined>, subFallback?: Array<Row | undefined>, nextVisited?: ReadonlySet<string>): { status: "ok"; seqs: number[]; lastOut: unknown } | { status: "miss" | "unbound" } => {
    const stepCalls: Array<{ output: unknown; call_id: string }> = [], seqs: number[] = []
    let lastOut: unknown
    for (const c of calls) {
      if (c.when !== undefined && !scopeMeetsWhen({ sig: { in: scopeIn }, calls: stepCalls }, c.when)) { stepCalls.push({ output: undefined, call_id: "" }); continue }
      if (c.shape === SHAPE.ACTIVITY_TEMPLATE) {
        const ref = tplRefOf(c), hit = ref ? tplDoneOf(ref, subFallback, nextVisited) : undefined
        if (!hit) return { status: "miss" }
        seqs.push(hit.seq); stepCalls.push({ output: hit.out, call_id: "" }); lastOut = hit.out
      } else if (c.for_each !== undefined) {
        const arr = lookupArray({ sig: { in: scopeIn }, calls: stepCalls }, c.for_each.over)
        if (!arr.found) return { status: "unbound" }
        const cap = Math.max(1, Math.min(16, Math.trunc(c.for_each.max_items ?? 8))), varName = typeof c.for_each.as === "string" && c.for_each.as.trim() !== "" ? c.for_each.as.trim() : "item"
        const slice = arr.items.slice(0, cap), outs: unknown[] = []
        for (let idx = 0; idx < slice.length; idx++) {
          const b = bind(c.pointer, { sig: { in: scopeIn }, calls: stepCalls, each: { name: varName, value: slice[idx], from: arr.from, index: idx } })
          if (b.unbound.length > 0) return { status: "unbound" }
          const hit = endedLeafByKey.get(callKey(c.shape, b.value))
          if (!hit) return { status: "miss" }
          seqs.push(hit.seq); outs.push(hit.out)
        }
        lastOut = { items: outs, count: outs.length }; stepCalls.push({ output: lastOut, call_id: "" })
      } else {
        const b = bind(c.pointer, { sig: { in: scopeIn }, calls: stepCalls })
        if (b.unbound.length > 0) return { status: "unbound" }
        const hit = endedLeafByKey.get(callKey(c.shape, b.value))
        if (!hit) return { status: "miss" }
        seqs.push(hit.seq); stepCalls.push({ output: hit.out, call_id: "" }); lastOut = hit.out
      }
    }
    return { status: "ok", seqs, lastOut }
  }
  const tplDoneOf = (tplId: string, fallbackScopeIn?: Array<Row | undefined>, visited: ReadonlySet<string> = new Set()): { seq: number; out: unknown } | undefined => {
    const canMemo = fallbackScopeIn === undefined && visited.size === 0
    if (canMemo && tplDoneMemo.has(tplId)) return tplDoneMemo.get(tplId) ?? undefined
    const direct = directTplDoneOf(tplId)
    if (direct !== undefined) {
      const ch = byTplId.get(tplId)
      const stale = ch !== undefined && pool.some((x) => x.seq > direct.seq && takesIn(ch)(x))
      if (!stale) { if (canMemo) tplDoneMemo.set(tplId, direct); return direct }
    }
    const ch = byTplId.get(tplId)
    if (!ch || visited.has(tplId) || visited.size >= MAX_RUN_DEPTH) return undefined
    const ownIn = childInputsOf(ch), scopeIn = ownIn ?? fallbackScopeIn
    if (!scopeIn) return undefined
    const chCalls = ch.calls as Inner[]; if (chCalls.length === 0) return undefined
    const sim = simSteps(chCalls, scopeIn, ownIn !== undefined ? undefined : scopeIn, new Set([...visited, tplId]))
    if (sim.status !== "ok") { if (sim.status === "miss" && canMemo && ownIn !== undefined) tplDoneMemo.set(tplId, null); return undefined }
    if (sim.seqs.length === 0 || pool.some((x) => x.seq > Math.min(...sim.seqs) && takesIn(ch)(x))) return undefined
    const res = { seq: Math.max(...sim.seqs), out: sim.lastOut }
    if (canMemo && ownIn !== undefined) tplDoneMemo.set(tplId, res)
    return res
  }
  const selBoundIds = new Map<string, Set<string>>()
  for (const h of pool) {
    if (h.shape === SHAPE.HOP && h.phase === STARTED && Array.isArray(h.bound) && typeof h.selection_ref === "string") {
      const set = selBoundIds.get(h.selection_ref) ?? new Set<string>()
      for (const b of h.bound as Array<{ from?: unknown }>) if (typeof b?.from === "string") set.add(b.from)
      selBoundIds.set(h.selection_ref, set)
    }
  }
  const ranOrDoneForTuple = (r: Row, tup: Array<Row | undefined>, multiTuple: boolean): boolean => {
    const tupIds = tup.filter((x): x is Row => x !== undefined).map((x) => x.id)
    const matchesSel = (x: Row): boolean => {
      if (!multiTuple || tupIds.length === 0) return true
      const ownRefs = new Set([...refs(x, "input_refs"), ...(selBoundIds.get(x.id) ?? [])])
      return tupIds.every((id) => ownRefs.has(id))
    }
    const last = pool.filter((x) => (x.shape === SHAPE.SELECTION && x.a === `${SHAPE.RUN}/${r.id}` && matchesSel(x)) || (!multiTuple && x.shape === SHAPE.HOP && x.phase === ENDED && x.pointer_type === SHAPE.ACTIVITY_TEMPLATE && x.template_ref === r.id && !failedSel.has(String(x.selection_ref)))).sort(bySeq).at(-1)
    if (last) {
      const failed = pool.filter((x) => x.shape === SHAPE.FAILURE && x.role === SHAPE.WALK && String(x.selection_ref) === last.id && x.kind === undefined)
      if (failed.some(refusedHere)) { const us = [...new Set(failed.filter(isUnservedFailure).map((f) => String(f.unserved)))]; if (!newsSince(Math.max(...failed.map((f) => f.seq)), (x) => (!multiTuple && takesIn(r)(x)) || us.some((u) => servedDetector(u)(x)))) return true }
      else if (failed.length === 0 && (multiTuple || !pool.some((x) => x.seq > last.seq && takesIn(r)(x)))) return true
    }
    const calls = r.calls as Inner[]; if (calls.length === 0) return false
    const hasWhen = calls.some((c) => c.when !== undefined || c.for_each !== undefined)
    if (!hasWhen) {
      const b0 = bind(calls[0].pointer, { sig: { in: tup }, calls: [] })
      if (b0.unbound.length === 0 && settled(callKey(calls[0].shape, b0.value), takesIn(r)) !== undefined) return true
      const bs = calls.map((c) => bind(c.pointer, { sig: { in: tup }, calls: [] }))
      if (!bs.some((b) => b.unbound.length > 0)) {
        const lastSeq = answeredRuns.get(JSON.stringify(calls.map((c, k) => callKey(c.shape, bs[k].value))))
        if (lastSeq !== undefined && (multiTuple || !pool.some((x) => x.seq > lastSeq && takesIn(r)(x)))) return true
      }
    }
    const sim = simSteps(calls, tup, tup)
    return sim.status === "ok" && sim.seqs.length > 0 && (multiTuple || !pool.some((x) => x.seq > Math.min(...sim.seqs) && takesIn(r)(x)))
  }
  const externalSinceDecline = (r: Row): boolean => !declined || pool.some((x) => x.seq > declinedSeq && takesIn(r)(x) && x.role !== SHAPE.DESCRIBED)
  const produceFlat = [...produce.flat(), ...interpolateCands]
  const run: Cand[] = []
  for (let i = 0; i < templates.length; i++) {
    const r = templates[i]!, tuples = inputTuples[i]!
    if (unserved[i]!.length > 0 || tuples.length === 0) continue
    const multiTuple = tuples.length > 1
    let chosenTup: Array<Row | undefined> | undefined
    for (let j = 0; j < tuples.length; j++) {
      if (unboundByTuple[i]![j]!.length > 0) continue
      if (scheduled.has(r.id) || (!awaitingOutcome && interpolateCands.length === 0 && externalSinceDecline(r) && !ranOrDoneForTuple(r, tuples[j]!, multiTuple))) {
        chosenTup = tuples[j]!; break
      }
    }
    if (!chosenTup) continue
    const rw = rhythms.get(r.id)?.weight, refsOut = chosenTup.filter((x): x is Row => x !== undefined).map((x) => x.id)
    run.push({ ...base, id: `${SHAPE.RUN}/${r.id}`, kind: SHAPE.RUN, calls: r.calls as Inner[], reads: [...(r.sig as { in: string[] }).in], inputs: chosenTup, ...(refsOut.length > 0 ? { consumed_refs: refsOut } : {}), ...(childrenOf[i] ? { children: childrenOf[i] } : {}), ...(scheduled.has(r.id) ? { rhythm: true as const, ...(typeof rw === "number" && Number.isFinite(rw) && rw > 0 ? { weight: rw } : {}) } : {}) })
  }

  const dues = note.dues ?? [], ahead = dues.filter((at) => at > now), chainedFlat = chained.flat()
  if (dues.some((at) => at <= now) && ahead.length === 0 && produceFlat.some((c) => c.pointer.type === SHAPE.OUTCOME)) note.overdue = true
  const waitFor: Cand[] = idleNow || ahead.length > 0 ? [{ ...base, id: SHAPE.WAIT_FOR, kind: SHAPE.WAIT_FOR, pointer: { shapes: [], ...(ahead.length > 0 ? { until: Math.min(...ahead) } : {}) } }] : []
  return [...produceFlat, ...(chainedFlat.length > 0 && frontierRow ? call.flat().filter((c) => (byId.get(String(c.from))?.seq ?? Infinity) > frontierRow.seq) : call.flat()), ...chainedFlat, ...run, ...leafRhythms.flat(), ...waitFor]
})
