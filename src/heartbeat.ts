// SPDX-License-Identifier: MIT
import { gateUndecided, READ_AGAIN_MS, READ_WAIT_MS } from "./calls"
import { DISCOVERY_URL, ENDPOINT, KEY, ROUTE, VESSEL_ID } from "./config"

const post = async (path: string, payload: object): Promise<{ nextHeartbeatMs: number }> => {
  const init = { method: "POST", headers: { "Content-Type": "application/json", Authorization: `${ROUTE.AUTH} ${KEY}` }, body: JSON.stringify(payload), timeout: false }
  const start = Date.now()
  for (;;) {
    try {
      const r = await fetch(new URL(path, DISCOVERY_URL).href, init)
      if (!r.ok) {
        const text = await r.text()
        if (gateUndecided(r.status, text) && Date.now() - start < READ_WAIT_MS) { console.error(`${path} answered ${r.status}: ${text}; asking again`); await Bun.sleep(READ_AGAIN_MS); continue }
        console.error(`${path} answered ${r.status}: ${text}`); process.exit(1)
      }
      return (await r.json()) as { nextHeartbeatMs: number }
    } catch (e) {
      if (Date.now() - start >= READ_WAIT_MS) { console.error(`${path}: no answer for ${Math.round(READ_WAIT_MS / 1000)} s (${e instanceof Error ? e.name : String(e)}); stopping so the unit restarts`); process.exit(1) }
      console.error(`${path}: no answer (${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}); asking again`); await Bun.sleep(READ_AGAIN_MS)
    }
  }
}
export const register = async (shapes: string[], written: Record<string, string> = Object.create(null) as Record<string, string>): Promise<void> => { const writes = Object.keys(written); await post(ROUTE.REGISTER, { vesselId: VESSEL_ID, endpoint: ENDPOINT, shapes, resolve_timeout_ms: 2147483647, ...(writes.length > 0 ? { writes, shape_descriptions: written } : {}) }) }
export const beat = async (): Promise<void> => { while (true) await Bun.sleep((await post(ROUTE.HEARTBEAT, { vesselId: VESSEL_ID })).nextHeartbeatMs) }
