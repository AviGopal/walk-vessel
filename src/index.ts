// SPDX-License-Identifier: MIT
import { stop } from "./calls"
import { PORT, ROUTE, SHAPE, VESSEL_ID } from "./config"
import { beat, register } from "./heartbeat"
import { chain } from "./loop"

Bun.serve({
  port: PORT, idleTimeout: 0, fetch: () => new Response(null, { status: 404 }),
  routes: {
    [ROUTE.HEALTH]: { GET: () => Response.json({ vessel: VESSEL_ID }) },
    [ROUTE.SERVE]: { POST: async (req) => {
      const b = (await req.json().catch(() => ({}))) as { pointer?: { type?: unknown }; impulse?: { pointer?: { type?: unknown } } }
      const t = (b.impulse?.pointer ?? b.pointer)?.type
      return t === SHAPE.WALK_HEARTBEAT ? Response.json({ vessel: VESSEL_ID, alive: true }) : Response.json({ error: `not served here: ${String(t)}` }, { status: 404 })
    } },
  },
})
process.on("SIGTERM", () => { void stop().finally(() => process.exit(0)) })
await register([SHAPE.WALK_HEARTBEAT])
await Promise.all([beat(), chain()])
