import * as THREE from 'https://esm.sh/three@0.170.0';

export const VehicleState = Object.freeze({
  CRUISING: 'CRUISING',
  APPROACHING: 'APPROACHING',
  DECELERATING: 'DECELERATING',
  STOPPED: 'STOPPED',
  WAITING: 'WAITING',
  TURNING: 'TURNING',
  ACCELERATING: 'ACCELERATING',
  EMERGENCY_STOP: 'EMERGENCY_STOP',
});

export const GateState = Object.freeze({
  CLOSED: 'CLOSED',
  OPENING: 'OPENING',
  OPEN: 'OPEN',
  VEHICLE_PASSING: 'VEHICLE_PASSING',
  CLOSING: 'CLOSING',
});

/**
 * Event-driven Security Gate Controller managing a single boom barrier arm
 * with explicit FIFO queuing and physical vehicle-clearance safety interlocks.
 */
class BarrierChannel {
  constructor(pivot, openSign, zoneMinZ, zoneMaxZ) {
    this.pivot = pivot;
    this.openSign = openSign;
    this.zoneMinZ = zoneMinZ;
    this.zoneMaxZ = zoneMaxZ;
    this.state = GateState.CLOSED;
    this.progress = 0; // 0 = horizontal closed, 1 = fully raised open
    this.openSpeed = 1.45;
    this.closeSpeed = 1.25;
    this.queue = [];
    this.activeVehicle = null;
    this.openHoldTimer = 0;
    this.pedestrianHold = false;
  }

  requestPassage(vehicle) {
    if (this.activeVehicle === vehicle) {
      return this.state === GateState.OPEN || this.state === GateState.VEHICLE_PASSING;
    }
    if (!this.queue.includes(vehicle)) {
      this.queue.push(vehicle);
    }
    if (
      this.state === GateState.CLOSED &&
      this.activeVehicle === null &&
      this.queue[0] === vehicle
    ) {
      this.activeVehicle = vehicle;
      this.state = GateState.OPENING;
    }
    return false;
  }

  notifyEntering(vehicle) {
    if (this.activeVehicle === vehicle && this.state === GateState.OPEN) {
      this.state = GateState.VEHICLE_PASSING;
    }
  }

  isVehicleUnderBarrier(vehicle) {
    const z = vehicle.pos.z;
    return z >= this.zoneMinZ && z <= this.zoneMaxZ;
  }

  update(dt) {
    switch (this.state) {
      case GateState.CLOSED:
        this.progress = 0;
        if (this.queue.length > 0) {
          this.activeVehicle = this.queue[0];
          this.state = GateState.OPENING;
        } else if (this.pedestrianHold) {
          this.state = GateState.OPENING;
        }
        break;

      case GateState.OPENING:
        this.progress = Math.min(1, this.progress + dt * this.openSpeed);
        if (this.progress >= 1) {
          this.state = GateState.OPEN;
          this.openHoldTimer = 0;
        }
        break;

      case GateState.OPEN:
        this.progress = 1;
        this.openHoldTimer += dt;
        // Hold open while a pedestrian is right at the booth; otherwise close if no active vehicle or timed out
        if (this.pedestrianHold && !this.activeVehicle) {
          this.openHoldTimer = 0;
        } else if (!this.activeVehicle || this.openHoldTimer > 12.0) {
          const qIdx = this.queue.indexOf(this.activeVehicle);
          if (qIdx !== -1) this.queue.splice(qIdx, 1);
          this.activeVehicle = null;
          this.state = GateState.CLOSING;
        }
        break;

      case GateState.VEHICLE_PASSING:
        this.progress = 1;
        if (this.activeVehicle && !this.isVehicleUnderBarrier(this.activeVehicle)) {
          // Wait until entire vehicle length has cleared the barrier zone
          const idx = this.queue.indexOf(this.activeVehicle);
          if (idx !== -1) this.queue.splice(idx, 1);
          this.activeVehicle = null;
          this.state = GateState.CLOSING;
        }
        break;

      case GateState.CLOSING:
        // Safety interlock: if next queued vehicle is somehow inside barrier zone, reopen immediately
        if (this.queue.length > 0 && this.isVehicleUnderBarrier(this.queue[0])) {
          this.activeVehicle = this.queue[0];
          this.state = GateState.OPENING;
          break;
        }
        this.progress = Math.max(0, this.progress - dt * this.closeSpeed);
        if (this.progress <= 0) {
          this.state = GateState.CLOSED;
          if (this.queue.length > 0) {
            this.activeVehicle = this.queue[0];
            this.state = GateState.OPENING;
          }
        }
        break;
    }

    // Smooth cubic visual easing for boom arm rotation
    const s = this.progress * this.progress * (3 - 2 * this.progress);
    this.pivot.rotation.z = this.openSign * s * 1.18;
  }
}

export class SecurityGateController {
  constructor(leftArmPivot, rightArmPivot, gateZ) {
    this.gateZ = gateZ;
    this.entryChannel = new BarrierChannel(leftArmPivot, -1, gateZ - 0.85, gateZ + 1.05);
    this.exitChannel = new BarrierChannel(rightArmPivot, 1, gateZ - 1.05, gateZ + 0.85);
  }

  setPedestrianNear(isNear) {
    this.entryChannel.pedestrianHold = isNear;
  }

  update(dt) {
    this.entryChannel.update(dt);
    this.exitChannel.update(dt);
  }
}

/**
 * Shared Conflict-Zone Reservation Manager for AVE_X x CROSS_Z.
 * Prevents deadlocks, enforces axis locking, and guarantees anti-starvation fairness.
 */
export class IntersectionManager {
  constructor(aveX, crossZ) {
    this.aveX = aveX;
    this.crossZ = crossZ;
    this.halfW = 2.15;
    this.halfD = 1.65;
    this.activeAxis = null; // 'NS' | 'EW' | null
    this.occupants = new Set();
    this.waitQueue = [];
  }

  isInsideConflictBox(pos, pad = 0.25) {
    return (
      Math.abs(pos.x - this.aveX) <= this.halfW + pad &&
      Math.abs(pos.z - this.crossZ) <= this.halfD + pad
    );
  }

  requestCrossing(vehicle, axis) {
    if (this.occupants.has(vehicle)) return true;

    if (!this.waitQueue.includes(vehicle)) {
      this.waitQueue.push(vehicle);
    }

    // Grant if box is empty and we are at head of waitQueue (or same-axis as current occupants with no perpendicular head waiting)
    const head = this.waitQueue[0];
    const headWantsOtherAxis = head && head._waitAxis && head._waitAxis !== axis;

    if (this.occupants.size === 0) {
      if (head === vehicle || !headWantsOtherAxis) {
        this._grant(vehicle, axis);
        return true;
      }
      return false;
    }

    // Allow non-conflicting same-axis crossing only if no perpendicular vehicle is waiting at the head
    if (this.activeAxis === axis && !headWantsOtherAxis) {
      this._grant(vehicle, axis);
      return true;
    }

    return false;
  }

  _grant(vehicle, axis) {
    this.activeAxis = axis;
    this.occupants.add(vehicle);
    const idx = this.waitQueue.indexOf(vehicle);
    if (idx !== -1) this.waitQueue.splice(idx, 1);
  }

  releaseCrossing(vehicle) {
    if (this.occupants.delete(vehicle) && this.occupants.size === 0) {
      this.activeAxis = null;
    }
  }

  removeWaiting(vehicle) {
    const idx = this.waitQueue.indexOf(vehicle);
    if (idx !== -1) this.waitQueue.splice(idx, 1);
  }
}

function shortestAngleDiff(from, to) {
  let diff = ((to - from + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

/**
 * Coordinates all arterial boulevard vehicles, cross-street vehicles, and
 * visitor vehicles entering through the Security Gate into the Parking Area.
 */
export class TrafficSystem {
  constructor({ aveX, crossZ, entryX, gateZ, leftArmPivot, rightArmPivot, groundAt }) {
    this.aveX = aveX;
    this.crossZ = crossZ;
    this.entryX = entryX;
    this.gateZ = gateZ;
    this.groundAt = groundAt;

    this.gateController = new SecurityGateController(leftArmPivot, rightArmPivot, gateZ);
    this.intersection = new IntersectionManager(aveX, crossZ);

    this.vehicles = [];
    this.lanes = new Map();

    // Parking bays inside the West Parking Area (x in [-4.0, -0.6], z in [-16.6, -11.8])
    this.parkingStalls = [
      { id: 0, x: -3.45, z: -13.0, yaw: -Math.PI / 2, occupiedBy: null },
      { id: 1, x: -3.45, z: -14.8, yaw: -Math.PI / 2, occupiedBy: null },
      { id: 2, x: -1.25, z: -13.0, yaw: Math.PI / 2, occupiedBy: null },
      { id: 3, x: -1.25, z: -14.8, yaw: Math.PI / 2, occupiedBy: null },
    ];

    // Pre-allocated scratch vectors (zero per-frame GC allocations)
    this._tmpVec = new THREE.Vector3();
    this._tmpTangent = new THREE.Vector3();

    // Pre-build entry & exit CatmullRomCurve3 paths once per stall (zero runtime allocations)
    for (let i = 0; i < this.parkingStalls.length; i++) {
      const st = this.parkingStalls[i];
      st.entryCurve = this._buildEntryToStallCurve(st);
      st.entryLen = st.entryCurve.getLength();
      st.exitCurve = this._buildStallToExitGateCurve(st);
      st.exitLen = st.exitCurve.getLength();
    }
  }

  _registerLane(laneId, vehicle) {
    if (vehicle.laneId === laneId) return;
    if (vehicle.laneId && this.lanes.has(vehicle.laneId)) {
      const prev = this.lanes.get(vehicle.laneId);
      const idx = prev.indexOf(vehicle);
      if (idx !== -1) prev.splice(idx, 1);
    }
    vehicle.laneId = laneId;
    if (!this.lanes.has(laneId)) this.lanes.set(laneId, []);
    this.lanes.get(laneId).push(vehicle);
  }

  addArterialVehicle(meshGroup, opts) {
    const { axis, laneId, fixedCoord, minT, maxT, dir, desiredSpeed, isBus, startT } = opts;
    const startX = axis === 'x' ? startT : fixedCoord;
    const startZ = axis === 'z' ? startT : fixedCoord;
    const yaw = axis === 'z' ? (dir > 0 ? 0 : Math.PI) : dir > 0 ? Math.PI / 2 : -Math.PI / 2;

    const v = {
      kind: 'arterial',
      group: meshGroup,
      axis,
      dir,
      fixedCoord,
      minT,
      maxT,
      laneId: null,
      pos: new THREE.Vector3(startX, 0, startZ),
      yaw,
      desiredSpeed,
      maxSpeed: desiredSpeed * 1.15,
      currentSpeed: desiredSpeed * 0.7,
      accel: isBus ? 1.55 : 2.25,
      decel: isBus ? 2.85 : 3.75,
      length: isBus ? 1.05 : 0.66,
      state: VehicleState.CRUISING,
      hasReservation: false,
      _waitAxis: axis === 'z' ? 'NS' : 'EW',
    };
    this._registerLane(laneId, v);
    this.vehicles.push(v);
    this._syncTransform(v);
    return v;
  }

  addVisitorVehicle(meshGroup, opts) {
    const { desiredSpeed = 1.95, startDelay = 0 } = opts;
    const entryLaneX = this.entryX - 0.62;
    const startZ = -3.2;

    const v = {
      kind: 'visitor',
      group: meshGroup,
      laneId: null,
      pos: new THREE.Vector3(entryLaneX, 0, startZ),
      yaw: Math.PI, // facing -Z (north toward security gate)
      desiredSpeed,
      maxSpeed: desiredSpeed * 1.1,
      currentSpeed: 0,
      accel: 2.05,
      decel: 3.45,
      length: 0.66,
      state: VehicleState.WAITING,
      phase: 'DELAY', // DELAY -> APPROACH_ENTRY -> WAIT_ENTRY -> CURVE_IN -> PARKED -> CURVE_OUT -> APPROACH_EXIT -> WAIT_EXIT -> EXIT_CLEAR
      timer: startDelay,
      stall: null,
      curve: null,
      curveProgress: 0,
      curveLength: 1,
      _waitAxis: 'EW',
    };
    this._registerLane('VISITOR_DELAY', v);
    this.vehicles.push(v);
    v.group.visible = startDelay <= 0.05;
    this._syncTransform(v);
    return v;
  }

  /**
   * Computes signed gap to the nearest vehicle ahead in the same lane along forwardDir.
   */
  _getAheadGap(v, fx, fz) {
    const laneList = this.lanes.get(v.laneId);
    if (!laneList || laneList.length < 2) return Infinity;

    let minGap = Infinity;
    for (let i = 0; i < laneList.length; i++) {
      const other = laneList[i];
      if (other === v) continue;
      const dx = other.pos.x - v.pos.x;
      const dz = other.pos.z - v.pos.z;
      const centerDist = dx * fx + dz * fz;
      if (centerDist > 0.01) {
        const bumperGap = centerDist - (v.length + other.length) * 0.5;
        if (bumperGap < minGap) minGap = bumperGap;
      }
    }
    return minGap;
  }

  /**
   * 2D world-space forward-corridor headway check across all active visible vehicles
   * (prevents overlaps between arterial lanes, turning visitor curves, and respawn points).
   */
  _get2DAheadGap(v) {
    const fx = Math.sin(v.yaw);
    const fz = Math.cos(v.yaw);
    const rx = -fz;
    const rz = fx;
    let minGap = Infinity;

    for (let i = 0; i < this.vehicles.length; i++) {
      const other = this.vehicles[i];
      if (other === v || !other.group.visible) continue;
      const dx = other.pos.x - v.pos.x;
      const dz = other.pos.z - v.pos.z;
      const fwd = dx * fx + dz * fz;
      if (fwd <= 0.02) continue;
      const lat = Math.abs(dx * rx + dz * rz);
      if (lat < 0.44) {
        const bumperGap = fwd - (v.length + other.length) * 0.5;
        if (bumperGap < minGap) minGap = bumperGap;
      }
    }
    return minGap;
  }

  _isSpotClear(x, z, excludeVehicle, minDist = 1.45) {
    const minDistSq = minDist * minDist;
    for (let i = 0; i < this.vehicles.length; i++) {
      const other = this.vehicles[i];
      if (other === excludeVehicle || !other.group.visible) continue;
      const dx = other.pos.x - x;
      const dz = other.pos.z - z;
      if (dx * dx + dz * dz < minDistSq) return false;
    }
    return true;
  }

  _stepSpeed(v, targetSpeed, dt, emergency = false) {
    if (v.currentSpeed < targetSpeed) {
      v.currentSpeed = Math.min(targetSpeed, v.currentSpeed + v.accel * dt);
      v.state = v.currentSpeed > 0.05 ? VehicleState.ACCELERATING : VehicleState.STOPPED;
    } else if (v.currentSpeed > targetSpeed) {
      const rate = emergency ? 8.5 : v.decel;
      v.currentSpeed = Math.max(targetSpeed, v.currentSpeed - rate * dt);
      v.state = emergency
        ? VehicleState.EMERGENCY_STOP
        : v.currentSpeed <= 0.02
          ? VehicleState.STOPPED
          : VehicleState.DECELERATING;
    } else {
      v.state = v.currentSpeed <= 0.02 ? VehicleState.STOPPED : VehicleState.CRUISING;
    }
  }

  _updateArterial(v, dt) {
    const fx = v.axis === 'x' ? v.dir : 0;
    const fz = v.axis === 'z' ? v.dir : 0;
    const coord = v.axis === 'x' ? v.pos.x : v.pos.z;
    const jctCenter = v.axis === 'x' ? this.aveX : this.crossZ;
    const jctHalf = v.axis === 'x' ? this.intersection.halfW : this.intersection.halfD;
    const stopDist = (jctCenter - v.dir * (jctHalf + v.length * 0.5 + 0.35) - coord) * v.dir;

    let targetSpeed = v.desiredSpeed;
    let emergency = false;

    // 1. Combined lane + 2D forward-corridor headway detection against vehicles ahead
    const aheadGap = Math.min(this._getAheadGap(v, fx, fz), this._get2DAheadGap(v));
    const safeGap = 0.58 + v.currentSpeed * 0.48;
    if (aheadGap < 0.30) {
      targetSpeed = 0;
      emergency = true;
    } else if (aheadGap < safeGap) {
      const ratio = Math.max(0, (aheadGap - 0.30) / (safeGap - 0.30));
      targetSpeed = Math.min(targetSpeed, v.desiredSpeed * ratio * 0.75);
    }

    // 2. Intersection reservation & conflict check
    const insideBox = this.intersection.isInsideConflictBox(v.pos, v.length * 0.45);
    if (insideBox) {
      if (!v.hasReservation) {
        this.intersection.requestCrossing(v, v._waitAxis);
        v.hasReservation = true;
      }
    } else {
      if (v.hasReservation) {
        this.intersection.releaseCrossing(v);
        v.hasReservation = false;
      }
      if (stopDist > -0.15 && stopDist < 3.4) {
        const granted = this.intersection.requestCrossing(v, v._waitAxis);
        if (!granted) {
          if (stopDist <= 0.22) {
            targetSpeed = 0;
          } else {
            // Smooth kinematic stopping curve: v <= sqrt(2 * a * d)
            const brakeLimit = Math.sqrt(2 * v.decel * 0.85 * Math.max(0, stopDist - 0.1));
            targetSpeed = Math.min(targetSpeed, brakeLimit);
          }
        }
      } else {
        this.intersection.removeWaiting(v);
      }
    }

    this._stepSpeed(v, targetSpeed, dt, emergency);

    if (v.currentSpeed <= 0.001 && targetSpeed === 0) {
      v.state = VehicleState.WAITING;
    }

    // Advance along road axis with safe respawn-clearance check
    const nextCoord = coord + v.dir * v.currentSpeed * dt;
    if (v.axis === 'z') {
      v.pos.z = nextCoord;
      if (v.dir > 0 && v.pos.z > v.maxT) {
        if (this._isSpotClear(v.fixedCoord, v.minT, v, 1.55)) {
          this.intersection.releaseCrossing(v);
          v.hasReservation = false;
          v.pos.z = v.minT;
        } else {
          v.pos.z = v.maxT;
          v.currentSpeed = 0;
          v.state = VehicleState.WAITING;
        }
      } else if (v.dir < 0 && v.pos.z < v.minT) {
        if (this._isSpotClear(v.fixedCoord, v.maxT, v, 1.55)) {
          this.intersection.releaseCrossing(v);
          v.hasReservation = false;
          v.pos.z = v.maxT;
        } else {
          v.pos.z = v.minT;
          v.currentSpeed = 0;
          v.state = VehicleState.WAITING;
        }
      }
    } else {
      v.pos.x = nextCoord;
      if (v.dir > 0 && v.pos.x > v.maxT) {
        if (this._isSpotClear(v.minT, v.fixedCoord, v, 1.55)) {
          this.intersection.releaseCrossing(v);
          v.hasReservation = false;
          v.pos.x = v.minT;
        } else {
          v.pos.x = v.maxT;
          v.currentSpeed = 0;
          v.state = VehicleState.WAITING;
        }
      } else if (v.dir < 0 && v.pos.x < v.minT) {
        if (this._isSpotClear(v.maxT, v.fixedCoord, v, 1.55)) {
          this.intersection.releaseCrossing(v);
          v.hasReservation = false;
          v.pos.x = v.maxT;
        } else {
          v.pos.x = v.minT;
          v.currentSpeed = 0;
          v.state = VehicleState.WAITING;
        }
      }
    }
  }

  _buildEntryToStallCurve(stall) {
    const entryX = this.entryX - 0.62;
    return new THREE.CatmullRomCurve3([
      new THREE.Vector3(entryX, 0, this.gateZ - 0.3),
      new THREE.Vector3(entryX, 0, this.crossZ + 0.1),
      new THREE.Vector3(entryX - 1.15, 0, this.crossZ - 0.42),
      new THREE.Vector3(-0.9, 0, this.crossZ - 0.42),
      new THREE.Vector3(-2.35, 0, this.crossZ - 0.85),
      new THREE.Vector3(-2.35, 0, stall.z + 0.85),
      new THREE.Vector3(stall.x + (stall.x < -2.35 ? 0.55 : -0.55), 0, stall.z),
      new THREE.Vector3(stall.x, 0, stall.z),
    ]);
  }

  _buildStallToExitGateCurve(stall) {
    const exitX = this.entryX + 0.62;
    return new THREE.CatmullRomCurve3([
      new THREE.Vector3(stall.x, 0, stall.z),
      new THREE.Vector3(-2.25, 0, stall.z + 0.55),
      new THREE.Vector3(-2.25, 0, this.crossZ + 0.42),
      new THREE.Vector3(1.2, 0, this.crossZ + 0.42),
      new THREE.Vector3(exitX - 0.9, 0, this.crossZ + 0.42),
      new THREE.Vector3(exitX, 0, this.crossZ + 0.85),
      new THREE.Vector3(exitX, 0, this.gateZ - 0.72),
    ]);
  }

  _acquireFreeStall(vehicle) {
    for (let i = 0; i < this.parkingStalls.length; i++) {
      if (!this.parkingStalls[i].occupiedBy) {
        this.parkingStalls[i].occupiedBy = vehicle;
        return this.parkingStalls[i];
      }
    }
    return null;
  }

  _updateVisitor(v, dt) {
    const entryGate = this.gateController.entryChannel;
    const exitGate = this.gateController.exitChannel;
    const entryX = this.entryX - 0.62;
    const exitX = this.entryX + 0.62;
    const entryStopZ = this.gateZ + 1.25; // safely south of leftArmPivot
    const exitStopZ = this.gateZ - 1.18;  // safely north of rightArmPivot

    switch (v.phase) {
      case 'DELAY':
        v.timer -= dt;
        if (v.timer <= 0 && this._isSpotClear(entryX, -3.2, v, 1.5)) {
          v.group.visible = true;
          v.pos.set(entryX, 0, -3.2);
          v.yaw = Math.PI;
          v.currentSpeed = 0.8;
          this._registerLane('ENTRY_IN', v);
          v.phase = 'APPROACH_ENTRY';
        }
        break;

      case 'APPROACH_ENTRY': {
        const aheadGap = this._getAheadGap(v, 0, -1);
        const stopDist = v.pos.z - entryStopZ;
        let targetSpeed = v.desiredSpeed;

        if (aheadGap < 0.35) targetSpeed = 0;
        else if (aheadGap < 1.15) targetSpeed = Math.min(targetSpeed, v.desiredSpeed * ((aheadGap - 0.35) / 0.8));

        if (stopDist < 2.2) {
          const canPass = entryGate.requestPassage(v);
          const freeStall = v.stall || this._acquireFreeStall(v);
          v.stall = freeStall;
          if (!canPass || !freeStall) {
            targetSpeed = stopDist <= 0.12 ? 0 : Math.min(targetSpeed, Math.sqrt(2 * v.decel * 0.8 * stopDist));
          } else if (stopDist <= 0.35) {
            entryGate.notifyEntering(v);
            v.curve = v.stall.entryCurve;
            v.curveLength = v.stall.entryLen;
            v.curveProgress = 0;
            v._registerCrossCleared = false;
            this._registerLane('PARKING_CURVE_IN', v);
            v.phase = 'CURVE_IN';
            break;
          }
        }
        this._stepSpeed(v, targetSpeed, dt);
        v.pos.z -= v.currentSpeed * dt;
        if (v.currentSpeed < 0.02 && stopDist <= 0.25) v.state = VehicleState.WAITING;
        break;
      }

      case 'CURVE_IN': {
        if (v.pos.z < this.gateZ - 0.1 && v.pos.z > this.gateZ - 1.2) {
          entryGate.notifyEntering(v);
        }
        let speedTarget = v.curveProgress > 0.85 ? 0.95 : v.desiredSpeed * 0.92;
        const gap2D = this._get2DAheadGap(v);
        const safeGap = 0.55 + v.currentSpeed * 0.42;
        if (gap2D < 0.30) speedTarget = 0;
        else if (gap2D < safeGap) speedTarget = Math.min(speedTarget, v.desiredSpeed * ((gap2D - 0.30) / (safeGap - 0.30)));

        this._stepSpeed(v, speedTarget, dt, gap2D < 0.30);
        v.curveProgress = Math.min(1, v.curveProgress + (v.currentSpeed * dt) / v.curveLength);
        v.curve.getPointAt(v.curveProgress, this._tmpVec);
        v.curve.getTangentAt(v.curveProgress, this._tmpTangent);
        v.pos.copy(this._tmpVec);
        const targetYaw = Math.atan2(this._tmpTangent.x, this._tmpTangent.z);
        v.yaw += shortestAngleDiff(v.yaw, targetYaw) * Math.min(1, dt * 8.5);
        v.state = v.currentSpeed <= 0.02 ? VehicleState.WAITING : VehicleState.TURNING;

        if (v.curveProgress >= 1) {
          v.currentSpeed = 0;
          v.yaw = v.stall.yaw;
          v.state = VehicleState.STOPPED;
          v.timer = 3.2 + (v.stall.id % 3) * 1.1;
          this._registerLane('PARKED', v);
          v.phase = 'PARKED';
        }
        break;
      }

      case 'PARKED':
        v.state = VehicleState.WAITING;
        v.timer -= dt;
        if (v.timer <= 0) {
          v.curve = v.stall.exitCurve;
          v.curveLength = v.stall.exitLen;
          v.curveProgress = 0;
          v.stall.occupiedBy = null;
          v.stall = null;
          this._registerLane('PARKING_CURVE_OUT', v);
          v.phase = 'CURVE_OUT';
        }
        break;

      case 'CURVE_OUT': {
        const approachingGate = v.curveProgress > 0.72;
        let speedTarget = v.desiredSpeed * 0.92;
        if (approachingGate) {
          const canExit = exitGate.requestPassage(v);
          if (!canExit && v.curveProgress > 0.90) {
            speedTarget = 0;
          } else if (!canExit) {
            speedTarget = v.desiredSpeed * 0.45;
          }
        }
        const gap2D = this._get2DAheadGap(v);
        const safeGap = 0.55 + v.currentSpeed * 0.42;
        if (gap2D < 0.30) speedTarget = 0;
        else if (gap2D < safeGap) speedTarget = Math.min(speedTarget, v.desiredSpeed * ((gap2D - 0.30) / (safeGap - 0.30)));

        this._stepSpeed(v, speedTarget, dt, gap2D < 0.30);
        v.curveProgress = Math.min(1, v.curveProgress + (v.currentSpeed * dt) / v.curveLength);
        v.curve.getPointAt(v.curveProgress, this._tmpVec);
        v.curve.getTangentAt(v.curveProgress, this._tmpTangent);
        v.pos.copy(this._tmpVec);
        const targetYaw = Math.atan2(this._tmpTangent.x, this._tmpTangent.z);
        v.yaw += shortestAngleDiff(v.yaw, targetYaw) * Math.min(1, dt * 8.5);
        v.state = v.currentSpeed <= 0.02 ? VehicleState.WAITING : VehicleState.TURNING;

        if (v.curveProgress >= 1) {
          this._registerLane('ENTRY_OUT', v);
          v.yaw = 0; // facing +Z south out of gate
          v.phase = 'WAIT_EXIT';
        }
        break;
      }

      case 'WAIT_EXIT': {
        const stopDist = exitStopZ - v.pos.z;
        const canExit = exitGate.requestPassage(v);
        let targetSpeed = 0;
        if (canExit) {
          exitGate.notifyEntering(v);
          targetSpeed = v.desiredSpeed;
          v.phase = 'EXIT_CLEAR';
        } else if (stopDist > 0.10) {
          targetSpeed = Math.min(v.desiredSpeed * 0.6, Math.sqrt(2 * v.decel * 0.8 * stopDist));
        }
        this._stepSpeed(v, targetSpeed, dt);
        v.pos.z += v.currentSpeed * dt;
        if (v.currentSpeed <= 0.02) v.state = VehicleState.WAITING;
        break;
      }

      case 'EXIT_CLEAR': {
        exitGate.notifyEntering(v);
        this._stepSpeed(v, v.desiredSpeed, dt);
        v.pos.z += v.currentSpeed * dt;
        if (v.pos.z > -3.0) {
          // Loop cleanly back for next visitor arrival
          v.pos.set(entryX, 0, -3.2);
          v.yaw = Math.PI;
          v.currentSpeed = 0;
          v.timer = 1.6;
          this._registerLane('VISITOR_DELAY', v);
          v.group.visible = false;
          v.phase = 'DELAY';
        }
        break;
      }
    }
  }

  _syncTransform(v) {
    const gy = this.groundAt(v.pos.x, v.pos.z);
    v.group.position.set(v.pos.x, gy + 0.01, v.pos.z);
    v.group.rotation.y = v.yaw;
  }

  update(rawDt, nightMix = 0) {
    const dt = Math.min(rawDt, 0.05);
    if (dt <= 0) return;

    this.gateController.update(dt);

    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      if (v.kind === 'arterial') {
        this._updateArterial(v, dt);
      } else {
        this._updateVisitor(v, dt);
      }
      this._syncTransform(v);
      const wheels = v.group.userData.wheels;
      if (wheels && wheels.length && v.currentSpeed > 0.01) {
        const spin = (v.currentSpeed * dt) / (v.group.userData.wheelRadius || 0.068);
        for (let w = 0; w < wheels.length; w++) {
          wheels[w].rotation.x += spin;
        }
      }
      const tlMat = v.group.userData.taillightMat;
      if (tlMat) {
        const isBraking =
          v.state === VehicleState.DECELERATING ||
          v.state === VehicleState.STOPPED ||
          v.state === VehicleState.WAITING ||
          v.state === VehicleState.EMERGENCY_STOP;
        tlMat.emissiveIntensity = isBraking ? 2.8 + nightMix * 2.2 : 0.25 + nightMix * 2.0;
      }
    }
  }
}
