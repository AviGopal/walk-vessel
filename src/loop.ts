// SPDX-License-Identifier: MIT
import { type Seen, type Skipped, applicable, callKey, installsRepoOrWalk, isReadOnlyShell } from "./applicable"
import { type Cand, READ_AGAIN_MS, READ_WAIT_MS, type Row, declaredAnswers, declaredConsumes, declaredInputs, execute, loopCall, recordSkipped, shapeAnswers, stopped, withCapabilityScope, writeRow } from "./calls"
import { SHAPE, VESSEL_ID } from "./config"
import { type Post, draw, pick } from "./draw"
type EpRoot = { root: Row; rows: Row[]; awaits?: boolean; dues?: number[]; delta?: boolean }
type Episodes = { at_seq?: number; shared: Row[]; roots: EpRoot[] }
type ChoiceEntry = { key: string; items: Cand[]; skipped: Skipped[]; overdue: boolean }
type Option = { cand: Cand; pool: Row[]; context: string[]; cell: string; skipped: Skipped[]; root: string; rootCell?: string; out?: string[] }
export type Held = { moving: Set<string>; still: Array<{ root: string; pool: Row[]; skipped: Skipped[] }> }
export type RootMeta = { role?: string }
export type RootLease = { root: string; gapId?: unknown; remaining: number; ticksUsed?: number; seenPersonMaxSeq: number }
export const conflictKey = ({ root, rows }: EpRoot): string => { const rp = root.repo ?? rows.findLast((r) => typeof r.repo === "string")?.repo; return typeof rp === "string" && rp !== "" ? `repo:${rp}` : typeof root.target === "string" && root.target !== "" ? `target:${root.target}` : isGapId(root.gap_id) ? `gap:${JSON.stringify(root.gap_id)}` : `root:${root.id}` }
export type Timing = { episodes_ms: number; episodes_reads: number; choices_ms: number; posterior_ms: number; posterior_reads: number; draw_ms: number; cands: number; cells: number }
const BOOKKEEPING = new Set<string>([SHAPE.SELECTION, SHAPE.HOP, SHAPE.FAILURE]), isGapId = (v: unknown): boolean => v !== undefined && v !== null && v !== ""
export const worksOn = (root: Row, rows: Row[]): ((r: Row) => boolean) => {
  const byId = new Map(rows.map((r) => [r.id, r])), sameGap = (id: string): boolean => { const x = byId.get(id); return isGapId(root.gap_id) && x !== undefined && x.shape === root.shape && x.role === root.role && JSON.stringify(x.gap_id) === JSON.stringify(root.gap_id) }
  return (r: Row): boolean => r.root === undefined || r.root === root.id || sameGap(String(r.root))
}
export const epKey = (root: Row): string => root.shape === "gap" && isGapId(root.gap_id) ? `gap:${JSON.stringify(root.gap_id)}` : root.id
export const mergeEpisodes = (cache: Map<string, Row[]>, ep: Episodes): Episodes => {
  const live = new Set(ep.roots.map((x) => epKey(x.root))); for (const id of cache.keys()) if (!live.has(id)) cache.delete(id)
  const roots = ep.roots.map((x) => { const k = epKey(x.root), prev = x.delta === true ? cache.get(k) : undefined; let rows = x.rows; if (prev !== undefined) { if (x.rows.length === 0) rows = prev; else { const byId = new Map(prev.map((r) => [r.id, r])); for (const r of x.rows) byId.set(r.id, r); rows = [...byId.values()].sort(bySeq); cache.set(k, rows) } } else cache.set(k, rows); return { ...x, rows } })
  return { ...(typeof ep.at_seq === "number" ? { at_seq: ep.at_seq } : {}), shared: ep.shared, roots }
}
export const choices = (shared: Row[], roots: EpRoot[], now = Date.now(), answers: Record<string, string> = {}, arm?: Row, head?: number, held?: Held, cache?: Map<string, ChoiceEntry>, openCaps = openCapsOf(shared, roots)): Promise<Option[]> => withCapabilityScope(async () => {
  const out: Option[] = [], waits = new Map<string, Option>(), moving = new Set<string>(), everyRoot = new Set(shared.map((r) => r.id)), ansSig = cache ? JSON.stringify(answers) : "", shNoStab = shared.filter((r) => r.shape !== SHAPE.STABILITY), sharedSig = `${shNoStab.at(-1)?.seq ?? 0}:${shNoStab.length}:${String(shared.findLast((r) => r.shape === SHAPE.STABILITY)?.keeps_up)}:${openCaps.join(",")}`; let overdue = false, nextRhy: number | undefined
  for (const { root, rows, awaits, dues } of roots) {
    const ids = new Set(rows.map((r) => r.id)), pool = [...shared.filter((r) => !ids.has(r.id)), ...rows].sort((x, y) => x.seq - y.seq)
    const mine = worksOn(root, rows), work = pool.filter((r) => everyRoot.has(r.id) || mine(r)), armBeside = roots.length > 1 && (awaits === false || (awaits === undefined && root.shape === SHAPE.ARM))
    const canCache = cache !== undefined && (dues === undefined || dues.length === 0) && awaits !== false && root.shape !== SHAPE.ARM && !armBeside
    const cKey = canCache ? `${root.id}|${rows.at(-1)?.seq ?? 0}:${rows.length}|${sharedSig}|${ansSig}|${Math.floor(now / 5000)}` : "", hit = canCache ? cache.get(root.id) : undefined
    let foundCands: Cand[], skipped: Skipped[], rootOverdue = false
    if (hit !== undefined && hit.key === cKey) { foundCands = hit.items; skipped = hit.skipped; rootOverdue = hit.overdue } else {
      skipped = []; const seen: Seen = { awaits, dues, shared: new Set(shared.filter((r) => !ids.has(r.id)).map((r) => r.id)), root: root.id, head, openCaps }
      const found = await applicable(work, skipped, now, seen, answers); foundCands = armBeside ? found.filter((c) => c.rhythm === true) : found; rootOverdue = seen.overdue === true
      if (seen.nextRhythmAt !== undefined) nextRhy = Math.min(nextRhy ?? Infinity, seen.nextRhythmAt)
      if (canCache) cache.set(root.id, { key: cKey, items: foundCands, skipped, overdue: rootOverdue })
    }
    if (foundCands.length > 0 || armBeside) { held?.moving.add(root.id); moving.add(root.id) } else if (skipped.length > 0) held?.still.push({ root: root.id, pool, skipped })
    overdue = overdue || rootOverdue
    const latestByShape = new Map<string, Row>(); for (const r of work) if (!BOOKKEEPING.has(r.shape)) latestByShape.set(r.shape, r)
    const tokenOf = (s: string): string => { const r = latestByShape.get(s); return r !== undefined && (r.r === 0 || r.ok === false || r.passed === false) ? `!${s}` : s }
    const catTag = typeof root.category === "string" && root.category !== "" ? [`cat:${root.category}`] : []
    const boundTag = typeof root.bound_shape === "string" && /^[A-Za-z0-9_.:-]+$/.test(root.bound_shape) ? [`bound:${root.bound_shape}`] : []
    const tail = [...catTag, ...boundTag, `asker:${String(root.role)}`], rootCell = `root:${String(root.shape)}|asker:${String(root.role)},id:${root.id}`
    const epExtraShapes = root.shape === SHAPE.ARM ? [] : [...new Set(rows.filter((r) => r.role === SHAPE.DESCRIBED && r.shape !== SHAPE.REQUEST && r.shape !== "answer" && r.shape !== SHAPE.OUTCOME && r.shape !== SHAPE.DUE && r.shape !== SHAPE.ACTIVITY_TEMPLATE && r.shape !== SHAPE.SHAPE_SCHEMA).map((r) => String(r.shape)))].sort().slice(0, 6)
    const beforeLen = out.length
    for (const cand of foundCands) {
      const leafCalls = (cs: typeof cand.calls): typeof cand.calls => cs.flatMap((c) => c.shape === SHAPE.ACTIVITY_TEMPLATE ? leafCalls(cand.children?.[String((c.pointer as { template_ref?: unknown })?.template_ref ?? "")]?.calls ?? []) : [c])
      const candOut = cand.kind === SHAPE.CALL ? [answers[String(cand.pointer.type ?? cand.id.slice(5).split("@")[0])]].filter(Boolean)
        : cand.kind === SHAPE.RUN ? [...new Set(leafCalls(cand.calls).map((c) => answers[c.shape]).filter(Boolean))]
        : cand.kind === SHAPE.PRODUCE ? (cand.targets && cand.targets.length > 0 ? cand.targets : [String(cand.pointer.type ?? "")].filter(Boolean)) : []
      const baseReads = cand.kind === SHAPE.RUN ? [...(cand.reads ?? []), ...epExtraShapes] : (cand.reads ?? [])
      const context = [...[...new Set(baseReads)].filter((s) => latestByShape.has(s)).sort().map(tokenOf), ...tail]
      const o: Option = { cand, pool, context, cell: [cand.id, context.join(",")].join("|"), skipped, root: root.id, ...(cand.kind !== SHAPE.WAIT_FOR ? { rootCell } : {}), ...(candOut.length > 0 ? { out: candOut } : {}) }
      if (cand.kind !== SHAPE.WAIT_FOR) { out.push(o); continue }
      const prev = waits.get(cand.id); if (!prev || Number(cand.pointer.until ?? Infinity) < Number(prev.cand.pointer.until ?? Infinity)) waits.set(cand.id, o)
    }
    if (!rootOverdue && root.role === SHAPE.DETECTOR && root.shape !== "gap" && out.length > beforeLen) {
      const cand: Cand = { pointer: { shapes: [], until: now }, calls: [], t: "", id: SHAPE.WAIT_FOR, kind: SHAPE.WAIT_FOR }
      out.push({ cand, pool, context: ["idle"], cell: `${cand.id}|idle`, skipped: [], root: root.id, rootCell })
    }
  }
  const sDue = stallDue(shared, roots.filter(({ root }) => !moving.has(root.id)), now), due = sDue !== undefined && nextRhy !== undefined ? Math.min(sDue, nextRhy) : (sDue ?? nextRhy)
  const capped = (o: Option): Option => due === undefined ? o : { ...o, cand: { ...o.cand, pointer: { ...o.cand.pointer, until: Math.max(now, Math.min(Number(o.cand.pointer.until ?? Infinity), due)) } } }
  const offered = out.length > 0 ? out.map((o) => o.cand.kind === SHAPE.WAIT_FOR ? capped(o) : o) : overdue ? [] : [...waits.values()].map(capped)
  if (offered.length > 0 || roots.length === 0 || arm === undefined) return offered
  const ahead = roots.flatMap(({ root, rows }) => rows.filter(worksOn(root, rows))).filter((r) => r.shape === SHAPE.DUE && r.role === SHAPE.DESCRIBED && typeof r.at === "number" && r.at > now).map((r) => Number(r.at))
  const cand: Cand = { pointer: { shapes: [], ...(ahead.length > 0 ? { until: Math.min(...ahead) } : {}) }, calls: [], t: "", id: SHAPE.WAIT_FOR, kind: SHAPE.WAIT_FOR }
  return [capped({ cand, pool: [...shared, arm].sort((x, y) => x.seq - y.seq), context: ["idle"], cell: `${cand.id}|idle`, skipped: [], root: arm.id })]
})
export const sliceHopsOf = (shared: Row[]): number => { const n = shared.filter((r) => r.role === SHAPE.OWNER && r.shape === SHAPE.STALL_RULE).sort(bySeq).at(-1)?.slice_hops; return typeof n === "number" && Number.isInteger(n) && n >= 1 ? n : 1 }
export const maxSlotsOf = (shared: Row[]): number => { const n = shared.filter((r) => r.role === SHAPE.OWNER && r.shape === SHAPE.STALL_RULE).sort(bySeq).at(-1)?.max_concurrent; return typeof n === "number" && Number.isInteger(n) && n >= 1 ? Math.min(4, n) : 1 }
export const rootPriorityWeight = (options: Array<{ root: string; cand?: { id?: string; kind?: string; rhythm?: true; weight?: number } }>, _movePosts: Post[], root: string, w = 1, rootPosts?: Map<string, Post>, rootMetas?: Map<string, RootMeta>, _boosts?: number[]): number => {
  const rCand = options.find((o) => o.root === root && o.cand?.rhythm === true)?.cand
  const rhythmBoost = rCand ? (typeof rCand.weight === "number" && Number.isFinite(rCand.weight) && rCand.weight > 0 ? rCand.weight : 8) : 1
  if (rootPosts === undefined && rootMetas === undefined) return w * rhythmBoost
  const rp = rootPosts?.get(root) ?? { alpha: 1, beta: 1 }, pHat = rp.alpha + rp.beta > 0 ? rp.alpha / (rp.alpha + rp.beta) : 0.5
  const activeRoles = rootMetas ? [...new Set([...rootMetas.values()].map((m) => m.role))] : []
  const role = rootMetas?.get(root)?.role, hasInteractive = activeRoles.includes(SHAPE.PERSON) || activeRoles.includes("operator")
  const roleScale = hasInteractive ? (role === SHAPE.PERSON || role === "operator" ? 10 : 0.25) : rhythmBoost
  return Math.max(1e-2, w * roleScale * pHat)
}
export const nextLeaseState = (prev: RootLease | undefined, roots: Array<{ root: Row; rows: Row[]; dues?: number[] }>, options: Option[], sliceHops: number, now: number): { activeLease?: string; seenPersonMaxSeq: number } => {
  const personMaxSeq = Math.max(0, ...roots.filter(({ root }) => root.role === SHAPE.PERSON).map(({ root }) => root.seq))
  const anyOverdue = roots.some(({ dues }) => (dues ?? []).some((at) => at <= now)), leased = prev ? roots.find(({ root }) => root.id === prev.root || (isGapId(prev.gapId) && root.shape === "gap" && JSON.stringify(root.gap_id) === JSON.stringify(prev.gapId))) : undefined, leasedId = leased?.root.id ?? prev?.root
  const leasedInteractive = leased?.root.role === SHAPE.PERSON || leased?.root.role === "operator"
  const interactiveReady = roots.some(({ root }) => (root.role === SHAPE.PERSON || root.role === "operator") && options.some((o) => o.root === root.id && o.cand.kind !== SHAPE.WAIT_FOR))
  const preempted = !leasedInteractive && interactiveReady
  const hasChained = prev !== undefined && options.some((o) => o.root === leasedId && (o.cand.frontier !== undefined || o.cand.from !== undefined))
  const valid = prev !== undefined && !preempted && leasedId !== undefined && (prev.remaining > 0 || hasChained) && (prev.ticksUsed ?? 0) < sliceHops * 2 && sliceHops > 1 && !anyOverdue && options.some((o) => o.root === leasedId && o.cand.kind !== SHAPE.WAIT_FOR)
  return { ...(valid ? { activeLease: leasedId } : {}), seenPersonMaxSeq: personMaxSeq }
}
const SCALE = 2 ** 30
const logicalMoveKey = (o: { cand?: Cand; id?: string; kind?: string }, j: number): string => {
  if (o.cand?.kind === SHAPE.PRODUCE && typeof o.cand.pointer?.via_ref === "string") return `produce:${String(o.cand.pointer.type ?? "")}:${String(o.cand.pointer.variant ?? "")}`
  if (o.cand?.kind === SHAPE.CALL && typeof o.cand.vessel_id === "string") return `call:${String(o.cand.pointer?.type ?? o.cand.id.slice(5).split("@")[0])}`
  const rawId = typeof o.id === "string" ? o.id : ""
  if (o.cand === undefined && o.kind === SHAPE.PRODUCE && rawId.startsWith("produce/")) { const segs = rawId.split("/"); if (segs.length >= 4) return `produce:${segs[1]}:${segs[2]}`; if (segs.length === 3) return `produce:${segs[1]}:` }
  if (o.cand === undefined && o.kind === SHAPE.CALL && rawId.startsWith("call/") && rawId.includes("@")) return `call:${rawId.slice(5).split("@")[0]}`
  return `idx:${j}`
}
export const goalVectorOf = (root: Row | undefined, shared?: Row[], _epRows?: Row[]): Record<string, number> => {
  if (root === undefined) return {}; if (typeof root.goal_vector === "object" && root.goal_vector !== null && !Array.isArray(root.goal_vector)) return root.goal_vector as Record<string, number>
  const g: Record<string, number> = {}; if (root.shape === "gap") g.gapObservation = 1; else if (root.role === SHAPE.DETECTOR) g.probeExpectation = 1
  const outSchema = (shared ?? []).filter((r) => r.shape === SHAPE.SHAPE_SCHEMA && r.role === SHAPE.OWNER && String(r.target) === SHAPE.OUTCOME && !r.variant).sort(bySeq).at(-1)
  for (const e of [outSchema?.evidence ?? []].flat()) { const sh = typeof e === "object" && e !== null ? (e as { shape?: unknown }).shape : undefined; if (typeof sh === "string" && sh !== "") g[sh] = 1 }
  if (Object.keys(g).length === 0 && (root.role === SHAPE.PERSON || root.role === "operator")) g.answer = 1
  const cons = declaredConsumes(), ans = declaredAnswers()
  const rawTpls = (shared ?? []).filter((r) => r.shape === SHAPE.ACTIVITY_TEMPLATE && r.retired !== true), supTpls = new Set(rawTpls.flatMap((t) => [t.supersedes ?? []].flat()).filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim()))
  const tpls = rawTpls.filter((r) => !supTpls.has(r.id)), schs = (shared ?? []).filter((r) => r.shape === SHAPE.SHAPE_SCHEMA && r.retired !== true)
  const callAnsShapes = [...new Set([...Object.values(ans), ...tpls.flatMap((t) => { const o = (t.sig as { out?: unknown } | undefined)?.out; return Array.isArray(o) ? o.map(String) : [] })])].filter(Boolean)
  for (let hop = 0; hop < 2; hop++) {
    if (cons) for (const [tool, list] of Object.entries(cons)) { const outW = g[ans[tool] ?? ""]; if (outW !== undefined) for (const c of list) if (Object.keys(c.binds).length > 0) g[c.shape] = Math.max(g[c.shape] ?? 0, outW * 0.6) }
    for (const t of tpls) {
      const sig = t.sig as { in?: unknown; out?: unknown } | undefined; if (!Array.isArray(sig?.in) || !Array.isArray(sig?.out)) continue
      const outW = Math.max(0, ...sig.out.map((s) => g[String(s)] ?? 0)); if (outW > 0) for (const s of sig.in) if (typeof s === "string" && s !== "") g[s] = Math.max(g[s] ?? 0, outW * 0.7)
    }
    for (const s of schs) {
      const outW = g[String(s.target ?? "")]; if (outW === undefined || outW <= 0) continue
      if ([s.inputs ?? [], s.context ?? []].flat().some((e) => typeof e === "object" && e !== null && (e as { answers_a_call?: unknown }).answers_a_call === true)) for (const ca of callAnsShapes) g[ca] = Math.max(g[ca] ?? 0, outW * 0.6)
      for (const e of [s.inputs ?? []].flat()) { const sh = typeof e === "object" && e !== null ? String((e as { shape?: unknown }).shape ?? "") : String(e ?? ""); if (sh !== "") g[sh] = Math.max(g[sh] ?? 0, outW * 0.6) }
    }
  }
  const supersededSchs = new Set(schs.flatMap((s) => [s.supersedes ?? []].flat()).filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim()))
  for (const s of schs) {
    const tgt = String(s.target ?? ""); if (s.role !== SHAPE.DESCRIBED || tgt === "" || supersededSchs.has(tgt)) continue
    if ([s.inputs ?? []].flat().some((e) => (typeof e === "object" && e !== null ? String((e as { shape?: unknown }).shape ?? "") : String(e ?? "")) === String(root.shape))) g[tgt] = Math.max(g[tgt] ?? 0, 1)
  }
  return g
}
export const boostsOf = (options: Array<{ root: string; out?: string[] }>, posts: Post[], roots?: Array<{ root: Row; rows?: Row[] }>, shared?: Row[]): number[] | undefined => {
  if (roots === undefined || (!posts.some((p) => p.psi !== undefined) && !options.some((o) => (o.out?.length ?? 0) > 0))) return undefined
  const byRoot = new Map(roots.map((x) => [x.root.id, x])), schs = (shared ?? []).filter((r) => r.shape === SHAPE.SHAPE_SCHEMA && r.retired !== true)
  const sup = new Set(schs.flatMap((s) => [s.supersedes ?? []].flat()).filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim()))
  const coinedTargets = new Set(schs.filter((s) => s.role === SHAPE.DESCRIBED && !sup.has(String(s.target ?? ""))).map((s) => String(s.target)))
  return options.map((o, idx) => {
    const psi = posts[idx]?.psi, hasPsi = psi !== undefined && Object.keys(psi).length > 0, decl = o.out ? new Set(o.out) : undefined
    if (!hasPsi && !decl) return 1
    let dot = 0
    for (const [k, w] of Object.entries(goalVectorOf(byRoot.get(o.root)?.root, shared))) {
      if (hasPsi && w < 1 && !coinedTargets.has(k)) continue
      const reachP = coinedTargets.has(k) && decl?.has(k) ? Math.max(psi?.[k] ?? 0, 1) : hasPsi ? (psi![k] ?? 0) : (decl?.has(k) ? 1 : 0)
      dot = Math.max(dot, reachP * w)
    }
    return 1 + Math.max(0, dot)
  })
}
export const choose = (seed: number, options: Array<{ root: string; cand?: Cand; id?: string; kind?: string; out?: string[] }>, posts: Post[], w = 1, rootPosts?: Map<string, Post>, rootMetas?: Map<string, RootMeta>, leasedRoot?: string, rootsOrBoosts?: Array<{ root: Row }> | number[], shared?: Row[]): number => {
  const boosts = Array.isArray(rootsOrBoosts) && (rootsOrBoosts.length === 0 || typeof rootsOrBoosts[0] === "number") ? (rootsOrBoosts as number[]) : boostsOf(options, posts, rootsOrBoosts as Array<{ root: Row }> | undefined, shared)
  const roots = [...new Set(options.map((o) => o.root))]
  let root: string
  if (leasedRoot !== undefined && roots.includes(leasedRoot)) root = leasedRoot
  else { const weights = roots.map((r) => rootPriorityWeight(options, posts, r, w, rootPosts, rootMetas, boosts)); let x = (pick(seed, SCALE) / SCALE) * weights.reduce((a, b) => a + b, 0); root = roots.find((_, j) => (x -= weights[j]) < 0) ?? roots[roots.length - 1] }
  const its = options.flatMap((o, j) => (o.root === root ? [j] : [])), byMove = new Map<string, number[]>()
  for (const j of its) { const k = logicalMoveKey(options[j]!, j); byMove.set(k, [...(byMove.get(k) ?? []), j]) }
  const msScale = (idxs: number[], floor: number, p: number): ((j: number) => number) => { const obs = idxs.map((j) => posts[j]?.ms).filter((m): m is number => typeof m === "number" && Number.isFinite(m) && m > 0), min = obs.length > 0 ? Math.min(...obs) : 0; return idxs.length <= 1 || min <= 0 ? () => 1 : (j) => { const m = posts[j]?.ms; return typeof m === "number" && Number.isFinite(m) && m > min ? Math.max(floor, (min / m) ** p) : 1 } }
  const usdScale = (idxs: number[], floor: number, p: number): ((j: number) => number) => { const obs = idxs.map((j) => posts[j]?.usd).filter((u): u is number => typeof u === "number" && Number.isFinite(u) && u >= 0), min = obs.length > 0 ? Math.min(...obs.map((u) => 1 + u / 0.001)) : 0; return idxs.length <= 1 || min <= 0 ? () => 1 : (j) => { const u = posts[j]?.usd, c = typeof u === "number" && Number.isFinite(u) && u >= 0 ? 1 + u / 0.001 : 0; return c > min ? Math.max(floor, (min / c) ** p) : 1 } }
  const isWaitOpt = (j: number): boolean => (options[j]?.cand?.kind ?? options[j]?.kind) === SHAPE.WAIT_FOR
  const idleOf = (idxs: number[]): Array<number | undefined> | undefined => {
    if (idxs.length <= 1 || !idxs.some(isWaitOpt)) return undefined
    const res = idxs.some((j) => !isWaitOpt(j) && posts[j]?.from !== undefined && posts[j]?.from !== "cell") ? 0 : 0.10
    return idxs.map((j) => isWaitOpt(j) ? res : undefined)
  }
  const groups = [...byMove.values()], sc = (idxs: number[], mf: number, mp: number, uf: number, up: number) => { const fm = msScale(idxs, mf, mp), fu = usdScale(idxs, uf, up), v = idxs.map((j) => (boosts?.[j] ?? 1) * fm(j) * fu(j)); return v.some((x) => x !== 1) ? v : undefined }
  if (groups.length === its.length) return its[draw(seed, its.map((j) => posts[j]!), sc(its, 0.35, 0.5, 0.25, 0.5), idleOf(its))]!
  const reps = groups.map((g, gi) => g.length === 1 ? g[0]! : g[draw((seed ^ Math.imul(gi + 1, 0x9e3779b9)) >>> 0, g.map((j) => posts[j]!), sc(g, 0.35, 0.5, 0.25, 0.5), idleOf(g))]!)
  return reps[draw(seed, reps.map((j) => posts[j]!), sc(reps, 0.35, 0.5, 0.25, 0.5), idleOf(reps))]!
}
export const asEpisodes = (read: unknown): Episodes => Array.isArray(read) ? { shared: [], roots: read.length > 0 ? [{ root: read[0] as Row, rows: read as Row[] }] : [] } : (read as Episodes)
const isObject = (a: unknown): a is Record<string, unknown> => !!a && typeof a === "object" && !Array.isArray(a)
export const isArm = (a: unknown): a is Row => isObject(a) && typeof a.arm === "string" && a.arm !== "" && typeof a.as_of_seq === "number" && Number.isFinite(a.as_of_seq)
export const isEpisodes = (a: unknown): boolean => Array.isArray(a) || (isObject(a) && Array.isArray(a.roots) && Array.isArray(a.shared))
const pickRootPosts = ({ posts: list }: { posts?: Post[] }): Post[] => Array.isArray(list) ? list : []
export const isPosterior = (cells: number) => (a: unknown): boolean => isObject(a) && typeof a.at_seq === "number" && Number.isFinite(a.at_seq) && Array.isArray(a.posts) && a.posts.length === cells
export const shapeOf = (a: unknown): string => Array.isArray(a) ? `a list of ${a.length}` : isObject(a) ? `an object with keys [${Object.keys(a).slice(0, 12).join(",")}]` : String(a === null ? "null" : typeof a)
export { READ_WAIT_MS }
export const readUntil = async (read: () => Promise<unknown>, ok: (a: unknown) => boolean, what: string, pause: (ms: number) => Promise<unknown> = (ms) => Bun.sleep(ms), now: () => number = Date.now, giveUp: () => void = () => process.exit(1)): Promise<unknown | undefined> => {
  const start = now()
  for (let said = -Infinity; ;) {
    const a = await read(); if (ok(a)) return a
    const waited = now() - start
    if (waited >= READ_WAIT_MS) { console.error(`[walk] records answered no ${what} for ${Math.round(waited / 1000)} s (last: ${shapeOf(a)}); stopping so the unit restarts`); giveUp(); return undefined }
    if (waited - said >= 20_000) { console.log(`[walk] records answered no ${what}; reading again (${Math.round(waited / 1000)} s)`); said = waited }
    if (stopped()) return undefined; await pause(READ_AGAIN_MS)
  }
}
export const selectionRow = (arm: string, options: Option[], post: { at_seq: number; posts: Post[] }, seed: number, i: number, timing: Timing, _w = 1, leasedRoot?: string): Record<string, unknown> => {
  const { cand: a, context, root } = options[i]
  return {
    shape: SHAPE.SELECTION, arm, cands: options.map((o) => ({ id: o.cand.id, kind: o.cand.kind, root: o.root, ctx: o.context.join(",") })),
    posts: post.posts.map((p) => ({ alpha: p.alpha, beta: p.beta, ...(typeof p.from === "string" ? { from: p.from } : {}), ...(typeof p.ms === "number" ? { ms: p.ms } : {}), ...(typeof p.usd === "number" && Number.isFinite(p.usd) ? { usd: p.usd } : {}), ...(typeof p.ig === "number" && Number.isFinite(p.ig) ? { ig: p.ig } : {}) })),
    posts_seq: post.at_seq, seed, a: a.id, ...(a.from ? { from: a.from } : {}), ...(a.frontier ? { frontier: a.frontier } : {}), ...(a.vessel_id ? { vessel_id: a.vessel_id } : {}), cell: options[i].cell, context, cell_scheme: "reads", root,
    ...(options[i].rootCell ? { root_cell: options[i].rootCell } : {}), ...(leasedRoot && root === leasedRoot ? { leased_root: leasedRoot } : {}), pool_refs: [root], ...(a.consumed_refs && a.consumed_refs.length > 0 ? { input_refs: [...new Set([root, ...a.consumed_refs])] } : {}), timing,
  }
}
export const UNREAD: Record<string, string[]> = { [SHAPE.SELECTION]: ["cands", "posts", "timing"] }
type Clock = { rows?: number; ms?: number; ends?: number; maxHopsNoProgress?: number }
const bySeq = (a: Row, b: Row): number => a.seq - b.seq
const NON_PROGRESS = new Set<string>([...BOOKKEEPING, SHAPE.REQUEST, SHAPE.OUTCOME, SHAPE.DUE])
const isExpCall = (t: string): boolean => { const m = declaredInputs()?.[t] as Record<string, unknown> | undefined; return m?.["x-pure-read"] === true || m?.["x-introspection"] === true || /^(?:code_|record_|fs_read$|git_status$|posterior$|shape|vessel|conceptSearch$|target_(?:inspect|probe)$)/.test(t) }
const isExpShape = (s: string): boolean => /^(?:code\w+Result|fileContent|gitStatus|record(?:ReadResult|Summary)|posteriorResult|targetDescriptor|probeObservation)$/.test(s)
const progressOf = (mine: Row[], root: Row): { lastRealSeq: number; lastSeq: number } => {
  const seenShapes = new Set<string>([String(root.shape)]), seenCommits = new Set<string>()
  const startedPtByCall = new Map<string, string>(), startedPtBySel = new Map<string, string>(), selAById = new Map<string, string>()
  const startedArgsByCall = new Map<string, unknown>(), startedArgsBySel = new Map<string, unknown>()
  for (const r of mine) {
    if (r.shape === SHAPE.HOP && r.phase === "started" && typeof r.call_id === "string" && typeof r.pointer_type === "string") {
      startedPtByCall.set(r.call_id, r.pointer_type)
      if (r.args !== undefined) startedArgsByCall.set(r.call_id, r.args)
      if (typeof r.selection_ref === "string") { startedPtBySel.set(r.selection_ref, r.pointer_type); if (r.args !== undefined) startedArgsBySel.set(r.selection_ref, r.args) }
    } else if (r.shape === SHAPE.SELECTION && r.role === SHAPE.WALK && typeof r.a === "string" && r.a.startsWith("call/")) {
      const tool = r.a.slice(5).split("@")[0] ?? ""
      if (tool) startedPtBySel.set(r.id, tool)
      selAById.set(r.id, r.a)
    }
  }
  const seenCalls = new Set<string>()
  let lastRealSeq = root.seq, lastSeq = root.seq, seenExploratory = false
  for (const r of mine) {
    if (r.id === root.id) continue
    if (said(r)) { lastSeq = Math.max(lastSeq, r.seq); continue }
    const sh = String(r.shape ?? "")
    if (NON_PROGRESS.has(sh)) continue
    const exo = r.role !== SHAPE.WALK && r.role !== SHAPE.DESCRIBED
    const ck = typeof r.commit === "string" && r.commit !== "" ? `c:${r.commit}` : typeof r.tree === "string" && r.tree !== "" ? `t:${r.tree}` : ""
    const newTree = ck !== "" && !seenCommits.has(ck) && seenCommits.size < 6
    if (newTree) seenCommits.add(ck)
    const callTool = (typeof r.call_id === "string" ? startedPtByCall.get(r.call_id) : undefined)
      ?? (typeof r.selection_ref === "string" ? startedPtBySel.get(r.selection_ref) : undefined)
    const callA = r.shape === SHAPE.SELECTION && r.role === SHAPE.WALK && typeof r.a === "string" && r.a.startsWith("call/") ? r.a
      : typeof r.selection_ref === "string" ? selAById.get(r.selection_ref) : undefined
    const callArgs = (typeof r.call_id === "string" ? startedArgsByCall.get(r.call_id) : undefined)
      ?? (typeof r.selection_ref === "string" ? startedArgsBySel.get(r.selection_ref) : undefined)
      ?? (r.shape === SHAPE.SELECTION ? startedArgsBySel.get(r.id) : undefined)
      ?? null
    const callSig = callA !== undefined ? callKey(callA, callArgs) : undefined
    const roShell = isReadOnlyShell(callArgs)
    const isExploratory = !exo && !newTree && (isExpShape(sh) || roShell || (callTool !== undefined && isExpCall(callTool)))
    const newCall = callSig !== undefined && callTool !== undefined && !roShell && !isExpCall(callTool) && !seenCalls.has(callSig)
    if (newCall && callSig !== undefined) seenCalls.add(callSig)
    let firstShape = !seenShapes.has(sh)
    seenShapes.add(sh)
    if (isExploratory && firstShape) {
      if (!seenExploratory) seenExploratory = true
      else firstShape = false
    }
    const milestone = sh === "answer" || sh === "gitLand" || sh === "gapObservation" || sh === SHAPE.ACTIVITY_TEMPLATE || sh === SHAPE.SHAPE_SCHEMA
    if (exo || firstShape || newTree || newCall || milestone) { lastRealSeq = Math.max(lastRealSeq, r.seq); lastSeq = Math.max(lastSeq, r.seq) }
  }
  return { lastRealSeq, lastSeq }
}
const stallClock = (shared: Row[]): Clock => {
  const newest = (f: (r: Row) => boolean): Row | undefined => shared.filter((r) => r.role === SHAPE.OWNER && f(r)).sort(bySeq).at(-1)
  const rule = newest((r) => r.shape === SHAPE.STALL_RULE), rhythm = newest((r) => r.shape === SHAPE.RHYTHM && r.target === SHAPE.STALL)
  const n = Number(rule?.after_rows), ms = typeof rhythm?.every_ms === "number" ? rhythm.every_ms : Number.NaN, s = rule?.ends_after, live = rule !== undefined && rule.retired !== true
  const maxHops = typeof rhythm?.max_hops_without_progress === "number" && Number.isInteger(rhythm.max_hops_without_progress) && rhythm.max_hops_without_progress >= 4 ? rhythm.max_hops_without_progress : undefined
  return { ...(live && Number.isInteger(n) && n >= 1 ? { rows: n } : {}), ...(live && typeof s === "number" && Number.isInteger(s) && s >= 1 ? { ends: s } : {}), ...(rhythm !== undefined && rhythm.retired !== true && Number.isFinite(ms) && ms >= 1 ? { ms } : {}), ...(rhythm !== undefined && rhythm.retired !== true && maxHops !== undefined ? { maxHopsNoProgress: maxHops } : {}) }
}
const said = (r: Row): boolean => r.shape === SHAPE.FAILURE && r.role === SHAPE.WALK && r.kind === SHAPE.STALL && r.selection_ref === undefined, ended = (r: Row): boolean => r.shape === SHAPE.FAILURE && r.role === SHAPE.WALK && r.ends === SHAPE.STALL
export const openCapsOf = (shared: Row[], roots: Array<{ root: Row }>): string[] => [...new Set(roots.map(({ root: g }) => g.shape === "gap" && g.status === "open" && typeof g.unserved === "string" && g.unserved !== "" && !shared.some((x) => x.seq > g.seq && x.role === SHAPE.DETECTOR && x.served === g.unserved) ? g.unserved : "").filter(Boolean))]
export const unmatchedUnservedOf = (shared: Row[], root: Row, all: Row[], openCaps: string[] = []): string | undefined => {
  const vocab = declaredInputs(), mine = all.filter(worksOn(root, all)), f = mine.filter((r) => r.shape === SHAPE.FAILURE && r.role === SHAPE.WALK && r.kind === undefined && r.waits_for !== "person" && typeof r.unserved === "string" && r.unserved !== "" && r.unserved !== "llm_completion").sort(bySeq).findLast((r) => !(r.unserved === r.call && vocab && String(r.unserved) in vocab) && ![...shared, ...all].some((x) => x.seq > r.seq && x.role === SHAPE.DETECTOR && x.served === r.unserved))
  return f !== undefined ? String(f.unserved) : root.unserved === undefined ? openCaps.find((c) => mine.some((r) => r.shape === SHAPE.REQUEST && typeof r.none === "string" && r.none.includes(c))) : undefined
}
const isAwaitingAnswerOutcome = (rows: Row[], root: Row): boolean => {
  const graded = new Set<string>()
  for (const r of rows) if (r.shape === SHAPE.OUTCOME) for (const id of [r.input_refs, r.evidence_refs].flat()) if (id !== undefined) graded.add(String(id))
  const latestAns = rows.filter((r) => r.shape === "answer" && !graded.has(r.id) && r.next_act === undefined && (r.root === undefined || String(r.root) === root.id)).sort(bySeq).at(-1)
  if (latestAns !== undefined) {
    return !rows.some((x) => x.seq > latestAns.seq && ((x.shape === SHAPE.HOP && x.phase === "ended" && (x.kind === SHAPE.CALL || x.kind === SHAPE.RUN)) || (x.role !== SHAPE.WALK && x.role !== SHAPE.DESCRIBED && (x.root === undefined || String(x.root) === root.id))))
  }
  return false
}

const isDetPassiveSettled = (rows: Row[], root: Row): boolean => {
  if (root.role !== SHAPE.DETECTOR || root.shape === "gap") return false
  if (rows.some((r) => r.shape === SHAPE.DUE && r.role === SHAPE.DESCRIBED && typeof r.at === "number")) return false
  const failedSel = new Set(rows.filter((r) => r.shape === SHAPE.FAILURE && r.role === SHAPE.WALK && r.kind !== "skip" && r.kind !== "too_big" && typeof r.selection_ref === "string").map((r) => String(r.selection_ref)))
  const endedSel = new Set(rows.filter((r) => r.shape === SHAPE.HOP && r.phase === "ended" && (r.kind === SHAPE.CALL || r.kind === SHAPE.RUN || r.kind === SHAPE.WAIT_FOR) && !failedSel.has(String(r.selection_ref))).map((r) => String(r.selection_ref)))
  const lastZeroSeq = rows.filter((r) => r.shape === SHAPE.OUTCOME && Number(r.r) === 0).reduce((m, r) => Math.max(m, r.seq), -1)
  const lastDoneSeq = Math.max(
    rows.filter((r) => r.shape === SHAPE.SELECTION && (String(r.a ?? "") === SHAPE.WAIT_FOR || String(r.a ?? "").startsWith(`${SHAPE.RUN}/`)) && endedSel.has(r.id)).reduce((m, r) => Math.max(m, r.seq), -1),
    rows.filter((r) => r.shape === SHAPE.REQUEST && (r.pointer as { type?: unknown } | undefined)?.type === undefined && typeof r.none === "string" && r.none.trim() !== "").reduce((m, r) => Math.max(m, r.seq), -1),
  )
  if (lastDoneSeq < 0 || lastZeroSeq >= lastDoneSeq) return false
  return !rows.some((x) => x.seq > lastDoneSeq && ((x.role !== SHAPE.WALK && x.role !== SHAPE.DESCRIBED && x.shape !== "exposure" && x.shape !== "horizonObservation") || said(x)))
}

const wakeAfter = (afterSeq: number, root: Row, shared: Row[], rows: Row[]): Row | undefined =>
  [...shared.filter((x) => x.shape === SHAPE.INFRA_WINDOW && x.role === SHAPE.OWNER && x.seq > afterSeq && installsRepoOrWalk([x], root.repo)), ...rows.filter((x) => x.seq > afterSeq && x.role !== SHAPE.WALK && x.role !== SHAPE.DESCRIBED && x.role !== SHAPE.DETECTOR && x.shape !== "exposure" && x.shape !== "horizonObservation")].sort(bySeq).at(-1)

const stallOf = (shared: Row[], root: Row, all: Row[], c: Clock, openCaps: string[] = []): { base: Row; said: Row[]; ends?: number; from?: Row } => {
  const rows = all.filter(worksOn(root, all)), answers = new Set<string>(); let stalled = false, row = root
  if (unmatchedUnservedOf(shared, root, all, openCaps) !== undefined) return { base: row, said: [] }
  if (isAwaitingAnswerOutcome(rows, root) || isDetPassiveSettled(rows, root)) return { base: row, said: [] }
  const lastOutage = rows.filter((r) => r.shape === SHAPE.FAILURE && (r.blames === "callee" || r.unserved === "llm_completion" || r.status === 0 || (typeof r.status === "number" && r.status >= 500))).sort(bySeq).at(-1)
  if (lastOutage !== undefined && !rows.some((x) => x.seq > lastOutage.seq && !BOOKKEEPING.has(x.shape))) return { base: row, said: [] }
  for (const r of [...rows].sort(bySeq)) {
    if (said(r)) { stalled = true; continue } else if (ended(r)) continue
    const under = r.shape === SHAPE.SELECTION ? r.id : String(r.selection_ref)
    if (r.shape === SHAPE.SELECTION && stalled && String(r.a).startsWith(`${SHAPE.PRODUCE}/`)) answers.add(r.id)
    if (answers.has(under)) { answers.add(`req:${r.id}`); continue }
    if (r.role === SHAPE.WALK && r.selection_ref === undefined && typeof r.request_ref === "string" && answers.has(`req:${r.request_ref}`)) continue
    if (r.seq > row.seq) row = r; stalled = false
  }
  const end = rows.filter((r) => ended(r)).sort(bySeq).at(-1), wake = end === undefined ? undefined : wakeAfter(end.seq, root, [...shared, ...rows], rows)
  if (end !== undefined && wake === undefined) return { base: row, said: [] }
  const base = wake ?? row, list = rows.filter((r) => said(r) && r.seq > base.seq).sort(bySeq), from = list.length === 0 ? base : c.ends !== undefined ? list.at(-1) : undefined
  return { base, said: list, ...(c.ends !== undefined ? { ends: c.ends } : {}), ...(from !== undefined ? { from } : {}) }
}
export const stallDue = (shared: Row[], roots: Array<{ root: Row; rows: Row[] }>, now: number): number | undefined => {
  const c = stallClock(shared); if (c.ms === undefined || !Number.isFinite(now)) return undefined
  const oc = openCapsOf(shared, roots), dues = roots.map(({ root, rows }) => stallOf(shared, root, rows, c, oc).from).filter((x): x is Row => x !== undefined).map((x) => Date.parse(String(x.t)) + c.ms!).filter(Number.isFinite)
  return dues.length > 0 ? Math.min(...dues) : undefined
}
export const stalls = (shared: Row[], roots: Array<{ root: Row; rows: Row[] }>, options: Array<{ root: string }>, at: number, now: number): Array<Record<string, unknown>> => {
  const c = stallClock(shared); if (c.rows === undefined && c.ms === undefined && c.maxHopsNoProgress === undefined) return []
  const moving = new Set(options.map((o) => o.root)), oc = openCapsOf(shared, roots), out: Array<Record<string, unknown>> = []
  for (const { root, rows } of roots) {
    if (root.shape === SHAPE.ARM || root.status === "closed") continue
    const mine = rows.filter(worksOn(root, rows)).sort(bySeq)
    if (c.maxHopsNoProgress !== undefined) {
      const lastNoProgEnd = mine.filter((r) => ended(r) && r.reason === "no_progress").at(-1)
      const wakeRow = lastNoProgEnd === undefined ? undefined : wakeAfter(lastNoProgEnd.seq, root, shared, mine)
      if (lastNoProgEnd !== undefined && wakeRow === undefined) continue
      if (!mine.some((r) => ended(r) && r.reason !== "no_progress" && r.seq > (wakeRow?.seq ?? -1))) {
        const activeMine = wakeRow === undefined ? mine : mine.filter((r) => r.seq >= wakeRow.seq), baseRoot = wakeRow ?? root
        const { lastRealSeq, lastSeq: lastProgressSeq } = progressOf(activeMine, baseRoot)
        const hopsSince = activeMine.filter((r) => r.shape === SHAPE.SELECTION && r.role === SHAPE.WALK && r.seq > lastProgressSeq).length
        if (hopsSince >= c.maxHopsNoProgress) {
          const list = activeMine.filter((r) => said(r) && r.seq > lastRealSeq), ends = c.ends ?? 2
          out.push({ shape: SHAPE.FAILURE, kind: SHAPE.STALL, reason: "no_progress", root: root.id, hops_without_progress: hopsSince, since_seq: lastProgressSeq, said: list.length + 1, ends_after: ends, note: "no new episode state produced across these hops; test a concrete state change or conclude", input_refs: [root.id] })
          if (list.length + 1 >= ends) {
            const first = list[0]?.seq ?? lastRealSeq, refs = [root.id, ...(list.at(-1) ? [list.at(-1)!.id] : [])]
            const ans = activeMine.filter((r) => r.shape === SHAPE.SELECTION && r.role === SHAPE.WALK && r.seq > first && String(r.a).startsWith(`${SHAPE.PRODUCE}/`))
            for (const s of ans) out.push({ shape: SHAPE.FAILURE, ends: SHAPE.STALL, reason: "no_progress", root: root.id, selection_ref: s.id, input_refs: refs })
            if (ans.length === 0) out.push({ shape: SHAPE.FAILURE, ends: SHAPE.STALL, reason: "no_progress", root: root.id, input_refs: refs })
          }
          continue
        }
      }
    }
    if (moving.has(root.id)) continue
    const { base, said: list, ends, from } = stallOf(shared, root, rows, c, oc); if (!from) continue
    const byRows = c.rows !== undefined && Number.isFinite(at) && at - from.seq >= c.rows, t = Date.parse(String(from.t)), byTime = c.ms !== undefined && Number.isFinite(now) && Number.isFinite(t) && now - t >= c.ms
    if (!byRows && !byTime) continue
    out.push({ shape: SHAPE.FAILURE, kind: SHAPE.STALL, root: root.id, ...(c.rows !== undefined ? { rows: c.rows } : {}), since_seq: base.seq, ...(byTime ? { every_ms: c.ms, since_t: base.t } : {}), ...(ends !== undefined ? { said: list.length + 1, ends_after: ends } : {}), input_refs: [root.id] })
    if (ends === undefined || list.length + 1 < ends) continue
    const first = list[0]?.seq ?? Infinity, refs = [root.id, ...(list.at(-1) ? [list.at(-1)!.id] : [])]
    const ans = rows.filter(worksOn(root, rows)).filter((r) => r.shape === SHAPE.SELECTION && r.role === SHAPE.WALK && r.seq > first && String(r.a).startsWith(`${SHAPE.PRODUCE}/`)).sort(bySeq)
    for (const s of ans) out.push({ shape: SHAPE.FAILURE, ends: SHAPE.STALL, root: root.id, selection_ref: s.id, input_refs: refs })
    if (ans.length === 0) out.push({ shape: SHAPE.FAILURE, ends: SHAPE.STALL, root: root.id, input_refs: refs })
  }
  return out
}
export const tickStalls = (shared: Row[], roots: Array<{ root: Row; rows: Row[] }>, options: Array<{ root: string }>, held: Held, at: number, now: number): Array<Record<string, unknown>> => stalls(shared, roots, [...options, ...[...held.moving].map((root) => ({ root }))], at, now)
export const drawn = (arm: string, shared: Row[], options: Option[], post: { at_seq: number; posts: Post[] }, seed: number, timing: Omit<Timing, "draw_ms">, drawStart = performance.now(), extra?: { rootPosts?: Map<string, Post>; rootMetas?: Map<string, RootMeta>; leasedRoot?: string; boosts?: number[]; roots?: Array<{ root: Row }> }): { i: number; row: Record<string, unknown> } => {
  const i = choose(seed, options, post.posts, 1, extra?.rootPosts, extra?.rootMetas, extra?.leasedRoot, extra?.boosts ?? extra?.roots, shared)
  return { i, row: selectionRow(arm, options, post, seed, i, { ...timing, draw_ms: Math.round(performance.now() - drawStart) }, 1, extra?.leasedRoot) }
}
export const chain = async (): Promise<void> => {
  const armRow = (await readUntil(() => loopCall(SHAPE.RECORD_WAIT_EXACT, { shapes: [SHAPE.ARM], after_seq: 0, where: { vessel_id: VESSEL_ID } }), isArm, "arm row")) as Row | undefined
  if (armRow === undefined) return
  const arm = String(armRow.arm), asOf = Number(armRow.as_of_seq), epCache = new Map<string, Row[]>(), choiceCache = new Map<string, ChoiceEntry>(), inFlight = new Map<string, Promise<void>>(), inFlightEpisodes = new Set<string>(), leases = new Map<string, RootLease>()
  let head: number | undefined, reread = false, epSeq = 0, maxSlots = 1
  while (!stopped()) {
    if (inFlight.size >= maxSlots) { await Promise.race(inFlight.values()); continue }
    const ms = (t0: number) => Math.round(performance.now() - t0); let epReads = 0, postReads = 0; const t0 = performance.now()
    const read = await readUntil(() => { epReads++; return loopCall(SHAPE.RECORD_READ, { episode: VESSEL_ID, roots: "all", arm: "beside", after_seq: epSeq }) }, isEpisodes, "episodes")
    if (read === undefined) break
    const episodesMs = ms(t0), merged = mergeEpisodes(epCache, asEpisodes(read)), { shared, roots } = merged; maxSlots = maxSlotsOf(shared)
    if (typeof merged.at_seq === "number") epSeq = merged.at_seq
    const liveRootIds = new Set(roots.map((x) => x.root.id)); for (const id of choiceCache.keys()) if (!liveRootIds.has(id)) choiceCache.delete(id)
    const openCaps = openCapsOf(shared, roots), freeRoots = inFlight.size > 0 ? roots.filter((ep) => ep.root.shape === SHAPE.ARM || (!inFlight.has(conflictKey(ep)) && !inFlightEpisodes.has(epKey(ep.root)))) : roots, t1 = performance.now(), held: Held = { moving: new Set(), still: [] }, now = Date.now()
    const options = await choices(shared, freeRoots, now, await shapeAnswers(), armRow, head, held, choiceCache, openCaps), choicesMs = ms(t1)
    let wrote = 0; if (!reread) for (const h of held.still) wrote += await recordSkipped(h.pool, h.skipped, undefined, h.root); if ((reread = wrote > 0)) continue
    if (inFlight.size > 0 && options.every((o) => o.cand.kind === SHAPE.WAIT_FOR)) { await Promise.race(inFlight.values()); continue }
    const cells = options.map((o) => o.cell), rootCells = freeRoots.length > 1 ? [...new Set(options.map((o) => o.rootCell).filter((x): x is string => typeof x === "string"))] : [], askCells = rootCells.length > 0 ? [...cells, ...rootCells] : cells, t2 = performance.now()
    const raw = (await readUntil(() => { postReads++; return loopCall(SHAPE.POSTERIOR, { cells: askCells, as_of_seq: asOf, psi: true }) }, isPosterior(askCells.length), "posterior")) as { at_seq: number; posts: Post[] } | undefined
    if (raw === undefined) break
    const allPosts = pickRootPosts(raw), post = { at_seq: raw.at_seq, posts: allPosts.slice(0, cells.length) }; head = post.at_seq; let rootPosts: Map<string, Post> | undefined
    if (rootCells.length > 0) { const byCell = new Map(rootCells.map((rc, idx) => [rc, allPosts[cells.length + idx]])); rootPosts = new Map<string, Post>(); for (const o of options) if (o.rootCell && !rootPosts.has(o.root) && byCell.has(o.rootCell)) rootPosts.set(o.root, byCell.get(o.rootCell)!) }
    const posteriorMs = ms(t2), rootMetas = new Map<string, RootMeta>(roots.map(({ root }) => [root.id, { role: String(root.role) }]))
    const sliceHops = sliceHopsOf(shared); let leaseKey: string | undefined, leaseState: { activeLease?: string; seenPersonMaxSeq: number } = nextLeaseState(undefined, freeRoots, options, sliceHops, now)
    for (const [k, l] of leases) { if (inFlight.has(k)) continue; const st = nextLeaseState(l, freeRoots, options, sliceHops, now); if (st.activeLease) { leaseKey = k; leaseState = st; break } }
    const t3 = performance.now(), { i, row } = drawn(arm, shared, options, post, Date.now() >>> 0, { episodes_ms: episodesMs, episodes_reads: epReads, choices_ms: choicesMs, posterior_ms: posteriorMs, posterior_reads: postReads, cands: options.length, cells: new Set(cells).size }, t3, { rootPosts, rootMetas, leasedRoot: leaseState.activeLease, roots: freeRoots })
    const { cand: a, pool, skipped } = options[i], chosenRoot = options[i].root, chosenEp = roots.find((ep) => ep.root.id === chosenRoot), baseKey = chosenEp ? conflictKey(chosenEp) : "root:" + chosenRoot, cKey = chosenRoot === armRow.id && a.rhythm === true ? `rhythm:${chosenRoot}:${a.id}` : baseKey, chosenEpKey = chosenEp ? epKey(chosenEp.root) : chosenRoot
    const prevLease = leaseKey !== undefined ? leases.get(leaseKey) : leases.get(baseKey), sameLease = leaseState.activeLease === chosenRoot && prevLease !== undefined, sel = await writeRow(row)
    if (leaseKey && leaseKey !== baseKey) leases.delete(leaseKey)
    await recordSkipped(pool, skipped, sel); for (const st of tickStalls(shared, roots, [...options, ...roots.filter((ep) => inFlight.has(conflictKey(ep)) || inFlightEpisodes.has(epKey(ep.root))).map((ep) => ({ root: ep.root.id }))], held, Number(sel.seq), now)) await writeRow(st)
    const run = async () => { const r = await execute(a, sel, pool.map((x) => x.id)), rem = Math.max(0, r.transientCalleeFailure ? (sameLease ? prevLease!.remaining : sliceHops) : (sameLease ? prevLease!.remaining - 1 : sliceHops - 1)), tk = sameLease ? (prevLease!.ticksUsed ?? 0) + 1 : 1; if (sliceHops > 1 && tk < sliceHops * 2 && a.kind !== SHAPE.WAIT_FOR && chosenRoot !== armRow.id && a.rhythm !== true) leases.set(baseKey, { root: chosenRoot, ...(isGapId(chosenEp?.root.gap_id) ? { gapId: chosenEp!.root.gap_id } : {}), remaining: rem, ticksUsed: tk, seenPersonMaxSeq: leaseState.seenPersonMaxSeq }); else leases.delete(baseKey) }
    if (maxSlots <= 1 || a.kind === SHAPE.WAIT_FOR) await run(); else { if (chosenRoot !== armRow.id) inFlightEpisodes.add(chosenEpKey); const t = run().finally(() => { inFlight.delete(cKey); inFlightEpisodes.delete(chosenEpKey) }); inFlight.set(cKey, t) }
  }
  await Promise.allSettled(inFlight.values())
}
