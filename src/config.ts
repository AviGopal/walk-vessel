// SPDX-License-Identifier: MIT
const need = (n: string, v: string | undefined): string => { if (v === undefined) { console.error(`missing env ${n}`); process.exit(1) } return v }
export const VESSEL_ID = need("WALK_VESSEL_ID", process.env.WALK_VESSEL_ID), PORT = Number(need("WALK_PORT", process.env.WALK_PORT))
export const DISCOVERY_URL = need("DISCOVERY_URL", process.env.DISCOVERY_URL), ENDPOINT = need("WALK_ENDPOINT", process.env.WALK_ENDPOINT)
export const KEY = need("METABOB_API_KEY", process.env.METABOB_API_KEY)
export const ROUTE = { REGISTER: "/register", HEARTBEAT: "/heartbeat", HEALTH: "/health", RESOLVE: "/resolve", SERVE: "/v2/impulses/resolve", AUTH: "ApiKey" } as const
export const SHAPE = {
  VESSEL_CAPABILITY: "vesselCapability", SHAPE_DESCRIPTIONS: "shapeDescriptions", SELECTION: "selection", HOP: "hop", FAILURE: "failure",
  POSTERIOR: "posterior", RECORD_READ: "record_read", RECORD_WRITE: "record_write", RECORD_WAIT: "record_wait", RECORD_WAIT_EXACT: "record_wait_exact",
  ARM: "arm", REQUEST: "request", DUE: "due", OUTCOME: "outcome", ACTIVITY_TEMPLATE: "activity_template", CHANNEL: "channel", SHAPE_SCHEMA: "shape_schema",
  REQUIRES: "requires", WALK_HEARTBEAT: "walk_heartbeat", PRODUCE: "produce", CALL: "call", RUN: "run", WAIT_FOR: "wait-for",
  WALK: "walk", PERSON: "person", OWNER: "owner", DETECTOR: "detector", DESCRIBED: "described", INFRA_WINDOW: "infra_window", RHYTHM: "rhythm",
  STALL_RULE: "stall_rule", STALL: "stall", STABILITY: "stability", INTERPOLATE: "interpolate",
} as const
