// src/lib/webPhysics.js
// Pure 2D Verlet physics for the decorative spider webs.
//
// This module has no DOM/browser references at module scope, so it can be
// imported and smoke-tested in plain Node. WebLayer owns canvases, pointer
// listeners and rendering; this file owns geometry, points, constraints,
// sleeping/waking, grabbing, tearing and the broken-edge registry consumed
// through isEdgeBroken().
//
// Data model
// ----------
// - sim.points: flat array. A point is
//   { id, x, y, px, py, bx, by, cx, cy, pinned, invMass, awake, awakeAt,
//     settleFrames, dewR, neighbors, constraintIds }
//   x/y = current Verlet position (+ previous px/py), b* = rest position,
//   c* = last baked (offscreen-cache) position.
// - sim.constraints: distance constraints. A constraint is
//   { id, a, b, rest, stiffness, broken, webIndex, threadIndex,
//     segmentIndex, kind }
//   segmentIndex aligns with the public thread shape: broken[i] describes
//   the segment between public points i and i+1.
// - sim.webs[w].threads[t]: { kind, pointIds, constraintIds, radial?/ring? }
//   pointIds is the public point order. Radial threads run hub -> ... ->
//   pinned edge anchor. Spiral threads are closed: the first point id is
//   repeated at the end, exactly like the previous static structure.
// - Grid nodes where a radial station meets a spiral ring are ONE shared
//   point object/id, so radial and spiral constraints pull the same node.

export const MAX_AWAKE_POINTS = 1200
export const TEAR_RATIO = 1.7
export const FAST_GRAB_TEAR_RATIO = 1.45
export const FAST_GRAB_SPEED = 20 // px per fixed step
export const HIT_RADIUS = 16
export const GRAVITY = 0.055 // px / fixed-step^2, intentionally tiny
export const DAMPING = 0.985
export const RADIAL_STIFFNESS = 0.82
export const SPIRAL_STIFFNESS = 0.74
export const RADIAL_SPACING = 18 // rest spacing target, within 14-20px

const TAU = Math.PI * 2
const PRIMARY_RADIAL_COUNT = 18
const PRIMARY_RING_COUNT = 18
const PRIMARY_HUB_X = 0.25
const PRIMARY_HUB_Y = 0.3
const SECONDARY_RADIAL_COUNT = 12
const SECONDARY_RING_COUNT = 11
const RADIAL_EDGE_MARGIN = 36
const DEW_FRACTION = 0.04
const MOBILE_BREAKPOINT = 768
const MAX_SPEED = 28 // px/step safety cap against Verlet explosions
const SETTLE_SPEED = 0.15 // px/step
const SETTLE_FRAMES = 12
const WAKE_PROPAGATE_SPEED = 0.35 // px/step

// ---------------------------------------------------------------------------
// Broken-edge registry (the spider.js facing contract)
// ---------------------------------------------------------------------------

const brokenEdges = new Set()

function edgeKey(webIndex, threadIndex, segmentIndex) {
  return `${webIndex}:${threadIndex}:${segmentIndex}`
}

function isValidIndex(v) {
  return Number.isInteger(v) && v >= 0
}

/** True when the segment has torn in the live simulation. */
export function isEdgeBroken(webIndex, threadIndex, segmentIndex) {
  if (!isValidIndex(webIndex) || !isValidIndex(threadIndex) || !isValidIndex(segmentIndex)) {
    return false
  }
  return brokenEdges.has(edgeKey(webIndex, threadIndex, segmentIndex))
}

/** Register one torn segment. Returns true when it was not already known. */
export function registerBrokenEdge(webIndex, threadIndex, segmentIndex) {
  if (!isValidIndex(webIndex) || !isValidIndex(threadIndex) || !isValidIndex(segmentIndex)) {
    return false
  }
  const key = edgeKey(webIndex, threadIndex, segmentIndex)
  if (brokenEdges.has(key)) return false
  brokenEdges.add(key)
  return true
}

/** Forget every torn edge. WebLayer calls this on a full resize rebuild. */
export function clearBrokenRegistry() {
  brokenEdges.clear()
}

/** Rebuild the registry from a simulation's constraints. Returns the count. */
export function syncBrokenRegistry(sim) {
  clearBrokenRegistry()
  if (!sim || !Array.isArray(sim.constraints)) return 0
  let count = 0
  for (const c of sim.constraints) {
    if (c && c.broken && registerBrokenEdge(c.webIndex, c.threadIndex, c.segmentIndex)) {
      count++
    }
  }
  return count
}

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

function clamp(v, min, max) {
  if (!Number.isFinite(v)) return min
  return Math.min(Math.max(v, min), max)
}

function mulberry32(seed) {
  let state = seed | 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function exitDistance(hubX, hubY, dx, dy, width, height) {
  let t = Infinity
  if (dx > 1e-9) t = Math.min(t, (width - hubX) / dx)
  else if (dx < -1e-9) t = Math.min(t, (0 - hubX) / dx)
  if (dy > 1e-9) t = Math.min(t, (height - hubY) / dy)
  else if (dy < -1e-9) t = Math.min(t, (0 - hubY) / dy)
  return Number.isFinite(t) && t > 0 ? t : 0
}

// Same geometric ring spacing as the previous static web.
function buildRingRadii(count, rMax) {
  if (count <= 0 || !(rMax > 0)) return []
  if (count === 1) return [rMax]
  let rMin = rMax * 0.11
  if (rMin < 20) rMin = Math.min(20, rMax * 0.35)
  if (rMin > 150) rMin = 150
  if (!(rMin < rMax)) rMin = rMax * 0.3
  const ratio = Math.pow(rMax / rMin, 1 / (count - 1))
  const radii = []
  for (let i = 0; i < count; i++) radii.push(rMin * Math.pow(ratio, i))
  radii[count - 1] = rMax
  return radii
}

function closestOnSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1
  const dy = y2 - y1
  const lenSq = dx * dx + dy * dy
  const t = lenSq === 0 ? 0 : clamp(((px - x1) * dx + (py - y1) * dy) / lenSq, 0, 1)
  const cx = x1 + t * dx
  const cy = y1 + t * dy
  const ddx = px - cx
  const ddy = py - cy
  return { t, cx, cy, distSq: ddx * ddx + ddy * ddy }
}

// ---------------------------------------------------------------------------
// Sleeping / waking
// ---------------------------------------------------------------------------

function wakePoint(sim, point) {
  if (!point || point.pinned) return false
  if (!point.awake) {
    point.awake = true
    point.awakeAt = sim.frame
    sim.awakeCount++
  }
  point.settleFrames = 0
  return true
}

function sleepPoint(sim, point) {
  if (!point || !point.awake) return
  point.awake = false
  point.px = point.x
  point.py = point.y
  point.settleFrames = 0
  point.sleepAt = sim.frame
  sim.awakeCount--
  if (sim.grab && sim.grab.pointId === point.id) sim.grab = null
}

// A point that just slept must not be re-woken by mild residual strain:
// its neighbours' weight change (shared correction -> fixed anchor) shocks
// it above the settle speed for a tick, and without a cooldown the pair
// would wake/sleep in a limit cycle forever. Explicit grabs (grabAt/pluck)
// bypass this; only automatic strain/speed waking is deferred.
function recentlySlept(sim, point, frames) {
  return sim.frame - (point.sleepAt || -10000) < frames
}

/**
 * Wake `pointId` plus graph neighbours out to `depth` constraint hops.
 * depth 0 = the point only, 1 = direct constraint neighbours, etc.
 */
export function wakePointAtDepth(sim, pointId, depth = 0) {
  if (!sim || !sim.points[pointId]) return 0
  const maxDepth = clamp(Math.floor(depth) || 0, 0, 6)
  sim._wakeStamp = (sim._wakeStamp || 0) + 1
  const stamp = sim._wakeStamp
  const queue = [pointId]
  const depths = [0]
  sim.points[pointId]._wakeStamp = stamp
  let head = 0
  let woke = 0
  while (head < queue.length) {
    const id = queue[head]
    const d = depths[head]
    head++
    const point = sim.points[id]
    if (wakePoint(sim, point)) woke++
    if (d >= maxDepth) continue
    for (const nId of point.neighbors) {
      const n = sim.points[nId]
      if (n && n._wakeStamp !== stamp && !n.pinned) {
        n._wakeStamp = stamp
        queue.push(nId)
        depths.push(d + 1)
      }
    }
  }
  enforceAwakeCap(sim)
  return woke
}

// Spec: cap simultaneous awake points; drop the oldest settling work first.
function enforceAwakeCap(sim) {
  if (!sim || sim.awakeCount <= MAX_AWAKE_POINTS) return
  const grabId = sim.grab ? sim.grab.pointId : -1
  while (sim.awakeCount > MAX_AWAKE_POINTS) {
    let best = null
    let bestSpeedSq = Infinity
    for (const point of sim.points) {
      if (!point.awake || point.pinned || point.id === grabId) continue
      const vx = point.x - point.px
      const vy = point.y - point.py
      const speedSq = vx * vx + vy * vy
      // Prefer near-settled points, then the longest-awake ones.
      const settlingBonus = point.settleFrames > 0 ? -1 : 0
      const score = settlingBonus + speedSq + (point.awakeAt || 0) * 1e-9
      if (score < bestSpeedSq) {
        bestSpeedSq = score
        best = point
      }
    }
    if (!best) return // everything awake is grabbed/pinned; tolerate overflow
    sleepPoint(sim, best)
  }
}

// ---------------------------------------------------------------------------
// Spatial grid (cell -> point ids), rebuilt lazily when dirty
// ---------------------------------------------------------------------------

function cellKey(cellX, cellY) {
  return cellX + ',' + cellY
}

export function rebuildSpatialGrid(sim) {
  if (!sim) return
  sim.grid.clear()
  const cell = sim.cellSize || 48
  for (const point of sim.points) {
    const key = cellKey(Math.floor(point.x / cell), Math.floor(point.y / cell))
    const bucket = sim.grid.get(key)
    if (bucket) bucket.push(point.id)
    else sim.grid.set(key, [point.id])
  }
  sim.gridDirty = false
}

function collectPointIdsInRadius(sim, x, y, radius, out) {
  const cell = sim.cellSize || 48
  const minCellX = Math.floor((x - radius) / cell)
  const maxCellX = Math.floor((x + radius) / cell)
  const minCellY = Math.floor((y - radius) / cell)
  const maxCellY = Math.floor((y + radius) / cell)
  // A pathological radius must never scan the whole map cell-by-cell blindly;
  // our callers stay <= ~96px, but clamp anyway and fall back to a point scan.
  if ((maxCellX - minCellX + 1) * (maxCellY - minCellY + 1) > 400) {
    for (const point of sim.points) {
      const dx = point.x - x
      const dy = point.y - y
      if (dx * dx + dy * dy <= radius * radius) out.push(point.id)
    }
    return out
  }
  for (let cy = minCellY; cy <= maxCellY; cy++) {
    for (let cx = minCellX; cx <= maxCellX; cx++) {
      const bucket = sim.grid.get(cellKey(cx, cy))
      if (!bucket) continue
      for (const id of bucket) {
        const p = sim.points[id]
        const dx = p.x - x
        const dy = p.y - y
        if (dx * dx + dy * dy <= radius * radius) out.push(id)
      }
    }
  }
  return out
}

function ensureGrid(sim) {
  if (sim.gridDirty || sim.grid.size === 0) rebuildSpatialGrid(sim)
}

/** Nearest (optionally non-pinned) physics point within maxDist, via the grid. */
export function findNearestPoint(sim, x, y, maxDist = HIT_RADIUS, options = null) {
  if (!sim || !Number.isFinite(x) || !Number.isFinite(y)) return null
  ensureGrid(sim)
  const excludePinned = !options || options.excludePinned !== false
  const ids = collectPointIdsInRadius(sim, x, y, maxDist, [])
  let best = null
  let bestDistSq = Infinity
  for (const id of ids) {
    const p = sim.points[id]
    if (!p || (excludePinned && p.pinned)) continue
    const dx = p.x - x
    const dy = p.y - y
    const distSq = dx * dx + dy * dy
    if (distSq < bestDistSq) {
      bestDistSq = distSq
      best = {
        pointId: id,
        point: p,
        x: p.x,
        y: p.y,
        dist: Math.sqrt(distSq),
        distSq,
      }
    }
  }
  return best
}

/**
 * Nearest point on any unbroken thread segment within maxDist.
 * Candidate endpoints are gathered from the spatial grid within
 * maxDist + 72px so the middle of a long spiral segment (outer rings)
 * is still found. Returns the endpoint a grab should take (`pointId`,
 * the nearer free endpoint) plus the projection (cx, cy).
 */
export function findNearestSegment(sim, x, y, maxDist = HIT_RADIUS, options = null) {
  if (!sim || !Number.isFinite(x) || !Number.isFinite(y)) return null
  ensureGrid(sim)
  const excludePinned = !options || options.excludePinned !== false
  const candidates = collectPointIdsInRadius(sim, x, y, maxDist + 72, [])
  sim._queryStamp = (sim._queryStamp || 0) + 1
  const stamp = sim._queryStamp
  let best = null
  let bestDistSq = Infinity
  for (const id of candidates) {
    const point = sim.points[id]
    if (!point) continue
    for (const cid of point.constraintIds) {
      const c = sim.constraints[cid]
      if (!c || c.broken || c._seenStamp === stamp) continue
      c._seenStamp = stamp
      const a = sim.points[c.a]
      const b = sim.points[c.b]
      if (!a || !b) continue
      if (excludePinned && a.pinned && b.pinned) continue
      const hit = closestOnSegment(x, y, a.x, a.y, b.x, b.y)
      if (hit.distSq >= bestDistSq) continue
      // Grab the nearer free endpoint (by distance along the segment).
      let pointId = c.a
      if (hit.t > 0.5) pointId = c.b
      const chosen = sim.points[pointId]
      if (excludePinned && chosen.pinned) {
        const otherId = pointId === c.a ? c.b : c.a
        const other = sim.points[otherId]
        if (other && !other.pinned) pointId = otherId
        else continue
      }
      bestDistSq = hit.distSq
      best = {
        pointId,
        constraintId: cid,
        webIndex: c.webIndex,
        threadIndex: c.threadIndex,
        segmentIndex: c.segmentIndex,
        aId: c.a,
        bId: c.b,
        cx: hit.cx,
        cy: hit.cy,
        t: hit.t,
        dist: Math.sqrt(hit.distSq),
        distSq: hit.distSq,
      }
    }
  }
  if (!best || bestDistSq > maxDist * maxDist) return null
  return best
}

// ---------------------------------------------------------------------------
// Grabbing / plucking
// ---------------------------------------------------------------------------

/** Hold a point with a soft spring toward (x, y); see stepSimulation. */
export function setGrab(sim, pointId, x, y) {
  if (!sim || !sim.points[pointId] || sim.points[pointId].pinned) return null
  sim.grab = {
    pointId,
    x: Number.isFinite(x) ? x : sim.points[pointId].x,
    y: Number.isFinite(y) ? y : sim.points[pointId].y,
    prevX: Number.isFinite(x) ? x : sim.points[pointId].x,
    prevY: Number.isFinite(y) ? y : sim.points[pointId].y,
    vx: 0,
    vy: 0,
  }
  wakePoint(sim, sim.points[pointId])
  enforceAwakeCap(sim)
  return sim.grab
}

export function moveGrab(sim, x, y) {
  if (!sim || !sim.grab) return null
  if (Number.isFinite(x)) sim.grab.x = x
  if (Number.isFinite(y)) sim.grab.y = y
  return sim.grab
}

export function releaseGrab(sim) {
  if (sim) sim.grab = null
}

/** Find the nearest thread segment and grab its nearer free endpoint. */
export function grabAt(sim, x, y, maxDist = HIT_RADIUS) {
  const hit = findNearestSegment(sim, x, y, maxDist)
  if (!hit) return null
  setGrab(sim, hit.pointId, x, y)
  // Neighbours follow so the thread stretches and ripples through the web.
  wakePointAtDepth(sim, hit.pointId, 4)
  return hit
}

/**
 * Flick a point (and, with falloff, its graph neighbours) — hover plucks.
 * dir* is a direction, strength is px/step of added velocity at the centre.
 */
export function pluckPoint(sim, pointId, dirX, dirY, strength = 1) {
  if (!sim || !sim.points[pointId]) return null
  let dx = Number.isFinite(dirX) ? dirX : 0
  let dy = Number.isFinite(dirY) ? dirY : 0
  const len = Math.hypot(dx, dy)
  if (len < 1e-6) return null
  dx /= len
  dy /= len
  const s = clamp(Number.isFinite(strength) ? strength : 0, 0, 6)
  if (s <= 0) return null
  sim._wakeStamp = (sim._wakeStamp || 0) + 1
  const stamp = sim._wakeStamp
  const queue = [pointId]
  const depths = [0]
  sim.points[pointId]._wakeStamp = stamp
  let head = 0
  while (head < queue.length) {
    const id = queue[head]
    const depth = depths[head]
    head++
    const point = sim.points[id]
    if (point && !point.pinned) {
      wakePoint(sim, point)
      const falloff = depth === 0 ? 1 : depth === 1 ? 0.65 : 0.35
      point.px -= dx * s * falloff
      point.py -= dy * s * falloff
      // Cap the resulting Verlet velocity.
      let vx = point.x - point.px
      let vy = point.y - point.py
      const speed = Math.hypot(vx, vy)
      if (speed > MAX_SPEED && speed > 0) {
        vx = (vx / speed) * MAX_SPEED
        vy = (vy / speed) * MAX_SPEED
        point.px = point.x - vx
        point.py = point.y - vy
      }
    }
    if (depth >= 2) continue
    if (!point) continue
    for (const nId of point.neighbors) {
      const n = sim.points[nId]
      if (n && n._wakeStamp !== stamp && !n.pinned) {
        n._wakeStamp = stamp
        queue.push(nId)
        depths.push(depth + 1)
      }
    }
  }
  enforceAwakeCap(sim)
  return { pointId, dirX: dx, dirY: dy, strength: s }
}

/** Pluck the thread nearest (x, y). Falls back to the segment normal. */
export function pluckAt(sim, x, y, dirX = 0, dirY = 0, strength = 1, maxDist = 28) {
  const hit = findNearestSegment(sim, x, y, maxDist)
  if (!hit) return null
  let dx = Number.isFinite(dirX) ? dirX : 0
  let dy = Number.isFinite(dirY) ? dirY : 0
  if (Math.hypot(dx, dy) < 1e-6) {
    dx = hit.cx - x
    dy = hit.cy - y
    if (Math.hypot(dx, dy) < 1.5) {
      const a = sim.points[hit.aId]
      const b = sim.points[hit.bId]
      const segDx = b.x - a.x
      const segDy = b.y - a.y
      const segLen = Math.hypot(segDx, segDy) || 1
      dx = -segDy / segLen
      dy = segDx / segLen
    }
  }
  const plucked = pluckPoint(sim, hit.pointId, dx, dy, strength)
  return plucked ? { ...hit, ...plucked } : null
}

// ---------------------------------------------------------------------------
// Simulation construction
// ---------------------------------------------------------------------------

function buildOneWeb(sim, spec) {
  const {
    webIndex,
    hubX,
    hubY,
    width,
    height,
    radialCount,
    ringCount,
    radiusCap,
    aimAngle,
    seed,
    primary,
  } = spec
  const jitterRng = mulberry32(seed)
  const dewRng = mulberry32(seed ^ 0x9e3779b9)
  const spacing = sim.radialSpacing

  const addPoint = (x, y, opts = null) => {
    const pinned = Boolean(opts && opts.pinned)
    const id = sim.points.length
    sim.points.push({
      id,
      x,
      y,
      px: x,
      py: y,
      bx: x,
      by: y,
      cx: x,
      cy: y,
      pinned,
      invMass: pinned ? 0 : 1,
      awake: false,
      awakeAt: -1,
      settleFrames: 0,
      dewR: opts && opts.dewR ? opts.dewR : 0,
      sleepAt: -10000,
      neighbors: [],
      constraintIds: [],
      _wakeStamp: 0,
    })
    return id
  }

  const dirs = []
  for (let i = 0; i < radialCount; i++) {
    const angle = aimAngle + (i / radialCount) * TAU
    dirs.push({ angle, cos: Math.cos(angle), sin: Math.sin(angle) })
  }

  const farthestCorner = Math.max(
    Math.hypot(hubX, hubY),
    Math.hypot(width - hubX, hubY),
    Math.hypot(hubX, height - hubY),
    Math.hypot(width - hubX, height - hubY),
  )
  const maxRadius = Number.isFinite(radiusCap) ? radiusCap : farthestCorner
  const rings = buildRingRadii(ringCount, maxRadius)

  const radialLengths = dirs.map((dir) => {
    let length = exitDistance(hubX, hubY, dir.cos, dir.sin, width, height) + RADIAL_EDGE_MARGIN
    if (Number.isFinite(radiusCap)) length = Math.min(length, radiusCap)
    return length
  })
  const endpoints = dirs.map((dir, i) => ({
    x: hubX + dir.cos * radialLengths[i],
    y: hubY + dir.sin * radialLengths[i],
  }))

  // Hub and screen-edge anchors are pinned; everything else is free/sleeping.
  const hubId = addPoint(hubX, hubY, { pinned: true })

  // Shared grid nodes (ring-major): radial station x spiral ring crossings.
  const grid = rings.map((radius, ringIdx) =>
    dirs.map((dir, radialIdx) => {
      const jx = (jitterRng() * 2 - 1) * 2
      const jy = (jitterRng() * 2 - 1) * 2
      const dewR = dewRng() < DEW_FRACTION ? 0.8 + dewRng() * 0.8 : 0
      const id = addPoint(hubX + dir.cos * radius + jx, hubY + dir.sin * radius + jy, {
        dewR,
      })
      return {
        id,
        ring: ringIdx,
        radial: radialIdx,
        included: radius <= radialLengths[radialIdx] + 0.001,
      }
    }),
  )

  const endpointIds = endpoints.map((e) => addPoint(e.x, e.y, { pinned: true }))

  const posOf = (id) => sim.points[id]
  const threadPointLists = []

  // Radials: hub -> subdivided stations -> pinned anchor. Intermediate
  // physics points are interpolated between consecutive stations so the
  // rest spacing stays near `spacing` px however far apart rings lie.
  for (let radialIdx = 0; radialIdx < radialCount; radialIdx++) {
    const stations = [hubId]
    for (const row of grid) {
      const node = row[radialIdx]
      if (node.included) stations.push(node.id)
    }
    stations.push(endpointIds[radialIdx])

    const pointIds = [hubId]
    for (let s = 1; s < stations.length; s++) {
      const a = posOf(stations[s - 1])
      const b = posOf(stations[s])
      const dist = Math.hypot(b.x - a.x, b.y - a.y)
      const intervals = Math.max(1, Math.ceil(dist / spacing))
      for (let k = 1; k < intervals; k++) {
        const t = k / intervals
        pointIds.push(addPoint(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t))
      }
      pointIds.push(stations[s])
    }
    threadPointLists.push({ kind: 'radial', radial: radialIdx, pointIds })
  }

  // Spirals: closed rings through the shared grid nodes, with 3-5
  // intermediate points per segment between two radials, placed on the
  // same hub-sagging quadratic the static web drew.
  for (let ringIdx = 0; ringIdx < rings.length; ringIdx++) {
    const row = grid[ringIdx]
    if (row.length < 2) continue
    const pointIds = [row[0].id]
    for (let j = 0; j < row.length; j++) {
      const aId = row[j].id
      const bId = row[(j + 1) % row.length].id
      const a = posOf(aId)
      const b = posOf(bId)
      const chord = Math.hypot(b.x - a.x, b.y - a.y)
      const intermediates = clamp(Math.ceil(chord / 52) - 1, 3, 5)
      const mx = (a.x + b.x) / 2
      const my = (a.y + b.y) / 2
      const toHubX = hubX - mx
      const toHubY = hubY - my
      const toHubLen = Math.hypot(toHubX, toHubY) || 1
      const pull = Math.min(16, chord * 0.14)
      const ctrlX = mx + (toHubX / toHubLen) * pull
      const ctrlY = my + (toHubY / toHubLen) * pull
      for (let k = 1; k <= intermediates; k++) {
        const t = k / (intermediates + 1)
        const u = 1 - t
        const x = u * u * a.x + 2 * u * t * ctrlX + t * t * b.x
        const y = u * u * a.y + 2 * u * t * ctrlY + t * t * b.y
        pointIds.push(addPoint(x, y))
      }
      pointIds.push(bId)
    }
    threadPointLists.push({ kind: 'spiral', ring: ringIdx, pointIds })
  }

  // Threads + constraints. Segment i connects pointIds[i] -> pointIds[i+1].
  const threads = threadPointLists.map((t, threadIndex) => {
    const thread = {
      kind: t.kind,
      webIndex,
      pointIds: t.pointIds,
      constraintIds: new Array(Math.max(0, t.pointIds.length - 1)).fill(-1),
    }
    if (t.kind === 'radial') thread.radial = t.radial
    else thread.ring = t.ring
    for (let seg = 0; seg + 1 < t.pointIds.length; seg++) {
      const aId = t.pointIds[seg]
      const bId = t.pointIds[seg + 1]
      if (aId === bId) continue
      const a = posOf(aId)
      const b = posOf(bId)
      const rest = Math.max(0.001, Math.hypot(b.x - a.x, b.y - a.y))
      const cid = sim.constraints.length
      sim.constraints.push({
        id: cid,
        a: aId,
        b: bId,
        rest,
        stiffness: t.kind === 'radial' ? RADIAL_STIFFNESS : SPIRAL_STIFFNESS,
        broken: false,
        webIndex,
        threadIndex,
        segmentIndex: seg,
        kind: t.kind,
        _seenStamp: 0,
      })
      thread.constraintIds[seg] = cid
      if (!a.neighbors.includes(bId)) a.neighbors.push(bId)
      if (!b.neighbors.includes(aId)) b.neighbors.push(aId)
      a.constraintIds.push(cid)
      b.constraintIds.push(cid)
    }
    return thread
  })

  sim.webs.push({
    index: webIndex,
    hubId,
    hub: { x: hubX, y: hubY },
    radius: maxRadius,
    primary: Boolean(primary),
    endpointIds,
    threads,
  })
}

/**
 * Generate web specs for multiple webs of varying sizes, anchored to
 * screen edges and card corners, avoiding the main content column.
 * Returns an array of spec objects for buildOneWeb.
 */
export function generateWebSpecs(width, height, options = {}) {
  const {
    contentRect = null,           // { x, y, width, height } of main text column to avoid
    windowRect = null,            // { x, y, width, height } of .window-in shell (if present)
    seed = Date.now(),            // base seed for reproducibility per load
    count = null,                 // total web count (8-12), null = random
  } = options

  const rng = mulberry32(seed)
  const specs = []
  const minDim = Math.max(1, Math.min(width, height))
  const narrow = minDim < 520

  // Determine total web count: 8-12
  const totalCount = count ?? Math.floor(rng() * 5) + 8 // 8-12

  // Exactly 2 large webs (280-400px radius)
  const largeCount = 2
  // Small webs: 60-110px radius
  // Medium webs: 140-220px radius
  const remainingCount = totalCount - largeCount
  const smallCount = Math.floor(remainingCount * 0.6) // ~60% small
  const mediumCount = remainingCount - smallCount

  // Candidate anchor positions: screen corners, edges, and card corners.
  // On narrow viewports include off-edge anchors so large webs can sit partly offscreen.
  const anchors = []
  const margin = 28
  const edgeOut = narrow ? Math.round(minDim * 0.35) : 0

  // Screen corners
  anchors.push({ x: margin, y: margin }) // top-left
  anchors.push({ x: width - margin, y: margin }) // top-right
  anchors.push({ x: margin, y: height - margin }) // bottom-left
  anchors.push({ x: width - margin, y: height - margin }) // bottom-right

  // Screen edge midpoints
  anchors.push({ x: width * 0.5, y: margin }) // top-center
  anchors.push({ x: width * 0.5, y: height - margin }) // bottom-center
  anchors.push({ x: margin, y: height * 0.5 }) // left-center
  anchors.push({ x: width - margin, y: height * 0.5 }) // right-center

  // Off-edge anchors (help mobile keep large webs without consuming the whole screen)
  if (edgeOut > 0) {
    anchors.push({ x: -edgeOut, y: margin })
    anchors.push({ x: width + edgeOut, y: margin })
    anchors.push({ x: -edgeOut, y: height - margin })
    anchors.push({ x: width + edgeOut, y: height - margin })
    anchors.push({ x: width * 0.5, y: -edgeOut })
    anchors.push({ x: width * 0.5, y: height + edgeOut })
  }

  // Window-in shell corners (card corners) if present
  if (windowRect) {
    const wx = windowRect.x
    const wy = windowRect.y
    const ww = windowRect.width
    const wh = windowRect.height
    anchors.push({ x: wx, y: wy })
    anchors.push({ x: wx + ww, y: wy })
    anchors.push({ x: wx, y: wy + wh })
    anchors.push({ x: wx + ww, y: wy + wh })
    // Also edge midpoints of the window
    anchors.push({ x: wx + ww * 0.5, y: wy })
    anchors.push({ x: wx + ww * 0.5, y: wy + wh })
    anchors.push({ x: wx, y: wy + wh * 0.5 })
    anchors.push({ x: wx + ww, y: wy + wh * 0.5 })
  }

  // Shuffle anchors
  for (let i = anchors.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[anchors[i], anchors[j]] = [anchors[j], anchors[i]]
  }

  // Helper to check if a web at (hubX, hubY) with radius overlaps contentRect
  function overlapsContent(hubX, hubY, radius) {
    if (!contentRect) return false
    // Check if the web's bounding circle intersects the content rect expanded by a margin
    const cx = Math.max(contentRect.x, Math.min(hubX, contentRect.x + contentRect.width))
    const cy = Math.max(contentRect.y, Math.min(hubY, contentRect.y + contentRect.height))
    const distSq = (hubX - cx) ** 2 + (hubY - cy) ** 2
    const clearance = narrow ? 24 : 80
    const effectiveRadius = radius + clearance
    return distSq < effectiveRadius * effectiveRadius
  }

  // Helper to check overlap with existing webs (prevent too much crowding)
  function overlapsExisting(hubX, hubY, radius, spacing = null) {
    const base = spacing ?? (narrow ? 18 : 60)
    for (const existing of specs) {
      const dx = existing.hubX - hubX
      const dy = existing.hubY - hubY
      const dist = Math.hypot(dx, dy)
      const minDist = existing.radius + radius + base
      if (dist < minDist) return true
    }
    return false
  }

  function pushSpec(spec) {
    specs.push(spec)
    return spec
  }

  function makeSpec({ hubX, hubY, radius, radialMin, radialMax, ringMin, ringMax }) {
    return {
      hubX,
      hubY,
      width,
      height,
      radialCount: radialMin + Math.floor(rng() * (radialMax - radialMin + 1)),
      ringCount: ringMin + Math.floor(rng() * (ringMax - ringMin + 1)),
      radiusCap: radius,
      aimAngle: rng() * TAU,
      seed: Math.floor(rng() * 0x7fffffff),
      primary: false,
    }
  }

  function placeByAnchors({ countToPlace, radiusMin, radiusMax, radialMin, radialMax, ringMin, ringMax, avoidContent = true, spacing = null, attemptsPer = 90, jitter = 70 }) {
    let placed = 0
    let attempts = 0
    while (placed < countToPlace && attempts < attemptsPer * countToPlace) {
      attempts++
      const anchor = anchors[Math.floor(rng() * anchors.length)]
      const hubX = clamp(anchor.x + (rng() * 2 - 1) * jitter, -edgeOut - margin, width + edgeOut + margin)
      const hubY = clamp(anchor.y + (rng() * 2 - 1) * jitter, -edgeOut - margin, height + edgeOut + margin)
      const radius = radiusMin + rng() * (radiusMax - radiusMin)
      if (avoidContent && overlapsContent(hubX, hubY, radius)) continue
      if (overlapsExisting(hubX, hubY, radius, spacing)) continue
      pushSpec(makeSpec({ hubX, hubY, radius, radialMin, radialMax, ringMin, ringMax }))
      placed++
    }
    return placed
  }

  // Place large webs first (they need the most space and must avoid content)
  let placedLarge = placeByAnchors({
    countToPlace: largeCount,
    radiusMin: 280,
    radiusMax: 400,
    radialMin: 16,
    radialMax: 19,
    ringMin: 14,
    ringMax: 17,
    avoidContent: true,
    spacing: narrow ? 10 : 60,
    attemptsPer: 120,
    jitter: narrow ? 40 : 80,
  })
  // Fallback: ensure exactly 2 large webs even on tight/mobile layouts.
  while (placedLarge < largeCount) {
    const corners = [
      { x: -edgeOut, y: margin },
      { x: width + edgeOut, y: margin },
      { x: -edgeOut, y: height - margin },
      { x: width + edgeOut, y: height - margin },
      { x: margin, y: margin },
      { x: width - margin, y: margin },
      { x: margin, y: height - margin },
      { x: width - margin, y: height - margin },
    ]
    const corner = corners[(placedLarge + Math.floor(rng() * corners.length)) % corners.length]
    const hubX = clamp(corner.x + (rng() * 2 - 1) * 20, -edgeOut - margin, width + edgeOut + margin)
    const hubY = clamp(corner.y + (rng() * 2 - 1) * 20, -edgeOut - margin, height + edgeOut + margin)
    const radius = 280 + rng() * 120
    if (!overlapsExisting(hubX, hubY, radius, narrow ? 0 : 30) || placedLarge > 0) {
      pushSpec(makeSpec({ hubX, hubY, radius, radialMin: 16, radialMax: 19, ringMin: 14, ringMax: 17 }))
      placedLarge++
    } else {
      pushSpec(makeSpec({
        hubX: clamp(width * (0.15 + rng() * 0.7), margin, width - margin),
        hubY: clamp(height * (0.15 + rng() * 0.7), margin, height - margin),
        radius,
        radialMin: 16, radialMax: 19, ringMin: 14, ringMax: 17,
      }))
      placedLarge++
    }
  }

  // Place medium webs
  let placedMedium = placeByAnchors({
    countToPlace: mediumCount,
    radiusMin: 140,
    radiusMax: 220,
    radialMin: 12,
    radialMax: 14,
    ringMin: 10,
    ringMax: 12,
    avoidContent: !narrow,
    spacing: narrow ? 8 : 40,
    attemptsPer: 100,
    jitter: 60,
  })
  // Guaranteed fallback for every medium web.
  while (placedMedium < mediumCount) {
    const slot = placedMedium / Math.max(1, mediumCount)
    const hubX = clamp((width * (0.12 + slot * 0.76)) + (rng() * 2 - 1) * 24, margin, width - margin)
    const hubY = clamp((rng() < 0.5 ? margin + rng() * 70 : height - margin - rng() * 70), margin, height - margin)
    const radius = 140 + rng() * 80
    pushSpec(makeSpec({ hubX, hubY, radius, radialMin: 12, radialMax: 14, ringMin: 10, ringMax: 12 }))
    placedMedium++
  }

  // Place small webs
  let placedSmall = placeByAnchors({
    countToPlace: smallCount,
    radiusMin: 60,
    radiusMax: 110,
    radialMin: 6,
    radialMax: 9,
    ringMin: 5,
    ringMax: 7,
    avoidContent: !narrow,
    spacing: narrow ? 6 : 24,
    attemptsPer: 100,
    jitter: 50,
  })
  // Guaranteed fallback for every small web.
  while (placedSmall < smallCount) {
    const slot = placedSmall / Math.max(1, smallCount)
    const edgeBand = narrow ? 0.18 : 0.22
    const useTop = rng() < 0.5
    const hubX = clamp(width * (0.08 + slot * 0.84) + (rng() * 2 - 1) * 18, margin, width - margin)
    const hubY = useTop
      ? clamp(height * (rng() * edgeBand) + margin, margin, height - margin)
      : clamp(height * (1 - rng() * edgeBand) - margin, margin, height - margin)
    const radius = 60 + rng() * 50
    pushSpec(makeSpec({ hubX, hubY, radius, radialMin: 6, radialMax: 9, ringMin: 5, ringMax: 7 }))
    placedSmall++
  }

  // Assign webIndex sequentially
  specs.forEach((spec, i) => {
    spec.webIndex = i
  })

  return specs
}

/**
 * Add a new small web patch to an existing simulation (for web:weave event).
 * Returns the new web's index.
 */
export function addWebToSimulation(sim, x, y, radius = null, options = {}) {
  if (!sim) return -1
  const {
    radialCount = 5 + Math.floor(Math.random() * 3), // 5-7 radials
    ringCount = 4 + Math.floor(Math.random() * 2),   // 4-5 rings
    seed = Math.floor(Math.random() * 0x7fffffff),
  } = options

  const webIndex = sim.webs.length
  const r = radius ?? (40 + Math.random() * 30) // 40-70px

  buildOneWeb(sim, {
    webIndex,
    hubX: x,
    hubY: y,
    width: sim.width,
    height: sim.height,
    radialCount,
    ringCount,
    radiusCap: r,
    aimAngle: Math.random() * TAU,
    seed,
    primary: false,
  })

  rebuildSpatialGrid(sim)
  return webIndex
}

/**
 * Repair the nearest torn constraint within maxDist of (x, y).
 * Returns true if a constraint was repaired.
 */
export function repairNearestTear(sim, x, y, maxDist = 120) {
  if (!sim || !sim.constraints.length) return false
  ensureGrid(sim)

  let best = null
  let bestDistSq = Infinity

  // Collect candidate constraints near the point
  const cell = sim.cellSize || 48
  const minCellX = Math.floor((x - maxDist) / cell)
  const maxCellX = Math.floor((x + maxDist) / cell)
  const minCellY = Math.floor((y - maxDist) / cell)
  const maxCellY = Math.floor((y + maxDist) / cell)

  const candidateIds = new Set()
  for (let cy = minCellY; cy <= maxCellY; cy++) {
    for (let cx = minCellX; cx <= maxCellX; cx++) {
      const bucket = sim.grid.get(cellKey(cx, cy))
      if (!bucket) continue
      for (const pid of bucket) {
        const p = sim.points[pid]
        if (!p) continue
        for (const cid of p.constraintIds) {
          candidateIds.add(cid)
        }
      }
    }
  }

  for (const cid of candidateIds) {
    const c = sim.constraints[cid]
    if (!c || !c.broken) continue
    const a = sim.points[c.a]
    const b = sim.points[c.b]
    if (!a || !b) continue
    const mx = (a.x + b.x) * 0.5
    const my = (a.y + b.y) * 0.5
    const dx = mx - x
    const dy = my - y
    const distSq = dx * dx + dy * dy
    if (distSq > maxDist * maxDist) continue
    if (distSq < bestDistSq) {
      bestDistSq = distSq
      best = c
    }
  }

  if (!best) return false

  // Repair: un-break the constraint, reset its rest length to current distance
  best.broken = false
  const a = sim.points[best.a]
  const b = sim.points[best.b]
  if (a && b) {
    const dx = b.x - a.x
    const dy = b.y - a.y
    best.rest = Math.max(0.001, Math.hypot(dx, dy))
  }
  // Wake both ends so they integrate smoothly
  wakePoint(sim, a)
  wakePoint(sim, b)
  wakePointAtDepth(sim, best.a, 1)
  wakePointAtDepth(sim, best.b, 1)

  // Re-sync the broken registry
  syncBrokenRegistry(sim)
  return true
}

// Default specs for backward compatibility (single primary + secondaries)
function defaultWebSpecs(width, height) {
  return generateWebSpecs(width, height, { count: 3, seed: 1234567 })
}

/**
 * Build a full simulation for a viewport. Clears the broken-edge registry
 * (a fresh web is intact), matching a full resize rebuild.
 * Options: { iterations, gravity, damping, radialSpacing, cellSize,
 *            specs (override web specs), clearRegistry }
 */
export function createWebSimulation(width, height, options = null) {
  const opts = options || {}
  const w = Number.isFinite(width) && width > 0 ? width : 1
  const h = Number.isFinite(height) && height > 0 ? height : 1
  if (opts.clearRegistry !== false) clearBrokenRegistry()

  const sim = {
    width: w,
    height: h,
    points: [],
    constraints: [],
    webs: [],
    frame: 0,
    awakeCount: 0,
    grab: null,
    gravity: Number.isFinite(opts.gravity) ? opts.gravity : GRAVITY,
    damping: Number.isFinite(opts.damping) ? opts.damping : DAMPING,
    iterations:
      Number.isInteger(opts.iterations) && opts.iterations > 0
        ? opts.iterations
        : w < MOBILE_BREAKPOINT
          ? 2
          : 3,
    radialSpacing:
      Number.isFinite(opts.radialSpacing) && opts.radialSpacing > 0
        ? opts.radialSpacing
        : RADIAL_SPACING,
    cellSize: Number.isFinite(opts.cellSize) && opts.cellSize > 0 ? opts.cellSize : 48,
    grid: new Map(),
    gridDirty: true,
    tornDirty: false,
    lastTears: [],
    _stepResult: { tornCount: 0, awakeCount: 0 },
    _wakeStamp: 0,
    _queryStamp: 0,
  }

  const specs = Array.isArray(opts.specs) ? opts.specs : defaultWebSpecs(w, h)
  specs.forEach((spec, i) => {
    buildOneWeb(sim, {
      width: w,
      height: h,
      radialCount: 18,
      ringCount: 18,
      radiusCap: Infinity,
      aimAngle: 0,
      seed: 1,
      primary: i === 0,
      ...spec,
      webIndex: i,
    })
  })

  rebuildSpatialGrid(sim)
  return sim
}

// ---------------------------------------------------------------------------
// Public structure for SpiderLayer (same shape as the static web, plus
// an optional per-thread `broken` boolean array aligned with points)
// ---------------------------------------------------------------------------

export function buildPublicWebs(sim) {
  if (!sim || !Array.isArray(sim.webs)) return []
  return sim.webs.map((web) => {
    const hubPoint = sim.points[web.hubId]
    const threads = web.threads.map((thread) => {
      const points = thread.pointIds.map((id) => {
        const p = sim.points[id]
        return { x: p.x, y: p.y }
      })
      let broken = null
      for (let i = 0; i < thread.constraintIds.length; i++) {
        const c = sim.constraints[thread.constraintIds[i]]
        if (c && c.broken) {
          if (!broken) broken = new Array(thread.constraintIds.length).fill(false)
          broken[i] = true
        }
      }
      return broken ? { points, broken } : { points }
    })
    return {
      hub: hubPoint ? { x: hubPoint.x, y: hubPoint.y } : { x: web.hub.x, y: web.hub.y },
      radius: web.radius,
      threads,
    }
  })
}

export const getPublicWebs = buildPublicWebs

/** Bake current positions into the cache positions (cx/cy) and the grid. */
export function commitCachePositions(sim) {
  if (!sim) return
  for (const p of sim.points) {
    p.cx = p.x
    p.cy = p.y
  }
  rebuildSpatialGrid(sim)
}

/** Restore the intact rest web (reduced-motion entry, full resets). */
export function resetSimulationToRest(sim) {
  if (!sim) return
  for (const p of sim.points) {
    p.x = p.bx
    p.y = p.by
    p.px = p.bx
    p.py = p.by
    p.cx = p.bx
    p.cy = p.by
    p.awake = false
    p.awakeAt = -1
    p.settleFrames = 0
  }
  for (const c of sim.constraints) c.broken = false
  sim.grab = null
  sim.awakeCount = 0
  sim.tornDirty = false
  sim.lastTears.length = 0
  clearBrokenRegistry()
  rebuildSpatialGrid(sim)
}

export const resetWebToRest = resetSimulationToRest

// ---------------------------------------------------------------------------
// Stepping: Verlet integrate -> tear-check/solve constraints -> grab spring
// -> wake propagation -> settle/sleep. One step is one fixed 1/60s tick.
// ---------------------------------------------------------------------------

function breakConstraint(sim, c) {
  if (c.broken) return false
  c.broken = true
  const a = sim.points[c.a]
  const b = sim.points[c.b]
  registerBrokenEdge(c.webIndex, c.threadIndex, c.segmentIndex)
  sim.tornDirty = true
  sim.lastTears.push({
    webIndex: c.webIndex,
    threadIndex: c.threadIndex,
    segmentIndex: c.segmentIndex,
    constraintId: c.id,
    aId: c.a,
    bId: c.b,
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
  })
  // Both ends (and whatever hangs from them) stay awake to dangle/settle.
  wakePointAtDepth(sim, c.a, 1)
  wakePoint(sim, b)
  return true
}

export function stepSimulation(sim) {
  const result = sim && sim._stepResult ? sim._stepResult : { tornCount: 0, awakeCount: 0 }
  if (!sim) {
    result.tornCount = 0
    result.awakeCount = 0
    return result
  }
  sim.frame++
  sim.lastTears.length = 0
  const points = sim.points
  const constraints = sim.constraints

  // Grab velocity for this tick (consumed here; later substeps see 0).
  let grabSpeed = 0
  const grab = sim.grab
  if (grab) {
    grab.vx = grab.x - grab.prevX
    grab.vy = grab.y - grab.prevY
    grab.prevX = grab.x
    grab.prevY = grab.y
    grabSpeed = Math.hypot(grab.vx, grab.vy)
    const gp = points[grab.pointId]
    if (gp && !gp.awake) wakePoint(sim, gp)
  }

  // Mark the grabbed point + direct neighbours for the fast-flick threshold.
  const tearStamp = sim.frame
  let grabMarked = false
  if (grab && grabSpeed > FAST_GRAB_SPEED) {
    grabMarked = true
    const gp = points[grab.pointId]
    if (gp) {
      gp._tearStamp = tearStamp
      for (const nId of gp.neighbors) {
        const n = points[nId]
        if (n) n._tearStamp = tearStamp
      }
    }
  }

  // 1) Verlet integration — awake, unpinned points only.
  let anyAwake = false
  for (const p of points) {
    if (!p.awake || p.pinned) continue
    anyAwake = true
    let vx = (p.x - p.px) * sim.damping
    let vy = (p.y - p.py) * sim.damping
    const speed = Math.hypot(vx, vy)
    if (speed > MAX_SPEED && speed > 0) {
      vx = (vx / speed) * MAX_SPEED
      vy = (vy / speed) * MAX_SPEED
    }
    p.px = p.x
    p.py = p.y
    p.x += vx
    p.y += vy + sim.gravity
  }

  // Strain wake: a sleeping endpoint of a stretched segment joins this tick
  // (sleeping points otherwise act as anchors and concentrate strain at the
  // grab, tearing threads that a gentler pull should only have deformed).
  for (const c of constraints) {
    if (c.broken) continue
    const a = points[c.a]
    const b = points[c.b]
    const aAwake = a.awake && !a.pinned
    const bAwake = b.awake && !b.pinned
    if (aAwake === bAwake) continue
    const dx = b.x - a.x
    const dy = b.y - a.y
    const distSq = dx * dx + dy * dy
    if (distSq > (c.rest * 1.15) * (c.rest * 1.15)) {
      const sleeper = aAwake ? b : a
      if (recentlySlept(sim, sleeper, 45) && distSq < (c.rest * 1.3) * (c.rest * 1.3)) {
        continue
      }
      wakePoint(sim, sleeper)
    }
  }

  // 2) Distance constraints with soft stiffness; tear before solving a
  //    segment that is stretched past its threshold. The first pass never
  //    tears below a catastrophic ratio, so a solver pass (and the strain
  //    wake above) gets a chance to distribute a gentle stretch first.
  const iterations = Math.max(1, sim.iterations | 0)
  for (let iter = 0; iter < iterations; iter++) {
    for (const c of constraints) {
      if (c.broken) continue
      const a = points[c.a]
      const b = points[c.b]
      const aW = a.awake && !a.pinned ? 1 : 0
      const bW = b.awake && !b.pinned ? 1 : 0
      const wSum = aW + bW
      if (wSum === 0) continue
      const dx = b.x - a.x
      const dy = b.y - a.y
      const distSq = dx * dx + dy * dy
      if (distSq < 1e-9) continue
      const dist = Math.sqrt(distSq)
      let threshold = TEAR_RATIO
      if (grabMarked && (a._tearStamp === tearStamp || b._tearStamp === tearStamp)) {
        threshold = FAST_GRAB_TEAR_RATIO
      }
      if (iter === 0) threshold = Math.max(threshold, 2.8)
      // The +6px floor keeps near-zero rest segments (a ring station that
      // lands almost on its anchor) from tearing on sub-pixel distortion;
      // for normal ~18px segments the 1.7x ratio dominates anyway.
      if (dist > c.rest * threshold && dist > c.rest + 6) {
        breakConstraint(sim, c)
        continue
      }
      const diff = ((dist - c.rest) / dist) * c.stiffness
      const aShare = diff * (aW / wSum)
      const bShare = diff * (bW / wSum)
      a.x += dx * aShare
      a.y += dy * aShare
      b.x -= dx * bShare
      b.y -= dy * bShare
    }
    // Soft grab spring: pull the held point toward the pointer, never pin it.
    if (sim.grab) {
      const gp = points[sim.grab.pointId]
      if (gp && !gp.pinned) {
        const pull = iter === iterations - 1 ? 0.24 : 0.3
        gp.x += (sim.grab.x - gp.x) * pull
        gp.y += (sim.grab.y - gp.y) * pull
      }
    }
  }

  // Leave the grabbed point with a trailing velocity for a natural release.
  if (sim.grab) {
    const gp = points[sim.grab.pointId]
    if (gp) {
      gp.px = gp.x - clamp(sim.grab.vx, -MAX_SPEED, MAX_SPEED) * 0.6
      gp.py = gp.y - clamp(sim.grab.vy, -MAX_SPEED, MAX_SPEED) * 0.6
    }
  }

  // 3) Ripple wake: fast points wake direct neighbours (one hop per tick;
  //    points woken this tick have awakeAt === frame and are skipped here).
  if (anyAwake) {
    // Post-solve strain (including the end-of-tick grab pull) wakes the
    // sleeping side of a stretched segment for the next tick.
    for (const c of constraints) {
      if (c.broken) continue
      const a = points[c.a]
      const b = points[c.b]
      const aAwake = a.awake && !a.pinned
      const bAwake = b.awake && !b.pinned
      if (aAwake === bAwake) continue
      const dx = b.x - a.x
      const dy = b.y - a.y
      const lim = c.rest * 1.12
      const distSq = dx * dx + dy * dy
      if (distSq > lim * lim) {
        const sleeper = aAwake ? b : a
        if (recentlySlept(sim, sleeper, 45) && distSq < (c.rest * 1.3) * (c.rest * 1.3)) {
          continue
        }
        wakePoint(sim, sleeper)
      }
    }
    for (const p of points) {
      if (!p.awake || p.pinned || p.awakeAt >= sim.frame) continue
      const vx = p.x - p.px
      const vy = p.y - p.py
      const speedSq = vx * vx + vy * vy
      if (speedSq <= WAKE_PROPAGATE_SPEED * WAKE_PROPAGATE_SPEED) continue
      for (const nId of p.neighbors) {
        const n = points[nId]
        if (!n || n.awake) continue
        if (speedSq < 4 && recentlySlept(sim, n, 30)) continue
        wakePoint(sim, n)
      }
    }
    enforceAwakeCap(sim)
  }

  // 4) Settle: near-zero velocity for a run of ticks -> sleep in place.
  //    Intact threads therefore freeze a hair off rest; torn ends freeze
  //    hanging where they came to rest. Neighbourhoods still moving will
  //    re-wake them via step 3.
  const grabId = sim.grab ? sim.grab.pointId : -1
  for (const p of points) {
    if (!p.awake || p.pinned || p.id === grabId) continue
    // A fragment torn completely free of every anchor just falls. Once it is
    // well offscreen, freeze it (asleep, treated as fixed by its neighbours)
    // so the live loop can stop instead of chasing it forever.
    if (
      p.x < -400 ||
      p.x > sim.width + 400 ||
      p.y < -400 ||
      p.y > sim.height + 400
    ) {
      sleepPoint(sim, p)
      continue
    }
    const vx = p.x - p.px
    const vy = p.y - p.py
    if (vx * vx + vy * vy < SETTLE_SPEED * SETTLE_SPEED) {
      p.settleFrames++
      if (p.settleFrames >= SETTLE_FRAMES) sleepPoint(sim, p)
    } else {
      p.settleFrames = 0
    }
  }

  if (sim.awakeCount > 0) sim.gridDirty = true
  result.tornCount = sim.lastTears.length
  result.awakeCount = sim.awakeCount
  return result
}

export const stepWeb = stepSimulation