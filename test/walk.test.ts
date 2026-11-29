// SPDX-License-Identifier: MIT
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import { draw } from "../src/draw"
import { type Fake, exitsNaming, fake, freePort, healthy, run, until } from "./harness"

const NODE_KEY = "node-key-for-test"

// The declared vocabulary is read per pass and kept (calls.ts): forgotten after each test, so none leaks into the next
// (calls.ts reads its environment when loaded, so only once a test has set it).
afterEach(async () => { if (process.env.WALK_VESSEL_ID) (await import("../src/calls")).forgetDeclaredInputs() })

describe("Thompson draw", () => {
  test("the same seed and posteriors give the same choice", () => {
    const posts = [{ alpha: 2, beta: 3 }, { alpha: 3, beta: 2 }, { alpha: 1, beta: 1 }]
    for (let seed = 1; seed < 50; seed++) expect(draw(seed, posts)).toBe(draw(seed, posts))
  })

  test("a posterior far ahead is chosen", () => {
    const posts = [{ alpha: 1, beta: 1000 }, { alpha: 1000, beta: 1 }]
    for (let seed = 1; seed < 50; seed++) expect(draw(seed, posts)).toBe(1)
  })
})

describe("choosing among roots", () => {
  beforeAll(() => {
    Object.assign(process.env, {
      WALK_VESSEL_ID: "walk-test", WALK_PORT: "1", DISCOVERY_URL: "http://discovery.test",
      WALK_ENDPOINT: "http://walk.test", METABOB_API_KEY: NODE_KEY,
    })
  })

  test("[MUST-FAIL] a root with one weak move is drawn about as often as one with many strong moves", async () => {
    const { choose } = await import("../src/loop")
    // A: eight moves that have done well; B: a gap root's one move that has not yet been credited
    const options = [...Array.from({ length: 8 }, () => ({ root: "A" })), { root: "B" }]
    const posts = [...Array.from({ length: 8 }, () => ({ alpha: 20, beta: 5 })), { alpha: 1, beta: 30 }]
    let b = 0
    for (let seed = 1; seed <= 400; seed++) if (options[choose(seed, options, posts)].root === "B") b++
    expect(b).toBeGreaterThan(140)
    expect(b).toBeLessThan(260)
  })

  test("within a root the posterior still decides, and the same seed gives the same choice (a guard)", async () => {
    const { choose } = await import("../src/loop")
    const options = [{ root: "A" }, { root: "A" }]
    const posts = [{ alpha: 1, beta: 50 }, { alpha: 50, beta: 1 }]
    for (let seed = 1; seed < 50; seed++) {
      expect(choose(seed, options, posts)).toBe(1)
      expect(choose(seed, options, posts)).toBe(choose(seed, options, posts))
    }
  })
})

describe("candidates", () => {
  const served = new Set(["answer", "fileContent", "outcome", "due"])
  const asked: Array<Record<string, unknown>> = []
  let applicable: (pool: any[], skipped?: any, now?: number, opts?: any, answers?: Record<string, string>) => Promise<Array<{ id: string; kind: string; pointer: Record<string, unknown> }>>
  const realFetch = globalThis.fetch

  afterAll(() => {
    globalThis.fetch = realFetch
  })

  beforeAll(async () => {
    Object.assign(process.env, {
      WALK_VESSEL_ID: "walk-test", WALK_PORT: "1", DISCOVERY_URL: "http://discovery.test",
      WALK_ENDPOINT: "http://walk.test", METABOB_API_KEY: NODE_KEY,
    })
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, unknown> }
      asked.push(pointer)
      const vessels = served.has(String(pointer.shape)) ? [{ vesselId: "producer-x", endpoint: "http://producer.test" }] : []
      return Response.json({ content: { vessels } })
    }) as unknown as typeof fetch
    applicable = (await import("../src/applicable")).applicable
  })

  const pool = [
    { shape: "world_changed", id: "w1", seq: 1 },
    { shape: "shape_schema", id: "s1", seq: 2, target: "answer", inputs: ["world_changed"] },
    { shape: "shape_schema", id: "s2", seq: 3, target: "nobody_serves_this", inputs: ["world_changed"] },
    { shape: "channel", id: "ch1", seq: 4, calls: [] },
    { shape: "request", id: "q1", seq: 5, pointer: { type: "fileContent", path: "README.md" } },
    { shape: "request", id: "q2", seq: 6, pointer: { type: "unserved_shape" } },
  ]

  describe("a move's cell is the move in what it reads", () => {
    const now = Date.parse("2026-01-01T12:00:00Z")
    const ask = { shape: "world_changed", id: "w1", seq: 1, role: "person", writer: "kid-p", t: "2026-01-01T11:59:30Z" }
    const sch = { shape: "shape_schema", id: "s1", seq: 2, role: "owner", writer: "owner", target: "answer", inputs: ["world_changed"], context: ["fileContent"] }
    const ch = { shape: "channel", id: "ch1", seq: 3, role: "owner", writer: "owner", calls: [] }
    const req = { shape: "request", id: "q1", seq: 4, role: "described", writer: "described-x", pointer: { type: "fileContent", path: "README.md" } }
    const cellsOf = async (rows: any[]) => {
      const { choices } = await import("../src/loop")
      return Object.fromEntries((await choices([], [{ root: ask as any, rows }], now)).map((o) => [o.cand.id, o.cell]))
    }
    test("[MUST-FAIL] a shape the move does not read (an owner's new row kind, a requires row) never changes its cell", async () => {
      const before = await cellsOf([ask, sch, ch, req])
      const repo = { shape: "repository", id: "rp1", seq: 5, role: "owner", writer: "owner", repo: "x", units: [], roles: [], retired: false }
      const needs = { shape: "requires", id: "rq1", seq: 6, role: "owner", writer: "owner", for: "fileContent", needs: "world_changed" }
      const after = await cellsOf([ask, sch, ch, req, repo, needs])
      expect(before["produce/answer/ch1"]).toBe("produce/answer/ch1|world_changed,asker:person,age:0")
      expect(before["call/fileContent"]).toBe("call/fileContent|request,asker:person,age:0")
      expect(after["produce/answer/ch1"]).toBe(before["produce/answer/ch1"])
      expect(after["call/fileContent"]).toBe(before["call/fileContent"])
    })
    test("[MUST-FAIL] the first row of a shape the move reads is a new situation: its cell changes", async () => {
      const read = { shape: "fileContent", id: "f1", seq: 5, role: "walk", writer: "local-tools-x", path: "README.md", content: "x" }
      const after = await cellsOf([ask, sch, ch, req, read])
      expect(after["produce/answer/ch1"]).toBe("produce/answer/ch1|fileContent,world_changed,asker:person,age:0")
    })
    test("[MUST-FAIL] a wait reads nothing: its cell is the asker and the age only", async () => {
      const arm = { shape: "arm", id: "arm1", seq: 7, role: "owner", writer: "owner", arm: "treated" }
      const repo = { shape: "repository", id: "rp1", seq: 8, role: "owner", writer: "owner", repo: "x" }
      // Nothing else to do on the root (no schema, no request), so the wait is the move offered.
      const cells = await cellsOf([ask, arm, repo])
      expect(cells["wait-for"]).toBe("wait-for|asker:person,age:0")
    })
  })

  test("ids name the choice by shape and channel, never by a vessel or an address", async () => {
    const ids = (await applicable(pool)).map((c) => c.id)
    expect(ids).toContain("produce/answer/ch1")
    expect(ids).toContain("call/fileContent")
    for (const id of ids) {
      expect(id).not.toContain("producer-x")
      expect(id).not.toContain("http")
    }
  })

  test("a shape with no producer gives no candidate", async () => {
    const ids = (await applicable(pool)).map((c) => c.id)
    expect(ids.some((id) => id.includes("nobody_serves_this") && id.startsWith("produce/"))).toBe(false)
    expect(ids.some((id) => id.includes("unserved_shape"))).toBe(false)
  })

  test("an idle walk can always wait, and candidates carry no address", async () => {
    const cands = await applicable([...pool, { shape: "arm", id: "arm1", seq: 7, arm: "treated" }])
    expect(cands.map((c) => c.id)).toContain("wait-for")
    expect(JSON.stringify(cands)).not.toContain("http")
  })

  test("a schema written again offers its produce once, under the newest row's rules", async () => {
    const twice = [
      ...pool,
      { shape: "shape_schema", id: "s1-again", seq: 7, target: "answer", inputs: ["world_changed"] },
    ]
    expect((await applicable(twice)).map((c) => c.id).filter((id) => id === "produce/answer/ch1")).toEqual(["produce/answer/ch1"])
    const stricter = [
      ...pool,
      { shape: "shape_schema", id: "s1-newer", seq: 8, target: "answer", inputs: ["world_changed", "not_in_pool"] },
    ]
    expect((await applicable(stricter)).map((c) => c.id)).not.toContain("produce/answer/ch1")
  })

  test("[MUST-FAIL] a request answered by a call that ENDED is not called again; one whose call failed still is", async () => {
    const first = (await applicable(pool)).find((c) => c.id === "call/fileContent") as { from?: string } | undefined
    expect(first?.from).toBe("q1")
    const failed = [...pool,
      { shape: "selection", id: "sel-bad", seq: 7, from: "q1" },
      { shape: "failure", id: "f1", seq: 8, selection_ref: "sel-bad", status: 502 },
    ]
    expect((await applicable(failed)).map((c) => c.id)).toContain("call/fileContent")
    const answered = [...failed,
      { shape: "selection", id: "sel-ok", seq: 9, from: "q1" },
      { shape: "hop", id: "h1", seq: 10, phase: "ended", kind: "call", selection_ref: "sel-ok" },
    ]
    expect((await applicable(answered)).map((c) => c.id)).not.toContain("call/fileContent")
  })

  test("[MUST-FAIL] a template that calls a shape nothing serves is not run; one calling served shapes is", async () => {
    const sig = { in: ["world_changed"], out: ["answer"] }
    const templates = [...pool,
      { shape: "activity_template", id: "t-hop", seq: 7, sig, calls: [{ shape: "hop", pointer: {} }] },
      { shape: "activity_template", id: "t-ok", seq: 8, sig, calls: [{ shape: "fileContent", pointer: { path: "a" } }, { shape: "answer", pointer: { via_ref: "ch1" } }] },
    ]
    const ids = (await applicable(templates)).map((c) => c.id)
    expect(ids).toContain("run/t-ok")
    expect(ids).not.toContain("run/t-hop")
    const skipped: Array<{ id: string; unserved: string[] }> = []
    await (applicable as any)(templates, skipped)
    expect(skipped).toEqual([{ id: "t-hop", unserved: ["hop"] }])
  })

  test("[MUST-FAIL] while a request is open, a wait ends by the next of its deadlines records answers still ahead; with all passed, none is offered", async () => {
    const waits = async (rows: any[], dues?: number[]) => (await applicable(rows, [], Date.now(), dues === undefined ? {} : { dues })).filter((c) => c.kind === "wait-for")
    const soon = Date.now() + 600_000
    const later = Date.now() + 1_200_000
    const passed = Date.now() - 60_000
    const asked = [...pool, { shape: "world_changed", id: "w9", seq: 6, role: "person" }]
    const due = (id: string, seq: number, at: number) =>
      ({ shape: "due", id, seq, at, within_ms: 60_000, role: "described", input_refs: ["w9"] })
    expect(await waits(asked, [])).toEqual([])
    expect(await waits([...asked, due("d0", 7, passed)], [passed])).toEqual([])
    // the root is still open after a passed deadline only when its lapse was refused (records judges every deadline):
    // the next one ahead bounds the wait
    const reopened = await waits([...asked, due("d0", 7, passed), due("d2", 9, soon)], [passed, soon])
    expect(reopened.length).toBeGreaterThan(0)
    for (const c of reopened) expect(c.pointer.until).toBe(soon)
    // every deadline counts, so the soonest ahead bounds it, whatever order records lists them in
    const bounded = await waits([...asked, due("d1", 8, later), due("d2", 9, soon)], [later, soon])
    expect(bounded.length).toBeGreaterThan(0)
    for (const c of bounded) expect(c.pointer.until).toBe(soon)
    // which rows are deadlines is records' word, not the pool's: a due row records does not answer bounds nothing
    expect(await waits([...asked, due("d1", 8, later)], [])).toEqual([])
    expect(await waits([...asked, due("d1", 8, later)])).toEqual([])
    const idle = await waits([...pool, { shape: "arm", id: "arm1", seq: 7, arm: "treated" }])
    expect(idle.length).toBeGreaterThan(0)
    for (const c of idle) expect("until" in c.pointer).toBe(false)
  })

  test("[MUST-FAIL] the only wait is for the next person or owner row; none waits for a shape only the walk's own moves write", async () => {
    const waits = (await applicable([...pool, { shape: "arm", id: "arm1", seq: 7, arm: "treated" }])).filter((c) => c.kind === "wait-for")
    expect(waits.map((c) => c.id)).toEqual(["wait-for"])
    expect(waits[0].pointer.shapes).toEqual([])
  })

  test("[MUST-FAIL] no wait blind to new rows is offered: a deadline ahead bounds a wait-for, which also ends on a new row", async () => {
    const soon = Date.now() + 600_000
    const asker = { shape: "world_changed", id: "w9", seq: 6, role: "person" }
    const due = { shape: "due", id: "d2", seq: 9, at: soon, within_ms: 60_000, role: "described", input_refs: ["w9"] }
    const kinds = (await applicable([...pool, asker, due], [], Date.now(), { dues: [soon] })).map((c) => c.kind)
    expect(kinds).toContain("wait-for")
    expect(kinds).not.toContain("wait-until")
  })

  // Rows for the duplicate rule: a request, a channel, the walk's own hop, and owner schemas.
  const ask = { shape: "world_changed", id: "w1", seq: 1, role: "person" }
  const ch = { shape: "channel", id: "ch1", seq: 2, calls: [] }
  const hop = { shape: "hop", id: "h1", seq: 3, role: "walk" }
  const sch = (target: string, context: string[]) => ({ shape: "shape_schema", id: `s-${target}`, seq: 4, target, inputs: ["world_changed"], context })
  const a1 = { shape: "answer", id: "a1", seq: 5, role: "described", input_refs: ["w1", "h1"] }
  const d1 = { shape: "due", id: "d1", seq: 6, role: "described", input_refs: ["w1"] }
  const o1 = { shape: "outcome", id: "o1", seq: 7, role: "described", input_refs: ["w1", "a1"], evidence_refs: ["a1"] }
  const ids = async (rows: any[]) => (await applicable(rows)).map((c) => c.id)

  test("[MUST-FAIL] an answer the walk graded r 1 from only what it saw is not produced again; a grade with more counts", async () => {
    const s = sch("answer", [])
    const mine = { shape: "answer", id: "a1", seq: 5, role: "described", input_refs: ["w1"] }
    const self1 = { shape: "outcome", id: "o1", seq: 6, role: "described", r: 1, input_refs: ["w1", "a1"], evidence_refs: ["a1"] }
    expect(await ids([ask, ch, s, mine, self1])).not.toContain("produce/answer/ch1")
    // an r 1 that also read something the answer never saw is a grade with information: another answer may be produced
    const extra = { shape: "fileContent", id: "fc1", seq: 6, role: "described" }
    const informed = { ...self1, input_refs: ["w1", "a1", "fc1"] }
    expect(await ids([ask, ch, s, mine, extra, informed])).toContain("produce/answer/ch1")
    // a self r 0 asks for another try, and a person's verdict always counts
    expect(await ids([ask, ch, s, mine, { ...self1, r: 0 }])).toContain("produce/answer/ch1")
    expect(await ids([ask, ch, s, mine, { ...self1, role: "person", input_refs: ["a1"] }])).toContain("produce/answer/ch1")
  })

  test("[MUST-FAIL] a row the walk recorded from a tool's answer is an input like any other: a new one offers the produce again", async () => {
    const s = { shape: "shape_schema", id: "s-v", seq: 4, target: "answer", inputs: ["world_changed", "gitDiff"] }
    const d1 = { shape: "gitDiff", id: "g1", seq: 5, role: "walk", tree: "t1" }
    const made = { shape: "answer", id: "v1", seq: 6, role: "described", input_refs: ["w1", "g1"] }
    expect(await ids([ask, ch, s, d1, made])).not.toContain("produce/answer/ch1")
    const d2 = { shape: "gitDiff", id: "g2", seq: 7, role: "walk", tree: "t2" }
    expect(await ids([ask, ch, s, d1, made, d2])).toContain("produce/answer/ch1")
  })

  test("[MUST-FAIL] a call that ended is new information: a schema reading hops is offered again, once per result", async () => {
    const s = sch("answer", ["hop"])
    const a1 = { shape: "answer", id: "a1", seq: 5, role: "described", input_refs: ["w1"] }
    const h1 = { shape: "hop", id: "h1", seq: 6, role: "walk", phase: "ended", kind: "call", selection_ref: "x" }
    expect(await ids([ask, ch, s, a1])).not.toContain("produce/answer/ch1")
    expect(await ids([ask, ch, s, a1, h1])).toContain("produce/answer/ch1")
    // no churn: once a2 is made over that result, nothing is offered until the next call ends
    const a2 = { shape: "answer", id: "a2", seq: 7, role: "described", input_refs: ["w1", "h1"] }
    expect(await ids([ask, ch, s, a1, h1, a2])).not.toContain("produce/answer/ch1")
    const h2 = { ...h1, id: "h2", seq: 8, kind: "run" }
    expect(await ids([ask, ch, s, a1, h1, a2, h2])).toContain("produce/answer/ch1")
  })

  test("a started hop, a wait, a produce or a failure brings nothing new (guards against widening)", async () => {
    const s = sch("answer", ["hop", "failure"])
    const a1 = { shape: "answer", id: "a1", seq: 5, role: "described", input_refs: ["w1"] }
    const hop = (id: string, f: Record<string, unknown>) => ({ shape: "hop", id, seq: 6, role: "walk", selection_ref: "x", ...f })
    for (const quiet of [
      hop("hs", { phase: "started", kind: "call" }), hop("hw", { phase: "ended", kind: "wait-for" }),
      hop("hp", { phase: "ended", kind: "produce" }), { shape: "failure", id: "f1", seq: 6, role: "walk", status: 422, selection_ref: "x" },
    ]) expect(await ids([ask, ch, s, a1, quiet])).not.toContain("produce/answer/ch1")
  })

  test("[MUST-FAIL] a call whose failure records stamped as blaming the request settles it; any other failure leaves it callable", async () => {
    const failed = (f: Record<string, unknown>) => [...pool,
      { shape: "selection", id: "sel-1", seq: 7, role: "walk", a: "call/fileContent", from: "q1" },
      { shape: "failure", id: "f1", seq: 8, role: "walk", selection_ref: "sel-1", body: "old_string not found. The closest real text is ...", ...f },
    ]
    const callable = async (f: Record<string, unknown>) => (await applicable(failed(f))).map((c) => c.id).includes("call/fileContent")
    expect(await callable({ status: 200, blames: "request" })).toBe(false)
    expect(await callable({ status: 422, blames: "request" })).toBe(false)
    expect(await callable({ status: 503, blames: "callee" })).toBe(true)
    // the walk decides nothing from a status: a refusal records did not stamp leaves the request callable
    for (const status of [200, 422]) expect(await callable({ status })).toBe(true)
  })

  test("[MUST-FAIL] a call whose failure blames the request is new information: a schema reading failures is offered again", async () => {
    // the producer's earlier row over the same rows (an answer here; the fake discovery serves it) makes it pending
    const s = sch("answer", ["hop", "failure"])
    const r1 = { shape: "answer", id: "r1", seq: 5, role: "described", input_refs: ["w1"] }
    const sel = { shape: "selection", id: "sel-1", seq: 6, role: "walk", a: "call/fs_edit", from: "q9" }
    const f = (blames: string) => ({ shape: "failure", id: "f1", seq: 7, role: "walk", selection_ref: "sel-1", status: 200, blames, body: "old_string not found" })
    expect(await ids([ask, ch, s, r1, sel])).not.toContain("produce/answer/ch1")
    expect(await ids([ask, ch, s, r1, sel, f("request")])).toContain("produce/answer/ch1")
    // a failure blaming the callee brings no new fact: the same request is simply called again
    expect(await ids([ask, ch, s, r1, sel, f("callee")])).not.toContain("produce/answer/ch1")
    // a produce's own refusal is not a call's answer, and stays as it was
    const psel = { ...sel, a: "produce/answer/ch1" }
    expect(await ids([ask, ch, s, r1, psel, f("request")])).not.toContain("produce/answer/ch1")
  })

  test("[MUST-FAIL] a context entry {shape, where} is read by its shape: a new ended call hop is new information, a produce hop is not", async () => {
    const s = { ...sch("answer", []), context: [{ shape: "hop", where: { phase: "ended", kind: ["call", "run"] } }] }
    const ended = (id: string, seq: number, kind: string) => ({ shape: "hop", id, seq, role: "walk", phase: "ended", kind, call_id: id, output: { text: id } })
    const r1 = { shape: "answer", id: "r1", seq: 6, role: "described", input_refs: ["w1", "he1"] }
    expect(await ids([ask, ch, s, ended("he1", 5, "call"), r1])).not.toContain("produce/answer/ch1")
    expect(await ids([ask, ch, s, ended("he1", 5, "call"), r1, ended("he2", 7, "call")])).toContain("produce/answer/ch1")
    expect(await ids([ask, ch, s, ended("he1", 5, "call"), r1, ended("hp1", 7, "produce")])).not.toContain("produce/answer/ch1")
  })

  test("[MUST-FAIL] a produce refused by its schema is not held: refused three times over the same rows, it is still offered", async () => {
    // the USER: "Fact + debit, no hold": how often is a fact on request_acts; each refusal is debited by records
    const s = sch("answer", [])
    const sel = (n: number) => ({ shape: "selection", id: `sel${n}`, seq: 4 + 2 * n, role: "walk", a: "produce/answer/ch1", pool_refs: ["w1", "ch1", "s-answer"] })
    const refused = (n: number) => ({ shape: "failure", id: `f${n}`, seq: 5 + 2 * n, role: "walk", status: 422, refused: "schema", selection_ref: `sel${n}` })
    expect(await ids([ask, ch, s, sel(1), refused(1)])).toContain("produce/answer/ch1")
    expect(await ids([ask, ch, s, sel(1), refused(1), sel(2), refused(2), sel(3), refused(3)])).toContain("produce/answer/ch1")
  })

  test("[MUST-FAIL] a selection keeps the key of what its produce saw: short whatever the pool, and a refused produce over it is still offered", async () => {
    // the produce sees more than its root: an ended call hop is context, so its key is not the key of the root alone
    const s = { ...sch("answer", []), context: ["hop"] }
    const he = { shape: "hop", id: "he1", seq: 4, role: "walk", phase: "ended", kind: "call", call_id: "he1", output: {} }
    const cand = (await applicable([ask, ch, s, he] as any)).find((c: any) => c.id === "produce/answer/ch1") as any
    expect(typeof cand?.seen_key).toBe("string")
    const sel = { shape: "selection", id: "sel1", seq: 5, role: "walk", a: "produce/answer/ch1", pool_refs: ["w1"], seen_key: cand.seen_key }
    const refused = { shape: "failure", id: "f1", seq: 6, role: "walk", status: 422, refused: "schema", selection_ref: "sel1" }
    const sel2 = { ...sel, id: "sel2", seq: 7 }
    const refused2 = { ...refused, id: "f2", seq: 8, selection_ref: "sel2" }
    expect(await ids([ask, ch, s, he, sel, refused, sel2, refused2])).toContain("produce/answer/ch1")
    // the stored key is short whatever the pool: what a row carries does not grow with the episode
    expect(cand.seen_key.length).toBe(64)
  })

  test("[MUST-FAIL] a selection row holds its root, not the move's pool: its pool_refs and its size are the same for 10 rows or 1000", async () => {
    const { selectionRow } = await import("../src/loop")
    const rowFor = (n: number) => {
      const pool = Array.from({ length: n }, (_, k) => ({ shape: "hop", id: `h${k}`, seq: k + 1, role: "walk" }))
      const option = { cand: { id: "call/fs_read", kind: "call", pointer: {}, calls: [], t: "" }, pool: [ask, ...pool], context: ["asker:person"], cell: "call/fs_read|asker:person", skipped: [], root: "w1" }
      return selectionRow("treated", [option as any], { at_seq: 1, posts: [{ cell: option.cell, alpha: 1, beta: 1 } as any] }, 7, 0,
        { episodes_ms: 0, episodes_reads: 1, choices_ms: 0, posterior_ms: 0, posterior_reads: 1, draw_ms: 0, cands: 1, cells: 1 })
    }
    const small = rowFor(10)
    const large = rowFor(1000)
    expect(small.pool_refs).toEqual(["w1"])
    expect(large.pool_refs).toEqual(["w1"])
    expect(large.input_refs).toBeUndefined()
    expect(JSON.stringify(large).length).toBe(JSON.stringify(small).length)
  })

  test("[MUST-FAIL] a repeat answer or due for the same request waits for the first one's grade", async () => {
    expect(await ids([ask, ch, hop, sch("answer", ["hop"]), a1])).not.toContain("produce/answer/ch1")
    expect(await ids([ask, ch, sch("due", []), d1])).not.toContain("produce/due/ch1")
  })

  test("[MUST-FAIL] a request with no pointer declines: no call is offered for the root, and nothing throws", async () => {
    const asked = { shape: "request", id: "q1", seq: 5, role: "described", pointer: { type: "fileContent", path: "a" } }
    expect(await ids([...pool.filter((r) => r.shape !== "request"), asked])).toContain("call/fileContent")
    const decline = { shape: "request", id: "q2", seq: 6, role: "described", none: "the ask is answered" }
    expect((await ids([...pool.filter((r) => r.shape !== "request"), asked, decline])).filter((id) => id.startsWith("call/"))).toEqual([])
    const again = { ...asked, id: "q3", seq: 7 }
    expect(await ids([...pool.filter((r) => r.shape !== "request"), asked, decline, again])).toContain("call/fileContent")
  })

  test("[MUST-FAIL] a template calling a produced shape with no channel is not run; one naming a channel is", async () => {
    const s = sch("answer", [])
    const tpl = (id: string, pointer: Record<string, unknown>) =>
      ({ shape: "activity_template", id, seq: 8, role: "described", sig: { in: ["world_changed"], out: ["answer"] }, calls: [{ shape: "answer", pointer }] })
    const skipped: any[] = []
    const got = (await applicable([ask, ch, s, tpl("t-hollow", { id: "a9", text: "Hello" }), tpl("t-ok", { via_ref: "ch1" })], skipped)).map((c) => c.id)
    expect(got).not.toContain("run/t-hollow")
    expect(got).toContain("run/t-ok")
    expect(skipped).toEqual([{ id: "t-hollow", unserved: ["answer (no channel)"] }])
  })

  test("[MUST-FAIL] an earlier outcome does not block grading a new answer", async () => {
    const outcome = sch("outcome", ["answer", "due"])
    expect(await ids([ask, ch, outcome, a1, o1])).not.toContain("produce/outcome/ch1")
    const a2 = { shape: "answer", id: "a2", seq: 8, role: "described", input_refs: ["w1", "h1"] }
    expect(await ids([ask, ch, outcome, a1, o1, a2])).toContain("produce/outcome/ch1")
  })

  test("[MUST-FAIL] an earlier outcome does not block grading a due that has since appeared (a lapse)", async () => {
    expect(await ids([ask, ch, sch("outcome", ["answer", "due"]), a1, o1, d1])).toContain("produce/outcome/ch1")
  })

  test("[MUST-FAIL] a grade is not offered before there is something to judge: an answer, or a deadline that passed", async () => {
    // the outcome schema's context as the owner writes it
    const grade = sch("outcome", ["answer", "due", "hop"])
    const request = { shape: "request", id: "q9", seq: 5, role: "described", input_refs: ["w1"], pointer: { type: "git_status" } }
    expect(await ids([ask, ch, grade])).not.toContain("produce/outcome/ch1")
    // a described row the grade does not read as context (a request) is nothing to judge
    expect(await ids([ask, ch, grade, request])).not.toContain("produce/outcome/ch1")
    // nor is the producer's own deadline while it is still ahead, though the grade reads dues
    const ahead = { ...d1, within_ms: 60_000, at: Date.now() + 600_000 }
    expect(await ids([ask, ch, grade, ahead])).not.toContain("produce/outcome/ch1")
    expect(await ids([ask, ch, grade, ahead, a1])).toContain("produce/outcome/ch1")
    const passed = { ...d1, within_ms: 60_000, at: Date.now() - 60_000 }
    expect(await ids([ask, ch, grade, passed])).toContain("produce/outcome/ch1")
  })

  test("a produce of any other shape is offered as before, with nothing to judge (a guard)", async () => {
    expect(await ids([ask, ch, sch("answer", ["hop"])])).toContain("produce/answer/ch1")
  })

  test("[MUST-FAIL] a root records says no one awaits an answer on may wait unbounded, whatever its shape is called", async () => {
    const chan = { shape: "channel", id: "ch1", seq: 2, calls: [] }
    const waits = async (rows: any[], awaits?: boolean) =>
      (await applicable(rows, [], Date.now(), awaits === undefined ? {} : { awaits })).filter((c) => c.kind === "wait-for")
    const anyName = { shape: "zzz_unknown", id: "z1", seq: 1, role: "detector" }
    const idle = await waits([anyName, chan], false)
    expect(idle).toHaveLength(1)
    expect("until" in idle[0].pointer).toBe(false)
    // the walk knows no shape by name: a "gap" row records did not mark is an ordinary root, and so is one it says awaits
    const gap = { shape: "gap", id: "g1", seq: 1, role: "detector", gap_id: "x", status: "open" }
    expect(await waits([gap, chan])).toHaveLength(0)
    expect(await waits([gap, chan], true)).toHaveLength(0)
  })

  test("[MUST-FAIL] a schema's variant is another way to make the same shape: each is offered from its own inputs", async () => {
    const plain = { shape: "shape_schema", id: "s-plain", seq: 3, role: "owner", target: "answer", inputs: ["world_changed"] }
    const fromGap = { shape: "shape_schema", id: "s-gap", seq: 4, role: "owner", target: "answer", variant: "gap", inputs: ["gap"] }
    const gapRow = { shape: "gap", id: "g1", seq: 5, role: "detector", gap_id: "x", status: "open" }
    expect(await ids([ask, ch, plain, fromGap])).toEqual(expect.arrayContaining(["produce/answer/ch1"]))
    expect(await ids([ask, ch, plain, fromGap])).not.toContain("produce/answer/gap/ch1")
    const onGap = (await applicable([gapRow, ch, plain, fromGap] as any)).filter((c) => c.kind === "produce")
    expect(onGap.map((c) => c.id)).toEqual(["produce/answer/gap/ch1"])
    expect(onGap[0].pointer).toEqual({ type: "answer", shape: "answer", via_ref: "ch1", variant: "gap" })
  })

  test("an older schema row a newer one of the same variant superseded stays superseded, whatever its inputs (a guard)", async () => {
    const older = { shape: "shape_schema", id: "s-old", seq: 3, role: "owner", target: "answer", inputs: ["world_changed"] }
    const newer = { shape: "shape_schema", id: "s-new", seq: 4, role: "owner", target: "answer", inputs: ["world_changed", "nothing_here"] }
    expect(await ids([ask, ch, older, newer])).not.toContain("produce/answer/ch1")
  })

  test("[MUST-FAIL] a produce that saw the newest row of a latest_by input is not asked again while nothing newer comes", async () => {
    const schema = { shape: "shape_schema", id: "s1", seq: 3, target: "answer", inputs: ["gap", { shape: "gitDiff", latest_by: "shape" }] }
    const pool = [
      { shape: "gap", id: "g1", seq: 1, role: "detector", gap_id: "x", status: "open" },
      { shape: "channel", id: "ch1", seq: 2, calls: [] },
      schema,
      { shape: "gitDiff", id: "d-old", seq: 4, role: "walk", tree: "t1" },
      { shape: "gitDiff", id: "d-new", seq: 5, role: "walk", tree: "t2" },
      // the verdict described-shape wrote: shown the gap and the newest diff only, so it cites those
      { shape: "answer", id: "v1", seq: 6, role: "described", r: 0, input_refs: ["g1", "d-new"] },
    ]
    expect((await applicable(pool)).some((c) => c.id === "produce/answer/ch1")).toBe(false) // it saw what it would see now
    const newer = [...pool, { shape: "gitDiff", id: "d-3", seq: 7, role: "walk", tree: "t3" }]
    expect((await applicable(newer)).some((c) => c.id === "produce/answer/ch1")).toBe(true) // a newer diff: asked again
  })

  test("[MUST-FAIL] a root said to have sat with no move offers its producer again, once per stall row, if its schema reads failures", async () => {
    const pool = (context: unknown[]) => [
      { shape: "gap", id: "g1", seq: 1, role: "detector", gap_id: "x", status: "open" },
      { shape: "channel", id: "ch1", seq: 2, calls: [] },
      { shape: "shape_schema", id: "s1", seq: 3, target: "answer", inputs: ["gap"], context },
      { shape: "answer", id: "v1", seq: 4, role: "described", r: 0, input_refs: ["g1"] },
    ]
    const stall = { shape: "failure", id: "st1", seq: 5, role: "walk", kind: "stall", root: "g1", selections: 60, since_seq: 4, input_refs: ["g1"] }
    const offered = async (rows: any[]) => (await applicable(rows)).some((c) => c.id === "produce/answer/ch1")
    expect(await offered(pool(["failure"]))).toBe(false) // it saw what it would see now
    expect(await offered([...pool(["failure"]), stall])).toBe(true) // said to have sat: offered, and shown it
    // once: a produce that saw the stall row is not offered again over it
    expect(await offered([...pool(["failure"]), stall, { shape: "answer", id: "v2", seq: 6, role: "described", r: 0, input_refs: ["g1", "st1"] }])).toBe(false)
    // a schema that reads no failures, or only those a where it does not meet names, is not offered over it
    expect(await offered([...pool(["hop"]), stall])).toBe(false)
    expect(await offered([...pool([{ shape: "failure", where: { refused: "schema" } }]), stall])).toBe(false)
    // nor is any other failure the walk wrote on its own account
    expect(await offered([...pool(["failure"]), { ...stall, kind: "skip" }])).toBe(false)
  })

  test("[MUST-FAIL] an input named as {shape, …} is met by a row of its shape: the produce is offered", async () => {
    const pool = [
      { shape: "gap", id: "g1", seq: 1, role: "detector", gap_id: "x", status: "open" },
      { shape: "channel", id: "ch1", seq: 2, calls: [] },
      { shape: "shape_schema", id: "s1", seq: 3, target: "answer", inputs: ["gap", { shape: "gitDiff", latest_by: "shape" }] },
    ]
    expect((await applicable(pool)).some((c) => c.id === "produce/answer/ch1")).toBe(false) // no gitDiff yet
    const withDiff = [...pool, { shape: "gitDiff", id: "d1", seq: 4, role: "walk", tree: "t1" }]
    expect((await applicable(withDiff)).some((c) => c.id === "produce/answer/ch1")).toBe(true)
  })

  test("[MUST-FAIL] a call the owner preconditions is offered only once the root holds what it requires", async () => {
    const req = { shape: "requires", id: "rq1", seq: 7, role: "owner", for: "fileContent", needs: "change_wanted", where: { wanted: true } }
    const cw = (wanted: boolean) => ({ shape: "change_wanted", id: `cw-${wanted}`, seq: 8, role: "described", wanted, input_refs: ["w1"] })
    const calls = async (rows: any[]) => (await applicable(rows)).map((c) => c.id).filter((id) => id === "call/fileContent")
    expect(await calls([...pool])).toEqual(["call/fileContent"]) // no precondition: as before
    expect(await calls([...pool, req])).toEqual([])
    expect(await calls([...pool, req, cw(false)])).toEqual([])
    expect(await calls([...pool, req, cw(true)])).toEqual(["call/fileContent"])
  })

  test("[MUST-FAIL] several preconditions for one call are alternatives: any one met offers it", async () => {
    const wants = { shape: "requires", id: "rq1", seq: 7, role: "owner", for: "fileContent", needs: "change_wanted", where: { wanted: true } }
    const gapOpen = { shape: "requires", id: "rq2", seq: 8, role: "owner", for: "fileContent", needs: "gap", where: { status: "open" } }
    const gap = (status: string) => ({ shape: "gap", id: `g-${status}`, seq: 9, role: "detector", status })
    const calls = async (rows: any[]) => (await applicable(rows)).map((c) => c.id).filter((id) => id === "call/fileContent")
    expect(await calls([...pool, wants, gapOpen, gap("closed")])).toEqual([])
    expect(await calls([...pool, wants, gapOpen, gap("open")])).toEqual(["call/fileContent"])
  })

  test("[MUST-FAIL] a landing's wait follows what it needs to the call that makes it, from the owner's schemas and the vessels' declared answers", async () => {
    for (const x of ["request", "land_verdict", "git_land", "git_diff"]) served.add(x)
    const own = (x: Record<string, unknown>, seq: number) => ({ ...x, seq, role: "owner" })
    const rows: any[] = [
      { shape: "gap", id: "g1", seq: 1, role: "detector", gap_id: "G1", status: "open" },
      own({ shape: "channel", id: "ch1", calls: [] }, 2),
      own({ shape: "shape_schema", id: "slg", target: "land_verdict", variant: "gap", inputs: ["gap", "gitDiff"] }, 5),
      own({ shape: "requires", id: "q3", for: "git_land", needs: "land_verdict", where: { r: 1 }, latest_by: "tree" }, 8),
    ]
    const ask = { shape: "request", id: "a1", seq: 10, role: "described", pointer: { type: "git_land" }, input_refs: ["g1"] }
    const answers = { git_diff: "gitDiff", git_commit: "gitCommitResult" }
    const said = async (pool: any[], a: Record<string, string>) => {
      const skipped: any[] = []
      await (applicable as any)(pool, skipped, Date.now(), {}, a)
      return skipped.map((x) => x.unserved).flat()
    }
    // no diff yet: the landing waits for a verdict, made from a diff, which a git_diff call makes
    expect(await said([...rows, ask], answers)).toEqual([
      "git_land (requires land_verdict; land_verdict is made from gitDiff, not yet here; gitDiff comes from a git_diff call)",
    ])
    // the diff is here: only the verdict is missing, and nothing about a diff is said
    const diff = { shape: "gitDiff", id: "d1", seq: 11, role: "walk", tree: "t".repeat(40), input_refs: ["g1"] }
    expect(await said([...rows, diff, ask], answers)).toEqual(["git_land (requires land_verdict)"])
    // no declared answers: as before
    expect(await said([...rows, ask], {})).toEqual(["git_land (requires land_verdict; land_verdict is made from gitDiff, not yet here)"])
    // a verdict is here but not one that meets the need (an old tree's, r 0), and every input is here: the steps are still
    // named (qa, agf_va3szit3jjul: d929's refusals said only "requires land_verdict" while an old tree's verdict was here)
    const stale = { shape: "land_verdict", id: "v0", seq: 12, role: "described", r: 0, tree: "o".repeat(40), input_refs: ["g1", "d1"] }
    expect(await said([...rows, diff, stale, ask], answers)).toEqual([
      "git_land (requires land_verdict; land_verdict is made from gap, gitDiff (no land_verdict here meets what is required); r: required 1 ≠ land_verdict's 0)",
    ])
    // with no schema making the need, an old row of it here no longer hides the call that answers it (deployment)
    const noSchema = rows.filter((r: any) => !(r.shape === "shape_schema" && r.target === "land_verdict"))
    expect(await said([...noSchema, diff, stale, ask], { ...answers, judge_tree: "land_verdict" })).toEqual([
      "git_land (requires land_verdict; land_verdict comes from a judge_tree call; r: required 1 ≠ land_verdict's 0)",
    ])
  })

  test("[MUST-FAIL] the steps toward a need end, however the schemas and declared answers loop", async () => {
    for (const x of ["request", "git_land"]) served.add(x)
    const own = (x: Record<string, unknown>, seq: number) => ({ ...x, seq, role: "owner" })
    const rows: any[] = [
      { shape: "gap", id: "g1", seq: 1, role: "detector", gap_id: "G1", status: "open" },
      own({ shape: "shape_schema", id: "s1", target: "alpha", inputs: ["beta"] }, 2),
      own({ shape: "shape_schema", id: "s2", target: "beta", inputs: ["alpha"] }, 3),
      own({ shape: "requires", id: "q", for: "git_land", needs: "alpha" }, 4),
    ]
    const ask = { shape: "request", id: "a1", seq: 10, role: "described", pointer: { type: "git_land" }, input_refs: ["g1"] }
    const skipped: any[] = []
    await (applicable as any)([...rows, ask], skipped, Date.now(), {}, { make_alpha: "alpha", make_beta: "beta" })
    expect(skipped[0].unserved).toEqual(["git_land (requires alpha; alpha is made from beta, not yet here; beta is made from alpha, not yet here)"])
  })

  test("the walk names no shape a vessel serves: what a call answers is the vessels' to declare (a guard)", async () => {
    const { readFileSync } = await import("node:fs")
    const { join } = await import("node:path")
    for (const f of ["applicable.ts", "calls.ts", "loop.ts"]) {
      const src = readFileSync(join(import.meta.dir, "..", "src", f), "utf8")
      expect(src).not.toMatch(/["'`](git_diff|gitDiff|git_commit|land_verdict|git_land)["'`]/)
    }
  })

  test("[MUST-FAIL] on a gap, a landing waits for its verdict, and each wait names the next step: diff, then judge, then land", async () => {
    for (const x of ["request", "land_verdict", "git_land", "git_diff"]) served.add(x)
    const own = (x: Record<string, unknown>, seq: number) => ({ ...x, seq, role: "owner" })
    const rows: any[] = [
      { shape: "gap", id: "g1", seq: 1, role: "detector", gap_id: "G1", status: "open" },
      own({ shape: "channel", id: "ch1", calls: [] }, 2),
      own({ shape: "shape_schema", id: "sr", target: "request", variant: "gap", inputs: ["gap"], context: ["hop", "failure"] }, 3),
      own({ shape: "shape_schema", id: "sl", target: "land_verdict", inputs: ["world_changed", "gitDiff"] }, 4),
      own({ shape: "shape_schema", id: "slg", target: "land_verdict", variant: "gap", inputs: ["gap", "gitDiff"] }, 5),
      own({ shape: "requires", id: "q1", for: "git_land", needs: "change_wanted", where: { wanted: true } }, 6),
      own({ shape: "requires", id: "q2", for: "git_land", needs: "gap", where: { status: "open" }, latest_by: "gap_id" }, 7),
      own({ shape: "requires", id: "q3", for: "git_land", needs: "land_verdict", where: { r: 1 }, latest_by: "tree", group: "verdict" }, 8),
    ]
    const ask = (id: string, seq: number, type: string, refs: string[] = ["g1"]) =>
      ({ shape: "request", id, seq, role: "described", pointer: { type }, input_refs: refs })
    const go = async (pool: any[], skipped: any[] = []) => (await (applicable as any)(pool, skipped)).map((c: { id: string }) => c.id)
    // asked to land with no verdict: not called, and told what the landing waits for and what that is made from
    const s1: any[] = []
    const c1 = await go([...rows, ask("a1", 10, "git_land")], s1)
    expect(c1).not.toContain("call/git_land")
    expect(c1).not.toContain("produce/request/gap/ch1") // nothing new yet: the same request would be asked again
    expect(s1).toEqual([{ id: "a1", unserved: ["git_land (requires land_verdict; land_verdict is made from gitDiff, not yet here)"], of: "request" }])
    // the walk's row saying so is new information: the request is produced again, with the reason in view
    const skip = { shape: "failure", id: "f1", seq: 11, role: "walk", kind: "skip", request_ref: "a1", unserved: s1[0].unserved, selection_ref: "x", input_refs: ["x", "a1"] }
    expect(await go([...rows, ask("a1", 10, "git_land"), skip])).toContain("produce/request/gap/ch1")
    // asked for the diff: called; the diff in the root: the verdict is produced
    expect(await go([...rows, skip, ask("a2", 12, "git_diff", ["g1", "f1"])])).toContain("call/git_diff")
    const diff = { shape: "gitDiff", id: "d1", seq: 13, role: "walk", tree: "t".repeat(40), input_refs: ["g1"] }
    expect(await go([...rows, diff])).toContain("produce/land_verdict/gap/ch1")
    // a verdict at r 0 still holds the landing; at r 1 it is called
    const verdict = (r: number) => ({ shape: "land_verdict", id: `v${r}`, seq: 14, role: "described", tree: diff.tree, r, input_refs: ["g1", "d1"] })
    expect(await go([...rows, diff, verdict(0), ask("a3", 15, "git_land")])).not.toContain("call/git_land")
    expect(await go([...rows, diff, verdict(1), ask("a3", 15, "git_land")])).toContain("call/git_land")
  })

  test("[MUST-FAIL] a request held again for the same reason is not produced again: N held rows, one new request, not N", async () => {
    for (const x of ["request", "git_worktree"]) served.add(x)
    const own = (x: Record<string, unknown>, seq: number) => ({ ...x, seq, role: "owner" })
    const rows: any[] = [
      { shape: "gap", id: "g1", seq: 1, role: "detector", gap_id: "G1", status: "open" },
      own({ shape: "channel", id: "ch1", calls: [] }, 2),
      own({ shape: "shape_schema", id: "sr", target: "request", variant: "gap", inputs: ["gap"], context: ["hop", "failure"] }, 3),
      own({ shape: "requires", id: "q1", for: "git_worktree", needs: "change_wanted", where: { wanted: true } }, 4),
    ]
    const reason = ["git_worktree (requires change_wanted)"]
    const ask = (id: string, seq: number, refs: string[]) => ({ shape: "request", id, seq, role: "described", pointer: { type: "git_worktree" }, input_refs: refs })
    const skip = (id: string, seq: number, of: string, unserved = reason) =>
      ({ shape: "failure", id, seq, role: "walk", kind: "skip", request_ref: of, unserved, selection_ref: `s-${id}`, input_refs: [`s-${id}`, of] })
    const go = async (pool: any[]) => (await (applicable as any)(pool, [])).map((c: { id: string }) => c.id)
    // the first held row is the reason in view: the request is produced again over it, once
    expect(await go([...rows, ask("a1", 10, ["g1"]), skip("f1", 11, "a1")])).toContain("produce/request/gap/ch1")
    // that request is held again for the same reason: nothing new, so no third request
    const again = [...rows, ask("a1", 10, ["g1"]), skip("f1", 11, "a1"), ask("a2", 12, ["g1", "f1"]), skip("f2", 13, "a2")]
    expect(await go(again)).not.toContain("produce/request/gap/ch1")
    expect(await go([...again, ask("a3", 14, ["g1", "f1"]), skip("f3", 15, "a3")])).not.toContain("produce/request/gap/ch1")
    // a changed reason is new: the request is produced over it
    expect(await go([...again, skip("f4", 14, "a2", ["git_worktree (requires gap)"])])).toContain("produce/request/gap/ch1")
  })

  test("[MUST-FAIL] a call that brings back what it brought last time is no news: a held reason stays told, and a produce over it is not asked again", async () => {
    for (const x of ["request", "git_worktree", "git_diff"]) served.add(x)
    const own = (x: Record<string, unknown>, seq: number) => ({ ...x, seq, role: "owner" })
    const rows: any[] = [
      { shape: "gap", id: "g1", seq: 1, role: "detector", gap_id: "G1", status: "open" },
      own({ shape: "channel", id: "ch1", calls: [] }, 2),
      own({ shape: "shape_schema", id: "sr", target: "request", variant: "gap", inputs: ["gap"], context: ["hop", "failure", { shape: "gitDiff", latest_by: "shape" }] }, 3),
    ]
    const X = ["git_worktree (requires change_wanted)"]
    const ask = (id: string, seq: number, refs: string[]) => ({ shape: "request", id, seq, role: "described", pointer: { type: "git_worktree" }, input_refs: ["g1", ...refs] })
    const skip = (id: string, seq: number, of: string) =>
      ({ shape: "failure", id, seq, role: "walk", kind: "skip", request_ref: of, unserved: X, selection_ref: `s-${id}`, input_refs: [`s-${id}`, of] })
    // a git_diff call: its started hop names the type; the ended hop and the gitDiff row carry what came back
    const diff = (n: number, seq: number, patch: string) => [
      { shape: "hop", id: `hs${n}`, seq, role: "walk", phase: "started", kind: "call", call_id: `c${n}`, pointer_type: "git_diff", selection_ref: `sd${n}` },
      { shape: "hop", id: `he${n}`, seq: seq + 1, role: "walk", phase: "ended", kind: "call", call_id: `c${n}`, selection_ref: `sd${n}`, output: { patch } },
      { shape: "gitDiff", id: `gd${n}`, seq: seq + 2, role: "walk", tree: "t1", patch, input_refs: [`sd${n}`] },
    ]
    const go = async (pool: any[]) => (await (applicable as any)(pool, [])).map((c: { id: string }) => c.id).includes("produce/request/gap/ch1")
    // held for X; a diff (news, so X is told again once); the request produced over all of it, held for X again
    const first = [ask("a1", 10, []), skip("f1", 11, "a1"), ...diff(1, 12, "p"), ask("a2", 15, ["f1", "he1", "gd1"]), skip("f2", 16, "a2"),
      ask("a3", 17, ["f1", "he1", "gd1", "f2"])]
    expect(await go([...rows, ...first])).toBe(false)
    // the same diff again: the same patch on the same tree tells nothing, so neither it nor X held again asks anything
    expect(await go([...rows, ...first, ...diff(2, 18, "p")])).toBe(false)
    expect(await go([...rows, ...first, ...diff(2, 18, "p"), skip("f3", 21, "a3")])).toBe(false)
    // a changed diff is news: asked again over it
    expect(await go([...rows, ...first, ...diff(2, 18, "q")])).toBe(true)
    // two results taking turns are each news once: p, q (news), then p, q again tell nothing
    const turns = [...first, ...diff(2, 18, "q"), ask("a4", 21, ["f1", "he1", "gd1", "f2", "he2", "gd2"])]
    expect(await go([...rows, ...turns])).toBe(false)
    expect(await go([...rows, ...turns, ...diff(3, 22, "p")])).toBe(false)
    expect(await go([...rows, ...turns, ...diff(3, 22, "p"), ...diff(4, 25, "q")])).toBe(false)
  })

  test("[MUST-FAIL] held reasons and call results each count once on a root: news re-offers, repeats never, and only an outside row tells a reason again", async () => {
    for (const x of ["request", "git_worktree", "git_diff"]) served.add(x)
    const own = (x: Record<string, unknown>, seq: number) => ({ ...x, seq, role: "owner" })
    const base: any[] = [
      { shape: "gap", id: "g1", seq: 1, role: "detector", gap_id: "G1", status: "open" },
      own({ shape: "channel", id: "ch1", calls: [] }, 2),
      own({ shape: "shape_schema", id: "sr", target: "request", variant: "gap", inputs: ["gap"], context: ["hop", "failure", { shape: "gitDiff", latest_by: "shape" }] }, 3),
    ]
    const READ = new Set(["gap", "hop", "failure", "gitDiff"])
    const ask = (id: string, seq: number, pool: any[]) =>
      ({ shape: "request", id, seq, role: "described", pointer: { type: "git_worktree" }, input_refs: ["g1", ...pool.filter((r) => READ.has(r.shape)).map((r) => r.id)] })
    const diff = (seq: number, patch: string) => [
      { shape: "hop", id: `hs${seq}`, seq, role: "walk", phase: "started", kind: "call", call_id: `c${seq}`, pointer_type: "git_diff", selection_ref: `sd${seq}` },
      { shape: "hop", id: `he${seq}`, seq: seq + 1, role: "walk", phase: "ended", kind: "call", call_id: `c${seq}`, selection_ref: `sd${seq}`, output: { patch } },
      { shape: "gitDiff", id: `gd${seq}`, seq: seq + 2, role: "walk", tree: "t1", patch, input_refs: [`sd${seq}`] },
    ]
    const X = ["git_worktree (requires change_wanted)"]
    const go = async (pool: any[]) => (await (applicable as any)(pool, [])).map((c: { id: string }) => c.id).includes("produce/request/gap/ch1")
    // A walk over the events: after each, the request is produced whenever it is offered, citing what it was shown;
    // returns how many times it was produced. a and b were brought back before the run began.
    const offers = async (events: string[]): Promise<number> => {
      const pool: any[] = [...base, ...diff(10, "a"), ...diff(20, "b")]
      pool.push(ask("a0", 30, pool))
      let seq = 40
      let n = 0
      for (const e of events) {
        const last = [...pool].reverse().find((r) => r.shape === "request")!
        if (e === "X") pool.push({ shape: "failure", id: `f${seq}`, seq, role: "walk", kind: "skip", request_ref: last.id, unserved: X, selection_ref: `s${seq}`, input_refs: [`s${seq}`, last.id] })
        else if (e === "P") pool.push({ shape: "gap", id: `p${seq}`, seq, role: "detector", gap_id: "G1", status: "open", summary: `checked again at ${seq}` })
        else if (e === "N") pool.push({ shape: "note", id: `n${seq}`, seq, role: "person", text: "a reply the request does not read" })
        else pool.push(...diff(seq, e.toLowerCase()))
        seq += 5
        if (await go(pool)) { n++; pool.push(ask(`a${seq}`, seq, pool)); seq += 5 }
      }
      return n
    }
    expect(await offers(["X", "A", "B", "A", "B", "X"])).toBe(1) // X told once; a and b were brought before: no news
    expect(await offers(["X", "A", "C", "X"])).toBe(2) // c is news once; X held again is still told
    expect(await offers(["X", "A", "P", "A", "X"])).toBe(3) // the detector's new gap row is news itself, and tells X again; a stays a repeat
    expect(await offers(["X", "A", "N", "A", "X"])).toBe(1) // a row from outside that no producer reads tells nothing
  })

  test("[MUST-FAIL] a result is news by the fields the owner names for its shape: a re-run diff of an unchanged tree is not (544972ef)", async () => {
    for (const x of ["request", "git_diff"]) served.add(x)
    const own = (x: Record<string, unknown>, seq: number) => ({ ...x, seq, role: "owner" })
    const base: any[] = [
      { shape: "gap", id: "g1", seq: 1, role: "detector", gap_id: "G1", status: "open" },
      own({ shape: "channel", id: "ch1", calls: [] }, 2),
      own({ shape: "shape_schema", id: "sr", target: "request", variant: "gap", inputs: ["gap"], context: ["hop", "failure"] }, 3),
    ]
    const key = own({ shape: "news_key", id: "nk", of: "gitDiff", fields: ["tree", "check.ran", "check.passed", "typecheck.ran", "typecheck.passed"] }, 4)
    const diff = (seq: number, tree: string, ms: number, typecheck: Record<string, unknown> = { ran: true, passed: true }) => {
      const out = { shape: "gitDiff", tree, check: { ran: true, passed: false, out: `2 fail [${ms}ms]` }, typecheck }
      return [
        { shape: "selection", id: `sel${seq}`, seq, role: "walk", root: "g1", a: "call/git_diff" },
        { shape: "hop", id: `hs${seq}`, seq: seq + 1, role: "walk", phase: "started", kind: "call", call_id: `c${seq}`, pointer_type: "git_diff", selection_ref: `sel${seq}` },
        { shape: "hop", id: `he${seq}`, seq: seq + 2, role: "walk", phase: "ended", kind: "call", call_id: `c${seq}`, selection_ref: `sel${seq}`, output: out },
        { id: `gd${seq}`, seq: seq + 3, role: "walk", call_id: `c${seq}`, selection_ref: `sel${seq}`, ...out, input_refs: ["g1"] },
      ]
    }
    const asked = { shape: "request", id: "a0", seq: 30, role: "described", pointer: { type: "git_diff" }, input_refs: ["g1", "he10"] }
    const go = async (pool: any[]) => (await (applicable as any)(pool, [], Date.now(), { root: "g1" })).map((c: { id: string }) => c.id).includes("produce/request/gap/ch1")
    // with the owner's key: only the timings differ, so no news and no produce; a changed tree is news
    expect(await go([...base, key, ...diff(10, "T1", 812), asked, ...diff(40, "T1", 907)])).toBe(false)
    expect(await go([...base, key, ...diff(10, "T1", 812), asked, ...diff(40, "T2", 907)])).toBe(true)
    // a check that did not run, then ran: news, though `passed` alone could read the same
    expect(await go([...base, key, ...diff(10, "T1", 812, { ran: false }), asked, ...diff(40, "T1", 907, { ran: true, passed: true })])).toBe(true)
    // with no key, every byte counts, as before: the timings make it news (the loop the key ends)
    expect(await go([...base, ...diff(10, "T1", 812), asked, ...diff(40, "T1", 907)])).toBe(true)
    // the owner retired the key: compared whole again
    // (the retiring row names the same fields: only its retired mark tells it from the key it replaces)
    const retired = own({ ...key, id: "nk2", retired: true }, 5)
    expect(await go([...base, key, retired, ...diff(10, "T1", 812), asked, ...diff(40, "T1", 907)])).toBe(true)
    // a result holding none of the key's fields (a diff that names no tree yet) is compared whole: two different
    // diffs are not read as one because both lack every keyed field
    const bare = (seq: number, files: string) => {
      const out = { shape: "gitDiff", files }
      return [
        { shape: "selection", id: `sel${seq}`, seq, role: "walk", root: "g1", a: "call/git_diff" },
        { shape: "hop", id: `hs${seq}`, seq: seq + 1, role: "walk", phase: "started", kind: "call", call_id: `c${seq}`, pointer_type: "git_diff", selection_ref: `sel${seq}` },
        { shape: "hop", id: `he${seq}`, seq: seq + 2, role: "walk", phase: "ended", kind: "call", call_id: `c${seq}`, selection_ref: `sel${seq}`, output: out },
        { id: `gd${seq}`, seq: seq + 3, role: "walk", call_id: `c${seq}`, selection_ref: `sel${seq}`, ...out, input_refs: ["g1"] },
      ]
    }
    expect(await go([...base, key, ...bare(10, "a.ts"), asked, ...bare(40, "b.ts")])).toBe(true)
    expect(await go([...base, key, ...bare(10, "a.ts"), asked, ...bare(40, "a.ts")])).toBe(false)
  })

  test("an edit is news by the file and the bytes it left there (news_key fileEditResult [path, after]), on its hop and its answer (90b4)", async () => {
    for (const x of ["request", "fs_edit"]) served.add(x)
    const own = (x: Record<string, unknown>, seq: number) => ({ ...x, seq, role: "owner" })
    const base: any[] = [
      { shape: "gap", id: "g1", seq: 1, role: "detector", gap_id: "G1", status: "open" },
      own({ shape: "channel", id: "ch1", calls: [] }, 2),
      own({ shape: "shape_schema", id: "sr", target: "request", variant: "gap", inputs: ["gap"], context: ["hop", "failure"] }, 3),
    ]
    const key = own({ shape: "news_key", id: "nk", of: "fileEditResult", fields: ["path", "after"] }, 4)
    // an ok edit of src/a.ts as local-tools answers it; `answer` false leaves out the answer row, so only the hop's output
    // carries it
    const edit = (seq: number, out: Record<string, unknown>, answer = true) => {
      const o = { shape: "fileEditResult", path: "/c/src/a.ts", ok: true, ...out }
      return [
        { shape: "selection", id: `sel${seq}`, seq, role: "walk", root: "g1", a: "call/fs_edit" },
        { shape: "hop", id: `hs${seq}`, seq: seq + 1, role: "walk", phase: "started", kind: "call", call_id: `c${seq}`, pointer_type: "fs_edit", selection_ref: `sel${seq}` },
        { shape: "hop", id: `he${seq}`, seq: seq + 2, role: "walk", phase: "ended", kind: "call", call_id: `c${seq}`, selection_ref: `sel${seq}`, output: o },
        ...(answer ? [{ id: `fe${seq}`, seq: seq + 3, role: "walk", call_id: `c${seq}`, selection_ref: `sel${seq}`, ...o, input_refs: ["g1"] }] : []),
      ]
    }
    const H0 = "0".repeat(64), H1 = "1".repeat(64)
    // a request cites what it saw: the hops of the distinct edits before it (a repeat is never shown, so never cited)
    const asked = (seq: number, saw = ["he10"]) => ({ shape: "request", id: `a${seq}`, seq, role: "described", pointer: { type: "fs_edit" }, input_refs: ["g1", ...saw] })
    const go = async (pool: any[]) => (await (applicable as any)(pool, [], Date.now(), { root: "g1" })).map((c: { id: string }) => c.id).includes("produce/request/gap/ch1")
    const already = { applied: false, why: "this edit is already in the file: its new_string is there and its old_string is not" }
    // a revert leaves other bytes: news, with the key and without it
    expect(await go([...base, key, ...edit(10, { after: H1 }), asked(30), ...edit(40, { after: H0 })])).toBe(true)
    expect(await go([...base, ...edit(10, { after: H1 }), asked(30), ...edit(40, { after: H0 })])).toBe(true)
    // the same bytes again: no news, with the key and without it
    expect(await go([...base, key, ...edit(10, { after: H1 }), asked(30), ...edit(40, { after: H1 })])).toBe(false)
    expect(await go([...base, ...edit(10, { after: H1 }), asked(30), ...edit(40, { after: H1 })])).toBe(false)
    // an edit already made leaves the bytes the first did: with the key, no news; compared whole, its answer reads as news
    expect(await go([...base, key, ...edit(10, { after: H1 }), asked(30), ...edit(40, { after: H1, ...already })])).toBe(false)
    expect(await go([...base, ...edit(10, { after: H1 }), asked(30), ...edit(40, { after: H1, ...already })])).toBe(true)
    // the key reaches the hop's output: with no answer row at all, the hop alone is compared by path and after
    expect(await go([...base, key, ...edit(10, { after: H1 }, false), asked(30), ...edit(40, { after: H1, ...already }, false)])).toBe(false)
    expect(await go([...base, key, ...edit(10, { after: H1 }, false), asked(30), ...edit(40, { after: H0 }, false)])).toBe(true)
    // A to B to A to B: the third and fourth leave the bytes the first and second did, so to a request that saw A, B and
    // A (it cites the two distinct edits; the third is a repeat, never shown), the fourth is no news
    expect(await go([...base, key, ...edit(10, { after: H1 }), ...edit(20, { after: H0 }), ...edit(30, { after: H1 }), asked(38, ["he10", "he20"]), ...edit(40, { after: H0 })])).toBe(false)
    // before live answers carry after (90b4's two edits): both answer {path, ok} alike, and read as one
    expect(await go([...base, ...edit(10, {}), asked(30), ...edit(40, {})])).toBe(false)
  })

  test("[MUST-FAIL] a call's answer is news on its own root, however another root's call once answered the same (82ac)", async () => {
    for (const x of ["request", "git_diff"]) served.add(x)
    const own = (x: Record<string, unknown>, seq: number) => ({ ...x, seq, role: "owner" })
    const base: any[] = [
      { shape: "gap", id: "g1", seq: 1, role: "detector", gap_id: "G1", status: "open" },
      own({ shape: "channel", id: "ch1", calls: [] }, 2),
      own({ shape: "shape_schema", id: "sr", target: "request", variant: "gap", inputs: ["gap"], context: ["hop", "failure"] }, 3),
    ]
    const call = (seq: number, root: string, out: string) => [
      { shape: "selection", id: `sel${seq}`, seq, role: "walk", root, a: "call/git_diff" },
      { shape: "hop", id: `hs${seq}`, seq: seq + 1, role: "walk", phase: "started", kind: "call", call_id: `c${seq}`, pointer_type: "git_diff", selection_ref: `sel${seq}` },
      { shape: "hop", id: `he${seq}`, seq: seq + 2, role: "walk", phase: "ended", kind: "call", call_id: `c${seq}`, selection_ref: `sel${seq}`, output: { out } },
    ]
    const asked = { shape: "request", id: "a0", seq: 30, role: "described", pointer: { type: "git_diff" }, input_refs: ["g1", "he10"] }
    const go = async (pool: any[]) => (await (applicable as any)(pool, [], Date.now(), { root: "g1" })).map((c: { id: string }) => c.id).includes("produce/request/gap/ch1")
    // another root's call answered "same"; then this root's call answers the same: news here, so the request is offered
    expect(await go([...base, ...call(10, "another-root", "same"), asked, ...call(40, "g1", "same")])).toBe(true)
    // this root's own call answering what this root already had is still no news
    expect(await go([...base, ...call(10, "g1", "same"), asked, ...call(40, "g1", "same")])).toBe(false)
  })

  test("[MUST-FAIL] a produce whose producer showed only part of a long context is not asked again over the same pool: it was made over what the walk handed it", async () => {
    for (const x of ["request", "git_diff"]) served.add(x)
    const { createHash } = await import("node:crypto")
    const keyOf = (ids: string[]) => createHash("sha256").update([...new Set(ids)].sort().join(",")).digest("hex")
    const own = (x: Record<string, unknown>, seq: number) => ({ ...x, seq, role: "owner" })
    const rows: any[] = [
      { shape: "gap", id: "g1", seq: 1, role: "detector", gap_id: "G1", status: "open" },
      own({ shape: "channel", id: "ch1", calls: [] }, 2),
      own({ shape: "shape_schema", id: "sr", target: "request", variant: "gap", inputs: ["gap"], context: ["hop", "failure"] }, 3),
    ]
    // twenty calls that ended, each with its own result: a context too long for the producer's budget
    const calls = Array.from({ length: 20 }, (_, i) => [
      { shape: "hop", id: `hs${i}`, seq: 10 + 2 * i, role: "walk", phase: "started", kind: "call", call_id: `c${i}`, pointer_type: "git_diff", selection_ref: `sd${i}` },
      { shape: "hop", id: `he${i}`, seq: 11 + 2 * i, role: "walk", phase: "ended", kind: "call", call_id: `c${i}`, selection_ref: `sd${i}`, output: { patch: `p${i}` } },
    ]).flat()
    const handed = ["g1", ...calls.filter((h) => h.phase === "ended").map((h) => h.id)]
    // the walk handed the producer all of it; the producer showed and cited the newest five
    const sel = { shape: "selection", id: "sel-p", seq: 60, role: "walk", a: "produce/request/gap/ch1", root: "g1", pool_refs: ["g1"], seen_key: keyOf(handed) }
    const req = { shape: "request", id: "q1", seq: 61, role: "described", selection_ref: "sel-p", pointer: { type: "git_diff" }, input_refs: ["g1", ...handed.slice(-5)] }
    const go = async (pool: any[]) => (await (applicable as any)(pool, [])).map((c: { id: string }) => c.id).includes("produce/request/gap/ch1")
    expect(await go([...rows, ...calls, sel, req])).toBe(false)
    // something new after it is still news
    const next = [{ shape: "hop", id: "hs99", seq: 70, role: "walk", phase: "started", kind: "call", call_id: "c99", pointer_type: "git_diff", selection_ref: "sd99" },
      { shape: "hop", id: "he99", seq: 71, role: "walk", phase: "ended", kind: "call", call_id: "c99", selection_ref: "sd99", output: { patch: "new" } }]
    expect(await go([...rows, ...calls, sel, req, ...next])).toBe(true)
    // a row from before selections kept the key is still compared by what it cites
    const { seen_key: _, ...oldSel } = sel
    expect(await go([...rows, ...calls, oldSel, { ...req, input_refs: handed }])).toBe(false)
  })

  test("[MUST-FAIL] under the schemas a node runs, a person's verdict or ask on the root tells a held reason again; a row every root is given does not", async () => {
    for (const x of ["request", "git_worktree"]) served.add(x)
    const own = (x: Record<string, unknown>, seq: number) => ({ ...x, seq, role: "owner" })
    // the owner's schema rows as the seeder writes them (walk-owner-seed.ts): the request from an ask and from a gap,
    // and the change judge, which reads the owner's repository rows
    const context = ["hop", "failure", "answer", "outcome", { shape: "fileContent", whole: true, latest_by: "path", covers: { shape: "hop", on: "call_id" } }]
    const rows: any[] = [
      { shape: "gap", id: "g1", seq: 1, role: "detector", gap_id: "G1", status: "open" },
      own({ shape: "channel", id: "ch1", calls: [] }, 2),
      own({ shape: "shape_schema", id: "sr", target: "request", variant: "", inputs: ["world_changed"], context }, 3),
      own({ shape: "shape_schema", id: "srg", target: "request", variant: "gap", inputs: ["gap"], context }, 4),
      own({ shape: "shape_schema", id: "scw", target: "change_wanted", inputs: ["world_changed"], context: [{ shape: "repository", latest_by: "repo" }] }, 5),
    ]
    const X = ["git_worktree (requires change_wanted)"]
    const ask = (id: string, seq: number, refs: string[]) => ({ shape: "request", id, seq, role: "described", pointer: { type: "git_worktree" }, input_refs: ["g1", ...refs] })
    const skip = (id: string, seq: number, of: string) =>
      ({ shape: "failure", id, seq, role: "walk", kind: "skip", request_ref: of, unserved: X, selection_ref: `s-${id}`, input_refs: [`s-${id}`, of] })
    const go = async (pool: any[], shared: string[] = []) =>
      (await (applicable as any)(pool, [], Date.now(), { shared: new Set(shared) })).map((c: { id: string }) => c.id).includes("produce/request/gap/ch1")
    // held for X, the request produced over it, held for X again: told, nothing asked
    const held = [ask("a1", 10, []), skip("f1", 11, "a1"), ask("a2", 12, ["f1"]), skip("f2", 13, "a2")]
    expect(await go([...rows, ...held])).toBe(false)
    // a person's ask on the root (readable: the request from an ask takes it), then X again: told again, asked
    const reply = { shape: "world_changed", id: "w2", seq: 14, role: "person", what: "please look again", input_refs: ["g1"] }
    expect(await go([...rows, ...held, reply, skip("f3", 15, "a2")])).toBe(true)
    // a person's verdict at r 0 on the root: it is shown to the request and tells X again
    const verdict = { shape: "outcome", id: "o1", seq: 14, role: "person", r: 0, input_refs: ["a2"] }
    expect(await go([...rows, ...held, verdict, skip("f3", 15, "a2")])).toBe(true)
    // the owner's repository row every root is given: readable (the change judge reads it) but shared, so no root's
    // reasons are told again; the same row as the root's own would be
    const repo = own({ shape: "repository", id: "rp1", repo: "x", units: [] }, 14)
    expect(await go([...rows, ...held, repo, skip("f3", 15, "a2")], ["rp1"])).toBe(false)
    expect(await go([...rows, ...held, repo, skip("f3", 15, "a2")])).toBe(true)
  })

  test("[MUST-FAIL] two reasons taking turns are each told once: X, Y, X, Y offers the request twice, not four times; something learned tells X again", async () => {
    for (const x of ["request", "git_worktree"]) served.add(x)
    const own = (x: Record<string, unknown>, seq: number) => ({ ...x, seq, role: "owner" })
    const rows: any[] = [
      { shape: "gap", id: "g1", seq: 1, role: "detector", gap_id: "G1", status: "open" },
      own({ shape: "channel", id: "ch1", calls: [] }, 2),
      own({ shape: "shape_schema", id: "sr", target: "request", variant: "gap", inputs: ["gap"], context: ["hop", "failure"] }, 3),
    ]
    const X = ["git_worktree (requires change_wanted)"]
    const Y = ["git_worktree (requires gap)"]
    // each request cites what it was shown: the gap and the held rows that were new to it
    const ask = (id: string, seq: number, refs: string[]) => ({ shape: "request", id, seq, role: "described", pointer: { type: "git_worktree" }, input_refs: ["g1", ...refs] })
    const skip = (id: string, seq: number, of: string, unserved: string[]) =>
      ({ shape: "failure", id, seq, role: "walk", kind: "skip", request_ref: of, unserved, selection_ref: `s-${id}`, input_refs: [`s-${id}`, of] })
    const go = async (pool: any[]) => (await (applicable as any)(pool, [])).map((c: { id: string }) => c.id).includes("produce/request/gap/ch1")
    const x1 = [ask("a1", 10, []), skip("f1", 11, "a1", X)]
    const y1 = [...x1, ask("a2", 12, ["f1"]), skip("f2", 13, "a2", Y)]
    const x2 = [...y1, ask("a3", 14, ["f1", "f2"]), skip("f3", 15, "a3", X)]
    const y2 = [...x2, skip("f4", 16, "a3", Y)] // held for Y again (another of its calls), told already
    expect([await go([...rows, ...x1]), await go([...rows, ...y1]), await go([...rows, ...x2]), await go([...rows, ...y2])])
      .toEqual([true, true, false, false])
    // a row from outside the walk that a producer reads (a detector's gap row), then X again: X is told again
    const learned = { shape: "gap", id: "g2", seq: 17, role: "detector", gap_id: "G1", status: "open", summary: "the check changed" }
    expect(await go([...rows, ...y2, learned, skip("f5", 18, "a3", X)])).toBe(true)
    // the owner's configuration, which no producer reads (a credits row, a repository row), tells nothing: X stays told
    for (const config of [own({ shape: "credits", id: "cr1", target: "selection", w_person: 1 }, 17), own({ shape: "repository", id: "rp1", repo: "x" }, 17)]) {
      expect(await go([...rows, ...y2, config, skip("f5", 18, "a3", X)])).toBe(false)
    }
    // the walk's own produce in between teaches nothing: X stays told
    expect(await go([...rows, ...y2, ask("a4", 17, ["f1", "f2"]), skip("f5", 18, "a4", X)])).toBe(false)
  })

  test("[MUST-FAIL] a run refused for the request's state settles, for every template making that same call, until something new comes", async () => {
    served.add("git_diff")
    const gap = { shape: "gap", id: "g1", seq: 1, role: "detector", gap_id: "G1", status: "open" }
    const tpl = (id: string, cwd: string) => ({ shape: "activity_template", id, seq: 2, role: "described", sig: { in: ["gap"], out: ["gitDiff"] }, calls: [{ shape: "git_diff", pointer: { cwd } }] })
    const [t1, t2, t3] = [tpl("t1", "/c"), tpl("t2", "/c"), tpl("t3", "/d")]
    const sel = { shape: "selection", id: "s1", seq: 3, role: "walk", a: "run/t1", root: "g1" }
    const hop = { shape: "hop", id: "h1", seq: 4, role: "walk", phase: "started", kind: "run", selection_ref: "s1", call_id: "c1", pointer_type: "git_diff", args: { cwd: "/c" } }
    const refusal = { shape: "failure", id: "f1", seq: 5, role: "walk", selection_ref: "s1", call_id: "c1", status: 200, blames: "request" }
    const runs = async (rows: any[]) => (await (applicable as any)(rows)).map((c: { id: string }) => c.id).filter((id: string) => id.startsWith("run/")).sort()
    const base = [gap, t1, t2, t3, sel, hop]
    expect(await runs(base)).toEqual(["run/t2", "run/t3"]) // t1 in flight (started, not ended): as before, not run again
    expect(await runs([...base, refusal])).toEqual(["run/t3"]) // t1 refused: t1 and t2 (the same call) settle; t3 calls another
    // a failure that blames the callee leaves it callable, as before
    expect(await runs([...base, { ...refusal, blames: "callee" }])).toEqual(["run/t1", "run/t2", "run/t3"])
    // something new reopens both: a row it takes in from outside the walk, or a walk result that is news
    expect(await runs([...base, refusal, { ...gap, id: "g2", seq: 6, summary: "changed" }])).toEqual(["run/t1", "run/t2", "run/t3"])
    const commit = { shape: "hop", id: "h9", seq: 6, role: "walk", phase: "ended", kind: "call", call_id: "c9", output: { shape: "gitCommit", sha: "abc" } }
    const commitStart = { shape: "hop", id: "h8", seq: 5.5, role: "walk", phase: "started", kind: "call", call_id: "c9", pointer_type: "git_commit" }
    expect(await runs([...base, refusal, commitStart, commit])).toEqual(["run/t1", "run/t2", "run/t3"])
    // the same call written by another template with its pointer's keys in another order is the same call (qa)
    served.add("fs_read")
    const ka = { ...tpl("t6", "/k"), calls: [{ shape: "fs_read", pointer: { cwd: "/k", path: "x" } }] }
    const kb = { ...tpl("t7", "/k"), calls: [{ shape: "fs_read", pointer: { path: "x", cwd: "/k" } }] }
    const s6 = { ...sel, id: "s6", seq: 10, a: "run/t6" }
    const h6 = { ...hop, id: "h6", seq: 11, selection_ref: "s6", call_id: "c6", pointer_type: "fs_read", args: { cwd: "/k", path: "x" } }
    const f6 = { ...refusal, id: "f6", seq: 12, selection_ref: "s6", call_id: "c6" }
    expect(await runs([gap, ka, kb, s6, h6, f6])).toEqual([])
    // a template refused on a later call (its first call made another one) settles too
    served.add("git_status")
    const two = { ...tpl("t4", "/e"), calls: [{ shape: "git_status", pointer: { cwd: "/e" } }, { shape: "git_diff", pointer: { cwd: "/e" } }] }
    const s4 = { ...sel, id: "s4", seq: 7, a: "run/t4" }
    const h4 = { ...hop, id: "h4", seq: 8, selection_ref: "s4", call_id: "c4", pointer_type: "git_diff", args: { cwd: "/e" } }
    const f4 = { ...refusal, id: "f4", seq: 9, selection_ref: "s4", call_id: "c4" }
    expect(await runs([gap, two])).toEqual(["run/t4"])
    expect(await runs([gap, two, s4, h4, f4])).toEqual([])
  })

  test("[MUST-FAIL] a requirement a row here does not meet says which field and both values (agf_zwbwadr9y08l)", async () => {
    served.add("git_worktree")
    const ask = { shape: "world_changed", id: "w1", seq: 1, role: "person", what: "x" }
    const req = { shape: "requires", id: "rq", seq: 2, role: "owner", for: "git_worktree", needs: "change_wanted", where: { wanted: true, repo: { "x-pointer": "repo" } } }
    const t = { shape: "activity_template", id: "t-super", seq: 3, role: "described", sig: { in: ["world_changed"], out: ["gitWorktree"] }, calls: [{ shape: "git_worktree", pointer: { repo: "super" } }] }
    const why = async (rows: any[]) => { const s: any[] = []; await (applicable as any)(rows, s); return String(s.find((x) => x.id === "t-super")?.unserved) }
    const wanted = (w: boolean, repo: string) => ({ shape: "change_wanted", id: `cw-${repo}`, seq: 4, role: "described", wanted: w, repo, input_refs: ["w1"] })
    expect(await why([ask, req, t, wanted(true, "human-surface-vessel")])).toContain('repo: the call\'s "super" ≠ change_wanted\'s "human-surface-vessel"')
    expect(await why([ask, req, t, wanted(false, "super")])).toContain("wanted: required true ≠ change_wanted's false")
    expect(await why([ask, req, t])).not.toContain("≠") // none here: the steps toward one, as before
    // the skip names the row its reason compared (against_refs), so the producer shown it can be shown that row too
    const named = async (rows: any[]) => { const s: any[] = []; await (applicable as any)(rows, s); return s.find((x) => x.id === "t-super")?.against_refs }
    expect(await named([ask, req, t, wanted(true, "human-surface-vessel")])).toEqual(["cw-human-surface-vessel"])
    expect(await named([ask, req, t])).toBeUndefined() // nothing compared: nothing named
    // two latest rows failing the same field the same way give one reason, and both rows are named (qa)
    const reqLb = { ...req, id: "rq-lb", where: { wanted: true }, latest_by: "repo" }
    const both = [ask, reqLb, t, wanted(false, "a"), { ...wanted(false, "b"), seq: 5 }]
    expect(await why(both)).toContain("wanted: required true ≠ change_wanted's false")
    expect([...(await named(both) ?? [])].sort()).toEqual(["cw-a", "cw-b"])
    // a bound field the call's pointer does not name says so (deployment Y3, qa)
    const bare = { ...t, id: "t-bare", calls: [{ shape: "git_worktree", pointer: {} }] }
    const s2: any[] = []
    await (applicable as any)([ask, req, bare, wanted(true, "human-surface-vessel")], s2)
    expect(String(s2.find((x) => x.id === "t-bare")?.unserved)).toContain("repo: the call names none")
    // every latest row here that differs is named, not only the first (qa): two gaps, each by its own gap_id
    served.add("fs_edit")
    const gapReq = { shape: "requires", id: "rq-g", seq: 2, role: "owner", for: "fs_edit", needs: "gap", where: { status: "open" }, latest_by: "gap_id" }
    const g = (id: string, status: string) => ({ shape: "gap", id: `g-${id}`, seq: 5, role: "detector", gap_id: id, status })
    const tg = { ...t, id: "t-gap", calls: [{ shape: "fs_edit", pointer: { path: "a" } }] }
    const s3: any[] = []
    await (applicable as any)([ask, gapReq, tg, g("A", "closed"), g("B", "held")], s3)
    const said = String(s3.find((x) => x.id === "t-gap")?.unserved)
    expect([said.includes('gap\'s "closed"'), said.includes('gap\'s "held"')]).toEqual([true, true])
    // a key-shaped value in a row is withheld from the skip too
    const keyRepo = "r" + "Q2W8E4R6T1Y3U5I7O9P0x"
    expect(await why([ask, req, t, wanted(true, keyRepo)])).toContain("change_wanted's [value withheld,")
  })

  test("[MUST-FAIL] a request call refused for the request's state settles that call: the same pointer is not called again until news; another pointer is", async () => {
    served.add("git_commit")
    const ask = { shape: "world_changed", id: "w1", seq: 1, role: "person", what: "x" }
    const req = (id: string, seq: number, message: string) =>
      ({ shape: "request", id, seq, role: "described", pointer: { type: "git_commit", cwd: "/c", message }, input_refs: ["w1"] })
    const q1 = req("q1", 2, "fix: once")
    const s1 = { shape: "selection", id: "s1", seq: 3, role: "walk", a: "call/git_commit", from: "q1", root: "w1" }
    const h1 = { shape: "hop", id: "h1", seq: 4, role: "walk", phase: "started", kind: "call", call_id: "c1", pointer_type: "git_commit", selection_ref: "s1" }
    const f1 = { shape: "failure", id: "f1", seq: 5, role: "walk", call_id: "c1", selection_ref: "s1", status: 200, blames: "request", body: "nothing new to commit" }
    const base = [ask, q1, s1, h1, f1]
    const offered = async (rows: any[]) => { const sk: any[] = []; const ids = (await (applicable as any)(rows, sk)).map((c: { id: string }) => c.id); return { call: ids.includes("call/git_commit"), skip: sk } }
    // eb1768f6: a new request with the very same pointer is not called; the skip names the refusal
    const same = await offered([...base, req("q2", 6, "fix: once")])
    expect(same.call).toBe(false)
    expect(String(same.skip.find((x) => x.id === "q2")?.unserved)).toContain("this same call was refused here (row 5)")
    // another pointer (a reworded message is another call: the walk knows no field as only words) is called, once
    expect((await offered([...base, req("q3", 6, "fix: worded otherwise")])).call).toBe(true)
    // news: a call that ended with something new, after the refusal, reopens it
    const hs = { shape: "hop", id: "h8", seq: 7, role: "walk", phase: "started", kind: "call", call_id: "c8", pointer_type: "fs_edit", selection_ref: "s8" }
    const he = { shape: "hop", id: "h9", seq: 8, role: "walk", phase: "ended", kind: "call", call_id: "c8", selection_ref: "s8", output: { edited: "a.txt" } }
    expect((await offered([...base, hs, he, req("q4", 9, "fix: once")])).call).toBe(true)
    // the same call asked by another writer or role is the same call (the walk's forwarding keys are not the call)
    const relabelled = { ...q1, pointer: { type: "git_commit", cwd: "/c", message: "fix: once", writer: "another", role: "described" } }
    expect((await offered([ask, relabelled, s1, h1, f1, req("q5", 6, "fix: once")])).call).toBe(false)
    // news from outside the walk that a producer reads (a detector's gap row, read by a schema) reopens it too
    const reads = { shape: "shape_schema", id: "s-req", seq: 0.5, role: "owner", target: "request", inputs: ["world_changed"], context: ["gap"] }
    const gap = { shape: "gap", id: "g-new", seq: 7, role: "detector", gap_id: "G9", status: "open", summary: "the check changed" }
    expect((await offered([reads, ...base, req("q6", 6, "fix: once")])).call).toBe(false)
    expect((await offered([reads, ...base, gap, req("q6", 8, "fix: once")])).call).toBe(true)
  })

  test("[MUST-FAIL] templates a requirement skips are never run on another repository's ask (11460d2c, 4cc718ef on 598a988a)", async () => {
    served.add("git_worktree")
    const ask = { shape: "world_changed", id: "w1", seq: 1, role: "person", what: "x" }
    const req = { shape: "requires", id: "rq", seq: 2, role: "owner", for: "git_worktree", needs: "change_wanted", where: { wanted: true, repo: { "x-pointer": "repo" } } }
    const tpl = (id: string) => ({ shape: "activity_template", id, seq: 3, role: "described", sig: { in: ["world_changed"], out: ["gitWorktree"] }, calls: [{ shape: "git_worktree", pointer: { repo: "super" } }] })
    const wanted = { shape: "change_wanted", id: "cw", seq: 4, role: "described", wanted: true, repo: "human-surface-vessel", input_refs: ["w1"] }
    const runs = (await (applicable as any)([ask, req, tpl("t-a"), tpl("t-b"), wanted])).map((c: { id: string }) => c.id).filter((id: string) => id.startsWith("run/"))
    expect(runs).toEqual([])
  })

  test("[MUST-FAIL] a produce is not offered again while nothing it sees is newer than its last ungraded row; rows leaving the window are not news (52d7196f)", async () => {
    served.add("plan")
    const ch = { shape: "channel", id: "ch", seq: 1, role: "owner", calls: [] }
    const schema = { shape: "shape_schema", id: "s-plan", seq: 2, role: "owner", target: "plan", inputs: ["world_changed"], context: ["hop", "answer"] }
    const ask = { shape: "world_changed", id: "w1", seq: 3, role: "person", what: "x" }
    const news = (id: string, seq: number, out: string) => [
      { shape: "hop", id: `${id}s`, seq, role: "walk", phase: "started", kind: "call", call_id: id, pointer_type: "fs_read", selection_ref: `${id}-sel` },
      { shape: "hop", id: `${id}e`, seq: seq + 0.5, role: "walk", phase: "ended", kind: "call", call_id: id, selection_ref: `${id}-sel`, output: { text: out } }]
    const sel = { shape: "selection", id: "sp", seq: 9, role: "walk", a: "produce/plan/ch", root: "w1", seen_key: "a key from another window" }
    const plan = { shape: "plan", id: "p1", seq: 10, role: "described", selection_ref: "sp", input_refs: ["w1"] }
    const P = "produce/plan/ch"
    const ids = async (rows: any[]) => (await (applicable as any)(rows)).map((c: { id: string }) => c.id)
    const early = news("c1", 5, "first read")
    expect(await ids([ch, schema, ask, ...early])).toContain(P) // nothing made yet: offered (a guard: the shape is served)
    expect(await ids([ch, schema, ask, ...early, sel, plan])).not.toContain(P)
    // the window slid: the old news hop is gone, nothing arrived; still nothing new (by set equality it would be offered)
    expect(await ids([ch, schema, ask, sel, plan])).not.toContain(P)
    // the walk's rows of that very produce (written for its selection) are not news, though they are newer than the choice
    const sameTick = { shape: "answer", id: "a-own", seq: 9.6, role: "described", text: "its own", selection_ref: "sp", input_refs: ["w1"] }
    expect(await ids([ch, schema, ask, sel, sameTick, plan])).not.toContain(P)
    // a row that arrived after the produce was chosen but before its row was written was not handed to it: news
    const between = { shape: "answer", id: "a1", seq: 9.5, role: "described", text: "arrived meanwhile", input_refs: ["w1"] }
    expect(await ids([ch, schema, ask, sel, between, plan])).toContain(P)
    // the row it made need not come back in the root's window (an activity_template is configuration to records): the
    // walk's own produce selection, ended and not failed, is what says it was made (52d7196f: none ever came back)
    const ended = { shape: "hop", id: "hp", seq: 9.8, role: "walk", phase: "ended", kind: "produce", call_id: "cp", selection_ref: "sp" }
    expect(await ids([ch, schema, ask, sel, ended])).not.toContain(P)
    // and one whose call failed made nothing: offered
    const failed = { shape: "failure", id: "fp", seq: 9.8, role: "walk", call_id: "cp", selection_ref: "sp", status: 422 }
    expect(await ids([ch, schema, ask, sel, ended, failed])).toContain(P)
    // the negative: a new input row, not the walk's bookkeeping, reopens it
    const answer = { shape: "answer", id: "a2", seq: 11, role: "described", text: "new", input_refs: ["w1"] }
    expect(await ids([ch, schema, ask, sel, plan, answer])).toContain(P)
    // and so does a call that ended with something new
    expect(await ids([ch, schema, ask, sel, plan, ...news("c2", 12, "second read")])).toContain(P)
  })

  test("[MUST-FAIL] an end row naming a produce charges it and frees nothing: the produce stays made and is not offered again", async () => {
    served.add("plan")
    const ch = { shape: "channel", id: "ch", seq: 1, role: "owner", calls: [] }
    const schema = { shape: "shape_schema", id: "s-plan", seq: 2, role: "owner", target: "plan", inputs: ["world_changed"], context: ["hop", "answer"] }
    const ask = { shape: "world_changed", id: "w1", seq: 3, role: "person", what: "x" }
    const sel = { shape: "selection", id: "sp", seq: 9, role: "walk", a: "produce/plan/ch", root: "w1", seen_key: "k" }
    const ended = { shape: "hop", id: "hp", seq: 9.8, role: "walk", phase: "ended", kind: "produce", call_id: "cp", selection_ref: "sp" }
    const end = { shape: "failure", id: "fe", seq: 10, role: "walk", ends: "stall", root: "w1", selection_ref: "sp", input_refs: ["w1", "s3"] }
    const P = "produce/plan/ch"
    const ids = async (rows: any[]) => (await (applicable as any)(rows)).map((c: { id: string }) => c.id)
    expect(await ids([ch, schema, ask, sel, ended])).not.toContain(P)
    expect(await ids([ch, schema, ask, sel, ended, end])).not.toContain(P)
    // a call failing still frees it (a guard: the end row is told apart, not every failure)
    expect(await ids([ch, schema, ask, sel, ended, { shape: "failure", id: "fp", seq: 10, role: "walk", call_id: "cp", selection_ref: "sp", status: 422 }])).toContain(P)
  })

  test("[MUST-FAIL] a template run in this root is not run again over the same inputs: the request it led to is called instead", async () => {
    for (const x of ["git_worktree", "fs_edit"]) served.add(x)
    const gap = { shape: "gap", id: "g1", seq: 1, role: "detector", gap_id: "G1", status: "open" }
    const t = { shape: "activity_template", id: "t1", seq: 2, role: "described", sig: { in: ["gap"], out: ["gitWorktree"] }, calls: [{ shape: "git_worktree", pointer: { repo: "r" } }] }
    const sel = { shape: "selection", id: "s1", seq: 3, role: "walk", a: "run/t1", root: "g1" }
    const ended = { shape: "hop", id: "h1", seq: 4, role: "walk", phase: "ended", kind: "run", selection_ref: "s1", call_id: "c1" }
    const ask = { shape: "request", id: "q1", seq: 5, role: "described", pointer: { type: "fs_edit", path: "a" }, input_refs: ["g1"] }
    const ids = async (rows: any[]) => (await (applicable as any)(rows)).map((c: { id: string }) => c.id)
    expect(await ids([gap, t])).toContain("run/t1") // never run here: offered
    const after = await ids([gap, t, sel, ended, ask])
    expect(after).not.toContain("run/t1") // run, and nothing it takes in came since: not again
    expect(after).toContain("call/fs_edit") // so the request it led to is what is called
    // a run that failed may run again; so may one when a row it takes in comes later
    const failed = { shape: "failure", id: "f1", seq: 4, role: "walk", selection_ref: "s1", status: 503 }
    expect(await ids([gap, t, sel, failed, ask])).toContain("run/t1")
    expect(await ids([gap, t, sel, ended, ask, { ...gap, id: "g2", seq: 6 }])).toContain("run/t1")
    // the live shape: a template that takes in selections. The walk's own next selection (the produce that wrote the
    // request) is not a new input, so the template is not run again and the request is called
    const live = { ...t, id: "t2", sig: { in: ["selection"], out: ["outcome"] } }
    const s1 = { shape: "selection", id: "s1b", seq: 3, role: "walk", a: "run/t2", root: "g1" }
    const h1 = { ...ended, id: "h1b", selection_ref: "s1b" }
    const s2 = { shape: "selection", id: "s2b", seq: 5, role: "walk", a: "produce/request/gap/ch1", root: "g1" }
    const q1 = { ...ask, id: "q1b", seq: 6 }
    expect(await ids([gap, live, s1])).not.toContain("run/t2") // its run's own selection is not new input
    const loop = await ids([gap, live, s1, h1, s2, q1])
    expect(loop).not.toContain("run/t2")
    expect(loop).toContain("call/fs_edit")
  })

  test("[MUST-FAIL] a precondition bound to the call's pointer is met only by a row about the same thing", async () => {
    served.add("fs_edit")
    const own = (x: Record<string, unknown>, seq: number) => ({ ...x, seq, role: "owner" })
    const gap = { shape: "gap", id: "g1", seq: 1, role: "detector", gap_id: "G1", status: "open" }
    const read = own({ shape: "requires", id: "qr", for: "fs_edit", needs: "fileContent", where: { path: { "x-pointer": "path" } }, latest_by: "path", group: "read" }, 2)
    const edit = (path?: string) => ({ shape: "request", id: "e1", seq: 5, role: "described", pointer: { type: "fs_edit", ...(path ? { path } : {}), old_string: "a", new_string: "b" }, input_refs: ["g1"] })
    const content = (path: string, seq: number) => ({ shape: "fileContent", id: `fc-${seq}`, seq, role: "walk", path, content: "a" })
    const calls = async (rows: any[], skipped: any[] = []) => (await (applicable as any)(rows, skipped)).map((c: { id: string }) => c.id).filter((id: string) => id === "call/fs_edit")
    // not read at all, or read at another path (an older clone's): the edit waits, and says for what
    // the live shape (root 14282): the old clone's read does not open an edit in the new clone
    const oldClone = "/workspace/git/walk-trees/local-tools-vessel-mwd3wldh-acdfc6bd/src/index.ts"
    const newClone = "/workspace/git/walk-trees/local-tools-vessel-mwd8l8ul-5e1f0a2b/src/index.ts"
    const s1: any[] = []
    expect(await calls([gap, read, edit(newClone)], s1)).toEqual([])
    expect(s1[0].unserved[0]).toContain("fs_edit (requires fileContent")
    const s2: any[] = []
    expect(await calls([gap, read, content(oldClone, 3), edit(newClone)], s2)).toEqual([])
    expect(s2[0].unserved[0]).toContain("fs_edit (requires fileContent")
    // read at the very path the edit names: offered
    expect(await calls([gap, read, content(newClone, 3), edit(newClone)])).toEqual(["call/fs_edit"])
    // an edit naming no path cannot meet a row bound to its path
    expect(await calls([gap, read, content(newClone, 3), edit()])).toEqual([])
  })

  test("[MUST-FAIL] gated: a producer is shown what a skip says, from the same reading; a met gate is no longer listed", async () => {
    const wants = { shape: "requires", id: "rq1", seq: 7, role: "owner", for: "fileContent", needs: "change_wanted", where: { wanted: true } }
    const gapOpen = { shape: "requires", id: "rq2", seq: 8, role: "owner", for: "fileContent", needs: "gap", where: { status: "open" } }
    const judged = { shape: "requires", id: "rq3", seq: 9, role: "owner", for: "fileContent", needs: "verdict", where: { r: 1 }, group: "judged" }
    const gap = { shape: "gap", id: "g-open", seq: 10, role: "detector", status: "open" }
    const verdict = { shape: "verdict", id: "v1", seq: 11, role: "described", r: 1 }
    const skipped: any[] = []
    const note: any = {}
    await applicable([...pool, wants, gapOpen, judged, gap], skipped, Date.now(), note)
    const skip = skipped.find((s) => s.of === "request")
    expect(skip.unserved).toEqual([expect.stringContaining("fileContent (requires verdict")])
    expect(note.gated.fileContent).toEqual(skip.unserved)
    const met: any = {}
    await applicable([...pool, wants, gapOpen, judged, gap, verdict], [], Date.now(), met)
    expect(met.gated.fileContent).toBeUndefined()
  })

  test("[MUST-FAIL] gated reaches each option through choices(), per root: a root holding the verdict is not told it is gated", async () => {
    const { choices } = await import("../src/loop")
    const owner = (x: Record<string, unknown>, seq: number) => ({ ...x, seq, role: "owner" })
    const shared = [owner({ shape: "channel", id: "ch", calls: [] }, -5),
      owner({ shape: "shape_schema", id: "s-answer", target: "answer", inputs: ["world_changed"] }, -4),
      owner({ shape: "requires", id: "rv", for: "git_land", needs: "land_verdict", where: { r: 1 }, latest_by: "tree", group: "verdict" }, -3)]
    const a = { shape: "world_changed", id: "wa", seq: 10, role: "person", what: "a" }
    const b = { shape: "world_changed", id: "wb", seq: 11, role: "person", what: "b" }
    const verdict = { shape: "land_verdict", id: "lv", seq: 12, role: "person", r: 1, tree: "t", input_refs: ["wa"] }
    const options = await choices(shared as any, [{ root: a as any, rows: [a, verdict] as any }, { root: b as any, rows: [b] as any }])
    const of = (root: string) => options.filter((o) => o.root === root)
    expect(of("wa").length).toBeGreaterThan(0)
    expect(of("wb").length).toBeGreaterThan(0)
    expect(of("wa").every((o: any) => o.gated?.git_land === undefined)).toBe(true)
    expect(of("wb").every((o: any) => String(o.gated?.git_land).startsWith("git_land (requires land_verdict"))).toBe(true)
  })

  test("[MUST-FAIL] gated: a precondition bound to the call's pointer is judged for the frontier's target, named per target with none", async () => {
    const own = (x: Record<string, unknown>, seq: number) => ({ ...x, seq, role: "owner" })
    const read = own({ shape: "requires", id: "qr", for: "fs_edit", needs: "fileContent", where: { path: { "x-pointer": "path" } }, latest_by: "path", group: "read" }, 2)
    const content = { shape: "fileContent", id: "fc", seq: 3, role: "walk", path: "/t/src/a.ts", content: "a" }
    // no frontier (nothing made, or a read no vessel declares a call answers with): named for the target the call names
    for (const rows of [[read], [read, content]]) {
      const note: any = {}
      await (applicable as any)(rows, [], Date.now(), note)
      expect(note.gated.fs_edit).toEqual([expect.stringMatching(/^fs_edit \(requires fileContent.*, for the target the call names$/)])
    }
    // the read is the root's frontier: the edit of the file it read is not gated
    const met: any = {}
    await (applicable as any)([read, content], [], Date.now(), met, { fs_read: "fileContent" })
    expect(met.gated.fs_edit).toBeUndefined()
  })

  test("[MUST-FAIL] preconditions in different groups must each be met: a group is a gate, its rows its alternatives", async () => {
    const wants = { shape: "requires", id: "rq1", seq: 7, role: "owner", for: "fileContent", needs: "change_wanted", where: { wanted: true } }
    const gapOpen = { shape: "requires", id: "rq2", seq: 8, role: "owner", for: "fileContent", needs: "gap", where: { status: "open" } }
    const judged = { shape: "requires", id: "rq3", seq: 9, role: "owner", for: "fileContent", needs: "verdict", where: { r: 1 }, group: "judged" }
    const gap = { shape: "gap", id: "g-open", seq: 10, role: "detector", status: "open" }
    const verdict = (r: number) => ({ shape: "verdict", id: `v${r}`, seq: 11, role: "described", r })
    const calls = async (rows: any[]) => (await applicable(rows)).map((c) => c.id).filter((id) => id === "call/fileContent")
    expect(await calls([...pool, wants, gapOpen, judged, gap])).toEqual([]) // the ungrouped gate is met, the "judged" one is not
    expect(await calls([...pool, wants, gapOpen, judged, gap, verdict(0)])).toEqual([])
    expect(await calls([...pool, wants, gapOpen, judged, gap, verdict(1)])).toEqual(["call/fileContent"])
    expect(await calls([...pool, wants, gapOpen, judged, verdict(1)])).toEqual([]) // and the ungrouped gate still counts
    const skipped: Array<{ id: string; unserved: string[] }> = []
    const t = { shape: "activity_template", id: "t-g", seq: 6, role: "described", sig: { in: ["world_changed"], out: ["fileContent"] }, calls: [{ shape: "fileContent", pointer: {} }] }
    await applicable([...pool, t, wants, gapOpen, judged, gap] as any, skipped)
    expect(skipped.find((x) => x.id === "t-g")?.unserved).toEqual(["fileContent (requires verdict)"])
  })

  test("[MUST-FAIL] a template calling a preconditioned shape is not run until the root meets it, and the skip says why", async () => {
    const req = { shape: "requires", id: "rq1", seq: 7, role: "owner", for: "fileContent", needs: "change_wanted", where: { wanted: true } }
    const t = { shape: "activity_template", id: "t-req", seq: 6, role: "described", sig: { in: ["world_changed"], out: ["fileContent"] }, calls: [{ shape: "fileContent", pointer: {} }] }
    const skipped: Array<{ id: string; unserved: string[] }> = []
    const ids = (await applicable([...pool, t, req] as any, skipped)).map((c) => c.id)
    expect(ids).not.toContain("run/t-req")
    expect(skipped.find((x) => x.id === "t-req")?.unserved).toEqual(["fileContent (requires change_wanted)"])
    const met = { shape: "change_wanted", id: "cw1", seq: 8, role: "described", wanted: true }
    expect((await applicable([...pool, t, req, met] as any)).map((c) => c.id)).toContain("run/t-req")
  })

  test("[MUST-FAIL] a later judgment revokes an earlier one: the root's latest row of the needed shape decides", async () => {
    const req = { shape: "requires", id: "rq1", seq: 7, role: "owner", for: "fileContent", needs: "change_wanted", where: { wanted: true } }
    const cw = (id: string, seq: number, wanted: boolean) => ({ shape: "change_wanted", id, seq, role: "described", wanted })
    const calls = async (rows: any[]) => (await applicable(rows)).map((c) => c.id).filter((id) => id === "call/fileContent")
    expect(await calls([...pool, req, cw("cw1", 8, true), cw("cw2", 9, false)])).toEqual([]) // revoked
    expect(await calls([...pool, req, cw("cw1", 8, false), cw("cw2", 9, true)])).toEqual(["call/fileContent"])
  })

  test("[MUST-FAIL] a newer owner precondition for the same call and shape replaces the older: the looser row it tightened no longer opens the call", async () => {
    const loose = { shape: "requires", id: "rq1", seq: 7, role: "owner", for: "fileContent", needs: "change_wanted", where: { wanted: true } }
    const tight = { shape: "requires", id: "rq1b", seq: 8, role: "owner", for: "fileContent", needs: "change_wanted", where: { wanted: true, repo: "r1" } }
    const cw = (repo?: string) => ({ shape: "change_wanted", id: "cw1", seq: 9, role: "described", wanted: true, ...(repo ? { repo } : {}) })
    const calls = async (rows: any[]) => (await applicable(rows)).map((c) => c.id).filter((id) => id === "call/fileContent")
    expect(await calls([...pool, loose, cw()])).toEqual(["call/fileContent"]) // the loose row alone: met, as before
    expect(await calls([...pool, loose, tight, cw()])).toEqual([]) // replaced: the loose row no longer meets it
    expect(await calls([...pool, loose, tight, cw("r1")])).toEqual(["call/fileContent"])
    const skipped: Array<{ id: string; unserved: string[] }> = []
    const t = { shape: "activity_template", id: "t-q", seq: 6, role: "described", sig: { in: ["world_changed"], out: ["fileContent"] }, calls: [{ shape: "fileContent", pointer: {} }] }
    await applicable([...pool, t, loose, tight, cw()] as any, skipped)
    expect(skipped.find((x) => x.id === "t-q")?.unserved).toEqual(['fileContent (requires change_wanted; repo: required "r1", and change_wanted names none)'])
  })

  test("[MUST-FAIL] a precondition the owner retires counts no more, and does not bring back the row it replaced", async () => {
    const wants = { shape: "requires", id: "rq1", seq: 7, role: "owner", for: "fileContent", needs: "change_wanted", where: { wanted: true } }
    const gone = { shape: "requires", id: "rq1r", seq: 8, role: "owner", for: "fileContent", needs: "change_wanted", where: { wanted: true }, retired: true }
    const gapOpen = { shape: "requires", id: "rq2", seq: 9, role: "owner", for: "fileContent", needs: "gap", where: { status: "open" } }
    const cw = { shape: "change_wanted", id: "cw1", seq: 10, role: "described", wanted: true }
    const calls = async (rows: any[]) => (await applicable(rows)).map((c) => c.id).filter((id) => id === "call/fileContent")
    expect(await calls([...pool, wants, gapOpen, cw])).toEqual(["call/fileContent"]) // before retiring: the ask opens it
    expect(await calls([...pool, wants, gone, gapOpen, cw])).toEqual([]) // retired: only an open gap does
    expect(await calls([gone, ...pool, gapOpen, cw, wants])).toEqual([]) // by seq, not by order in the pool: the retired row comes first
    expect(await calls([...pool, wants, gone, gapOpen, { shape: "gap", id: "g1", seq: 12, role: "detector", status: "open" }])).toEqual(["call/fileContent"])
  })

  test("[MUST-FAIL] a retired gate no longer makes its judge judge again", async () => {
    const gate = { shape: "requires", id: "rq-j", seq: 2, role: "owner", for: "fileContent", needs: "answer", where: { ok: true } }
    const gone = { ...gate, id: "rq-jr", seq: 3, retired: true }
    const schema = { shape: "shape_schema", id: "s-a10", seq: 10, role: "owner", target: "answer", inputs: ["world_changed"] }
    const old = { shape: "answer", id: "a-old", seq: 5, role: "described", input_refs: ["w1"] }
    expect(await ids([ask, ch, gate, schema, old])).toContain("produce/answer/ch1") // a live gate: judged again, as before
    expect(await ids([ask, ch, gate, gone, schema, old])).not.toContain("produce/answer/ch1")
  })

  test("[MUST-FAIL] rows that speak for different things are judged each by its own latest: another gap's newer row does not hide this one", async () => {
    const req = { shape: "requires", id: "rq2", seq: 7, role: "owner", for: "fileContent", needs: "gap", where: { status: "open" }, latest_by: "gap_id" }
    const gap = (id: string, seq: number, gapId: string, status: string) => ({ shape: "gap", id, seq, role: "detector", gap_id: gapId, status })
    const calls = async (rows: any[]) => (await applicable(rows)).map((c) => c.id).filter((id) => id === "call/fileContent")
    // an older open gap A and a newer closed gap B: A's latest is open, so the requirement is met
    expect(await calls([...pool, req, gap("ga", 8, "A", "open"), gap("gb", 9, "B", "closed")])).toEqual(["call/fileContent"])
    // A's own later row closing it: A's latest is closed, B is closed: unmet
    expect(await calls([...pool, req, gap("ga", 8, "A", "open"), gap("gb", 9, "B", "closed"), gap("ga2", 10, "A", "closed")])).toEqual([])
  })

  test("[MUST-FAIL] a gate's judge that changed judges again: a schema row newer than the root's last judgment offers it once more", async () => {
    // the fake discovery serves answer; a requires row needing it makes it a gate's judgment here
    const gate = { shape: "requires", id: "rq-j", seq: 2, role: "owner", for: "fileContent", needs: "answer", where: { ok: true } }
    const schema = (seq: number) => ({ shape: "shape_schema", id: `s-a${seq}`, seq, role: "owner", target: "answer", inputs: ["world_changed"] })
    const a = (id: string, seq: number) => ({ shape: "answer", id, seq, role: "described", input_refs: ["w1"] })
    // the root's judgment was made before the owner rewrote the schema: offered again
    expect(await ids([ask, ch, gate, schema(10), a("a-old", 5)])).toContain("produce/answer/ch1")
    // once the root holds a judgment made after the schema, it is held back as before (once per schema change)
    expect(await ids([ask, ch, gate, schema(10), a("a-old", 5), a("a-new", 12)])).not.toContain("produce/answer/ch1")
    // with the judgment newer than the schema to begin with, nothing changes (a guard)
    expect(await ids([ask, ch, gate, schema(3), a("a-old", 5)])).not.toContain("produce/answer/ch1")
  })

  test("a newer schema for a shape no gate reads offers nothing again: an answer is not sent twice, a deadline not moved (a guard)", async () => {
    const schema = { shape: "shape_schema", id: "s-a10", seq: 10, role: "owner", target: "answer", inputs: ["world_changed"] }
    const old = { shape: "answer", id: "a-old", seq: 5, role: "described", input_refs: ["w1"] }
    expect(await ids([ask, ch, schema, old])).not.toContain("produce/answer/ch1")
  })

  test("[MUST-FAIL] a request the walk held back is made again under a newer schema, once", async () => {
    served.add("request")
    try {
      const schema = (seq: number, role = "owner") => ({ shape: "shape_schema", id: `s-q${seq}${role}`, seq, role, target: "request", inputs: ["world_changed"] })
      const q = (id: string, seq: number) => ({ shape: "request", id, seq, role: "described", input_refs: ["w1"], pointer: { type: "fs_edit" } })
      const held = (id: string, seq: number, of: string, role = "walk", kind = "skip") =>
        ({ shape: "failure", kind, id, seq, role, request_ref: of, unserved: ["fs_edit (requires fileContent)"] })
      // held under the old words: the owner's newer schema asks for it again
      expect(await ids([ask, ch, schema(10), q("q-old", 5), held("h1", 6, "q-old")])).toContain("produce/request/ch1")
      // a read whose answer was too big to keep holds its request the same way: its call was made, its answer was not kept
      expect(await ids([ask, ch, schema(10), q("q-old", 5), held("h1", 6, "q-old", "walk", "too_big")])).toContain("produce/request/ch1")
      // made again after the schema (and held again): not asked a third time until the schema changes again
      expect(await ids([ask, ch, schema(10), q("q-old", 5), held("h1", 6, "q-old"), q("q-new", 12), held("h2", 13, "q-new")]))
        .not.toContain("produce/request/ch1")
    } finally {
      served.delete("request")
    }
  })

  test("a newer schema re-makes no request the walk did not hold, nor on a held reason of another's, an older request's, or a schema not the owner's (a guard)", async () => {
    served.add("request")
    try {
      const schema = (seq: number, role = "owner") => ({ shape: "shape_schema", id: `s-q${seq}${role}`, seq, role, target: "request", inputs: ["world_changed"] })
      const q = (id: string, seq: number) => ({ shape: "request", id, seq, role: "described", input_refs: ["w1"], pointer: { type: "fs_edit" } })
      const held = (id: string, seq: number, of: string, role = "walk", kind = "skip") =>
        ({ shape: "failure", kind, id, seq, role, request_ref: of, unserved: ["fs_edit (requires fileContent)"] })
      expect(await ids([ask, ch, schema(10), q("q-old", 5)])).not.toContain("produce/request/ch1")
      expect(await ids([ask, ch, schema(10), q("q-old", 5), held("h1", 6, "q-other")])).not.toContain("produce/request/ch1")
      expect(await ids([ask, ch, schema(10), q("q-old", 5), held("h1", 6, "q-old", "described")])).not.toContain("produce/request/ch1")
      expect(await ids([ask, ch, schema(10, "walk"), q("q-old", 5), held("h1", 6, "q-old")])).not.toContain("produce/request/ch1")
      expect(await ids([ask, ch, schema(3), q("q-old", 5), held("h1", 6, "q-old")])).not.toContain("produce/request/ch1")
      // an older request held, a later one made and not held: the later one was sent, so it is not made again
      expect(await ids([ask, ch, schema(10), q("q-old", 5), held("h1", 6, "q-old"), q("q-new", 8)])).not.toContain("produce/request/ch1")
    } finally {
      served.delete("request")
    }
  })

  // An install row as pull-sync writes it: an owner infra_window row whose installed[] names what went in, and where.
  const install = (seq: number, installed?: unknown, role = "owner") =>
    ({ shape: "infra_window", id: `iw${seq}`, seq, role, window_id: `restart-${seq}-${seq - 1}`, from_seq: seq, to_seq: seq - 1, statuses: [0], ...(installed !== undefined ? { installed } : {}) })
  const onRoot = async (rows: any[], root = "w1") => (await (applicable as any)(rows, [], Date.now(), { root })).map((c: { id: string }) => c.id)

  test("[MUST-FAIL] a request the walk held is made again once over an install bearing on it: the root's repo, the walk, or the vessel serving its call", async () => {
    served.add("request")
    try {
      const askR = { ...ask, repo: "r-gap" }
      const schema = { shape: "shape_schema", id: "s-q3", seq: 3, role: "owner", target: "request", inputs: ["world_changed"] }
      const q = (id: string, seq: number) => ({ shape: "request", id, seq, role: "described", input_refs: ["w1"], pointer: { type: "fs_edit" } })
      const held = (id: string, seq: number, of: string) => ({ shape: "failure", kind: "skip", id, seq, role: "walk", request_ref: of, unserved: ["fs_edit (requires fileContent)"] })
      const base = [askR, ch, schema, q("q-old", 5), held("h1", 6, "q-old")]
      expect(await onRoot(base)).not.toContain("produce/request/ch1") // held and told: nothing new
      // (c) the root's own repo
      expect(await onRoot([...base, install(8, [{ repo: "r-gap", commit: "c1" }])])).toContain("produce/request/ch1")
      // (a) the walk itself, whatever repo it was
      expect(await onRoot([...base, install(8, [{ repo: "r-walk", commit: "c1", vessel: "walk-test" }])])).toContain("produce/request/ch1")
      // (b) a vessel discovery says serves the held request's call
      served.add("fs_edit")
      try {
        expect(await onRoot([...base, install(8, [{ repo: "r-tool", commit: "c1", vessel: "producer-x" }])])).toContain("produce/request/ch1")
      } finally {
        served.delete("fs_edit")
      }
      // keyed by its own shape and its own holds: another shape's row newer than the request, and another row's hold
      // newer than the install, are not the request's
      expect(await onRoot([...base, install(8, [{ repo: "r-gap", commit: "c1" }]), { shape: "gitWorktree", id: "x1", seq: 9, role: "walk" }]))
        .toContain("produce/request/ch1")
      expect(await onRoot([askR, ch, schema, { shape: "gitWorktree", id: "x1", seq: 4, role: "walk" }, q("q-old", 5), held("h1", 6, "q-old"),
        install(8, [{ repo: "r-gap", commit: "c1" }]), held("hx", 9, "x1")])).toContain("produce/request/ch1")
      // once per install: made again after it, and held again, it waits for the next
      expect(await onRoot([...base, install(8, [{ repo: "r-gap", commit: "c1" }]), q("q-new", 12), held("h2", 13, "q-new")])).not.toContain("produce/request/ch1")
      // the repo as a gap and pull-sync each spell it: the bare repo name
      expect(await onRoot([{ ...ask, repo: "llm-resolver-vessel" }, ch, schema, q("q-old", 5), held("h1", 6, "q-old"),
        install(8, [{ repo: "llm-resolver-vessel", commit: "c1", vessel: "llm-resolver" }])])).toContain("produce/request/ch1")
      // a later install is another try
      expect(await onRoot([...base, install(8, [{ repo: "r-gap", commit: "c1" }]), q("q-new", 12), held("h2", 13, "q-new"), install(15, [{ repo: "r-gap", commit: "c2" }])]))
        .toContain("produce/request/ch1")
    } finally {
      served.delete("request")
    }
  })

  test("an install re-makes no request it does not bear on, nor one not held, nor one held after it, nor on a row not the owner's (a guard)", async () => {
    served.add("request")
    try {
      const askR = { ...ask, repo: "r-gap" }
      const schema = { shape: "shape_schema", id: "s-q3", seq: 3, role: "owner", target: "request", inputs: ["world_changed"] }
      const q = (id: string, seq: number) => ({ shape: "request", id, seq, role: "described", input_refs: ["w1"], pointer: { type: "fs_edit" } })
      const held = (id: string, seq: number, of: string) => ({ shape: "failure", kind: "skip", id, seq, role: "walk", request_ref: of, unserved: ["fs_edit (requires fileContent)"] })
      const base = [askR, ch, schema, q("q-old", 5), held("h1", 6, "q-old")]
      const miss = async (rows: any[], root?: string) => expect(await onRoot(rows, root)).not.toContain("produce/request/ch1")
      await miss([...base, install(8)]) // a restart that installed nothing
      await miss([...base, install(8, [{ repo: "r-other", commit: "c1", vessel: "v-other" }])]) // another repo, another vessel
      await miss([...base, install(8, [{ repo: "r-gap", commit: "c1" }], "detector")]) // not the owner's row
      await miss([askR, ch, schema, q("q-old", 5), install(6, [{ repo: "r-gap", commit: "c1" }]), held("h1", 7, "q-old")]) // held after it
      await miss([askR, ch, schema, q("q-old", 5), install(8, [{ repo: "r-gap", commit: "c1" }])]) // never held: it was sent
      await miss([ask, ch, schema, q("q-old", 5), held("h1", 6, "q-old"), install(8, [{ repo: "undefined", commit: "c1" }])]) // a root with no repo
      await miss([...base, install(8, [{ repo: "r-gap", commit: "c1" }])], "w-other") // another root's repo
      await miss([ask, ch, schema, q("q-old", 5), held("h1", 6, "q-old"), install(8, [{ commit: "c1", vessel: "v-other" }])]) // neither names a repo
      // a vessel that serves something, but not this request's call
      await miss([...base, install(8, [{ repo: "r-tool", commit: "c1", vessel: "producer-x" }])])
      // an install another held row of the root is due again over is not this request's: its own hold came after it
      await miss([askR, ch, schema, { shape: "gitWorktree", id: "x1", seq: 4, role: "walk" }, held("hx", 5, "x1"), q("q-old", 6),
        install(8, [{ repo: "r-gap", commit: "c1" }]), held("h1", 9, "q-old")])
      // nor when it serves another request's call on this root: only the held request's own call is asked of
      served.add("git_commit")
      try {
        const other = { shape: "request", id: "q-other", seq: 4, role: "described", input_refs: ["w1"], pointer: { type: "git_commit" } }
        await miss([askR, ch, schema, other, q("q-old", 5), held("h1", 6, "q-old"), install(8, [{ repo: "r-tool", commit: "c1", vessel: "producer-x" }])])
      } finally {
        served.delete("git_commit")
      }
      await miss([...base, { ...install(8, [{ repo: "r-gap", commit: "c1" }]), shape: "repository" }]) // an owner row of another shape
      await miss([...base, install(8, [null, "r-gap", { repo: "r-other", commit: "c1" }])]) // entries that name nothing
      // held again after the install (a hold row for the same request, its reason already told): the install is older
      // than its latest telling, so it is not news to it
      await miss([...base, install(8, [{ repo: "r-gap", commit: "c1" }]), held("h2", 9, "q-old")])
    } finally {
      served.delete("request")
    }
  })

  test("[MUST-FAIL] discovery is asked who serves a held request's call only while an install naming a vessel is newer than its latest hold, and it is still the root's latest", async () => {
    served.add("request")
    try {
      const schema = { shape: "shape_schema", id: "s-q3", seq: 3, role: "owner", target: "request", inputs: ["world_changed"] }
      const q = { shape: "request", id: "q-old", seq: 5, role: "described", input_refs: ["w1"], pointer: { type: "fs_edit" } }
      const h = (id: string, seq: number) => ({ shape: "failure", kind: "skip", id, seq, role: "walk", request_ref: "q-old", unserved: ["fs_edit (requires fileContent)"] })
      const reads = async (rows: any[]) => {
        asked.length = 0
        await onRoot(rows)
        return asked.filter((p) => p.type === "vesselCapability" && p.shape === "fs_edit").length
      }
      const iw = (seq: number) => install(seq, [{ repo: "r-x", commit: "c1", vessel: "v-x" }])
      const none = await reads([ask, ch, schema, q, h("h1", 6)])
      // an install older than the request's latest hold: news to no one, so nothing more is asked
      expect(await reads([ask, ch, schema, q, iw(4), h("h1", 6)])).toBe(none)
      expect(await reads([ask, ch, schema, q, h("h1", 6), iw(8), h("h2", 9)])).toBe(none)
      // its latest hold by seq, in whatever order the pool holds them
      expect(await reads([ask, ch, schema, q, h("h2", 9), iw(8), h("h1", 6)])).toBe(none)
      // a held request the root has since made again is no longer waiting: its install is news to no one
      expect(await reads([ask, ch, schema, q, h("h1", 6), iw(8), { ...q, id: "q-new", seq: 10 }])).toBe(none)
      // an install naming no vessel needs no one asked
      expect(await reads([ask, ch, schema, q, h("h1", 6), install(8, [{ repo: "r-x", commit: "c1" }])])).toBe(none)
      // newer than it, naming a vessel: asked
      expect(await reads([ask, ch, schema, q, h("h1", 6), iw(8)])).toBeGreaterThan(none)
    } finally {
      served.delete("request")
    }
  })

  test("[MUST-FAIL] a restart row is no news to a produce that reads its shape: only an install bearing on a held request is", async () => {
    served.add("request")
    try {
      const schema = { shape: "shape_schema", id: "s-q3", seq: 3, role: "owner", target: "request", inputs: ["world_changed"], context: ["infra_window"] }
      const q = { shape: "request", id: "q-old", seq: 5, role: "described", input_refs: ["w1"], pointer: { type: "fs_edit" } }
      expect(await onRoot([ask, ch, schema, q])).not.toContain("produce/request/ch1")
      expect(await onRoot([ask, ch, schema, q, install(8)])).not.toContain("produce/request/ch1")
      expect(await onRoot([ask, ch, schema, q, install(8, [{ repo: "r-any", commit: "c1", vessel: "walk-test" }])])).not.toContain("produce/request/ch1")
    } finally {
      served.delete("request")
    }
  })

  test("[MUST-FAIL] a call refused here is called once more for a request made after an install bearing on it, and settled again by its next refusal", async () => {
    served.add("git_commit")
    try {
      const askR = { shape: "world_changed", id: "w1", seq: 1, role: "person", what: "x", repo: "r-gap" }
      const req = (id: string, seq: number) => ({ shape: "request", id, seq, role: "described", pointer: { type: "git_commit", cwd: "/c", message: "fix" }, input_refs: ["w1"] })
      const refusal = (n: number, seq: number, from: string) => [
        { shape: "selection", id: `s${n}`, seq, role: "walk", a: "call/git_commit", from, root: "w1" },
        { shape: "hop", id: `h${n}`, seq: seq + 1, role: "walk", phase: "started", kind: "call", call_id: `c${n}`, pointer_type: "git_commit", selection_ref: `s${n}` },
        { shape: "failure", id: `f${n}`, seq: seq + 2, role: "walk", call_id: `c${n}`, selection_ref: `s${n}`, status: 200, blames: "request", body: "nothing new to commit" }]
      const base = [askR, req("q1", 2), ...refusal(1, 3, "q1"), req("q2", 6)]
      const calls = async (rows: any[]) => (await onRoot(rows)).includes("call/git_commit")
      const iw = install(8, [{ repo: "r-gap", commit: "c1" }])
      expect(await calls(base)).toBe(false)
      // the request it found held is not called again: the one try is the request made again over the install
      expect(await calls([...base, iw])).toBe(false)
      expect(await calls([...base, iw, req("q3", 10)])).toBe(true)
      expect(await calls([...base, install(8, [{ repo: "r-other", commit: "c1" }]), req("q3", 10)])).toBe(false)
      // keyed by the call: another call's refusal, newer than the install, leaves this call's window open
      const other = (n: number, seq: number) => [
        { shape: "request", id: `qo${n}`, seq, role: "described", pointer: { type: "fs_read", path: "/x" }, input_refs: ["w1"] },
        { shape: "selection", id: `so${n}`, seq: seq + 1, role: "walk", a: "call/fs_read", from: `qo${n}`, root: "w1" },
        { shape: "hop", id: `ho${n}`, seq: seq + 2, role: "walk", phase: "started", kind: "call", call_id: `co${n}`, pointer_type: "fs_read", selection_ref: `so${n}` },
        { shape: "failure", id: `fo${n}`, seq: seq + 3, role: "walk", call_id: `co${n}`, selection_ref: `so${n}`, status: 200, blames: "request", body: "no such file" }]
      expect(await calls([askR, req("q1", 2), ...refusal(1, 3, "q1"), iw, ...other(1, 9), req("q3", 14)])).toBe(true)
      // the vessel serving the call, installed: the same one try; a vessel not serving it is no news
      expect(await calls([...base, install(8, [{ repo: "r-tool", commit: "c1", vessel: "producer-x" }]), req("q3", 10)])).toBe(true)
      expect(await calls([...base, install(8, [{ repo: "r-tool", commit: "c1", vessel: "v-other" }]), req("q3", 10)])).toBe(false)
      expect(await calls([...base, iw, req("q3", 10), ...refusal(2, 11, "q3")])).toBe(false)
      // and stays settled for the request after that: the install came before its latest refusal, so it was tried
      expect(await calls([...base, iw, req("q3", 10), ...refusal(2, 11, "q3"), req("q4", 14)])).toBe(false)
      expect(await calls([askR, req("q1", 2), install(3, [{ repo: "r-gap", commit: "c1" }]), ...refusal(1, 4, "q1"), req("q2", 7)])).toBe(false)
    } finally {
      served.delete("git_commit")
    }
  })

  test("[MUST-FAIL] what a tick cost is only in timing: two selections that differ in it alone are the same choice", async () => {
    const { selectionRow } = await import("../src/loop")
    const option = { cand: { id: "call/fileContent", kind: "call", pointer: {}, calls: [], t: "" }, pool: [...pool], context: ["world_changed", "asker:person", "age:0"], cell: "call/fileContent|world_changed,asker:person,age:0", skipped: [], root: "w1" }
    const post = { at_seq: 9, posts: [{ cell: option.cell, alpha: 1, beta: 1 }] }
    const fast = { episodes_ms: 1, episodes_reads: 1, choices_ms: 2, posterior_ms: 3, posterior_reads: 1, draw_ms: 0, cands: 1, cells: 1 }
    const slow = { episodes_ms: 9000, episodes_reads: 4, choices_ms: 800, posterior_ms: 7000, posterior_reads: 2, draw_ms: 5, cands: 1, cells: 1 }
    const a = selectionRow("treated", [option as any], post, 7, 0, fast)
    const b = selectionRow("treated", [option as any], post, 7, 0, slow)
    const { timing: ta, ...restA } = a as Record<string, unknown>
    const { timing: tb, ...restB } = b as Record<string, unknown>
    expect(ta).toEqual(fast)
    expect(tb).toEqual(slow)
    expect(restA).toEqual(restB) // the cell, its context, pool_refs, input_refs, a, from and root are untouched by timing
    // and the walk offers the same moves whether the pool holds the fast or the slow selection
    const sel = (t: object, id: string) => ({ ...(selectionRow("treated", [option as any], post, 7, 0, t as any)), id, seq: 20, role: "walk", writer: "walk" })
    const ids = async (s: object) => (await applicable([...pool, s] as any)).map((c) => c.id).sort()
    expect(await ids(sel(fast, "s1"))).toEqual(await ids(sel(slow, "s1")))
  })

  test("a precondition row not written by the owner binds nothing (a guard)", async () => {
    const forged = { shape: "requires", id: "rq9", seq: 7, role: "walk", for: "fileContent", needs: "change_wanted", where: { wanted: true } }
    expect((await applicable([...pool, forged] as any)).map((c) => c.id)).toContain("call/fileContent")
  })

  test("producers are asked of discovery as vesselCapability, by shape", () => {
    expect(asked.length).toBeGreaterThan(0)
    for (const p of asked) expect(p.type).toBe("vesselCapability")
  })
})

describe("walk vessel process", () => {
  let discovery: Fake
  let port: number
  let vessel: ReturnType<typeof run>

  beforeAll(async () => {
    // /resolve never answers, so the walk stays parked on its first records call.
    discovery = fake((path) =>
      path === "/resolve" ? new Promise<Response>(() => {}) : Response.json(path === "/heartbeat" ? { nextHeartbeatMs: 600000 } : { ok: true }))
    port = freePort()
    vessel = run("src/index.ts", {
      WALK_VESSEL_ID: "walk-test", WALK_PORT: String(port), DISCOVERY_URL: discovery.url,
      WALK_ENDPOINT: `http://127.0.0.1:${port}`, METABOB_API_KEY: NODE_KEY,
    })
    await healthy(port)
    for (let i = 0; i < 200 && !discovery.seen.some((s) => s.path === "/resolve"); i++) await Bun.sleep(25)
  })

  afterAll(() => {
    vessel?.kill()
    discovery?.stop()
  })

  test("/health answers 200 with the vessel id only", async () => {
    const r = await fetch(`http://127.0.0.1:${port}/health`)
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ vessel: "walk-test" })
  })

  test("[MUST-FAIL] the shape it registers is answered: walk_heartbeat says it is alive; any other shape is not served", async () => {
    const ask = (body: unknown) => fetch(`http://127.0.0.1:${port}/v2/impulses/resolve`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    })
    const hb = await ask({ impulse: { pointer: { type: "walk_heartbeat" } } })
    expect(hb.status).toBe(200)
    expect(await hb.json()).toEqual({ vessel: "walk-test", alive: true })
    expect((await ask({ pointer: { type: "walk_heartbeat" } })).status).toBe(200)
    const other = await ask({ impulse: { pointer: { type: "answer" } } })
    expect(other.status).toBe(404)
    expect(String(((await other.json()) as { error: string }).error)).toContain("not served")
    // a path with no route answers a bare 404, which a caller can tell apart from the walk saying no
    const none = await fetch(`http://127.0.0.1:${port}/no-such-route`, { method: "POST" })
    expect(none.status).toBe(404)
    expect(await none.text()).toBe("")
  })

  test("registers under the node key, with no forward time limit", () => {
    const reg = discovery.seen.find((s) => s.path === "/register")
    expect(reg?.auth).toBe(`ApiKey ${NODE_KEY}`)
    expect((reg?.body as { resolve_timeout_ms: number }).resolve_timeout_ms).toBe(2147483647)
  })

  test("[MUST-FAIL] describes the rows it writes as written, never as shapes it serves", () => {
    const body = discovery.seen.find((s) => s.path === "/register")?.body as {
      shapes: string[]; writes: string[]; shape_descriptions: Record<string, string>
    }
    expect([...body.writes].sort()).toEqual(["failure", "hop", "request_acts", "selection"])
    for (const w of body.writes) {
      expect(body.shapes).not.toContain(w)
      expect(body.shape_descriptions[w]?.length ?? 0).toBeGreaterThan(0)
    }
    expect(body.shape_descriptions.hop).toContain("pointer_type")
    expect(body.shape_descriptions.hop).toContain("never a shape to call")
    expect(body.shape_descriptions.hop).toContain("until")
    expect(body.shape_descriptions.selection).toContain("arm")
    for (const w of body.writes) expect(body.shape_descriptions[w].length).toBeLessThanOrEqual(1024)
  })

  test("its first call goes to discovery /resolve by shape: the wait for its own arm row", () => {
    const first = discovery.seen.find((s) => s.path === "/resolve")
    expect(first?.auth).toBe(`ApiKey ${NODE_KEY}`)
    expect(first?.body).toEqual({ pointer: { shapes: ["arm"], after_seq: 0, where: { vessel_id: "walk-test" }, type: "record_wait_exact" } })
  })

  test("a missing boot value exits 1 and names it, never its value", async () => {
    const { code, stderr } = await exitsNaming("src/index.ts", {
      WALK_VESSEL_ID: "walk-test", WALK_PORT: String(freePort()), DISCOVERY_URL: discovery.url, WALK_ENDPOINT: "x",
    })
    expect(code).toBe(1)
    expect(stderr).toContain("missing env METABOB_API_KEY")
    expect(stderr).not.toContain(NODE_KEY)
  })
})

describe("what records answers is used only when it is the shape asked for", () => {
  beforeAll(() => {
    Object.assign(process.env, {
      WALK_VESSEL_ID: "walk-test", WALK_PORT: "1", DISCOVERY_URL: "http://discovery.test",
      WALK_ENDPOINT: "http://walk.test", METABOB_API_KEY: NODE_KEY,
    })
  })

  test("[MUST-FAIL] an arm row needs a named arm and a finite as_of_seq; an episodes answer needs roots and shared; a posterior one post per cell", async () => {
    const { isArm, isEpisodes, isPosterior } = await import("../src/loop")
    for (const bad of [null, undefined, {}, { ok: true }, { arm: "treated" }, { arm: "treated", as_of_seq: "99" }, { arm: "", as_of_seq: 1 }, { arm: "treated", as_of_seq: Number.NaN }, [{ arm: "treated", as_of_seq: 1 }]]) {
      expect([bad, isArm(bad)]).toEqual([bad, false])
    }
    expect(isArm({ shape: "arm", arm: "treated", as_of_seq: 99 })).toBe(true)
    for (const bad of [null, {}, { ok: true }, { roots: [] }, { shared: [] }, "x"]) expect([bad, isEpisodes(bad)]).toEqual([bad, false])
    expect(isEpisodes([])).toBe(true)
    expect(isEpisodes({ shared: [], roots: [] })).toBe(true)
    expect(isPosterior(2)({ at_seq: 3, posts: [{}, {}] })).toBe(true)
    for (const bad of [{ at_seq: 3, posts: [{}] }, { at_seq: Number.NaN, posts: [{}, {}] }, { posts: [{}, {}] }, null, { ok: true }]) expect([bad, isPosterior(2)(bad)]).toEqual([bad, false])
  })

  test("[MUST-FAIL] readUntil reads again after a pause until the answer is the shape asked for, and says so once a minute", async () => {
    const { readUntil, isArm } = await import("../src/loop")
    const answers: unknown[] = [{ ok: true }, null, { shape: "arm", arm: "treated", as_of_seq: 7 }]
    const pauses: number[] = []
    const logged: string[] = []
    const log = console.log
    console.log = (...a: unknown[]) => { logged.push(a.join(" ")) }
    try {
      const got = await readUntil(async () => answers.shift(), isArm, "arm row", async (ms) => { pauses.push(ms) }, () => 0, () => { throw new Error("gave up") })
      expect(got).toEqual({ shape: "arm", arm: "treated", as_of_seq: 7 })
    } finally { console.log = log }
    expect(pauses).toEqual([2000, 2000])
    expect(logged).toEqual(["[walk] records answered no arm row; reading again (0 s)"])
  })

  test("[MUST-FAIL] a wait that never gets the right shape is said every 20 s and ends after READ_WAIT_MS with a stop the unit restarts", async () => {
    const { readUntil, isArm, READ_WAIT_MS } = await import("../src/loop")
    let t = 0
    let gaveUp = 0
    const logged: string[] = []
    const errors: string[] = []
    const [log, err] = [console.log, console.error]
    console.log = (...a: unknown[]) => { logged.push(a.join(" ")) }
    console.error = (...a: unknown[]) => { errors.push(a.join(" ")) }
    try {
      // The stand-in refuses past 200 reads: with no bound, the loop would spin on the fake clock and fill memory.
      let reads = 0
      const read = async () => { if (++reads > 200) throw new Error("read again past any bound: the wait has no end"); return { ok: true, why: "x" } }
      const got = await readUntil(read, isArm, "arm row", async (ms) => { t += ms }, () => t, () => { gaveUp++ })
      expect(got).toBeUndefined()
    } finally { [console.log, console.error] = [log, err] }
    expect(READ_WAIT_MS).toBe(60_000)
    expect(gaveUp).toBe(1)
    expect(logged).toEqual(["0 s", "20 s", "40 s"].map((n) => `[walk] records answered no arm row; reading again (${n})`))
    expect(errors).toEqual(["[walk] records answered no arm row for 60 s (last: an object with keys [ok,why]); stopping so the unit restarts"])
    const { shapeOf } = await import("../src/loop")
    expect([shapeOf(null), shapeOf([1, 2]), shapeOf("s"), shapeOf({ secret: "v" })]).toEqual(["null", "a list of 2", "string", "an object with keys [secret]"])
  })
})

describe("a records that answers a non-row while it restarts", () => {
  let discovery: Fake
  let vessel: ReturnType<typeof run>
  let selection: Record<string, any> | undefined
  let printed = ""
  const asked: Record<string, number> = {}

  beforeAll(async () => {
    const pool = [
      { shape: "world_changed", id: "w1", seq: 2, writer: "kid-person", role: "person", what: "x", t: new Date().toISOString() },
      { shape: "channel", id: "ch1", seq: 3, writer: "owner", role: "owner", calls: [] },
      { shape: "shape_schema", id: "s1", seq: 4, writer: "owner", role: "owner", target: "answer", inputs: ["world_changed"] },
    ]
    // The first answer to each read is what discovery gave while records re-registered: a 200 that is no row.
    const first = (k: string) => { asked[k] = (asked[k] ?? 0) + 1; return asked[k] === 1 }
    discovery = fake((path, body) => {
      if (path !== "/resolve") return Response.json(path === "/heartbeat" ? { nextHeartbeatMs: 600000 } : { ok: true })
      const p = body.pointer
      if (p.type === "record_wait_exact") return Response.json(first("arm") ? { ok: true } : { shape: "arm", id: "arm1", seq: 1, arm: "treated", as_of_seq: 99 })
      if (p.type === "record_read" && p.roots === "all") {
        return Response.json(first("episodes") ? { ok: true } : { shared: pool.slice(1, 3), roots: [{ root: pool[0], rows: [pool[0]] }] })
      }
      if (p.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "v" }] } })
      if (p.type === "shapeDescriptions") return Response.json({ shape_answers: {} })
      if (p.type === "posterior") return Response.json(first("posterior") ? {} : { at_seq: 6, posts: p.cells.map(() => ({ alpha: 2, beta: 1, from: "move" })) })
      if (p.type === "record_write" && p.row?.shape === "selection" && !selection) selection = p.row
      if (p.type === "record_write") return Response.json({ ...p.row, id: `r${Math.random()}`, seq: 7 })
      return new Promise<Response>(() => {})
    })
    const port = freePort()
    vessel = run("src/index.ts", {
      WALK_VESSEL_ID: "walk-test", WALK_PORT: String(port), DISCOVERY_URL: discovery.url,
      WALK_ENDPOINT: `http://127.0.0.1:${port}`, METABOB_API_KEY: NODE_KEY,
    })
    void (async () => { const d = new TextDecoder(); for await (const c of vessel.stdout as any) printed += d.decode(c, { stream: true }) })()
    await healthy(port)
    for (let i = 0; i < 600 && !selection; i++) await Bun.sleep(25)
  }, 30_000)

  afterAll(() => {
    vessel?.kill()
    discovery?.stop()
  })

  test("[MUST-FAIL] the walk waits out the non-rows and draws with its real arm and the evidence records gave, without stopping", () => {
    expect(asked.arm ?? 0).toBeGreaterThanOrEqual(2)
    expect(asked.episodes ?? 0).toBeGreaterThanOrEqual(2)
    expect(selection?.arm).toBe("treated")
    expect(selection?.posts_seq).toBe(6)
    for (const p of selection?.posts ?? [undefined]) expect(p).toEqual({ alpha: 2, beta: 1, from: "move" })
    expect(vessel.exitCode).toBeNull()
    for (const what of ["arm row", "episodes", "posterior"]) expect(printed).toContain(`[walk] records answered no ${what}; reading again`)
  })
})

describe("a root with moves that was not drawn is not stalled (the chain hands the check every root's options)", () => {
  let discovery: Fake
  let vessel: ReturnType<typeof run>
  const written: Array<Record<string, any>> = []

  beforeAll(async () => {
    // Two open asks, each with a move (an answer to produce), both far more than the rule's rows behind the tick.
    const roots = [2, 3].map((seq) => ({ shape: "world_changed", id: `w${seq}`, seq, writer: "kid-person", role: "person", what: "x", t: new Date().toISOString() }))
    // A third open root no schema takes and no call needs: no move at all, the control that the check runs
    const idle = { shape: "gap", id: "g1", seq: 1, writer: "detector", role: "detector", gap_id: "x", status: "open" }
    const shared = [
      { shape: "channel", id: "ch1", seq: 4, writer: "owner", role: "owner", calls: [] },
      { shape: "shape_schema", id: "s1", seq: 5, writer: "owner", role: "owner", target: "answer", inputs: ["world_changed"] },
      { shape: "stall_rule", id: "sr", seq: 6, writer: "owner", role: "owner", after_rows: 5 },
    ]
    discovery = fake((path, body) => {
      if (path !== "/resolve") return Response.json(path === "/heartbeat" ? { nextHeartbeatMs: 600000 } : { ok: true })
      const p = body.pointer
      if (p.type === "record_wait_exact") return Response.json({ shape: "arm", id: "arm1", seq: 1, arm: "treated", as_of_seq: 99 })
      if (p.type === "record_read" && p.roots === "all") return Response.json({ shared, roots: [...roots, idle].map((r) => ({ root: r, rows: [r] })) })
      if (p.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "v" }] } })
      if (p.type === "shapeDescriptions") return Response.json({ shape_answers: {} })
      if (p.type === "posterior") return Response.json({ at_seq: 6, posts: p.cells.map(() => ({ alpha: 2, beta: 1, from: "move" })) })
      if (p.type === "record_write") {
        written.push(p.row)
        return Response.json({ ...p.row, id: `r${written.length}`, seq: p.row?.shape === "selection" ? 100 : 100 + written.length })
      }
      return new Promise<Response>(() => {})
    })
    const port = freePort()
    vessel = run("src/index.ts", {
      WALK_VESSEL_ID: "walk-test", WALK_PORT: String(port), DISCOVERY_URL: discovery.url,
      WALK_ENDPOINT: `http://127.0.0.1:${port}`, METABOB_API_KEY: NODE_KEY,
    })
    await healthy(port)
    // the drawn move's started hop is written after the tick's stall rows, so once it is here they are too
    for (let i = 0; i < 600 && !written.some((r) => r.shape === "hop"); i++) await Bun.sleep(25)
  }, 30_000)

  afterAll(() => {
    vessel?.kill()
    discovery?.stop()
  })

  test("[MUST-FAIL] two roots with moves, one drawn, both past the rule's rows: no stall row for either; the root with none gets one", () => {
    expect(written.filter((r) => r.shape === "selection")).toHaveLength(1)
    expect(written.some((r) => r.shape === "hop")).toBe(true)
    const stalled = written.filter((r) => r.shape === "failure" && r.kind === "stall")
    expect(stalled.map((r) => r.root)).toEqual(["g1"])
    expect(stalled[0]).toMatchObject({ input_refs: ["g1"], rows: 5 })
    expect("selection_ref" in stalled[0]).toBe(false)
  })
})

describe("a tick's request_acts carries what is gated on its root (deployment G3: the tick passing gated on)", () => {
  let discovery: Fake
  let vessel: ReturnType<typeof run>
  let acts: Record<string, any> | undefined

  beforeAll(async () => {
    const ask = { shape: "world_changed", id: "w1", seq: 2, writer: "kid-person", role: "person", what: "x", t: new Date().toISOString() }
    const shared = [
      { shape: "channel", id: "ch1", seq: 3, writer: "owner", role: "owner", calls: [] },
      { shape: "shape_schema", id: "s1", seq: 4, writer: "owner", role: "owner", target: "answer", inputs: ["world_changed"] },
      { shape: "requires", id: "rq", seq: 5, writer: "owner", role: "owner", for: "git_land", needs: "land_verdict", where: { r: 1 }, latest_by: "tree", group: "verdict" },
    ]
    discovery = fake((path, body) => {
      if (path !== "/resolve") return Response.json(path === "/heartbeat" ? { nextHeartbeatMs: 600000 } : { ok: true })
      const p = body.pointer
      if (p.type === "record_wait_exact") return Response.json({ shape: "arm", id: "arm1", seq: 1, arm: "treated", as_of_seq: 99 })
      if (p.type === "record_read" && p.roots === "all") return Response.json({ shared, roots: [{ root: ask, rows: [ask] }] })
      if (p.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "v" }] } })
      if (p.type === "shapeDescriptions") return Response.json({ shape_answers: {} })
      if (p.type === "posterior") return Response.json({ at_seq: 6, posts: p.cells.map(() => ({ alpha: 2, beta: 1, from: "move" })) })
      if (p.type === "record_write" && p.row?.shape === "request_acts" && !acts) acts = p.row
      if (p.type === "record_write") return Response.json({ ...p.row, id: `r${Math.random()}`, seq: 7 })
      return new Promise<Response>(() => {})
    })
    const port = freePort()
    vessel = run("src/index.ts", {
      WALK_VESSEL_ID: "walk-test", WALK_PORT: String(port), DISCOVERY_URL: discovery.url,
      WALK_ENDPOINT: `http://127.0.0.1:${port}`, METABOB_API_KEY: NODE_KEY,
    })
    await healthy(port)
    for (let i = 0; i < 600 && !acts; i++) await Bun.sleep(25)
  }, 30_000)

  afterAll(() => {
    vessel?.kill()
    discovery?.stop()
  })

  test("[MUST-FAIL] the written row names the gated call and what it needs", () => {
    expect(String(acts?.gated?.git_land)).toStartWith("git_land (requires land_verdict")
  })
})

describe("a records that never answers the shape asked for", () => {
  let discovery: Fake
  let vessel: ReturnType<typeof run>
  let printed = ""
  let code: number | null = null

  beforeAll(async () => {
    discovery = fake((path, body) => {
      if (path !== "/resolve") return Response.json(path === "/heartbeat" ? { nextHeartbeatMs: 600000 } : { ok: true })
      if (body.pointer.type === "record_wait_exact") return Response.json({ ok: true })
      return new Promise<Response>(() => {})
    })
    const port = freePort()
    vessel = run("src/index.ts", {
      WALK_VESSEL_ID: "walk-test", WALK_PORT: String(port), DISCOVERY_URL: discovery.url,
      WALK_ENDPOINT: `http://127.0.0.1:${port}`, METABOB_API_KEY: NODE_KEY,
    })
    void (async () => { const d = new TextDecoder(); for await (const c of vessel.stderr as any) printed += d.decode(c, { stream: true }) })()
    code = await Promise.race([vessel.exited, Bun.sleep(80_000).then(() => null)])
  }, 90_000)

  afterAll(() => {
    vessel?.kill()
    discovery?.stop()
  })

  test("[MUST-FAIL] the walk exits non-zero within the bound, naming what it got, so its unit restarts it", () => {
    expect(code).not.toBeNull()
    expect(code).not.toBe(0)
    expect(printed).toContain("[walk] records answered no arm row for 6")
    expect(printed).toContain("(last: an object with keys [ok]); stopping so the unit restarts")
  })
})

describe("cell context", () => {
  let discovery: Fake
  let vessel: ReturnType<typeof run>
  let cells: string[] = []
  let selection: Record<string, any> | undefined

  beforeAll(async () => {
    const pool = [
      { shape: "world_changed", id: "w1", seq: 2, writer: "kid-person", role: "person", what: "x", t: new Date().toISOString() },
      { shape: "channel", id: "ch1", seq: 3, writer: "owner", role: "owner", calls: [] },
      { shape: "shape_schema", id: "s1", seq: 4, writer: "owner", role: "owner", target: "answer", inputs: ["world_changed"] },
      { shape: "selection", id: "own1", seq: 5, writer: "walk-test", role: "walk" },
      { shape: "failure", id: "own2", seq: 6, writer: "walk-test", role: "walk" },
    ]
    discovery = fake((path, body) => {
      if (path !== "/resolve") return Response.json(path === "/heartbeat" ? { nextHeartbeatMs: 600000 } : { ok: true })
      const p = body.pointer
      if (p.type === "record_wait_exact") return Response.json({ shape: "arm", id: "arm1", seq: 1, arm: "treated", as_of_seq: 99 })
      if (p.type === "record_read" && p.roots === "all") {
        return Response.json({ shared: pool.slice(1, 3), roots: [{ root: pool[0], rows: [pool[0], ...pool.slice(3)] }] })
      }
      if (p.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "v" }] } })
      if (p.type === "shapeDescriptions") return Response.json({ shape_answers: {} })
      if (p.type === "posterior") {
        if (cells.length === 0) cells = p.cells
        return Response.json({ at_seq: 6, posts: p.cells.map(() => ({ alpha: 1, beta: 1, from: "move" })) })
      }
      if (p.type === "record_write" && p.row?.shape === "selection" && !selection) selection = p.row
      if (p.type === "record_write") return Response.json({ ...p.row, id: `r${Math.random()}`, seq: 7 })
      return new Promise<Response>(() => {})
    })
    const port = freePort()
    vessel = run("src/index.ts", {
      WALK_VESSEL_ID: "walk-test", WALK_PORT: String(port), DISCOVERY_URL: discovery.url,
      WALK_ENDPOINT: `http://127.0.0.1:${port}`, METABOB_API_KEY: NODE_KEY,
    })
    await healthy(port)
    for (let i = 0; i < 200 && (cells.length === 0 || !selection); i++) await Bun.sleep(25)
  })

  afterAll(() => {
    vessel?.kill()
    discovery?.stop()
  })

  test("[MUST-FAIL] the selection row keeps the level of evidence each posterior came from", () => {
    expect(selection?.posts?.length ?? 0).toBeGreaterThan(0)
    for (const p of selection!.posts) expect(p).toEqual({ alpha: 1, beta: 1, from: "move" })
  })

  test("[MUST-FAIL] a cell's context is the shapes the move reads among rows the walk did not write, then the root's asker and age", () => {
    expect(cells.length).toBeGreaterThan(0)
    for (const c of cells) expect(c.split("|")[1]).toBe("world_changed,asker:person,age:0")
    expect(selection?.cell_scheme).toBe("reads")
  })

  test("[MUST-FAIL] the selection row carries what the tick cost: each part's ms and each read's tries", () => {
    const t = selection?.timing
    expect(t).toBeDefined()
    for (const k of ["episodes_ms", "choices_ms", "posterior_ms", "draw_ms"]) expect(t[k]).toBeGreaterThanOrEqual(0)
    expect(t.episodes_reads).toBeGreaterThanOrEqual(1)
    expect(t.posterior_reads).toBeGreaterThanOrEqual(1)
    expect(t.cands).toBeGreaterThanOrEqual(1)
    expect(t.cells).toBeGreaterThanOrEqual(1)
  })
})

describe("the declared answers read", () => {
  test("[MUST-FAIL] a discovery that refuses the shapeDescriptions read leaves the walk going, with no answers", async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response("unavailable", { status: 500 })) as unknown as typeof fetch
    const exit = process.exit
    let exited = false
    process.exit = ((() => { exited = true }) as unknown) as typeof process.exit
    try {
      const { shapeAnswers } = await import("../src/calls")
      expect(await shapeAnswers()).toEqual({})
      expect(exited).toBe(false)
    } finally {
      globalThis.fetch = realFetch
      process.exit = exit
    }
  })
})

describe("a stop mid-call", () => {
  test("[MUST-FAIL] a SIGTERM ends the call in flight as a failure the callee is blamed for, then exits 0", async () => {
    const rows: Array<Record<string, any>> = []
    const pool = [
      { shape: "world_changed", id: "w1", seq: 2, writer: "kid-person", role: "person", what: "x", t: new Date().toISOString() },
      { shape: "channel", id: "ch1", seq: 3, writer: "owner", role: "owner", calls: [] },
      { shape: "shape_schema", id: "s1", seq: 4, writer: "owner", role: "owner", target: "answer", inputs: ["world_changed"] },
    ]
    const discovery = fake((path, body) => {
      if (path !== "/resolve") return Response.json(path === "/heartbeat" ? { nextHeartbeatMs: 600000 } : { ok: true })
      const p = body.pointer
      if (p.type === "record_wait_exact") return Response.json({ shape: "arm", id: "arm1", seq: 1, arm: "treated", as_of_seq: 99 })
      if (p.type === "record_read" && p.roots === "all") return Response.json({ shared: pool.slice(1), roots: [{ root: pool[0], rows: [pool[0]] }] })
      if (p.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "v" }] } })
      if (p.type === "shapeDescriptions") return Response.json({ shape_answers: {} })
      if (p.type === "posterior") return Response.json({ at_seq: 6, posts: p.cells.map(() => ({ alpha: 1, beta: 1 })) })
      if (p.type === "record_write") {
        rows.push(p.row)
        return Response.json({ ...p.row, id: `r${rows.length}`, seq: 10 + rows.length })
      }
      return new Promise<Response>(() => {}) // the produce never comes back: it is in flight when the stop comes
    })
    const port = freePort()
    const vessel = run("src/index.ts", {
      WALK_VESSEL_ID: "walk-test", WALK_PORT: String(port), DISCOVERY_URL: discovery.url,
      WALK_ENDPOINT: `http://127.0.0.1:${port}`, METABOB_API_KEY: NODE_KEY,
    })
    try {
      await healthy(port)
      await until(() => rows.some((r) => r.shape === "hop" && r.phase === "started"), "a started hop")
      const started = rows.find((r) => r.shape === "hop" && r.phase === "started")!
      vessel.kill("SIGTERM")
      expect(await vessel.exited).toBe(0)
      const ends = rows.filter((r) => r.call_id === started.call_id && r !== started)
      expect(ends).toHaveLength(1)
      expect(ends[0]).toMatchObject({ shape: "failure", status: 0, selection_ref: started.selection_ref })
      expect("kind" in ends[0]).toBe(false)
      // nothing new is chosen once stopping
      expect(rows.filter((r) => r.shape === "selection")).toHaveLength(1)
    } finally {
      vessel.kill()
      discovery.stop()
    }
  })
})

describe("a template the walk will not run", () => {
  const realFetch = globalThis.fetch
  afterAll(() => { globalThis.fetch = realFetch })

  test("[MUST-FAIL] leaves one failure row naming the unserved shapes, once per template in the episode", async () => {
    Object.assign(process.env, {
      WALK_VESSEL_ID: "walk-test", WALK_PORT: "1", DISCOVERY_URL: "http://discovery.test",
      WALK_ENDPOINT: "http://walk.test", METABOB_API_KEY: NODE_KEY,
    })
    const written: Array<Record<string, any>> = []
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      if (pointer.type === "record_write") written.push(pointer.row)
      return Response.json({ ...pointer.row, id: "r", seq: 1 })
    }) as unknown as typeof fetch
    const { recordSkipped } = await import("../src/calls")
    const sel = { shape: "selection", id: "sel-3", seq: 11 } as any
    await recordSkipped([], [{ id: "t-hop", unserved: ["hop"] }], sel)
    expect(written).toHaveLength(1)
    expect(written[0]).toMatchObject({ shape: "failure", kind: "skip", template_ref: "t-hop", unserved: ["hop"], selection_ref: "sel-3" })
    expect("call_id" in written[0] || "status" in written[0]).toBe(false)
    expect(String(written[0].body)).toContain("hop")
    const earlier = { shape: "failure", id: "f1", seq: 12, kind: "skip", template_ref: "t-hop", unserved: ["hop"] } as any
    await recordSkipped([earlier], [{ id: "t-hop", unserved: ["hop"] }], sel)
    expect(written).toHaveLength(1)
  })

  test("[MUST-FAIL] a request its call must wait for is said once per reason, naming the request", async () => {
    const written: Array<Record<string, any>> = []
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      if (pointer.type === "record_write") written.push(pointer.row)
      return Response.json({ ...pointer.row, id: "r", seq: 1 })
    }) as unknown as typeof fetch
    const { recordSkipped } = await import("../src/calls")
    const sel = { shape: "selection", id: "sel-5", seq: 20 } as any
    const why = ["git_land (requires land_verdict)"]
    await recordSkipped([], [{ id: "a1", unserved: why, of: "request" }], sel)
    expect(written).toHaveLength(1)
    expect(written[0]).toMatchObject({ shape: "failure", kind: "skip", request_ref: "a1", unserved: why, selection_ref: "sel-5", input_refs: ["sel-5", "a1"] })
    expect("template_ref" in written[0]).toBe(false)
    expect(String(written[0].body)).toContain("request a1 cannot be called yet")
    const told = { shape: "failure", id: "f9", seq: 21, kind: "skip", request_ref: "a1", unserved: why } as any
    await recordSkipped([told], [{ id: "a1", unserved: why, of: "request" }], sel)
    expect(written).toHaveLength(1) // the same reason: nothing
    // the rows its reason compared are carried on the written row, so a producer shown the skip can be shown them
    await recordSkipped([], [{ id: "a2", unserved: why, of: "request", against_refs: ["lv-1"] }], sel)
    expect([written.length, written.pop()?.against_refs]).toEqual([2, ["lv-1"]]) // taken back off: the counts below are a1's
    await recordSkipped([told], [{ id: "a1", unserved: ["git_land (requires gap)"], of: "request" }], sel)
    expect(written).toHaveLength(2) // a new reason: said
  })

  test("[MUST-FAIL] a template skipped for a new reason says so once; the reason its latest row gives writes nothing", async () => {
    const written: Array<Record<string, any>> = []
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      if (pointer.type === "record_write") written.push(pointer.row)
      return Response.json({ ...pointer.row, id: "r", seq: 1 })
    }) as unknown as typeof fetch
    const { recordSkipped } = await import("../src/calls")
    const sel = { shape: "selection", id: "sel-4", seq: 13 } as any
    const old = { shape: "failure", id: "f2", seq: 10, kind: "skip", template_ref: "t1", unserved: ["outcome", "answer"] } as any
    await recordSkipped([old], [{ id: "t1", unserved: ["answer (no channel)"] }], sel)
    expect(written.map((r) => r.unserved)).toEqual([["answer (no channel)"]])
    const now = { ...old, id: "f3", seq: 14, unserved: ["answer (no channel)"] }
    await recordSkipped([old, now], [{ id: "t1", unserved: ["answer (no channel)"] }], sel)
    expect(written).toHaveLength(1) // the same reason as the latest row: nothing
    await recordSkipped([old, now], [{ id: "t1", unserved: ["answer", "outcome"] }], sel) // back to the old reason
    expect(written).toHaveLength(2)
  })
})

describe("a wait-for's row", () => {
  const realFetch = globalThis.fetch
  afterAll(() => { globalThis.fetch = realFetch })

  test("[MUST-FAIL] records the until it waited by, and nothing when the wait has none", async () => {
    Object.assign(process.env, {
      WALK_VESSEL_ID: "walk-test", WALK_PORT: "1", DISCOVERY_URL: "http://discovery.test",
      WALK_ENDPOINT: "http://walk.test", METABOB_API_KEY: NODE_KEY,
    })
    const written: Array<Record<string, any>> = []
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      if (pointer.type === "record_write") { written.push(pointer.row); return Response.json({ ...pointer.row, id: "r", seq: 1 }) }
      return Response.json(null)
    }) as unknown as typeof fetch
    const { execute } = await import("../src/calls")
    const sel = { shape: "selection", id: "sel-4", seq: 12, posts_seq: 3 } as any
    await execute({ id: "wait-for", kind: "wait-for", pointer: { shapes: [], until: 1_900_000_000_000 }, calls: [], t: "" }, sel)
    expect(written.find((r) => r.shape === "hop" && r.phase === "started")?.until).toBe(1_900_000_000_000)
    written.length = 0
    await execute({ id: "wait-for", kind: "wait-for", pointer: { shapes: [] }, calls: [], t: "" }, sel)
    expect("until" in (written.find((r) => r.shape === "hop" && r.phase === "started") ?? {})).toBe(false)
  })
})

describe("a learned template's calls", () => {
  const realFetch = globalThis.fetch
  const sent: Array<Record<string, any>> = []

  afterAll(() => {
    globalThis.fetch = realFetch
  })

  test("[MUST-FAIL] a call names the selection it is made for, as a template's calls do", async () => {
    Object.assign(process.env, {
      WALK_VESSEL_ID: "walk-test", WALK_PORT: "1", DISCOVERY_URL: "http://discovery.test",
      WALK_ENDPOINT: "http://walk.test", METABOB_API_KEY: NODE_KEY,
    })
    const seen: Array<Record<string, any>> = []
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      seen.push(pointer)
      return Response.json(pointer.type === "record_write" ? { ...pointer.row, id: "r", seq: 1 } : { shape: "gitWorktree", cwd: "/x" })
    }) as unknown as typeof fetch
    const { execute } = await import("../src/calls")
    const sel = { shape: "selection", id: "sel-7", seq: 9, pool_refs: ["w1"] }
    await execute({ id: "call/git_worktree", kind: "call", pointer: { type: "git_worktree", repo: "super" }, t: "", calls: [] }, sel)
    const call = seen.find((p) => p.type === "git_worktree")
    expect(call?.selection_ref).toBe("sel-7")
    expect(call?.repo).toBe("super")
  })

  test("[MUST-FAIL] a forwarded call carries no declared writer or role: the walk cannot write as the owner, a detector or a grader", async () => {
    Object.assign(process.env, {
      WALK_VESSEL_ID: "walk-test", WALK_PORT: "1", DISCOVERY_URL: "http://discovery.test",
      WALK_ENDPOINT: "http://walk.test", METABOB_API_KEY: NODE_KEY,
    })
    const seen: Array<Record<string, any>> = []
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      seen.push(pointer)
      return Response.json(pointer.type === "record_write" ? { ...pointer.row, id: "r", seq: 1 } : { ok: true })
    }) as unknown as typeof fetch
    const { execute } = await import("../src/calls")
    const sel = { shape: "selection", id: "sel-9", seq: 9, pool_refs: ["w1"] }
    const verdict = { shape: "land_verdict", r: 1, tree: "t1", repo: "demo" }
    await execute({ id: "call/record_write", kind: "call", pointer: { type: "record_write", row: verdict, writer: "described-x", role: "described" }, t: "", calls: [] }, sel)
    await execute({ id: "run/t", kind: "run", pointer: {}, t: "", calls: [
      { shape: "record_write", pointer: { row: { shape: "shape_schema", target: "x" }, writer: "owner", role: "owner" } },
      { shape: "record_write", pointer: { row: { shape: "gap", gap_id: "g", status: "closed" }, writer: "pull-sync", role: "detector" } },
    ] }, sel)
    const forwarded = seen.filter((p) => p.type === "record_write" && p.row?.shape !== "hop" && p.row?.shape !== "failure")
    expect(forwarded.map((p) => p.row.shape)).toEqual(["land_verdict", "shape_schema", "gap"])
    for (const p of forwarded) {
      expect("writer" in p).toBe(false)
      expect("role" in p).toBe(false)
    }
    // control: the walk's own rows (hops) are still written as the walk
    const own = seen.filter((p) => p.type === "record_write" && p.row?.shape === "hop")
    expect(own.length).toBeGreaterThan(0)
    for (const p of own) expect([p.writer, p.role]).toEqual(["walk-test", "walk"])
  })

  test("[MUST-FAIL] a produce is asked with the move's whole pool, though its selection row keeps only the root", async () => {
    Object.assign(process.env, {
      WALK_VESSEL_ID: "walk-test", WALK_PORT: "1", DISCOVERY_URL: "http://discovery.test",
      WALK_ENDPOINT: "http://walk.test", METABOB_API_KEY: NODE_KEY,
    })
    const got: Array<Record<string, any>> = []
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      got.push(pointer)
      return Response.json(pointer.type === "record_write" ? { ...pointer.row, id: "r", seq: 1 } : { shape: "answer", id: "a1" })
    }) as unknown as typeof fetch
    const { execute } = await import("../src/calls")
    const sel = { shape: "selection", id: "sel-p", seq: 9, pool_refs: ["w1"] }
    await execute({ id: "produce/answer/ch1", kind: "produce", pointer: { type: "answer", shape: "answer", via_ref: "ch1" }, t: "", calls: [] }, sel, ["w1", "ch1", "he1"])
    const p = got.find((x) => x.type === "answer")
    expect(p?.input_refs).toEqual(["w1", "ch1", "he1"])
    expect(p?.selection_ref).toBe("sel-p")
  })

  test("[MUST-FAIL] carry the selection, the move's pool (handed to them, not read from the selection row) and their own call id, as a produce does", async () => {
    Object.assign(process.env, {
      WALK_VESSEL_ID: "walk-test", WALK_PORT: "1", DISCOVERY_URL: "http://discovery.test",
      WALK_ENDPOINT: "http://walk.test", METABOB_API_KEY: NODE_KEY,
    })
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      sent.push(pointer)
      return Response.json(pointer.type === "record_write" ? { ...pointer.row, id: "r", seq: 1 } : { ok: true })
    }) as unknown as typeof fetch
    const { execute } = await import("../src/calls")
    const sel = { shape: "selection", id: "sel-1", seq: 9, pool_refs: ["w1"] } // the row keeps its root only
    await execute({ id: "run/t1", kind: "run", pointer: {}, t: "", calls: [
      { shape: "answer", pointer: { via_ref: "ch1" } },
      { shape: "outcome", pointer: { via_ref: "ch1" } },
    ] }, sel, ["w1", "ch1"])
    const calls = sent.filter((p) => p.type === "answer" || p.type === "outcome")
    expect(calls.map((p) => p.type)).toEqual(["answer", "outcome"])
    for (const p of calls) {
      expect(p.selection_ref).toBe("sel-1")
      expect(p.input_refs).toEqual(["w1", "ch1"])
      expect(p.via_ref).toBe("ch1")
      expect(typeof p.call_id).toBe("string")
    }
    expect(calls[0].call_id).not.toBe(calls[1].call_id)
  })

  test("[MUST-FAIL] a 200 answer that carries an error, in a forward's envelope or at the top, is a failure row and stops the template", async () => {
    sent.length = 0
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      sent.push(pointer)
      if (pointer.type === "record_write") return Response.json({ ...pointer.row, id: "r", seq: 1 })
      // The shape of the one error-bearing ENDED hop on a running node (2122): a forward's envelope, the error under content.
      if (pointer.type === "answer") return Response.json({ content: { error: "unauthorized", shape: "answer" }, metadata: { forwarded: true } })
      return Response.json(pointer.type === "outcome" ? { error: "provider refused" } : { ok: true })
    }) as unknown as typeof fetch
    const { execute } = await import("../src/calls")
    await execute({ id: "run/t2", kind: "run", pointer: {}, t: "", calls: [
      { shape: "answer", pointer: { via_ref: "ch1" } },
      { shape: "outcome", pointer: { via_ref: "ch1" } },
    ] }, { shape: "selection", id: "sel-2", seq: 10, pool_refs: ["w1"] })
    const rows = sent.filter((p) => p.type === "record_write").map((p) => p.row)
    expect(rows.some((r) => r.shape === "failure" && String(r.body).includes("unauthorized"))).toBe(true)
    expect(rows.some((r) => r.shape === "hop" && r.phase === "ended")).toBe(false)
    expect(sent.some((p) => p.type === "outcome")).toBe(false)
  })

  test("[MUST-FAIL] a tool's answer naming its own shape is recorded as a row; one naming a shape others serve is not", async () => {
    sent.length = 0
    const servedBy: Record<string, string> = { git_diff: "tools", git_status: "tools", gitDiff: "tools", request: "described", fs_read: "tools" }
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      sent.push(pointer)
      if (pointer.type === "record_write") return Response.json({ ...pointer.row, id: "r", seq: 1 })
      if (pointer.type === "vesselCapability") return Response.json({ content: { vessels: servedBy[pointer.shape] ? [{ vesselId: servedBy[pointer.shape] }] : [] } })
      if (pointer.type === "git_diff") return Response.json({ shape: "gitDiff", tree: "t1", diff: "+x", id: "spoof", role: "person", r: 1, refused: "schema" })
      if (pointer.type === "git_status") return Response.json({ shape: "gitDiff", seq: 40, writer: "walk-test", tree: "t9" })
      if (pointer.type === "fs_read") return Response.json({ shape: "request", pointer: { type: "bounded_shell" } })
      return Response.json({ shape: "answer", text: "same shape as called" })
    }) as unknown as typeof fetch
    const { execute } = await import("../src/calls")
    const sel = { shape: "selection", id: "sel-r", seq: 12, root: "w1", pool_refs: ["w1", "ch1", "x2", "x3"] }
    await execute({ id: "run/t3", kind: "run", pointer: {}, t: "", calls: [
      { shape: "git_diff", pointer: { cwd: "/c" } }, { shape: "fs_read", pointer: { path: "/p" } }, { shape: "answer", pointer: {} },
      { shape: "git_status", pointer: {} },
    ] }, sel)
    const rows = sent.filter((p) => p.type === "record_write").map((p) => p.row).filter((r) => r.shape !== "hop")
    expect(rows.map((r) => r.shape)).toEqual(["gitDiff"])
    expect(rows[0].tree).toBe("t1")
    expect(rows[0].input_refs).toEqual(["w1"]) // its request only, not the selection's whole pool
    expect(rows[0].selection_ref).toBe("sel-r")
    expect(rows[0].id).toBeUndefined()
    expect(rows[0].role).toBeUndefined()
    expect(rows[0].r).toBeUndefined() // a recorded answer never reads as a grade
    expect(rows[0].refused).toBeUndefined()
    // and git_status, answering a stored row (seq, writer), wrote nothing: rows holds only the one gitDiff
  })

  test("[MUST-FAIL] a huge answer is kept cut in its hop and is not recorded as a row", async () => {
    sent.length = 0
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      sent.push(pointer)
      if (pointer.type === "record_write") return Response.json({ ...pointer.row, id: "r", seq: 1 })
      if (pointer.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "tools" }] } })
      return Response.json({ shape: "gitStatus", stdout: "?? x\n".repeat(60_000) })
    }) as unknown as typeof fetch
    const { execute } = await import("../src/calls")
    await execute({ id: "run/t4", kind: "run", pointer: {}, t: "", calls: [{ shape: "git_status", pointer: {} }] },
      { shape: "selection", id: "sel-big", seq: 13, pool_refs: ["w1"] })
    const rows = sent.filter((p) => p.type === "record_write").map((p) => p.row)
    const ended = rows.find((r) => r.shape === "hop" && r.phase === "ended")
    expect(ended.output.cut).toBe(true)
    expect(JSON.stringify(ended).length).toBeLessThan(20_000)
    expect(rows.some((r) => r.shape === "gitStatus")).toBe(false)
    const skipped = rows.find((r) => r.shape === "failure" && r.kind === "too_big")
    expect(skipped?.unrecorded).toBe("gitStatus")
    expect(skipped?.bytes).toBeGreaterThan(96 * 1024)
    expect(skipped?.selection_ref).toBe("sel-big")
  })

  test("[MUST-FAIL] a too-big answer's failure row says to the producer what follows: the same call cannot meet what requires its shape, read it in parts", async () => {
    sent.length = 0
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      sent.push(pointer)
      if (pointer.type === "record_write") return Response.json({ ...pointer.row, id: "r", seq: 1 })
      if (pointer.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "tools" }] } })
      return Response.json({ shape: "fileContent", path: "src/big.ts", content: "x".repeat(120_000) })
    }) as unknown as typeof fetch
    const { execute } = await import("../src/calls")
    await execute({ id: "run/t5", kind: "run", pointer: {}, t: "", calls: [{ shape: "fs_read", pointer: { path: "src/big.ts" } }] },
      { shape: "selection", id: "sel-big2", seq: 14, pool_refs: ["w1"], from: "q1" })
    const rows = sent.filter((p) => p.type === "record_write").map((p) => p.row)
    const skipped = rows.find((r) => r.shape === "failure" && r.kind === "too_big")
    const body = String(skipped?.body)
    expect(body).toContain(`fileContent of ${skipped?.bytes} bytes`)
    expect(body).toContain(`(${96 * 1024})`)
    expect(body).toContain("what requires a fileContent row cannot be met from this call")
    expect(body).toContain("in parts")

    // ...and the request's producer is shown it: the row execute wrote, in the pool, offers the request's producer again
    // (a schema whose context reads failures), once; a producer that saw it is not offered again over it
    const { applicable } = await import("../src/applicable")
    const pool = [
      { shape: "gap", id: "g1", seq: 1, role: "detector", gap_id: "x", status: "open" },
      { shape: "channel", id: "ch1", seq: 2, calls: [] },
      { shape: "shape_schema", id: "s1", seq: 3, target: "answer", inputs: ["gap"], context: ["failure"] },
      { shape: "answer", id: "v1", seq: 4, role: "described", r: 0, input_refs: ["g1"] },
    ]
    const tb = { ...skipped, id: "tb1", seq: 5, role: "walk" }
    const offered = async (rs: any[]) => (await applicable(rs)).some((c) => c.id === "produce/answer/ch1")
    expect(await offered(pool)).toBe(false)
    expect(await offered([...pool, tb])).toBe(true)
    const saw = [...pool, tb, { shape: "answer", id: "v2", seq: 6, role: "described", r: 0, input_refs: ["g1", "tb1"] }]
    expect(await offered(saw)).toBe(false)
    // told once per reason: the same read again, too big the same way, is not news; one too big another way is
    expect(await offered([...saw, { ...tb, id: "tb2", seq: 7 }])).toBe(false)
    const other = String(skipped?.unserved?.[0]).replace(`of ${skipped?.bytes} bytes`, `of ${Number(skipped?.bytes) + 1} bytes`)
    expect(await offered([...saw, { ...tb, id: "tb3", seq: 7, bytes: Number(skipped?.bytes) + 1, body: other, unserved: [other] }])).toBe(true)
  })

  test("[GUARD] a too-big answer to a call no request made (a template's run) names no request and is not shown as a reason", async () => {
    sent.length = 0
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      sent.push(pointer)
      if (pointer.type === "record_write") return Response.json({ ...pointer.row, id: "r", seq: 1 })
      if (pointer.type === "vesselCapability") return Response.json({ content: { vessels: [{ vesselId: "tools" }] } })
      return Response.json({ shape: "fileContent", path: "src/big.ts", content: "x".repeat(120_000) })
    }) as unknown as typeof fetch
    const { execute } = await import("../src/calls")
    await execute({ id: "run/t6", kind: "run", pointer: {}, t: "", calls: [{ shape: "fs_read", pointer: { path: "src/big.ts" } }] },
      { shape: "selection", id: "sel-big3", seq: 15, pool_refs: ["w1"] })
    const skipped = sent.filter((p) => p.type === "record_write").map((p) => p.row).find((r) => r.shape === "failure" && r.kind === "too_big")
    expect(skipped?.request_ref).toBeUndefined()
    expect(skipped?.unserved).toBeUndefined()
  })

  test("[MUST-FAIL] an answer whose shape no vessel advertises is said on its hop, with no failure row; one advertised by the tool's vessel is a row citing the request", async () => {
    const run = async (servedBy: Record<string, string>) => {
      sent.length = 0
      globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
        const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
        sent.push(pointer)
        if (pointer.type === "record_write") return Response.json({ ...pointer.row, id: "r", seq: 1 })
        if (pointer.type === "vesselCapability") return Response.json({ content: { vessels: servedBy[pointer.shape] ? [{ vesselId: servedBy[pointer.shape] }] : [] } })
        return Response.json({ shape: "gitWorktree", cwd: "/trees/c1", repo: "some-vessel", base: "b1" })
      }) as unknown as typeof fetch
      const { execute } = await import("../src/calls")
      await execute({ id: "run/t5", kind: "run", pointer: {}, t: "", calls: [{ shape: "git_worktree", pointer: { repo: "some-vessel" } }] },
        { shape: "selection", id: "sel-wt", seq: 14, root: "w7", pool_refs: ["w7"] })
      return sent.filter((p) => p.type === "record_write").map((p) => p.row)
    }
    const ended = (rows: Record<string, any>[]) => rows.find((r) => r.shape === "hop" && r.phase === "ended")
    // The tool's vessel never advertised gitWorktree: no row of it, the ended hop says so, and no failure row is written
    // (records withdraws a selection's credit for any failure row the walk writes for it; the call succeeded).
    const unadvertised = await run({ git_worktree: "tools" })
    expect(unadvertised.some((r) => r.shape === "gitWorktree")).toBe(false)
    expect(ended(unadvertised)?.unrecorded).toEqual({ shape: "gitWorktree", why: "unserved" })
    expect(unadvertised.some((r) => r.shape === "failure")).toBe(false)
    // Once it advertises it: the answer is a gitWorktree row citing its request, and the hop says nothing.
    const advertised = await run({ git_worktree: "tools", gitWorktree: "tools" })
    const row = advertised.find((r) => r.shape === "gitWorktree")
    expect(row?.cwd).toBe("/trees/c1")
    expect(row?.input_refs).toEqual(["w7"])
    expect(ended(advertised)?.unrecorded).toBeUndefined()
    expect(advertised.some((r) => r.shape === "failure")).toBe(false)
  })

  test("[MUST-FAIL] a call that ended well stays ended when asking who serves its answer throws", async () => {
    sent.length = 0
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      sent.push(pointer)
      if (pointer.type === "record_write") return Response.json({ ...pointer.row, id: "r", seq: 1 })
      if (pointer.type === "vesselCapability") throw new Error("connection reset (discovery restarting)")
      return Response.json({ shape: "gitWorktree", cwd: "/trees/c2", repo: "some-vessel", base: "b1" })
    }) as unknown as typeof fetch
    const { execute } = await import("../src/calls")
    await execute({ id: "run/t6", kind: "run", pointer: {}, t: "", calls: [{ shape: "git_worktree", pointer: { repo: "some-vessel" } }] },
      { shape: "selection", id: "sel-rst", seq: 15, root: "w8", pool_refs: ["w8"] })
    const rows = sent.filter((p) => p.type === "record_write").map((p) => p.row)
    expect(rows.filter((r) => r.shape === "hop" && r.phase === "ended")).toHaveLength(1)
    expect(rows.some((r) => r.shape === "failure")).toBe(false)
    expect(rows.some((r) => r.shape === "gitWorktree")).toBe(false)
  })

  test("[MUST-FAIL] a failure keeps the producer's word for what kind of refusal it was, and only that", async () => {
    sent.length = 0
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      sent.push(pointer)
      if (pointer.type === "record_write") return Response.json({ ...pointer.row, id: "r", seq: 1 })
      if (pointer.type === "answer") return Response.json({ failure: { status: 422, body: "x", refused: "schema" } }, { status: 422 })
      return Response.json({ failure: { status: 422, body: "read refused" } }, { status: 422 })
    }) as unknown as typeof fetch
    const { execute } = await import("../src/calls")
    for (const shape of ["answer", "outcome"]) {
      await execute({ id: `run/${shape}`, kind: "run", pointer: {}, t: "", calls: [{ shape, pointer: { via_ref: "ch1" } }] },
        { shape: "selection", id: `sel-${shape}`, seq: 11, pool_refs: ["w1"] })
    }
    const failures = sent.filter((p) => p.type === "record_write" && p.row.shape === "failure").map((p) => p.row)
    expect(failures.find((r) => r.selection_ref === "sel-answer")?.refused).toBe("schema")
    expect("refused" in (failures.find((r) => r.selection_ref === "sel-outcome") ?? {})).toBe(false)
  })
})

describe("choosing among open requests", () => {
  const realFetch = globalThis.fetch
  afterAll(() => { globalThis.fetch = realFetch })

  test("[MUST-FAIL] every open request offers its own moves, tagged with it; one already answered and self-graded does not", async () => {
    Object.assign(process.env, {
      WALK_VESSEL_ID: "walk-test", WALK_PORT: "1", DISCOVERY_URL: "http://discovery.test",
      WALK_ENDPOINT: "http://walk.test", METABOB_API_KEY: NODE_KEY,
    })
    globalThis.fetch = (async () => Response.json({ content: { vessels: [{ vesselId: "v" }] } })) as unknown as typeof fetch
    const { choices } = await import("../src/loop")
    const now = Date.parse("2026-01-01T12:00:00Z")
    const shared = [
      { shape: "channel", id: "ch1", seq: 1, role: "owner", calls: [] },
      { shape: "shape_schema", id: "s1", seq: 2, role: "owner", target: "answer", inputs: ["world_changed"] },
      { shape: "shape_schema", id: "s2", seq: 3, role: "owner", target: "due", inputs: ["world_changed"] },
    ]
    const old = { shape: "world_changed", id: "w117", seq: 4, role: "owner", t: "2026-01-01T10:00:00Z" }
    const fresh = { shape: "world_changed", id: "w2308", seq: 10, role: "person", t: "2026-01-01T11:59:30Z" }
    const answer = { shape: "answer", id: "a117", seq: 5, role: "described", input_refs: ["w117"] }
    const self = { shape: "outcome", id: "o117", seq: 6, role: "described", r: 1, input_refs: ["w117", "a117"], evidence_refs: ["a117"] }
    const soonDue = { shape: "due", id: "d117", seq: 7, role: "described", within_ms: 60_000, at: now + 60_000, input_refs: ["w117"] }
    const laterDue = { shape: "due", id: "d2308", seq: 11, role: "described", within_ms: 600_000, at: now + 600_000, input_refs: ["w2308"] }
    const got = await choices(shared as any, [
      { root: old as any, rows: [old, answer, self, soonDue] as any },
      { root: fresh as any, rows: [fresh, laterDue] as any },
    ], now)
    const of = (root: string, id: string) => got.filter((o) => o.root === root && o.cand.id === id)
    expect(of("w2308", "produce/answer/ch1")).toHaveLength(1)
    expect(of("w117", "produce/answer/ch1")).toHaveLength(0)
    expect(of("w2308", "produce/answer/ch1")[0].context).toContain("asker:person")
    expect(of("w2308", "produce/answer/ch1")[0].context).toContain("age:0")
    expect(got.filter((o) => o.root === "w117")).toHaveLength(0) // its one move, a wait, is not offered beside another's move
    // a root has a move, so no wait is offered: a wait would hold both roots
    expect(got.filter((o) => o.cand.kind === "wait-for")).toHaveLength(0)
  })

  test("[MUST-FAIL] a call that ended for one request offers nothing again for another", async () => {
    const { choices } = await import("../src/loop")
    const now = Date.parse("2026-01-01T12:00:00Z")
    const shared = [
      { shape: "channel", id: "ch1", seq: 1, role: "owner", calls: [] },
      { shape: "shape_schema", id: "s1", seq: 2, role: "owner", target: "answer", inputs: ["world_changed"], context: ["hop"] },
    ]
    const ra = { shape: "world_changed", id: "wa", seq: 3, role: "person", t: "2026-01-01T11:59:00Z" }
    const rb = { shape: "world_changed", id: "wb", seq: 4, role: "person", t: "2026-01-01T11:59:00Z" }
    const aa = { shape: "answer", id: "aa", seq: 5, role: "described", input_refs: ["wa"] }
    const ab = { shape: "answer", id: "ab", seq: 6, role: "described", input_refs: ["wb"] }
    const hb = { shape: "hop", id: "hb", seq: 7, role: "walk", phase: "ended", kind: "call", selection_ref: "sb" }
    const got = await choices(shared as any, [
      { root: ra as any, rows: [ra, aa] as any },
      { root: rb as any, rows: [rb, ab, hb] as any },
    ], now)
    const produce = (root: string) => got.filter((o) => o.root === root && o.cand.id === "produce/answer/ch1")
    expect(produce("wa")).toHaveLength(0)
    expect(produce("wb")).toHaveLength(1)
  })

  test("[GUARD] the walk hands a deadline's producer its own root's rows (answer, grade, acts), never another root's", async () => {
    // The owner's due schema shows the request's answer, outcome and request_acts as context (the due producer set a
    // two-minute deadline on a request already answered and graded, seeing neither): those rows come from the root's own
    // pool, so a second root's answer and grade never reach the first root's deadline.
    const { choices } = await import("../src/loop")
    const now = Date.parse("2026-01-01T12:00:00Z")
    const shared = [
      { shape: "channel", id: "ch1", seq: 1, role: "owner", calls: [] },
      { shape: "shape_schema", id: "s2", seq: 2, role: "owner", target: "due", inputs: ["world_changed"],
        context: ["answer", "outcome", { shape: "request_acts", latest_by: "shape" }] },
    ]
    const ra = { shape: "world_changed", id: "wa", seq: 3, role: "person", t: "2026-01-01T11:59:00Z" }
    const rb = { shape: "world_changed", id: "wb", seq: 4, role: "person", t: "2026-01-01T11:59:00Z" }
    const own = [
      { shape: "answer", id: "aa", seq: 5, role: "described", input_refs: ["wa"] },
      { shape: "outcome", id: "oa", seq: 6, role: "described", r: 1, input_refs: ["wa", "aa"], evidence_refs: ["aa"] },
      { shape: "request_acts", id: "ka", seq: 7, role: "walk", writer: "walk-test", input_refs: ["wa"] },
    ]
    const other = [
      { shape: "answer", id: "ab", seq: 8, role: "described", input_refs: ["wb"] },
      { shape: "outcome", id: "ob", seq: 9, role: "described", r: 1, input_refs: ["wb", "ab"], evidence_refs: ["ab"] },
      { shape: "request_acts", id: "kb", seq: 10, role: "walk", writer: "walk-test", input_refs: ["wb"] },
    ]
    const got = await choices(shared as any, [
      { root: ra as any, rows: [ra, ...own] as any },
      { root: rb as any, rows: [rb, ...other] as any },
    ], now)
    const due = got.filter((o) => o.root === "wa" && o.cand.id === "produce/due/ch1")
    expect(due).toHaveLength(1)
    const pool = new Set(due[0].pool.map((r) => r.id))
    expect(["aa", "oa", "ka"].every((id) => pool.has(id))).toBe(true)
    expect(["wb", "ab", "ob", "kb"].filter((id) => pool.has(id))).toEqual([])
  })

  test("[MUST-FAIL] one root's long first deadline does not park the walk while another root has a move", async () => {
    globalThis.fetch = (async () => Response.json({ content: { vessels: [{ vesselId: "v" }] } })) as unknown as typeof fetch
    const { choices } = await import("../src/loop")
    const now = Date.parse("2026-01-01T12:00:00Z")
    const shared = [
      { shape: "channel", id: "ch1", seq: 1, role: "owner", calls: [] },
      { shape: "shape_schema", id: "s1", seq: 2, role: "owner", target: "request", inputs: ["gap"] },
    ]
    // X: a person's request answered, its first deadline hours ahead (legal): its only move is to wait
    const x = { shape: "world_changed", id: "wx", seq: 3, role: "person", t: "2026-01-01T11:00:00Z" }
    const xDue = { shape: "due", id: "dx", seq: 4, role: "described", within_ms: 4 * 3_600_000, at: now + 3 * 3_600_000, input_refs: ["wx"] }
    // Y: a gap a detector opened, whose move is to ask for the next call toward closing it
    const y = { shape: "gap", id: "gy", seq: 5, role: "detector", gap_id: "y", status: "open", t: "2026-01-01T11:30:00Z" }
    const roots = [{ root: x as any, rows: [x, xDue] as any, dues: [xDue.at] }, { root: y as any, rows: [y] as any }]
    const got = await choices(shared as any, roots, now)
    expect(got.filter((o) => o.cand.kind === "wait-for")).toHaveLength(0)
    expect(got.some((o) => o.root === "gy" && o.cand.id.startsWith("produce/request"))).toBe(true)
    // with nothing to do on Y, the walk waits again, bounded by X's first deadline
    const idle = await choices(shared as any, [roots[0]], now)
    expect(idle.map((o) => [o.cand.kind, o.cand.pointer.until])).toEqual([["wait-for", now + 3 * 3_600_000]])
  })

  test("[MUST-FAIL] once any request's first deadline has passed, no wait is offered: not even another root's unbounded one", async () => {
    Object.assign(process.env, {
      WALK_VESSEL_ID: "walk-test", WALK_PORT: "1", DISCOVERY_URL: "http://discovery.test",
      WALK_ENDPOINT: "http://walk.test", METABOB_API_KEY: NODE_KEY,
    })
    globalThis.fetch = (async () => Response.json({ content: { vessels: [{ vesselId: "v" }] } })) as unknown as typeof fetch
    const { choices } = await import("../src/loop")
    const now = Date.parse("2026-01-01T12:00:00Z")
    const shared = [
      { shape: "channel", id: "ch1", seq: 1, role: "owner", calls: [] },
      { shape: "shape_schema", id: "s1", seq: 2, role: "owner", target: "outcome", inputs: ["world_changed"], context: ["answer"] },
    ]
    const gap = { shape: "gap", id: "g1", seq: 3, role: "detector", gap_id: "x", status: "open", t: "2026-01-01T11:00:00Z" }
    const ask = { shape: "world_changed", id: "w1", seq: 4, role: "person", t: "2026-01-01T11:00:00Z" }
    const other = { shape: "world_changed", id: "w2", seq: 6, role: "person", t: "2026-01-01T11:00:00Z" }
    const due = (id: string, of: string, at: number) => ({ shape: "due", id, seq: 7, role: "described", within_ms: 60_000, at, input_refs: [of] })
    const waitsWith = async (at: number) => (await choices(shared as any, [
      { root: gap as any, rows: [gap] as any, awaits: false },
      { root: ask as any, rows: [ask, due("d1", "w1", at)] as any, dues: [at] },
      { root: other as any, rows: [other, due("d2", "w2", now + 600_000)] as any, dues: [now + 600_000] },
    ], now)).filter((o) => o.cand.kind === "wait-for")
    expect(await waitsWith(now - 1)).toHaveLength(0)
    // with every deadline still ahead, the wait is offered, bounded by the earliest
    const ahead = await waitsWith(now + 60_000)
    expect(ahead).toHaveLength(1)
    expect(ahead[0].cand.pointer.until).toBe(now + 60_000)
  })

  test("a request whose lapse grade is pending (graded what it saw, not closed) does not hold the other waits back (a guard)", async () => {
    globalThis.fetch = (async () => Response.json({ content: { vessels: [{ vesselId: "v" }] } })) as unknown as typeof fetch
    const { choices } = await import("../src/loop")
    const now = Date.parse("2026-01-01T12:00:00Z")
    const shared = [
      { shape: "channel", id: "ch1", seq: 1, role: "owner", calls: [] },
      { shape: "shape_schema", id: "s1", seq: 2, role: "owner", target: "outcome", inputs: ["world_changed"], context: ["answer", "due", "hop"] },
    ]
    // the live pattern: a passed first due, an answer, and the walk's r 0 over both; the request stays open
    const ask = { shape: "world_changed", id: "w1", seq: 3, role: "person", t: "2026-01-01T11:00:00Z" }
    const due = { shape: "due", id: "d1", seq: 4, role: "described", within_ms: 60_000, at: now - 60_000, input_refs: ["w1"] }
    const answer = { shape: "answer", id: "a1", seq: 5, role: "described", input_refs: ["w1"] }
    const graded = { shape: "outcome", id: "o1", seq: 6, role: "described", r: 0, input_refs: ["w1", "d1", "a1"], evidence_refs: ["a1"] }
    const other = { shape: "world_changed", id: "w2", seq: 7, role: "person", t: "2026-01-01T11:00:00Z" }
    const due2 = { shape: "due", id: "d2", seq: 8, role: "described", within_ms: 600_000, at: now + 600_000, input_refs: ["w2"] }
    const got = await choices(shared as any, [
      { root: ask as any, rows: [ask, due, answer, graded] as any, dues: [due.at] },
      { root: other as any, rows: [other, due2] as any, dues: [due2.at] },
    ], now)
    const waits = got.filter((o) => o.cand.kind === "wait-for")
    expect(waits).toHaveLength(1)
    expect(waits[0].cand.pointer.until).toBe(now + 600_000)
  })

  test("[MUST-FAIL] with no move on any request, the walk waits, bounded by the next deadline ahead, rather than having none", async () => {
    globalThis.fetch = (async () => Response.json({ content: { vessels: [{ vesselId: "v" }] } })) as unknown as typeof fetch
    const { choices } = await import("../src/loop")
    const now = Date.parse("2026-01-01T12:00:00Z")
    const ask = { shape: "world_changed", id: "w1", seq: 1, role: "person", t: "2026-01-01T11:00:00Z" }
    const passed = { shape: "due", id: "d0", seq: 2, role: "described", within_ms: 60_000, at: now - 60_000, input_refs: ["w1"] }
    const later = { shape: "due", id: "d2", seq: 3, role: "described", within_ms: 60_000, at: now + 300_000, input_refs: ["w1"] }
    const arm = { shape: "arm", id: "arm1", seq: 0, role: "walk", arm: "treated" }
    const bounded = await choices([], [{ root: ask as any, rows: [ask, passed, later] as any }], now, {}, arm as any)
    expect(bounded.map((o) => o.cand.kind)).toEqual(["wait-for"])
    expect(bounded[0].cand.pointer.until).toBe(now + 300_000)
    const open = await choices([], [{ root: ask as any, rows: [ask] as any }], now, {}, arm as any)
    expect(open.map((o) => o.cand.kind)).toEqual(["wait-for"])
    expect("until" in open[0].cand.pointer).toBe(false)
  })

  test("[MUST-FAIL] the walk's idle wait is about no root: it is named by the walk's arm, carries no root's rows, and learns apart from any root", async () => {
    globalThis.fetch = (async () => Response.json({ content: { vessels: [{ vesselId: "v" }] } })) as unknown as typeof fetch
    const { choices } = await import("../src/loop")
    const now = Date.parse("2026-01-01T12:00:00Z")
    // a gap a detector opened, on which nothing is left to do: every root is like it, so the walk idles
    const gap = { shape: "gap", id: "g1", seq: 1, role: "detector", gap_id: "g", status: "open", t: "2026-01-01T11:00:00Z" }
    // and a person's request whose first deadline has passed (no root may wait then), with a later one still ahead
    const ask = { shape: "world_changed", id: "w1", seq: 2, role: "person", t: "2026-01-01T11:00:00Z" }
    const passed = { shape: "due", id: "d0", seq: 3, role: "described", within_ms: 60_000, at: now - 60_000, input_refs: ["w1"] }
    const later = { shape: "due", id: "d2", seq: 4, role: "described", within_ms: 60_000, at: now + 300_000, input_refs: ["w1"] }
    const arm = { shape: "arm", id: "arm1", seq: 0, role: "walk", arm: "treated" }
    const roots = [{ root: gap as any, rows: [gap] as any, awaits: true }, { root: ask as any, rows: [ask, passed, later] as any, awaits: true }]
    expect((await choices([], roots, now, {}, arm as any)).map((o) => o.cand.kind)).toEqual(["wait-for"])
    const idle = (await choices([], roots, now, {}, arm as any)).filter((o) => o.cand.kind === "wait-for" && o.root === "arm1")
    expect(idle).toHaveLength(1)
    const [o] = idle
    // named by a real row, the arm, and holding none of any root's rows, so records reads it back as no root's
    expect(o.root).toBe("arm1")
    expect(o.pool.map((r) => r.id)).toEqual(["arm1"])
    // its cell is the idle cell, never an asker's
    expect(o.context).toEqual(["idle"])
    expect(o.cell).toBe("wait-for|idle")
    // the next deadline ahead still bounds it
    expect(o.cand.pointer.until).toBe(now + 300_000)
    // with no arm to name it by, there is no idle move (never a root's)
    expect((await choices([], roots, now)).filter((x) => x.cand.kind === "wait-for" && x.root === "g1")).toHaveLength(0)
  })

  test("a records that answers the single episode as a list is worked as one root", async () => {
    const { asEpisodes } = await import("../src/loop")
    const rows = [{ shape: "world_changed", id: "w1", seq: 1 }, { shape: "channel", id: "ch1", seq: 2 }]
    expect(asEpisodes(rows)).toEqual({ shared: [], roots: [{ root: rows[0], rows }] } as any)
    expect(asEpisodes({ shared: [], roots: [] })).toEqual({ shared: [], roots: [] })
  })
})

describe("a move the walk cannot run", () => {
  const realFetch = globalThis.fetch
  afterAll(() => { globalThis.fetch = realFetch })

  test("[MUST-FAIL] leaves a failure marked as the walk's own, not as a callee's answer", async () => {
    Object.assign(process.env, {
      WALK_VESSEL_ID: "walk-test", WALK_PORT: "1", DISCOVERY_URL: "http://discovery.test",
      WALK_ENDPOINT: "http://walk.test", METABOB_API_KEY: NODE_KEY,
    })
    const written: Array<Record<string, any>> = []
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const { pointer } = JSON.parse(String(init?.body)) as { pointer: Record<string, any> }
      if (pointer.type === "record_write") { written.push(pointer.row); return Response.json({ ...pointer.row, id: "r", seq: 1 }) }
      return Response.json(null)
    }) as unknown as typeof fetch
    const { execute } = await import("../src/calls")
    await execute({ id: "wait-until", kind: "wait-until", pointer: {}, calls: [], t: "" }, { shape: "selection", id: "sel-u", seq: 1 } as any)
    expect(written).toHaveLength(1)
    expect(written[0].kind).toBe("unrunnable")
  })
})
