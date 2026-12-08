// src/lib/spider.js
// Canvas 2D spider physics core. Rendered/animated by SpiderLayer; web geometry arrives via events.

import { isEdgeBroken } from './webPhysics';

const TAU = Math.PI * 2;

const clamp = (v, min, max) => Math.min(Math.max(v, min), max);
const lerp = (a, b, t) => a + (b - a) * t;
const rand = (min, max) => min + Math.random() * (max - min);

// Module-level singletons: only one spider may weave / repair at a time.
let _weaveOwner = null;
let _repairOwner = null;
let _spiderSeq = 1;

// Tunables (keep behavior intent, fix ms/dt consistency)
const TURN_WANDER = 2.2;
const TURN_FLEE = 6;
const TURN_LOOK = 7;
const NEAR_RADIUS = 140;
const RETREAT_DIST = 120;
const RETREAT_SPEED_MULT = 2;
const TOUCH_FREEZE_MS = 80;
const LOOK_HOLD_SMALL = 0.5;
const LOOK_HOLD_BIG = 0.7;
const FLEE_SPEED_MULT = 3.5;
const COOLDOWN_MS = 1000;
const VIB_RADIUS = 240;
const VIB_LOOK_MS = 350;
const VIB_INVESTIGATE_OFFSET = 50;
const VIB_RETREAT_STR = 0.7;
const DESCEND_SPEED = 12;
const SILK_GROW_SPEED = 12;

// Weave/repair tunables
const WEAVE_MIN_MS = 20000;
const WEAVE_MAX_MS = 40000;
const WEAVE_RADIUS_MIN = 40;
const WEAVE_RADIUS_MAX = 70;
const WEAVE_SPEED_MULT = 0.35; // slow, deliberate weaving motion
const REPAIR_MIN_MS = 2000;
const REPAIR_MAX_MS = 4000;
const REPAIR_SPEED_MULT = 0.8;

// Internal visual scale: host passes 12-35px; render at ~30-87px without breaking API.
const VISUAL_SCALE = 2.5;

// Stepping / gait constants
const STEP_DURATION_MS = 150;          // 120-180ms step time
const STEP_LIFT_HEIGHT = 0.35;         // lift arc as fraction of leg length
const STEP_THRESHOLD_MULT = 1.15;      // trigger step when foot > rest * this
const BODY_BOB_AMPLITUDE = 0.02;       // body vertical bob while walking
const BODY_BOB_FREQUENCY = 8;          // bob cycles per second
const TURN_RATE_WALK = 3.5;            // max turn rate while walking (rad/s)
const LEG_L1_MULT = 0.95;              // femur length as fraction of body length
const LEG_L2_MULT = 1.05;              // tibia length as fraction of body length
const REST_SPREAD_MULT = 1.3;          // rest foot distance from hip as mult of leg length

function detectTheme() {
  if (typeof document === 'undefined') return 'dark';
  return document.documentElement && document.documentElement.dataset
    ? (document.documentElement.dataset.theme || 'dark')
    : 'dark';
}

export function solveLegIK(hip, foot, l1, l2, bendSign) {
  const dx = foot.x - hip.x;
  const dy = foot.y - hip.y;
  const d = Math.hypot(dx, dy) || 0.0001;
  const maxReach = l1 + l2 - 0.0001;
  const dist = Math.min(d, maxReach);
  const cosA = (l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist);
  const a = Math.acos(clamp(cosA, -1, 1));
  const base = Math.atan2(dy, dx);
  // bendSign > 0 => knee bends "upward" (away from body center for that side)
  const kAngle = base + a * (bendSign >= 0 ? 1 : -1);
  const knee = {
    x: hip.x + Math.cos(kAngle) * l1,
    y: hip.y + Math.sin(kAngle) * l1,
  };
  return { knee, foot: { x: foot.x, y: foot.y } };
}

export class Spider {
  constructor(x, y, size, bounds) {
    this._id = _spiderSeq++;
    this.x = x;
    this.y = y;
    this.angle = 0;
    this.targetAngle = 0;
    this.size = size;
    this.vSize = size * VISUAL_SCALE;
    this.radius = this.vSize * 0.55;
    this.boldness = clamp((size - 10) / 26, 0, 1);
    // Speed scales with body length (px/s). Bigger spiders stride faster so legs don't slide.
    const bodyLen = this.radius * 2.2;
    this.speedBase = clamp(bodyLen * 0.85, 24, 96);
    this.state = 'idle';
    this.stateUntil = 0;
    this.cooldownUntil = 0;
    this.scalePulseUntil = 0;
    this.silk = { active: false, anchorX: x, anchorY: y, length: 0 };
    this.phase = 0;
    this.lookX = 1;
    this.lookY = 0;
    this.alertLift = 0;
    this.stateStart = 0;
    this._startX = x;
    this._startY = y;
    this._retreatUntil = 0;
    this._retreatTx = x;
    this._retreatTy = y;
    this._vibTargetX = 0;
    this._vibTargetY = 0;
    this.idleAcc = 0;
    this.bounds = bounds && typeof bounds === 'object'
      ? { width: bounds.width || 0, height: bounds.height || 0 }
      : { width: 0, height: 0 };

    // --- New anatomy / gait state ---
    this._legs = this._initLegs(this.vSize);
    this._bodyBobPhase = 0;
    this._bodyBobOffset = 0;
    this._lastUpdateNow = 0;

    // Weave / repair runtime state
    this._weave = null;  // { cx, cy, radius, until, nextPick }
    this._repair = null; // { x, y, until, dispatched }
    this._nextWeaveAt = 0;
  }

  _initLegs(size) {
    // Body length approx 2 * size * 0.55 (cephalothorax + abdomen)
    const bodyLen = this.radius * 2.2;
    const legLen = bodyLen * (LEG_L1_MULT + LEG_L2_MULT); // total ~1.6-2.2x body
    const l1 = legLen * (LEG_L1_MULT / (LEG_L1_MULT + LEG_L2_MULT));
    const l2 = legLen * (LEG_L2_MULT / (LEG_L1_MULT + LEG_L2_MULT));
    const restDist = legLen * REST_SPREAD_MULT;

    // Hip positions along cephalothorax sides (local coords, body angle = 0)
    // Cephalothorax centered at x=0, abdomen extends positive x
    // 4 hips per side, distributed along cephalothorax (front ~30% of body)
    const hips = [];
    const cephLen = bodyLen * 0.35;
    const cephFront = -cephLen * 0.5;
    const cephBack = cephFront + cephLen;
    const lat = size * 0.28; // lateral offset from center

    // Front pair points forward-outward, rear pair backward-outward
    const hipAngles = [
      -0.9,  // L1: front-left, forward-out
      -0.3,  // L2: mid-left, slight forward
       0.3,  // L3: mid-rear-left, slight back
       0.9,  // L4: rear-left, back-out
    ];

    for (let side = -1; side <= 1; side += 2) {
      for (let i = 0; i < 4; i++) {
        const frac = i / 3;
        const hipX = lerp(cephFront, cephBack, frac);
        const hipY = side * lat;
        const angle = side * hipAngles[i]; // mirror for right side
        hips.push({ x: hipX, y: hipY, angle, side, index: i });
      }
    }

    // Leg indices: 0-3 left (L1-L4), 4-7 right (R1-R4)
    // Tetrapod groups: A = L1(0), R2(5), L3(2), R4(7) | B = R1(4), L2(1), R3(6), L4(3)
    const groupA = new Set([0, 5, 2, 7]);
    const groupB = new Set([4, 1, 6, 3]);

    const legs = [];
    for (let i = 0; i < 8; i++) {
      const hip = hips[i];
      const side = hip.side;
      const isGroupA = groupA.has(i);
      // Initial rest target in local body space
      const restAngle = hip.angle + (side < 0 ? -0.15 : 0.15); // slightly outward
      const restX = hip.x + Math.cos(restAngle) * restDist;
      const restY = hip.y + Math.sin(restAngle) * restDist;
      legs.push({
        hip: hip,                    // {x,y,angle,side,index} in local body space
        l1, l2,                      // segment lengths
        restDist,                    // desired distance from hip
        planted: true,               // start planted
        worldFootX: 0,               // will be set on first update
        worldFootY: 0,
        localRestX: restX,
        localRestY: restY,
        stepProgress: 0,             // 0-1 during step
        stepDuration: 0,             // ms remaining in step
        stepStartX: 0,
        stepStartY: 0,
        stepTargetX: 0,
        stepTargetY: 0,
        liftPeak: 0,                 // max lift height for this step
        groupA: isGroupA,            // gait group
        lastPlantTime: 0,            // ms when last planted
      });
    }
    return legs;
  }

  _rotateLocalToWorld(localX, localY) {
    const ca = Math.cos(this.angle);
    const sa = Math.sin(this.angle);
    return {
      x: this.x + localX * ca - localY * sa,
      y: this.y + localX * sa + localY * ca,
    };
  }

  _worldToLocal(worldX, worldY) {
    const dx = worldX - this.x;
    const dy = worldY - this.y;
    const ca = Math.cos(this.angle);
    const sa = Math.sin(this.angle);
    return {
      x: dx * ca + dy * sa,
      y: -dx * sa + dy * ca,
    };
  }

  _getHipWorld(i) {
    const leg = this._legs[i];
    const hip = leg.hip;
    return this._rotateLocalToWorld(hip.x, hip.y);
  }

  _getRestWorld(i) {
    const leg = this._legs[i];
    return this._rotateLocalToWorld(leg.localRestX, leg.localRestY);
  }

  _plantFoot(i, now, wx, wy) {
    const leg = this._legs[i];
    leg.planted = true;
    leg.worldFootX = wx;
    leg.worldFootY = wy;
    leg.stepProgress = 0;
    leg.stepDuration = 0;
    leg.lastPlantTime = now;
  }

  _startStep(i, now, targetWX, targetWY) {
    const leg = this._legs[i];
    leg.planted = false;
    leg.stepProgress = 0;
    leg.stepDuration = STEP_DURATION_MS;
    leg.stepStartX = leg.worldFootX;
    leg.stepStartY = leg.worldFootY;
    leg.stepTargetX = targetWX;
    leg.stepTargetY = targetWY;
    const dx = targetWX - leg.stepStartX;
    const dy = targetWY - leg.stepStartY;
    const dist = Math.hypot(dx, dy);
    leg.liftPeak = dist * STEP_LIFT_HEIGHT;
    leg.lastPlantTime = now;
  }

  _updateLegStepping(dt, now, moving, speedMult) {
    const dtMs = dt * 1000;
    const bodySpeed = this.speedBase * (speedMult || 1);
    const stepThreshold = this._legs[0].restDist * STEP_THRESHOLD_MULT;

    // Determine which gait group should be stepping
    // Alternate groups based on body movement phase
    const walkPhase = this.phase * bodySpeed * 0.02;
    const groupAStep = Math.sin(walkPhase) > 0;

    for (let i = 0; i < 8; i++) {
      const leg = this._legs[i];
      const hipW = this._getHipWorld(i);
      const restW = this._getRestWorld(i);

      if (leg.planted) {
        // Check if this foot needs to step
        const dx = leg.worldFootX - restW.x;
        const dy = leg.worldFootY - restW.y;
        const distFromRest = Math.hypot(dx, dy);

        const shouldStep = moving &&
                          distFromRest > stepThreshold &&
                          ((leg.groupA && groupAStep) || (!leg.groupA && !groupAStep)) &&
                          now - leg.lastPlantTime > 100; // min time between steps

        if (shouldStep) {
          // Start step toward rest position (with small noise)
          const jitter = rand(-0.15, 0.15) * leg.restDist;
          const ang = Math.atan2(restW.y - hipW.y, restW.x - hipW.x) + jitter / leg.restDist;
          const targetX = hipW.x + Math.cos(ang) * leg.restDist;
          const targetY = hipW.y + Math.sin(ang) * leg.restDist;
          this._startStep(i, now, targetX, targetY);
        }
      } else {
        // Stepping: advance progress
        leg.stepProgress += dtMs / leg.stepDuration;
        if (leg.stepProgress >= 1) {
          // Step complete - plant at target
          this._plantFoot(i, now, leg.stepTargetX, leg.stepTargetY);
        } else {
          // Interpolate foot position with lift arc
          const t = leg.stepProgress;
          const easeT = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; // ease in-out
          const lift = Math.sin(t * Math.PI) * leg.liftPeak;
          const lx = lerp(leg.stepStartX, leg.stepTargetX, easeT);
          const ly = lerp(leg.stepStartY, leg.stepTargetY, easeT);
          // Lift perpendicular to step direction
          const stepDx = leg.stepTargetX - leg.stepStartX;
          const stepDy = leg.stepTargetY - leg.stepStartY;
          const stepLen = Math.hypot(stepDx, stepDy) || 1;
          const perpX = -stepDy / stepLen;
          const perpY = stepDx / stepLen;
          leg.worldFootX = lx + perpX * lift;
          leg.worldFootY = ly + perpY * lift;
        }
      }

      // Clamp foot to max reach (IK will handle this, but keep foot from drifting too far)
      const hipW2 = this._getHipWorld(i);
      const footDx = leg.worldFootX - hipW2.x;
      const footDy = leg.worldFootY - hipW2.y;
      const footDist = Math.hypot(footDx, footDy);
      const maxReach = leg.l1 + leg.l2 - 0.5;
      if (footDist > maxReach) {
        const scale = maxReach / footDist;
        leg.worldFootX = hipW2.x + footDx * scale;
        leg.worldFootY = hipW2.y + footDy * scale;
      }
    }
  }

  hitRadius() {
    return this.radius + 10;
  }

  setBounds(bounds) {
    if (!bounds || typeof bounds !== 'object') return;
    if (Number.isFinite(bounds.width)) this.bounds.width = bounds.width;
    if (Number.isFinite(bounds.height)) this.bounds.height = bounds.height;
    const m = this.vSize;
    const minX = Math.max(0, m);
    const maxX = Math.max(minX, (this.bounds.width || 0) - m);
    const minY = Math.max(0, m);
    const maxY = Math.max(minY, (this.bounds.height || 0) - m);
    this.x = clamp(this.x, minX, maxX);
    this.y = clamp(this.y, minY, maxY);
  }

  enterState(s, until, now) {
    // Release module-level ownership when leaving weave/repair.
    if (this.state === 'weave' && s !== 'weave') this._releaseWeave();
    if (this.state === 'repair' && s !== 'repair') this._releaseRepair();
    this.state = s;
    this.stateUntil = until;
    this.stateStart = now || 0;
  }

  pickWebNode(webs) {
    let best = null;
    const list = Array.isArray(webs) ? webs : [];
    for (let i = 0; i < list.length; i++) {
      const web = list[i];
      if (!web || typeof web !== 'object') continue;

      const hub = web.hub;
      if (hub && Number.isFinite(hub.x) && Number.isFinite(hub.y)) {
        if (!best || Math.random() < 0.3) best = { x: hub.x, y: hub.y };
      }

      const threads = Array.isArray(web.threads) ? web.threads : [];
      for (let t = 0; t < threads.length; t++) {
        const thread = threads[t];
        const points = thread && Array.isArray(thread.points) ? thread.points : [];
        for (let p = 0; p < points.length; p++) {
          const pt = points[p];
          if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
          // Skip nodes on broken thread segments (webPhysics owns break state).
          let broken = false;
          if (typeof isEdgeBroken === 'function') {
            try {
              const segA = p - 1;
              const segB = p;
              if (segA >= 0 && isEdgeBroken(i, t, segA)) broken = true;
              if (!broken && segB < points.length - 1 && isEdgeBroken(i, t, segB)) broken = true;
            } catch {
              broken = false;
            }
          }
          if (broken) continue;
          if (!best || Math.random() < 0.15) best = { x: pt.x, y: pt.y };
        }
      }

      const radials = Array.isArray(web.radials) ? web.radials : [];
      for (let r = 0; r < radials.length; r++) {
        const radial = radials[r];
        const nodes = radial && Array.isArray(radial.nodes) ? radial.nodes : [];
        for (let n = 0; n < nodes.length; n++) {
          const node = nodes[n];
          if (node && Number.isFinite(node.x) && Number.isFinite(node.y)) {
            if (!best || Math.random() < 0.5) best = { x: node.x, y: node.y };
          }
        }
      }
    }
    return best;
  }

  _releaseWeave() {
    if (_weaveOwner === this._id) _weaveOwner = null;
    this._weave = null;
  }

  _releaseRepair() {
    if (_repairOwner === this._id) _repairOwner = null;
    this._repair = null;
  }

  _boundsPoint(margin) {
    const m = Math.max(margin || 0, this.vSize);
    const bw = (this.bounds && this.bounds.width) || 0;
    const bh = (this.bounds && this.bounds.height) || 0;
    return {
      x: m + Math.random() * Math.max(0, bw - m * 2),
      y: m + Math.random() * Math.max(0, bh - m * 2),
    };
  }

  _pickWeaveCenter(webs) {
    // Pick a random point biased away from existing web hubs; fall back to a random bounds point.
    const bw = (this.bounds && this.bounds.width) || 0;
    const bh = (this.bounds && this.bounds.height) || 0;
    const m = Math.max(70, this.vSize);
    const list = Array.isArray(webs) ? webs : [];
    for (let attempt = 0; attempt < 12; attempt++) {
      const cx = m + Math.random() * Math.max(0, bw - m * 2);
      const cy = m + Math.random() * Math.max(0, bh - m * 2);
      let tooClose = false;
      for (let i = 0; i < list.length; i++) {
        const hub = list[i] && list[i].hub;
        if (!hub || !Number.isFinite(hub.x) || !Number.isFinite(hub.y)) continue;
        const d = Math.hypot(cx - hub.x, cy - hub.y);
        const r = Number(list[i].radius) || 0;
        if (d < Math.max(80, r * 0.45)) { tooClose = true; break; }
      }
      if (!tooClose) return { x: cx, y: cy };
    }
    return this._boundsPoint(m);
  }

  _dispatchWebEvent(name, detail) {
    if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
    try {
      window.dispatchEvent(new CustomEvent(name, { detail }));
    } catch {
      // no-op: decorative event
    }
  }

  _findBrokenSpot(webs) {
    const list = Array.isArray(webs) ? webs : [];
    for (let i = 0; i < list.length; i++) {
      const web = list[i];
      if (!web || typeof web !== 'object') continue;
      const threads = Array.isArray(web.threads) ? web.threads : [];
      for (let t = 0; t < threads.length; t++) {
        const thread = threads[t];
        const points = thread && Array.isArray(thread.points) ? thread.points : [];
        if (points.length < 2) continue;
        const brokenArr = Array.isArray(thread.broken) ? thread.broken : null;
        const segCount = points.length - 1;
        for (let s = 0; s < segCount; s++) {
          let broken = false;
          if (brokenArr && brokenArr[s]) broken = true;
          if (!broken && typeof isEdgeBroken === 'function') {
            try { broken = isEdgeBroken(i, t, s) === true; } catch { broken = false; }
          }
          if (!broken) continue;
          const a = points[s];
          const b = points[s + 1];
          if (!a || !b || !Number.isFinite(a.x) || !Number.isFinite(a.y) || !Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;
          return { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
        }
      }
    }
    return null;
  }

  _tryStartRepair(now, webs) {
    if (_repairOwner !== null || this.state === 'repair' || this.state === 'weave') return false;
    const spot = this._findBrokenSpot(webs);
    if (!spot) return false;
    _repairOwner = this._id;
    this._repair = {
      x: spot.x,
      y: spot.y,
      until: now + rand(REPAIR_MIN_MS, REPAIR_MAX_MS),
      dispatched: false,
      startedAt: now,
      requiredMs: rand(REPAIR_MIN_MS, REPAIR_MAX_MS),
    };
    this.targetX = spot.x;
    this.targetY = spot.y;
    this.enterState('repair', this._repair.until + 2000, now); // stateUntil is a safety cap; logic uses _repair.until
    return true;
  }

  _tryStartWeave(now, webs) {
    if (_weaveOwner !== null || this.state === 'weave' || this.state === 'repair') return false;
    if (now < (this._nextWeaveAt || 0)) return false;
    // Small random chance gate so not every spider grabs it instantly; caller controls cadence.
    const center = this._pickWeaveCenter(webs);
    const radius = rand(WEAVE_RADIUS_MIN, WEAVE_RADIUS_MAX);
    _weaveOwner = this._id;
    this._weave = {
      cx: center.x,
      cy: center.y,
      radius,
      until: now + rand(WEAVE_MIN_MS, WEAVE_MAX_MS),
      nextPick: 0,
    };
    this._dispatchWebEvent('web:weave', { x: center.x, y: center.y, radius });
    this.targetX = center.x;
    this.targetY = center.y;
    this.enterState('weave', this._weave.until, now);
    return true;
  }

  _pickRoamTarget(webs) {
    // Mix of random bounds roaming and occasional web-node travel.
    if (Array.isArray(webs) && webs.length > 0 && Math.random() < 0.35) {
      const node = this.pickWebNode(webs);
      if (node) return node;
    }
    return this._boundsPoint(this.vSize);
  }

  _enterPause(now) {
    this.enterState('pause', now + rand(1000, 3000), now); // 1-3s idle clip
  }

  _nextRoam(now, webs) {
    // Perpetual cycle: occasionally descend/climb a thread, otherwise wander.
    const roll = Math.random();
    if (roll < 0.10) {
      this.beginDescend(now);
      return;
    }
    if (roll < 0.28 && Array.isArray(webs) && webs.length > 0) {
      const node = this.pickWebNode(webs);
      if (node) {
        this.targetX = node.x;
        this.targetY = node.y;
        this.enterState('alongWeb', now + rand(1500, 4000), now);
        return;
      }
    }
    const target = this._pickRoamTarget(webs);
    this.targetX = target.x;
    this.targetY = target.y;
    this.enterState('wander', now + rand(1500, 4200), now);
  }

  moveTo(tx, ty, speedPx, turnRate, dt) {
    const dx = tx - this.x;
    const dy = ty - this.y;
    const dist = Math.hypot(dx, dy);
    if (dist > 0.0001) {
      const desired = Math.atan2(dy, dx);
      let diff = desired - this.angle;
      while (diff > Math.PI) diff -= TAU;
      while (diff < -Math.PI) diff += TAU;
      const maxTurn = turnRate * dt;
      this.angle += clamp(diff, -maxTurn, maxTurn);
    }
    const step = Math.min(Math.max(speedPx, 0) * Math.max(dt, 0), dist);
    if (step > 0) {
      this.x += Math.cos(this.angle) * step;
      this.y += Math.sin(this.angle) * step;
    }
    const bw = (this.bounds && this.bounds.width) || 0;
    const bh = (this.bounds && this.bounds.height) || 0;
    const m = this.vSize;
    const minX = Math.max(0, m);
    const maxX = Math.max(minX, bw - m);
    const minY = Math.max(0, m);
    const maxY = Math.max(minY, bh - m);
    this.x = clamp(this.x, minX, maxX);
    this.y = clamp(this.y, minY, maxY);
    return dist - step <= 0.5;
  }

  beginDescend(now) {
    this.silk = { active: true, anchorX: this.x, anchorY: Math.max(0, this.y - this.vSize), length: 0 };
    this._startX = this.x;
    this._startY = this.y;
    this.enterState('descend', now + rand(1000, 2500), now);
  }

  startleTouch(x, y, now) {
    if (now < this.cooldownUntil) return false;
    const dist = Math.hypot(x - this.x, y - this.y);
    if (dist > this.hitRadius()) return false;
    this.cooldownUntil = now + COOLDOWN_MS;
    this.scalePulseUntil = now + TOUCH_FREEZE_MS;
    this.alertLift = 1;
    if (Math.random() < 0.3) {
      const m = this.vSize;
      const bw = (this.bounds && this.bounds.width) || 0;
      const bh = (this.bounds && this.bounds.height) || 0;
      const tx = m + Math.random() * Math.max(0, bw - m * 2);
      const ty = m + Math.random() * Math.max(0, bh - m * 2);
      this.targetX = tx;
      this.targetY = ty;
      this.silk = { active: true, anchorX: tx, anchorY: Math.max(0, ty - this.vSize), length: 0 };
      this._startX = tx;
      this._startY = ty;
      this.enterState('fleeSilk', now + 800, now);
      return true;
    }
    const hold = Math.random() < 0.5 ? LOOK_HOLD_BIG : LOOK_HOLD_SMALL;
    this.enterState('look', now + hold * 1000, now);
    return true;
  }

  update(dt, env) {
    const dtl = clamp(typeof dt === 'number' ? dt : 0, 0, 0.05);
    const width = env && typeof env.width === 'number' ? env.width : this.bounds.width;
    const height = env && typeof env.height === 'number' ? env.height : this.bounds.height;
    const now = env && typeof env.now === 'number' ? env.now : 0;
    const pointer = (env && env.pointer) || { x: this.x, y: this.y, active: false, down: false, type: 'mouse' };
    const vibration = (env && env.vibration) || null;
    const webs = (env && Array.isArray(env.webs)) ? env.webs : [];

    this.bounds.width = Number.isFinite(width) ? width : this.bounds.width;
    this.bounds.height = Number.isFinite(height) ? height : this.bounds.height;
    this.phase += dtl;
    this._lastUpdateNow = now;

    const px = Number.isFinite(pointer.x) ? pointer.x : this.x;
    const py = Number.isFinite(pointer.y) ? pointer.y : this.y;
    const pdx = px - this.x;
    const pdy = py - this.y;
    const pdist = Math.hypot(pdx, pdy);
    if (pdist > 0.01) {
      this.lookX = pdx / pdist;
      this.lookY = pdy / pdist;
    } else {
      this.lookX = Math.cos(this.angle);
      this.lookY = Math.sin(this.angle);
    }

    // Vibration handling
    if (vibration && now < (Number(vibration.until) || 0)) {
      const vx = Number(vibration.x) || 0;
      const vy = Number(vibration.y) || 0;
      const vdist = Math.hypot(vx - this.x, vy - this.y);
      if (vdist < VIB_RADIUS) {
        const aang = Math.atan2(vy - this.y, vx - this.x);
        this.targetAngle = aang;
        if (now >= this.stateUntil && this.state !== 'flee' && this.state !== 'fleeSilk' && this.state !== 'retreat') {
          this.enterState('look', now + VIB_LOOK_MS, now);
        }
        const invX = vx + Math.cos(aang) * VIB_INVESTIGATE_OFFSET;
        const invY = vy + Math.sin(aang) * VIB_INVESTIGATE_OFFSET;
        // Turn faster toward vibration so dragged threads read as "felt".
        const arrived = this.moveTo(invX, invY, this.speedBase * 0.5, TURN_LOOK, dtl);
        // Extra facing nudge for nearby spiders that are otherwise barely moving.
        let vdiff = aang - this.angle;
        while (vdiff > Math.PI) vdiff -= TAU;
        while (vdiff < -Math.PI) vdiff += TAU;
        this.angle += clamp(vdiff, -TURN_LOOK * dtl, TURN_LOOK * dtl);
        if (arrived && (this.state === 'look' || this.state === 'idle')) this.enterState('idle', 0, now);
        const strength = Number(vibration.strength) || 0;
        if (strength > VIB_RETREAT_STR) {
          const retreatMs = rand(1000, 2000);
          this.enterState('retreat', now + retreatMs, now);
          this._retreatUntil = now + retreatMs;
          this._retreatTx = this.x - Math.cos(aang) * RETREAT_DIST;
          this._retreatTy = this.y - Math.sin(aang) * RETREAT_DIST;
        }
      }
    }

    // Near pointer freeze
    if (
      pointer.active &&
      this.state !== 'look' &&
      this.state !== 'flee' &&
      this.state !== 'fleeSilk' &&
      this.state !== 'settle' &&
      this.state !== 'retreat' &&
      this.state !== 'nearFreeze'
    ) {
      const dist = Math.hypot(px - this.x, py - this.y);
      if (dist < NEAR_RADIUS && dist > this.hitRadius() && now >= this.cooldownUntil) {
        this.alertLift = 1;
        this.enterState('nearFreeze', now + (this.size > 20 ? 300 : 500), now);
      }
    }

    // Direct touch
    if (pointer.down) {
      const dist = Math.hypot(px - this.x, py - this.y);
      if (dist < this.hitRadius()) this.startleTouch(px, py, now);
    }

    // Determine if spider is walking (for gait)
    const walkingStates = new Set(['wander', 'alongWeb', 'retreat', 'flee', 'fleeSilk', 'settle', 'descend', 'climb']);
    const isWalking = walkingStates.has(this.state);

    // Body bob while walking
    if (isWalking) {
      this._bodyBobPhase += dtl * BODY_BOB_FREQUENCY * TAU;
      this._bodyBobOffset = Math.sin(this._bodyBobPhase) * this.vSize * BODY_BOB_AMPLITUDE;
    } else {
      this._bodyBobPhase = 0;
      this._bodyBobOffset = 0;
    }

    // State machine
    let moving = false;
    let speedMult = 1;

    // If a weave/repair owner died (stale), release the flag defensively.
    if (_weaveOwner === this._id && this.state !== 'weave') this._releaseWeave();
    if (_repairOwner === this._id && this.state !== 'repair') this._releaseRepair();

    switch (this.state) {
      case 'idle': {
        // Perpetual cycle: never sit idle. Opportunistically repair, then roam.
        if (this._tryStartRepair(now, webs)) break;
        // Occasional weave: only when free and cooldown elapsed.
        if (_weaveOwner === null && now >= (this._nextWeaveAt || 0) && Math.random() < 0.25) {
          if (this._tryStartWeave(now, webs)) break;
        }
        this._nextRoam(now, webs);
        break;
      }
      case 'wander': {
        if (!Number.isFinite(this.targetX) || !Number.isFinite(this.targetY)) {
          const t = this._pickRoamTarget(webs);
          this.targetX = t.x;
          this.targetY = t.y;
        }
        moving = true;
        const arrived = this.moveTo(this.targetX, this.targetY, this.speedBase, TURN_WANDER, dtl);
        if (arrived || now >= this.stateUntil) this._enterPause(now);
        break;
      }
      case 'alongWeb': {
        const node = this.pickWebNode(webs);
        if (node) {
          this.targetX = node.x;
          this.targetY = node.y;
        }
        if (!Number.isFinite(this.targetX) || !Number.isFinite(this.targetY)) {
          this._enterPause(now);
          break;
        }
        moving = true;
        const arrived = this.moveTo(this.targetX, this.targetY, this.speedBase, TURN_WANDER, dtl);
        if (arrived || now >= this.stateUntil) this._enterPause(now);
        break;
      }
      case 'pause': {
        // Idle clip (1-3s). On end, opportunistically repair/weave, then continue roaming.
        if (now >= this.stateUntil) {
          if (this._tryStartRepair(now, webs)) break;
          if (_weaveOwner === null && now >= (this._nextWeaveAt || 0) && Math.random() < 0.18) {
            if (this._tryStartWeave(now, webs)) break;
          }
          this._nextRoam(now, webs);
        }
        break;
      }
      case 'groom': {
        // Keep state name/behavior harmless but never dead-end the cycle.
        if (now >= this.stateUntil) this._enterPause(now);
        break;
      }
      case 'rest': {
        if (now >= this.stateUntil) this._enterPause(now);
        break;
      }
      case 'descend': {
        if (this.silk) this.silk.length += SILK_GROW_SPEED * dtl;
        this.y = clamp(this.y + DESCEND_SPEED * dtl, 0, this.bounds.height);
        moving = true;
        speedMult = 0.3;
        if (now >= this.stateUntil) this.enterState('climb', now + rand(1000, 2000), now);
        break;
      }
      case 'climb': {
        const dyUp = this._startY - this.y;
        const step = Math.min(DESCEND_SPEED * dtl, Math.abs(dyUp));
        this.y += Math.sign(dyUp) * step;
        moving = true;
        speedMult = 0.3;
        if (this.silk) this.silk.length = Math.max(0, this.silk.length - SILK_GROW_SPEED * dtl);
        if (Math.abs(this._startY - this.y) <= 0.5 || now >= this.stateUntil) {
          this.y = this._startY;
          if (this.silk) this.silk.length = 0;
          this._enterPause(now);
        }
        break;
      }
      case 'nearFreeze': {
        if (now >= this.stateUntil) {
          const retreatMs = rand(1000, 2000);
          this.enterState('retreat', now + retreatMs, now);
          this._retreatUntil = now + retreatMs;
          this._retreatTx = this.x - Math.cos(this.angle) * RETREAT_DIST;
          this._retreatTy = this.y - Math.sin(this.angle) * RETREAT_DIST;
        }
        break;
      }
      case 'retreat': {
        moving = true;
        speedMult = RETREAT_SPEED_MULT;
        const arrived = this.moveTo(this._retreatTx, this._retreatTy, this.speedBase * RETREAT_SPEED_MULT, TURN_FLEE, dtl);
        if (arrived || now >= this._retreatUntil) this.enterState('settle', now + rand(500, 1500), now);
        break;
      }
      case 'look': {
        this.targetAngle = Math.atan2(py - this.y, px - this.x);
        let diff = this.targetAngle - this.angle;
        while (diff > Math.PI) diff -= TAU;
        while (diff < -Math.PI) diff += TAU;
        const maxTurn = TURN_LOOK * dtl;
        this.angle += clamp(diff, -maxTurn, maxTurn);
        if (now >= this.stateUntil) this._enterPause(now);
        break;
      }
      case 'flee': {
        moving = true;
        speedMult = FLEE_SPEED_MULT;
        const dx = this.x - px;
        const dy = this.y - py;
        const d = Math.hypot(dx, dy) || 1;
        const zig = Math.sin(this.phase * 3) >= 0 ? 1 : -1;
        const dirx = (dx / d) * zig;
        const diry = (dy / d) * zig;
        this._retreatTx = this.x + dirx * rand(60, 140);
        this._retreatTy = this.y + diry * rand(60, 140);
        const arrived = this.moveTo(this._retreatTx, this._retreatTy, this.speedBase * FLEE_SPEED_MULT, TURN_FLEE, dtl);
        if (arrived || now >= this.stateUntil) this.enterState('settle', now + rand(500, 1500), now);
        break;
      }
      case 'fleeSilk': {
        moving = true;
        speedMult = 1.2;
        if (this.silk) this.silk.length += SILK_GROW_SPEED * dtl;
        const tx = Number.isFinite(this.targetX) ? this.targetX : this.x;
        const ty = Number.isFinite(this.targetY) ? this.targetY : this.y;
        const arrived = this.moveTo(tx, ty, this.speedBase * 1.2, TURN_WANDER, dtl);
        if (arrived || now >= this.stateUntil) this.enterState('settle', now + rand(500, 1500), now);
        break;
      }
      case 'settle': {
        moving = true;
        const node = this.pickWebNode(webs);
        const m = this.vSize;
        const tx = node ? node.x : m + Math.random() * Math.max(0, this.bounds.width - m * 2);
        const ty = node ? node.y : m + Math.random() * Math.max(0, this.bounds.height - m * 2);
        const arrived = this.moveTo(tx, ty, this.speedBase, TURN_WANDER, dtl);
        if (arrived || now >= this.stateUntil) this._enterPause(now);
        break;
      }
      case 'weave': {
        // Weave a small patch for 20-40s, then return to roaming. One weaver at a time.
        if (_weaveOwner !== this._id) {
          // Lost ownership; resume roaming.
          this._weave = null;
          this._enterPause(now);
          break;
        }
        const w = this._weave;
        if (!w) {
          this._releaseWeave();
          this._enterPause(now);
          break;
        }
        // Move slowly around the patch center.
        if (!Number.isFinite(this.targetX) || !Number.isFinite(this.targetY) || now >= (w.nextPick || 0)) {
          const ang = Math.random() * TAU;
          const rad = Math.random() * w.radius;
          this.targetX = clamp(w.cx + Math.cos(ang) * rad, this.vSize, Math.max(this.vSize, this.bounds.width - this.vSize));
          this.targetY = clamp(w.cy + Math.sin(ang) * rad, this.vSize, Math.max(this.vSize, this.bounds.height - this.vSize));
          w.nextPick = now + rand(700, 1600);
        }
        moving = true;
        speedMult = WEAVE_SPEED_MULT;
        this.moveTo(this.targetX, this.targetY, this.speedBase * WEAVE_SPEED_MULT, TURN_WANDER * 0.8, dtl);
        if (now >= w.until) {
          this._releaseWeave();
          this._nextWeaveAt = now + rand(15000, 30000); // cooldown before this spider can weave again
          this._enterPause(now);
        }
        break;
      }
      case 'repair': {
        // Walk to torn spot, wait ~2-4s, dispatch repair, then resume.
        if (_repairOwner !== this._id) {
          this._repair = null;
          this._enterPause(now);
          break;
        }
        const r = this._repair;
        if (!r) {
          this._releaseRepair();
          this._enterPause(now);
          break;
        }
        const dx = r.x - this.x;
        const dy = r.y - this.y;
        const dist = Math.hypot(dx, dy);
        if (dist > Math.max(8, this.vSize * 0.4)) {
          // Walk toward the torn spot.
          moving = true;
          speedMult = REPAIR_SPEED_MULT;
          this.moveTo(r.x, r.y, this.speedBase * REPAIR_SPEED_MULT, TURN_WANDER, dtl);
          // Don't count repair time until we arrive; reset the on-spot timer while en route.
          r.startedAt = now;
        } else {
          // At the spot: hold still for the repair duration, then dispatch once.
          const elapsedAtSpot = now - (r.startedAt || now);
          const required = clamp(r.requiredMs || REPAIR_MIN_MS, REPAIR_MIN_MS, REPAIR_MAX_MS);
          if (elapsedAtSpot >= required) {
            if (!r.dispatched) {
              this._dispatchWebEvent('web:repair', { x: r.x, y: r.y });
              r.dispatched = true;
            }
            this._releaseRepair();
            this.enterState('idle', 0, now);
          }
        }
        // Safety cap: don't get stuck forever if something goes weird.
        if (this.state === 'repair' && now >= (this.stateStart + 12000)) {
          if (r && !r.dispatched) {
            this._dispatchWebEvent('web:repair', { x: r.x, y: r.y });
            r.dispatched = true;
          }
          this._releaseRepair();
          this._enterPause(now);
        }
        break;
      }
      default: {
        this._enterPause(now);
        break;
      }
    }

    // Initialize foot positions on first update
    if (this._legs[0].lastPlantTime === 0) {
      for (let i = 0; i < 8; i++) {
        const restW = this._getRestWorld(i);
        this._plantFoot(i, now, restW.x, restW.y);
      }
    }

    // Update leg stepping
    this._updateLegStepping(dtl, now, moving, speedMult);

    // Decay alert lift
    if (this.state !== 'look' && this.state !== 'nearFreeze') {
      this.alertLift = Math.max(0, this.alertLift - dtl * 2);
    }
  }

  draw(ctx, now) {
    if (!ctx) return;
    const size = this.vSize;
    const a = this.angle;
    const t = (Number.isFinite(now) ? now : 0) / 1000;
    const theme = (typeof document !== 'undefined'
      && document.documentElement
      && document.documentElement.dataset
      && document.documentElement.dataset.theme)
      ? document.documentElement.dataset.theme
      : 'dark';
    const isLight = theme === 'light';

    // Theme-aware palette: light = near-black with warm rim; dark = lighter with cool/amber rim.
    const base = isLight ? '#1a130f' : '#4a3d33';
    const hi = isLight ? '#241a14' : '#5a4a3d';
    const gloss = isLight ? 'rgba(255, 235, 210, 0.16)' : 'rgba(255, 220, 170, 0.22)';
    const legColor = isLight ? '#120d0a' : '#3a2f26';
    const legHighlight = isLight ? 'rgba(90, 60, 35, 0.55)' : 'rgba(255, 200, 140, 0.28)';
    const eyeColor = isLight ? '#0a0806' : '#1a120d';
    const eyeHighlight = isLight ? 'rgba(255, 240, 220, 0.45)' : 'rgba(255, 235, 190, 0.75)';
    const pedipalpColor = isLight ? '#1a120d' : '#4a3d31';
    const rimColor = isLight ? 'rgba(120, 85, 55, 0.35)' : 'rgba(255, 190, 120, 0.28)';

    ctx.save();
    ctx.globalAlpha = 0.95;
    ctx.translate(this.x, this.y + this._bodyBobOffset);
    ctx.rotate(a);

    // Soft contact shadow under the spider (grounded read against web lines).
    ctx.save();
    ctx.shadowColor = isLight ? 'rgba(0,0,0,0.28)' : 'rgba(0,0,0,0.35)';
    ctx.shadowBlur = isLight ? 8 : 6;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = isLight ? 2 : 2;
    ctx.fillStyle = isLight ? 'rgba(20, 14, 10, 0.18)' : 'rgba(0, 0, 0, 0.16)';
    ctx.beginPath();
    ctx.ellipse(0, this.radius * 0.35, this.radius * 0.95, this.radius * 0.45, 0, 0, TAU);
    ctx.fill();
    ctx.restore();

    // ========== LEGS FIRST (drawn under body) ==========
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let i = 0; i < 8; i++) {
      const leg = this._legs[i];
      const hip = leg.hip;
      const hipW = { x: hip.x, y: hip.y }; // local coords (already in body space)
      const footW = this._worldToLocal(leg.worldFootX, leg.worldFootY);
      const l1 = leg.l1;
      const l2 = leg.l2;
      const bendSign = hip.side; // positive for right, negative for left -> knee bends outward/up

      const ik = solveLegIK(hipW, footW, l1, l2, bendSign);
      const knee = ik.knee;

      // Tapered leg: coxa (hip->knee) thicker, tibia (knee->foot) thinner
      const hipWidth = size * 0.09;
      const kneeWidth = size * 0.055;
      const footWidth = size * 0.025;

      // Draw femur (hip to knee) - tapered
      ctx.beginPath();
      ctx.moveTo(hipW.x, hipW.y);
      ctx.lineTo(knee.x, knee.y);
      ctx.strokeStyle = legColor;
      ctx.lineWidth = hipWidth;
      ctx.stroke();

      // Draw tibia (knee to foot) - tapered
      ctx.beginPath();
      ctx.moveTo(knee.x, knee.y);
      ctx.lineTo(footW.x, footW.y);
      ctx.lineWidth = kneeWidth;
      ctx.stroke();

      // Highlight on top of leg (subtle)
      ctx.beginPath();
      ctx.moveTo(hipW.x, hipW.y);
      ctx.lineTo(knee.x, knee.y);
      ctx.strokeStyle = legHighlight;
      ctx.lineWidth = hipWidth * 0.35;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(knee.x, knee.y);
      ctx.lineTo(footW.x, footW.y);
      ctx.lineWidth = kneeWidth * 0.35;
      ctx.stroke();

      // Tiny hair strokes on tibia (2-3 per leg)
      const hairCount = 2;
      for (let h = 0; h < hairCount; h++) {
        const tHair = 0.3 + h * 0.3;
        const hx = knee.x + (footW.x - knee.x) * tHair;
        const hy = knee.y + (footW.y - knee.y) * tHair;
        const hairLen = size * 0.04;
        const hairAngle = Math.atan2(footW.y - knee.y, footW.x - knee.x) + (hip.side < 0 ? -0.8 : 0.8);
        ctx.beginPath();
        ctx.moveTo(hx, hy);
        ctx.lineTo(hx + Math.cos(hairAngle) * hairLen, hy + Math.sin(hairAngle) * hairLen);
        ctx.strokeStyle = isLight ? 'rgba(40, 30, 20, 0.35)' : 'rgba(210, 170, 120, 0.25)';
        ctx.lineWidth = 0.5;
        ctx.stroke();
      }

      // Foot tip (tiny claw)
      ctx.beginPath();
      ctx.arc(footW.x, footW.y, footWidth * 0.7, 0, TAU);
      ctx.fillStyle = legColor;
      ctx.fill();
    }

    // ========== BODY ON TOP ==========
    const bodyLen = this.radius * 2.2;
    const cephLen = bodyLen * 0.35;
    const abdLen = bodyLen - cephLen;
    const cephFront = -cephLen * 0.5;
    const cephBack = cephFront + cephLen;
    const abdBack = cephBack + abdLen;
    const maxWidth = size * 0.52;

    // Abdomen (larger oval behind)
    const abdCenterX = cephBack + abdLen * 0.5;
    ctx.fillStyle = base;
    ctx.beginPath();
    ctx.ellipse(abdCenterX, 0, abdLen * 0.5, maxWidth * 0.5, 0, 0, TAU);
    ctx.fill();

    // Abdomen glossy highlight
    ctx.fillStyle = gloss;
    ctx.beginPath();
    ctx.ellipse(abdCenterX - abdLen * 0.1, -maxWidth * 0.12, abdLen * 0.22, maxWidth * 0.15, -0.3, 0, TAU);
    ctx.fill();

    // Subtle abdomen pattern (dorsal stripe)
    ctx.strokeStyle = isLight ? 'rgba(50, 35, 20, 0.25)' : 'rgba(255, 210, 160, 0.12)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(cephBack, 0);
    ctx.lineTo(abdBack - size * 0.1, 0);
    ctx.stroke();

    // Cephalothorax (small rounded shape at front)
    const cephCenterX = cephFront + cephLen * 0.5;
    const cephWidth = size * 0.42;
    const cephHeight = size * 0.32;
    ctx.fillStyle = hi;
    ctx.beginPath();
    ctx.ellipse(cephCenterX, 0, cephLen * 0.5, cephHeight * 0.5, 0, 0, TAU);
    ctx.fill();

    // Cephalothorax highlight
    ctx.fillStyle = isLight ? 'rgba(60, 45, 30, 0.15)' : 'rgba(255, 210, 150, 0.12)';
    ctx.beginPath();
    ctx.ellipse(cephCenterX - cephLen * 0.1, -cephHeight * 0.1, cephLen * 0.2, cephHeight * 0.12, 0, 0, TAU);
    ctx.fill();

    // Rim light to separate body from web lines (warm in light, cool/amber in dark).
    ctx.save();
    ctx.strokeStyle = rimColor;
    ctx.lineWidth = Math.max(0.6, size * 0.02);
    ctx.beginPath();
    ctx.ellipse(abdCenterX, 0, abdLen * 0.5, maxWidth * 0.5, 0, 0, TAU);
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(cephCenterX, 0, cephLen * 0.5, cephHeight * 0.5, 0, 0, TAU);
    ctx.stroke();
    if (!isLight) {
      // Small emissive highlight so the spider never disappears on #0b0d10.
      ctx.fillStyle = 'rgba(255, 205, 140, 0.12)';
      ctx.beginPath();
      ctx.ellipse(abdCenterX - abdLen * 0.15, -maxWidth * 0.18, abdLen * 0.18, maxWidth * 0.1, -0.2, 0, TAU);
      ctx.fill();
    }
    ctx.restore();

    // Eyes on front of cephalothorax (2 big + 4 small)
    const eyeLineX = cephFront + cephLen * 0.05;
    const eyeYOffsets = [-size * 0.09, -size * 0.03, size * 0.03, size * 0.09];
    const eyeSizes = [size * 0.035, size * 0.018, size * 0.018, size * 0.035];

    for (let e = 0; e < 4; e++) {
      const ex = eyeLineX;
      const ey = eyeYOffsets[e];
      const er = eyeSizes[e];
      // Eye base
      ctx.fillStyle = eyeColor;
      ctx.beginPath();
      ctx.arc(ex, ey, er, 0, TAU);
      ctx.fill();
      // Eye highlight (tracks look direction slightly)
      const hlx = ex + (this.lookX || 0) * er * 0.3;
      const hly = ey + (this.lookY || 0) * er * 0.3;
      ctx.fillStyle = eyeHighlight;
      ctx.beginPath();
      ctx.arc(hlx, hly, er * 0.35, 0, TAU);
      ctx.fill();
    }

    // Pedipalps (2 tiny at mouth)
    const palpBaseX = cephFront - size * 0.02;
    for (let side = -1; side <= 1; side += 2) {
      const palpY = side * size * 0.06;
      const palpAngle = side * 0.5;
      ctx.strokeStyle = pedipalpColor;
      ctx.lineWidth = size * 0.025;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(palpBaseX, palpY);
      ctx.lineTo(palpBaseX - size * 0.06, palpY + Math.sin(palpAngle) * size * 0.04);
      ctx.stroke();
      // Palp tip
      ctx.fillStyle = pedipalpColor;
      ctx.beginPath();
      ctx.arc(palpBaseX - size * 0.06, palpY + Math.sin(palpAngle) * size * 0.04, size * 0.012, 0, TAU);
      ctx.fill();
    }

    // Silk thread if descending/fleeing
    if (this.silk && this.silk.active && this.silk.length > 0) {
      const anchorLocal = this._worldToLocal(this.silk.anchorX, this.silk.anchorY);
      const bodyTopY = -maxWidth * 0.5;
      ctx.strokeStyle = isLight ? 'rgba(120, 100, 80, 0.45)' : 'rgba(220, 210, 185, 0.55)';
      ctx.lineWidth = 0.6;
      ctx.setLineDash([size * 0.15, size * 0.15]);
      ctx.beginPath();
      ctx.moveTo(0, bodyTopY);
      ctx.lineTo(anchorLocal.x, anchorLocal.y - this._bodyBobOffset); // compensate body bob
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Rest pulse
    if (this.state === 'rest') {
      const pulse = 1 + Math.sin(t * 1.5) * 0.015;
      ctx.scale(pulse, pulse);
    }

    ctx.restore();
  }
}