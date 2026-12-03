// SPDX-License-Identifier: MIT
import { type Seen, type Skipped, applicable, installsRepoOrWalk } from "./applicable"
import { type Cand, READ_AGAIN_MS, READ_WAIT_MS, type Row, declaredAnswers, declaredConsumes, declaredInputs, execute, loopCall, recordSkipped, shapeAnswers, stopped, writeRow } from "./calls"
import { SHAPE, VESSEL_ID } from "./config"
import { type Post, draw, pick } from "./draw"
type EpRoot = { root: Row; rows: Row[]; awaits?: boolean; dues?: number[]; delta?: boolean }
type Episodes = { at_seq?: number; shared: Row[]; roots: EpRoot[] }
type ChoiceEntry = { key: string; items: Cand[]; skipped: Skipped[]; overdue: boolean }
type Option = { cand: Cand; pool: Row[]; context: string[]; cell: string; skipped: Skipped[]; root: string; rootCell?: string; out?: string[] }
export type Held = { moving: Set<string>; still: Array<{ root: string; pool: Row[]; skipped: Skipped[] }> }
export type RootMeta = { role?: string; category?: string; demandCount?: number; remSteps?: number; unblocks?: number }
export type RootLease = { root: string; gapId?: unknown; remaining: number; ticksUsed?: number; seenPersonMaxSeq: number }
export const conflictKey = ({ root, rows }: EpRoot): string => { const rp = root.repo ?? rows.findLast((r) => typeof r.repo === "string")?.repo; return typeof rp === "string" && rp !== "" ? `repo:${rp}` : typeof root.target === "string" && root.target !== "" ? `target:${root.target}` : isGapId(root.gap_id) ? `gap:${JSON.stringify(root.gap_id)}` : `root:${root.id}` }
export type Timing = { episodes_ms: number; episodes_reads: number; choices_ms: number; posterior_ms: number; posterior_reads: number; draw_ms: number; cands: number; cells: number }
const BOOKKEEPING = new Set<string>([SHAPE.SELECTION, SHAPE.HOP, SHAPE.FAILURE]), isGapId = (v: unknown): boolean => v !== undefined && v !== null && v !== ""
export const worksOn = (root: Row, rows: Row[]): ((r: Row) => boolean) => {
  const byId = new Map(rows.map((r) => [r.id, r])), sameGap = (id: string): boolean => { const x = byId.get(id); return isGapId(root.gap_id) && x !== undefined && x.shape === root.shape && x.role === root.role && JSON.stringify(x.gap_id) === JSON.stringify(root.gap_id) }
  return (r: Row): boolean => r.root === undefined || r.root === root.id || sameGap(String(r.root))
}
export const mergeEpisodes = (cache: Map<string, Row[]>, ep: Episodes): Episodes => {
  const live = new Set(ep.roots.map((x) => x.root.id)); for (const id of cache.keys()) if (!live.has(id)) cache.delete(id)
  const roots = ep.roots.map((x) => { const prev = x.delta === true ? cache.get(x.root.id) : undefined; let rows = x.rows; if (prev !== undefined) { if (x.rows.length === 0) rows = prev; else { const byId = new Map(prev.map((r) => [r.id, r])); for (const r of x.rows) byId.set(r.id, r); rows = [...byId.values()].sort(bySeq); cache.set(x.root.id, rows) } } else cache.set(x.root.id, rows); return { ...x, rows } })
  return { ...(typeof ep.at_seq === "number" ? { at_seq: ep.at_seq } : {}), shared: ep.shared, roots }
}
export const choices = async (shared: Row[], roots: EpRoot[], now = Date.now(), answers: Record<string, string> = {}, arm?: Row, head?: number, held?: Held, cache?: Map<string, ChoiceEntry>, openCaps = openCapsOf(shared, roots)): Promise<Option[]> => {
  const out: Option[] = [], waits = new Map<string, Option>(), moving = new Set<string>(), everyRoot = new Set(shared.map((r) => r.id)), ansSig = cache ? JSON.stringify(answers) : "", shNoStab = shared.filter((r) => r.shape !== SHAPE.STABILITY), sharedSig = `${shNoStab.at(-1)?.seq ?? 0}:${shNoStab.length}:${String(shared.findLast((r) => r.shape === SHAPE.STABILITY)?.keeps_up)}:${openCaps.join(",")}`; let overdue = false
  for (const { root, rows, awaits, dues } of roots) {
    const ids = new Set(rows.map((r) => r.id)), pool = [...shared.filter((r) => !ids.has(r.id)), ...rows].sort((x, y) => x.seq - y.seq)
    const mine = worksOn(root, rows), work = pool.filter((r) => everyRoot.has(r.id) || mine(r)), armBeside = roots.length > 1 && (awaits === false || (awaits === undefined && root.shape === SHAPE.ARM))
    const canCache = cache !== undefined && (dues === undefined || dues.length === 0) && awaits !== false && root.shape !== SHAPE.ARM && !armBeside
    const cKey = canCache ? `${root.id}|${rows.at(-1)?.seq ?? 0}:${rows.length}|${sharedSig}|${ansSig}|${Math.floor(now / 5000)}` : "", hit = canCache ? cache.get(root.id) : undefined
    let foundCands: Cand[], skipped: Skipped[], rootOverdue = false
    if (hit !== undefined && hit.key === cKey) { foundCands = hit.items; skipped = hit.skipped; rootOverdue = hit.overdue } else {
      skipped = []; const seen: Seen = { awaits, dues, shared: new Set(shared.filter((r) => !ids.has(r.id)).map((r) => r.id)), root: root.id, head, openCaps }
      const found = await applicable(work, skipped, now, seen, answers); foundCands = armBeside ? found.filter((c) => c.rhythm === true) : found; rootOverdue = seen.overdue === true
      if (canCache) cache.set(root.id, { key: cKey, items: foundCands, skipped, overdue: rootOverdue })
    }
    if (foundCands.length > 0 || armBeside) { held?.moving.add(root.id); moving.add(root.id) } else if (skipped.length > 0) held?.still.push({ root: root.id, pool, skipped })
    overdue = overdue || rootOverdue
    const latestByShape = new Map<string, Row>(); for (const r of work) if (!BOOKKEEPING.has(r.shape)) latestByShape.set(r.shape, r)
    const tokenOf = (s: string): string => { const r = latestByShape.get(s); return r !== undefined && (r.r === 0 || r.ok === false || r.passed === false) ? `!${s}` : s }
    const tail = [`asker:${String(root.role)}`], rootCell = `root:${String(root.shape)}|asker:${String(root.role)},id:${root.id}`
    for (const cand of foundCands) {
      const candOut = cand.kind === SHAPE.CALL ? [answers[String(cand.pointer.type ?? cand.id.slice(5).split("@")[0])]].filter(Boolean) : cand.kind === SHAPE.RUN ? [...new Set(cand.calls.map((c) => answers[c.shape]).filter(Boolean))] : []
      const context = [...[...new Set(cand.reads ?? [])].filter((s) => latestByShape.has(s)).sort().map(tokenOf), ...tail]
      const o: Option = { cand, pool, context, cell: [cand.id, context.join(",")].join("|"), skipped, root: root.id, ...(cand.kind !== SHAPE.WAIT_FOR ? { rootCell } : {}), ...(candOut.length > 0 ? { out: candOut } : {}) }
      if (cand.kind !== SHAPE.WAIT_FOR) { out.push(o); continue }
      const prev = waits.get(cand.id); if (!prev || Number(cand.pointer.until ?? Infinity) < Number(prev.cand.pointer.until ?? Infinity)) waits.set(cand.id, o)
    }
  }
  const due = stallDue(shared, roots.filter(({ root }) => !moving.has(root.id)), now)
  const capped = (o: Option): Option => due === undefined ? o : { ...o, cand: { ...o.cand, pointer: { ...o.cand.pointer, until: Math.max(now, Math.min(Number(o.cand.pointer.until ?? Infinity), due)) } } }
  const offered = out.length > 0 ? out : overdue ? [] : [...waits.values()].map(capped)
  if (offered.length > 0 || roots.length === 0 || arm === undefined) return offered
  const ahead = roots.flatMap(({ root, rows }) => rows.filter(worksOn(root, rows))).filter((r) => r.shape === SHAPE.DUE && r.role === SHAPE.DESCRIBED && typeof r.at === "number" && r.at > now).map((r) => Number(r.at))
  const cand: Cand = { pointer: { shapes: [], ...(ahead.length > 0 ? { until: Math.min(...ahead) } : {}) }, calls: [], t: "", id: SHAPE.WAIT_FOR, kind: SHAPE.WAIT_FOR }
  return [capped({ cand, pool: [...shared, arm].sort((x, y) => x.seq - y.seq), context: ["idle"], cell: `${cand.id}|idle`, skipped: [], root: arm.id })]
}
const isDetCand = (c?: { id?: string; kind?: string }): boolean => c?.kind === SHAPE.CALL || (c?.kind === SHAPE.RUN && c.id !== `${SHAPE.RUN}/ephemeral`)
export const sliceHopsOf = (shared: Row[]): number => { const n = shared.filter((r) => r.role === SHAPE.OWNER && r.shape === SHAPE.STALL_RULE).sort(bySeq).at(-1)?.slice_hops; return typeof n === "number" && Number.isInteger(n) && n >= 1 ? n : 1 }
export const maxSlotsOf = (shared: Row[]): number => { const n = shared.filter((r) => r.role === SHAPE.OWNER && r.shape === SHAPE.STALL_RULE).sort(bySeq).at(-1)?.max_concurrent; return typeof n === "number" && Number.isInteger(n) && n >= 1 ? Math.min(4, n) : 1 }
export const rootPriorityWeight = (options: Array<{ root: string; cand?: { id?: string; kind?: string; rhythm?: true; weight?: number } }>, movePosts: Post[], root: string, w = 1, rootPosts?: Map<string, Post>, rootMetas?: Map<string, RootMeta>, boosts?: number[]): number => {
  const rCand = options.find((o) => o.root === root && o.cand?.rhythm === true)?.cand
  const rhythmBoost = rCand ? (typeof rCand.weight === "number" && Number.isFinite(rCand.weight) && rCand.weight > 0 ? rCand.weight : 8) : 1
  if (rootPosts === undefined && rootMetas === undefined) return w * rhythmBoost
  const detBoost = options.some((o) => o.root === root && isDetCand(o.cand)) && options.some((o) => !isDetCand(o.cand)) ? 256 : 1
  const rp = rootPosts?.get(root) ?? { alpha: 1, beta: 1 }, tot = rp.alpha + rp.beta, pHat = tot > 0 ? rp.alpha / tot : 0.5
  const meta = rootMetas?.get(root), activeRoots = new Set(options.map((o) => o.root))
  const idsFactor = Math.max(meta?.unblocks ? 0.5 : 0, pHat + (tot > 0 ? Math.sqrt((pHat * (1 - pHat)) / (tot + 1)) : 0.5))
  const diversity = meta?.category === "self_check" && rootMetas !== undefined && [...activeRoots].some((r) => rootMetas.get(r)?.category !== "self_check") ? 0.5 : 1
  const its = options.flatMap((o, idx) => (o.root === root && movePosts[idx] !== undefined ? [{ p: movePosts[idx]!, b: boosts?.[idx] ?? 1 }] : []))
  const bestP = its.length > 0 ? Math.max(...its.map(({ p, b }) => Math.min(1, (p.alpha + p.beta > 0 ? p.alpha / (p.alpha + p.beta) : 0.5) * b))) : pHat
  return Math.max(1e-2, w * rhythmBoost * detBoost * diversity * idsFactor * (1 + (meta?.unblocks ?? 0) * 4) * (1 + Math.min(1.5, Math.log1p(Math.max(0, meta?.demandCount ?? 0)))) * Math.pow(Math.max(0.25, bestP), Math.max(0, Math.min(6, meta?.remSteps ?? 0))))
}
export const nextLeaseState = (prev: RootLease | undefined, roots: Array<{ root: Row; rows: Row[]; dues?: number[] }>, options: Option[], sliceHops: number, now: number): { activeLease?: string; seenPersonMaxSeq: number } => {
  const personMaxSeq = Math.max(0, ...roots.filter(({ root }) => root.role === SHAPE.PERSON).map(({ root }) => root.seq))
  const anyOverdue = roots.some(({ dues }) => (dues ?? []).some((at) => at <= now)), leased = prev ? roots.find(({ root }) => root.id === prev.root || (isGapId(prev.gapId) && root.shape === "gap" && JSON.stringify(root.gap_id) === JSON.stringify(prev.gapId))) : undefined, leasedId = leased?.root.id ?? prev?.root
  const wantedFalse = leased !== undefined && leased.root.goal_vector === undefined && leased.rows.filter((r) => typeof r.wanted === "boolean" && worksOn(leased.root, leased.rows)(r)).sort(bySeq).at(-1)?.wanted === false
  const hasChained = prev !== undefined && options.some((o) => o.root === leasedId && o.cand.frontier !== undefined), preempt = anyOverdue || options.some((o) => o.cand.rhythm === true)
  const valid = prev !== undefined && leasedId !== undefined && (prev.remaining > 0 || hasChained) && (prev.ticksUsed ?? 0) < sliceHops * 2 && sliceHops > 1 && !preempt && !wantedFalse && options.some((o) => o.root === leasedId && o.cand.kind !== SHAPE.WAIT_FOR)
  return { ...(valid ? { activeLease: leasedId } : {}), seenPersonMaxSeq: personMaxSeq }
}
const SCALE = 2 ** 30, postMean = (p: Post): number => p.alpha + p.beta > 0 ? p.alpha / (p.alpha + p.beta) : 0.5
const logicalMoveKey = (o: { cand?: Cand }, j: number): string => o.cand?.kind === SHAPE.PRODUCE && typeof o.cand.pointer?.via_ref === "string" ? `produce:${String(o.cand.pointer.type ?? "")}:${String(o.cand.pointer.variant ?? "")}` : o.cand?.kind === SHAPE.CALL && typeof o.cand.vessel_id === "string" ? `call:${String(o.cand.pointer?.type ?? o.cand.id.slice(5).split("@")[0])}` : `idx:${j}`
export const goalVectorOf = (root: Row | undefined, shared?: Row[]): Record<string, number> => {
  if (root === undefined) return {}; if (typeof root.goal_vector === "object" && root.goal_vector !== null && !Array.isArray(root.goal_vector)) return root.goal_vector as Record<string, number>
  const g: Record<string, number> = {}; if (root.shape === "gap" || root.role === SHAPE.DETECTOR) g.gapObservation = 1
  const outSchema = (shared ?? []).filter((r) => r.shape === SHAPE.SHAPE_SCHEMA && r.role === SHAPE.OWNER && String(r.target) === SHAPE.OUTCOME && !r.variant).sort(bySeq).at(-1)
  for (const e of [outSchema?.evidence ?? []].flat()) { const sh = typeof e === "object" && e !== null ? (e as { shape?: unknown }).shape : undefined; if (typeof sh === "string" && sh !== "") g[sh] = 1 }
  if (Object.keys(g).length === 0 && (root.role === SHAPE.PERSON || root.role === "operator")) g.answer = 1
  const cons = declaredConsumes(), ans = declaredAnswers()
  if (cons) for (let hop = 0; hop < 2; hop++) for (const [tool, list] of Object.entries(cons)) { const outW = g[ans[tool] ?? ""]; if (outW !== undefined) for (const c of list) if (Object.keys(c.binds).length > 0) g[c.shape] = Math.max(g[c.shape] ?? 0, outW * 0.6) }
  return g
}
export const boostsOf = (options: Array<{ root: string; out?: string[] }>, posts: Post[], roots?: Array<{ root: Row }>, shared?: Row[]): number[] | undefined => {
  if (roots === undefined || (!posts.some((p) => p.psi !== undefined) && !options.some((o) => (o.out?.length ?? 0) > 0))) return undefined
  const byRoot = new Map(roots.map(({ root }) => [root.id, root]))
  return options.map((o, idx) => { const psi = posts[idx]?.psi, decl = o.out ? new Set(o.out) : undefined; if (!psi && !decl) return 1; let dot = 0; for (const [k, w] of Object.entries(goalVectorOf(byRoot.get(o.root), shared))) dot += Math.max(psi?.[k] ?? 0, decl?.has(k) ? 1 : 0) * w; return 1 + Math.max(0, dot) })
}
export const choose = (seed: number, options: Array<{ root: string; cand?: Cand; out?: string[] }>, posts: Post[], w = 1, rootPosts?: Map<string, Post>, rootMetas?: Map<string, RootMeta>, leasedRoot?: string, rootsOrBoosts?: Array<{ root: Row }> | number[], shared?: Row[]): number => {
  const boosts = Array.isArray(rootsOrBoosts) && (rootsOrBoosts.length === 0 || typeof rootsOrBoosts[0] === "number") ? (rootsOrBoosts as number[]) : boostsOf(options, posts, rootsOrBoosts as Array<{ root: Row }> | undefined, shared)
  const roots = [...new Set(options.map((o) => o.root))]
  let root: string
  if (leasedRoot !== undefined && roots.includes(leasedRoot)) root = leasedRoot
  else { const weights = roots.map((r) => rootPriorityWeight(options, posts, r, w, rootPosts, rootMetas, boosts)); let x = (pick(seed, SCALE) / SCALE) * weights.reduce((a, b) => a + b, 0); root = roots.find((_, j) => (x -= weights[j]) < 0) ?? roots[roots.length - 1] }
  const its = options.flatMap((o, j) => (o.root === root ? [j] : [])), byMove = new Map<string, number[]>()
  for (const j of its) { const k = logicalMoveKey(options[j]!, j); byMove.set(k, [...(byMove.get(k) ?? []), j]) }
  const groups = [...byMove.values()], bOf = (idxs: number[]) => boosts ? idxs.map((j) => boosts[j] ?? 1) : undefined
  if (groups.length === its.length) return its[draw(seed, its.map((j) => posts[j]), bOf(its))]
  const reps = groups.map((g) => g.reduce((best, j) => { const mj = postMean(posts[j]) * (boosts?.[j] ?? 1), mb = postMean(posts[best]) * (boosts?.[best] ?? 1); return mj !== mb ? (mj > mb ? j : best) : (posts[j].alpha + posts[j].beta) < (posts[best].alpha + posts[best].beta) ? j : best }, g[0]))
  const win = groups[draw(seed, reps.map((j) => posts[j]), bOf(reps))]!
  return win.length === 1 ? win[0]! : win[draw((seed ^ 0x9e3779b9) >>> 0, win.map((j) => posts[j]), bOf(win))]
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
    posts: post.posts.map((p) => ({ alpha: p.alpha, beta: p.beta, ...(typeof p.from === "string" ? { from: p.from } : {}) })),
    posts_seq: post.at_seq, seed, a: a.id, ...(a.from ? { from: a.from } : {}), ...(a.frontier ? { frontier: a.frontier } : {}), ...(a.vessel_id ? { vessel_id: a.vessel_id } : {}), cell: options[i].cell, context, cell_scheme: "reads", root,
    ...(options[i].rootCell ? { root_cell: options[i].rootCell } : {}), ...(leasedRoot && root === leasedRoot ? { leased_root: leasedRoot } : {}), pool_refs: [root], ...(a.consumed_refs && a.consumed_refs.length > 0 ? { input_refs: [...new Set([root, ...a.consumed_refs])] } : {}), timing,
  }
}
export const UNREAD: Record<string, string[]> = { [SHAPE.SELECTION]: ["cands", "posts", "timing"] }
type Clock = { rows?: number; ms?: number; ends?: number }
const bySeq = (a: Row, b: Row): number => a.seq - b.seq
const stallClock = (shared: Row[]): Clock => {
  const newest = (f: (r: Row) => boolean): Row | undefined => shared.filter((r) => r.role === SHAPE.OWNER && f(r)).sort(bySeq).at(-1)
  const rule = newest((r) => r.shape === SHAPE.STALL_RULE), rhythm = newest((r) => r.shape === SHAPE.RHYTHM && r.target === SHAPE.STALL)
  const n = Number(rule?.after_rows), ms = typeof rhythm?.every_ms === "number" ? rhythm.every_ms : Number.NaN, s = rule?.ends_after, live = rule !== undefined && rule.retired !== true
  return { ...(live && Number.isInteger(n) && n >= 1 ? { rows: n } : {}), ...(live && typeof s === "number" && Number.isInteger(s) && s >= 1 ? { ends: s } : {}), ...(rhythm !== undefined && rhythm.retired !== true && Number.isFinite(ms) && ms >= 1 ? { ms } : {}) }
}
const said = (r: Row): boolean => r.shape === SHAPE.FAILURE && r.role === SHAPE.WALK && r.kind === SHAPE.STALL && r.selection_ref === undefined, ended = (r: Row): boolean => r.shape === SHAPE.FAILURE && r.role === SHAPE.WALK && r.ends === SHAPE.STALL
export const openCapsOf = (shared: Row[], roots: Array<{ root: Row }>): string[] => [...new Set(roots.map(({ root: g }) => g.shape === "gap" && g.status === "open" && typeof g.unserved === "string" && g.unserved !== "" && !shared.some((x) => x.seq > g.seq && x.role === SHAPE.DETECTOR && x.served === g.unserved) ? g.unserved : "").filter(Boolean))]
export const unmatchedUnservedOf = (shared: Row[], root: Row, all: Row[], openCaps: string[] = []): string | undefined => {
  const vocab = declaredInputs(), mine = all.filter(worksOn(root, all)), f = mine.filter((r) => r.shape === SHAPE.FAILURE && r.role === SHAPE.WALK && r.kind === undefined && r.waits_for !== "person" && typeof r.unserved === "string" && r.unserved !== "" && r.unserved !== "llm_completion").sort(bySeq).findLast((r) => !(r.unserved === r.call && vocab && r.unserved in vocab) && ![...shared, ...all].some((x) => x.seq > r.seq && x.role === SHAPE.DETECTOR && x.served === r.unserved))
  return f !== undefined ? String(f.unserved) : root.unserved === undefined ? openCaps.find((c) => mine.some((r) => r.shape === SHAPE.REQUEST && typeof r.none === "string" && r.none.includes(c))) : undefined
}
const stallOf = (shared: Row[], root: Row, all: Row[], c: Clock, openCaps: string[] = []): { base: Row; said: Row[]; ends?: number; from?: Row } => {
  const rows = all.filter(worksOn(root, all)), answers = new Set<string>(); let stalled = false, row = root
  if (unmatchedUnservedOf(shared, root, all, openCaps) !== undefined) return { base: row, said: [] }
  for (const r of [...rows].sort(bySeq)) {
    if (said(r)) { stalled = true; continue } else if (ended(r)) continue
    const under = r.shape === SHAPE.SELECTION ? r.id : String(r.selection_ref)
    if (r.shape === SHAPE.SELECTION && stalled && String(r.a).startsWith(`${SHAPE.PRODUCE}/`)) answers.add(r.id)
    if (answers.has(under)) { answers.add(`req:${r.id}`); continue }
    if (r.role === SHAPE.WALK && r.selection_ref === undefined && typeof r.request_ref === "string" && answers.has(`req:${r.request_ref}`)) continue
    if (r.seq > row.seq) row = r; stalled = false
  }
  const end = rows.filter((r) => ended(r) && r.seq > row.seq).sort(bySeq).at(-1)
  const wake = end === undefined ? undefined : [...shared, ...rows].filter((x) => x.shape === SHAPE.INFRA_WINDOW && x.role === SHAPE.OWNER && x.seq > end.seq && installsRepoOrWalk([x], root.repo)).sort(bySeq).at(-1)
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
  const c = stallClock(shared); if (c.rows === undefined && c.ms === undefined) return []
  const moving = new Set(options.map((o) => o.root)), oc = openCapsOf(shared, roots), out: Array<Record<string, unknown>> = []
  for (const { root, rows } of roots.filter(({ root }) => !moving.has(root.id))) {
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
  const arm = String(armRow.arm), asOf = Number(armRow.as_of_seq), epCache = new Map<string, Row[]>(), choiceCache = new Map<string, ChoiceEntry>(), inFlight = new Map<string, Promise<void>>(), leases = new Map<string, RootLease>()
  let head: number | undefined, reread = false, epSeq = 0, maxSlots = 1
  while (!stopped()) {
    if (inFlight.size >= maxSlots) { await Promise.race(inFlight.values()); continue }
    const ms = (t0: number) => Math.round(performance.now() - t0); let epReads = 0, postReads = 0; const t0 = performance.now()
    const read = await readUntil(() => { epReads++; return loopCall(SHAPE.RECORD_READ, { episode: VESSEL_ID, roots: "all", omit: UNREAD, arm: "beside", after_seq: epSeq }) }, isEpisodes, "episodes")
    if (read === undefined) break
    const episodesMs = ms(t0), merged = mergeEpisodes(epCache, asEpisodes(read)), { shared, roots } = merged; maxSlots = maxSlotsOf(shared)
    if (typeof merged.at_seq === "number") epSeq = merged.at_seq; for (const id of choiceCache.keys()) if (!epCache.has(id)) choiceCache.delete(id)
    const openCaps = openCapsOf(shared, roots), freeRoots = inFlight.size > 0 ? roots.filter((ep) => ep.root.shape === SHAPE.ARM || !inFlight.has(conflictKey(ep))) : roots, t1 = performance.now(), held: Held = { moving: new Set(), still: [] }, now = Date.now()
    const options = await choices(shared, freeRoots, now, await shapeAnswers(), armRow, head, held, choiceCache, openCaps), choicesMs = ms(t1)
    let wrote = 0; if (!reread) for (const h of held.still) wrote += await recordSkipped(h.pool, h.skipped, undefined, h.root); if ((reread = wrote > 0)) continue
    if (inFlight.size > 0 && options.every((o) => o.cand.kind === SHAPE.WAIT_FOR)) { await Promise.race(inFlight.values()); continue }
    const cells = options.map((o) => o.cell), rootCells = freeRoots.length > 1 ? [...new Set(options.map((o) => o.rootCell).filter((x): x is string => typeof x === "string"))] : [], askCells = rootCells.length > 0 ? [...cells, ...rootCells] : cells, t2 = performance.now()
    const raw = (await readUntil(() => { postReads++; return loopCall(SHAPE.POSTERIOR, { cells: askCells, as_of_seq: asOf, psi: true }) }, isPosterior(askCells.length), "posterior")) as { at_seq: number; posts: Post[] } | undefined
    if (raw === undefined) break
    const allPosts = pickRootPosts(raw), post = { at_seq: raw.at_seq, posts: allPosts.slice(0, cells.length) }; head = post.at_seq; let rootPosts: Map<string, Post> | undefined
    if (rootCells.length > 0) { const byCell = new Map(rootCells.map((rc, idx) => [rc, allPosts[cells.length + idx]])); rootPosts = new Map<string, Post>(); for (const o of options) if (o.rootCell && !rootPosts.has(o.root) && byCell.has(o.rootCell)) rootPosts.set(o.root, byCell.get(o.rootCell)!) }
    const posteriorMs = ms(t2), rootMetas = new Map<string, RootMeta>(), blockedCap = new Map<string, number>()
    for (const { root, rows } of roots) { const u = unmatchedUnservedOf(shared, root, rows, openCaps); if (u) blockedCap.set(u, (blockedCap.get(u) ?? 0) + 1) }
    for (const { root, rows } of roots) { const m = typeof root.meta === "object" && root.meta !== null ? (root.meta as Record<string, unknown>) : undefined, mc = Number(root.count ?? root.root_count ?? m?.count ?? m?.distinct_roots ?? 0), hasGv = typeof root.goal_vector === "object" && root.goal_vector !== null, woke = shared.some((x) => x.role === SHAPE.DETECTOR && typeof x.served === "string" && rows.some((r) => r.seq < x.seq && (r.unserved === x.served || (typeof r.none === "string" && r.none.includes(x.served))))), ub = (typeof root.unserved === "string" ? (blockedCap.get(root.unserved) ?? 0) : 0) + (woke ? 4 : hasGv ? 2 : 0); rootMetas.set(root.id, { role: String(root.role), ...(typeof root.category === "string" ? { category: root.category } : {}), ...(ub > 0 ? { unblocks: ub } : {}), demandCount: (Number.isFinite(mc) ? mc : 0) + ub * 4 + (Array.isArray(root.input_refs) ? root.input_refs.length : 0) + rows.filter((x) => x.shape === root.shape && x.id !== root.id).length, remSteps: hasGv ? 1 : 2 }) }
    const sliceHops = sliceHopsOf(shared); let leaseKey: string | undefined, leaseState: { activeLease?: string; seenPersonMaxSeq: number } = nextLeaseState(undefined, freeRoots, options, sliceHops, now)
    for (const [k, l] of leases) { if (inFlight.has(k)) continue; const st = nextLeaseState(l, freeRoots, options, sliceHops, now); if (st.activeLease) { leaseKey = k; leaseState = st; break } }
    const t3 = performance.now(), { i, row } = drawn(arm, shared, options, post, Date.now() >>> 0, { episodes_ms: episodesMs, episodes_reads: epReads, choices_ms: choicesMs, posterior_ms: posteriorMs, posterior_reads: postReads, cands: options.length, cells: new Set(cells).size }, t3, { rootPosts, rootMetas, leasedRoot: leaseState.activeLease, roots: freeRoots })
    const { cand: a, pool, skipped } = options[i], chosenRoot = options[i].root, chosenEp = roots.find((ep) => ep.root.id === chosenRoot), cKey = chosenEp ? conflictKey(chosenEp) : "root:" + chosenRoot, prevLease = leaseKey === cKey ? leases.get(cKey) : undefined, sameLease = leaseState.activeLease === chosenRoot && prevLease !== undefined, sel = await writeRow(row); if (leaseKey && leaseKey !== cKey) leases.delete(leaseKey)
    await recordSkipped(pool, skipped, sel); for (const st of tickStalls(shared, roots, [...options, ...roots.filter((ep) => inFlight.has(conflictKey(ep))).map((ep) => ({ root: ep.root.id }))], held, Number(sel.seq), now)) await writeRow(st)
    const run = async () => { const r = await execute(a, sel, pool.map((x) => x.id)), rem = Math.max(0, r.transientCalleeFailure ? (sameLease ? prevLease!.remaining : sliceHops) : (sameLease ? prevLease!.remaining - 1 : sliceHops - 1)), tk = sameLease ? (prevLease!.ticksUsed ?? 0) + 1 : 1; if (sliceHops > 1 && tk < sliceHops * 2 && a.kind !== SHAPE.WAIT_FOR && chosenRoot !== armRow.id && a.rhythm !== true) leases.set(cKey, { root: chosenRoot, ...(isGapId(chosenEp?.root.gap_id) ? { gapId: chosenEp!.root.gap_id } : {}), remaining: rem, ticksUsed: tk, seenPersonMaxSeq: leaseState.seenPersonMaxSeq }); else leases.delete(cKey) }
    if (maxSlots <= 1 || a.kind === SHAPE.WAIT_FOR) await run(); else { const t = run().finally(() => { inFlight.delete(cKey) }); inFlight.set(cKey, t) }
  }
  await Promise.allSettled(inFlight.values())
}
