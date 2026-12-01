import type { LatLng, NavigationRoute, NavigationSnapshot } from '../types';
import {
  computeBearing,
  haversineMeters,
  interpolateAlongPath,
  normalizeAngle,
  offsetLatLng,
  shortestAngleDelta,
  snapToPolyline,
} from './geo';

export interface NavigationCallbacks {
  onUpdate: (snapshot: NavigationSnapshot) => void;
  onVoiceCue: (text: string, dedupKey: string) => void;
  onOffRoute?: (position: LatLng) => void;
}

const TARGET_FRAME_MS = 33; // ~30fps smooth real-time HUD budget for Meta Ray-Ban Display

/**
 * Core navigation engine driving both Live GPS tracking (with 30fps smooth interpolation,
 * snap-to-road, and dead-reckoning between GPS fixes) and Demo GPS simulation.
 */
export class NavigationEngine {
  private route: NavigationRoute | null = null;
  private callbacks: NavigationCallbacks;

  private isSimulating = false;
  private simPaused = false;
  private simSpeedMultiplier = 2;
  private simDistanceTraveled = 0;
  private rafId: number | null = null;
  private lastTickMs = 0;
  private lastEmitMs = 0;

  // Displayed (smoothly interpolated) state
  private currentPosition: LatLng = { lat: 45.46421, lng: 9.19005 };
  private headingDeg = 0;

  // Live GPS target + dead-reckoning state
  private targetPosition: LatLng = { lat: 45.46421, lng: 9.19005 };
  private targetHeadingDeg = 0;
  private estimatedSpeedMps = 0;
  private displayedSpeedMps = 0;
  private liveAlongTrackMeters = 0;
  private liveOnRoute = false;
  private lastHeadingFixPosition: LatLng | null = null;

  private headingSource: 'compass' | 'gps' | 'sim' = 'sim';
  private compassHeadingOverride: number | null = null;
  private manualHeadingOffsetDeg = 0;
  private accuracyMeters: number | null = null;
  private lastFixAt: number | null = null;
  private activeStepIndex = 0;
  private stepCumulativeMeters: number[] = [];
  private offRoute = false;
  private arrived = false;
  private lastRerouteTriggerMs = 0;

  constructor(callbacks: NavigationCallbacks) {
    this.callbacks = callbacks;
  }

  public start(route: NavigationRoute, simulate: boolean, initialPosition?: LatLng | null): void {
    this.stop();
    this.route = route;
    this.isSimulating = simulate;
    this.simPaused = false;
    this.simDistanceTraveled = 0;
    this.activeStepIndex = 0;
    this.offRoute = false;
    this.arrived = false;
    this.manualHeadingOffsetDeg = 0;
    this.estimatedSpeedMps = 0;
    this.displayedSpeedMps = 0;
    this.liveAlongTrackMeters = 0;
    this.liveOnRoute = true;
    this.lastFixAt = simulate ? Date.now() : initialPosition ? Date.now() : null;

    let acc = 0;
    this.stepCumulativeMeters = route.steps.map((s) => {
      acc += s.distanceMeters;
      return acc;
    });

    const first = route.fullPath[0] ?? { lat: 45.46421, lng: 9.19005 };
    const second = route.fullPath[1] ?? first;
    const startPt = !simulate && initialPosition ? { ...initialPosition } : { ...first };
    this.currentPosition = { ...startPt };
    this.targetPosition = { ...startPt };
    this.lastHeadingFixPosition = { ...startPt };
    this.headingDeg = computeBearing(first, second);
    this.targetHeadingDeg = this.headingDeg;
    this.headingSource = simulate ? 'sim' : 'gps';

    const firstStep = route.steps[0];
    if (firstStep) {
      this.callbacks.onVoiceCue(
        `Navigazione avviata verso ${route.title}. ${firstStep.instruction}`,
        `start-${route.id}`,
      );
    }

    this.emitSnapshot();

    this.lastTickMs = performance.now();
    this.lastEmitMs = this.lastTickMs;
    this.rafId = requestAnimationFrame(simulate ? this.simLoop : this.liveLoop);
  }

  public stop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.route = null;
  }

  public isActive(): boolean {
    return this.route !== null;
  }

  public toggleSimPause(): boolean {
    this.simPaused = !this.simPaused;
    this.emitSnapshot();
    return this.simPaused;
  }

  public cycleSimSpeed(): number {
    const speeds = [1, 2, 4, 8];
    const idx = speeds.indexOf(this.simSpeedMultiplier);
    this.simSpeedMultiplier = speeds[(idx + 1) % speeds.length];
    this.emitSnapshot();
    return this.simSpeedMultiplier;
  }

  public setManualHeadingOffset(deg: number): void {
    this.manualHeadingOffsetDeg = deg;
    this.emitSnapshot();
  }

  public jumpStep(delta: number): void {
    if (!this.route) return;
    const nextIdx = Math.max(0, Math.min(this.route.steps.length - 1, this.activeStepIndex + delta));
    this.activeStepIndex = nextIdx;
    const startDist = nextIdx === 0 ? 0 : this.stepCumulativeMeters[nextIdx - 1] ?? 0;
    this.simDistanceTraveled = startDist;
    const step = this.route.steps[nextIdx];
    this.currentPosition = { ...step.startLocation };
    this.targetPosition = { ...step.startLocation };
    this.arrived = step.maneuver === 'ARRIVE';
    if (step.path.length >= 2) {
      this.headingDeg = computeBearing(step.path[0], step.path[1]);
      this.targetHeadingDeg = this.headingDeg;
    }
    this.callbacks.onVoiceCue(step.instruction, `jump-${nextIdx}-${Date.now()}`);
    this.emitSnapshot();
  }

  /** Feed real compass reading from Meta Ray-Ban Display orientation sensor. */
  public updateCompassHeading(headingDeg: number): void {
    this.compassHeadingOverride = normalizeAngle(headingDeg);
    if (this.route) {
      this.targetHeadingDeg = this.compassHeadingOverride;
      this.headingSource = 'compass';
    }
  }

  /** Feed real GPS position from paired phone via navigator.geolocation. */
  public updateLiveGps(
    position: LatLng,
    accuracyMeters: number | null,
    gpsHeading: number | null,
    speedMps: number | null = null,
  ): void {
    if (!this.route || this.isSimulating) return;

    const now = Date.now();
    this.accuracyMeters = accuracyMeters;
    this.lastFixAt = now;

    // Smooth speed estimate for predictive dead-reckoning & dynamic zoom
    if (typeof speedMps === 'number' && Number.isFinite(speedMps)) {
      const clamped = Math.max(0, Math.min(45, speedMps));
      this.estimatedSpeedMps =
        this.estimatedSpeedMps === 0 ? clamped : this.estimatedSpeedMps * 0.4 + clamped * 0.6;
    }

    const snap = snapToPolyline(position, this.route.fullPath);
    const offRouteThreshold = this.route.travelMode === 'DRIVING' ? 65 : 45;
    this.offRoute = snap.crossTrackMeters > offRouteThreshold;
    this.liveOnRoute = snap.crossTrackMeters <= 18;
    this.liveAlongTrackMeters = snap.alongTrackMeters;

    if (this.liveOnRoute) {
      this.targetPosition = {
        lat: position.lat * 0.35 + snap.snappedPoint.lat * 0.65,
        lng: position.lng * 0.35 + snap.snappedPoint.lng * 0.65,
      };
    } else {
      this.targetPosition = { ...position };
    }

    if (this.compassHeadingOverride !== null) {
      this.targetHeadingDeg = this.compassHeadingOverride;
      this.headingSource = 'compass';
    } else if (gpsHeading !== null && (this.estimatedSpeedMps >= 0.5 || !this.liveOnRoute)) {
      this.targetHeadingDeg = gpsHeading;
      this.headingSource = 'gps';
      this.lastHeadingFixPosition = { ...position };
    } else if (this.lastHeadingFixPosition) {
      const movedMeters = haversineMeters(this.lastHeadingFixPosition, position);
      if (movedMeters >= 2.8) {
        this.targetHeadingDeg = computeBearing(this.lastHeadingFixPosition, position);
        this.headingSource = 'gps';
        this.lastHeadingFixPosition = { ...position };
      } else if (this.liveOnRoute) {
        this.targetHeadingDeg = snap.segmentBearing;
      }
    } else {
      this.lastHeadingFixPosition = { ...position };
    }

    if (this.offRoute && now - this.lastRerouteTriggerMs > 15000) {
      this.lastRerouteTriggerMs = now;
      this.callbacks.onVoiceCue('Fuori percorso. Ricalcolo in corso.', `offroute-${this.lastRerouteTriggerMs}`);
      this.callbacks.onOffRoute?.(position);
    }

    const stepThreshold = this.route.travelMode === 'DRIVING' ? 35 : 18;
    while (this.activeStepIndex < this.route.steps.length - 1) {
      const curStep = this.route.steps[this.activeStepIndex];
      const distToEnd = haversineMeters(position, curStep.endLocation);
      const stepEndCum = this.stepCumulativeMeters[this.activeStepIndex] ?? 0;
      if (distToEnd <= stepThreshold || snap.alongTrackMeters >= stepEndCum - 5) {
        this.activeStepIndex++;
      } else {
        break;
      }
    }

    const dest = this.route.fullPath[this.route.fullPath.length - 1];
    if (dest && haversineMeters(position, dest) <= stepThreshold) {
      this.arrived = true;
      this.estimatedSpeedMps = 0;
      this.activeStepIndex = this.route.steps.length - 1;
      this.callbacks.onVoiceCue(`Sei arrivato a ${this.route.title}.`, `arrived-${this.route.id}`);
    }

    if (haversineMeters(this.currentPosition, this.targetPosition) > 120) {
      this.currentPosition = { ...this.targetPosition };
      this.headingDeg = this.targetHeadingDeg;
    }

    this.checkTurnVoiceCues();
    this.emitSnapshot();
  }

  /**
   * 30fps live animation loop: smoothly interpolates GPS fixes, compass heading,
   * and speed (for smooth speed-based dynamic zoom) + dead-reckoning while moving.
   */
  private liveLoop = (nowMs: number): void => {
    if (!this.route || this.isSimulating) return;

    const elapsedSinceEmit = nowMs - this.lastEmitMs;
    if (elapsedSinceEmit >= TARGET_FRAME_MS) {
      const dtSec = Math.min(0.1, Math.max(0.001, (nowMs - this.lastTickMs) / 1000));
      this.lastTickMs = nowMs;
      this.lastEmitMs = nowMs;

      const fixAgeSec = this.lastFixAt ? (Date.now() - this.lastFixAt) / 1000 : 99;
      // Gently decay displayed speed toward 0 if GPS stops reporting motion (> 4.5s stale)
      const targetSpeed = fixAgeSec > 4.5 || this.arrived ? 0 : this.estimatedSpeedMps;
      const speedAlpha = 1 - Math.exp(-1.8 * dtSec);
      const nextSpeed = this.displayedSpeedMps + (targetSpeed - this.displayedSpeedMps) * speedAlpha;
      const speedChanged = Math.abs(nextSpeed - this.displayedSpeedMps) > 0.04;
      this.displayedSpeedMps = nextSpeed < 0.05 ? 0 : nextSpeed;

      // Predict forward slightly between GPS fixes when clearly in motion (capped at 2.4s)
      let desiredPos = this.targetPosition;
      if (!this.arrived && this.estimatedSpeedMps >= 0.55 && fixAgeSec > 0 && fixAgeSec <= 2.4) {
        const extraMeters = this.estimatedSpeedMps * Math.min(fixAgeSec, 2.0);
        if (this.liveOnRoute) {
          const pred = interpolateAlongPath(
            this.route.fullPath,
            this.liveAlongTrackMeters + extraMeters,
          );
          desiredPos = pred.point;
        } else {
          desiredPos = offsetLatLng(this.targetPosition, this.targetHeadingDeg, extraMeters);
        }
      }

      const posAlpha = 1 - Math.exp(-8.5 * dtSec);
      const nextLat = this.currentPosition.lat + (desiredPos.lat - this.currentPosition.lat) * posAlpha;
      const nextLng = this.currentPosition.lng + (desiredPos.lng - this.currentPosition.lng) * posAlpha;

      const rotAlpha = 1 - Math.exp(-10 * dtSec);
      const headingDelta = shortestAngleDelta(this.headingDeg, this.targetHeadingDeg);
      const nextHeading = normalizeAngle(this.headingDeg + headingDelta * rotAlpha);

      const posChanged =
        Math.abs(nextLat - this.currentPosition.lat) > 2e-7 ||
        Math.abs(nextLng - this.currentPosition.lng) > 2e-7;
      const rotChanged = Math.abs(headingDelta) > 0.15;

      this.currentPosition = { lat: nextLat, lng: nextLng };
      this.headingDeg = nextHeading;

      if (posChanged || rotChanged || speedChanged) {
        this.emitSnapshot();
      }
    }

    this.rafId = requestAnimationFrame(this.liveLoop);
  };

  private simLoop = (nowMs: number): void => {
    if (!this.route || !this.isSimulating) return;

    const elapsedSinceEmit = nowMs - this.lastEmitMs;
    if (elapsedSinceEmit >= TARGET_FRAME_MS) {
      const dtSec = Math.min(0.1, Math.max(0, (nowMs - this.lastTickMs) / 1000));
      this.lastTickMs = nowMs;
      this.lastEmitMs = nowMs;

      const baseMps =
        this.route.travelMode === 'DRIVING'
          ? 9.0
          : this.route.travelMode === 'BICYCLING'
            ? 5.0
            : 1.65;

      const targetSimSpeed = !this.simPaused && !this.arrived ? baseMps * this.simSpeedMultiplier : 0;
      const speedAlpha = 1 - Math.exp(-2.2 * dtSec);
      this.displayedSpeedMps += (targetSimSpeed - this.displayedSpeedMps) * speedAlpha;

      if (!this.simPaused && !this.arrived) {
        this.simDistanceTraveled += targetSimSpeed * dtSec;
        const interp = interpolateAlongPath(this.route.fullPath, this.simDistanceTraveled);
        this.currentPosition = interp.point;
        this.headingDeg = normalizeAngle(interp.bearing + this.manualHeadingOffsetDeg);
        this.headingSource = 'sim';
        this.accuracyMeters = 4;
        this.lastFixAt = Date.now();

        let idx = 0;
        while (
          idx < this.route.steps.length - 1 &&
          this.simDistanceTraveled >= (this.stepCumulativeMeters[idx] ?? 0) - 4
        ) {
          idx++;
        }
        this.activeStepIndex = idx;

        if (interp.reachedEnd) {
          this.arrived = true;
          this.activeStepIndex = this.route.steps.length - 1;
          this.callbacks.onVoiceCue(`Sei arrivato a ${this.route.title}.`, `arrived-${this.route.id}`);
        } else {
          this.checkTurnVoiceCues();
        }
      }

      this.emitSnapshot();
    }

    this.rafId = requestAnimationFrame(this.simLoop);
  };

  private checkTurnVoiceCues(): void {
    if (!this.route || this.arrived) return;
    const nextStep = this.route.steps[this.activeStepIndex + 1];
    if (!nextStep) return;

    const distToTurn = this.computeDistanceToNextManeuver();
    if (distToTurn <= 35 && distToTurn > 8) {
      this.callbacks.onVoiceCue(
        `Tra ${Math.max(10, Math.round(distToTurn / 5) * 5)} metri, ${nextStep.instruction}`,
        `cue-close-${nextStep.id}`,
      );
    } else if (distToTurn <= 120 && distToTurn > 85) {
      this.callbacks.onVoiceCue(
        `Tra 100 metri, ${nextStep.instruction}`,
        `cue-mid-${nextStep.id}`,
      );
    }
  }

  private computeDistanceToNextManeuver(): number {
    if (!this.route || this.arrived) return 0;
    const step = this.route.steps[this.activeStepIndex];
    if (!step) return 0;

    if (this.isSimulating) {
      const endCum = this.stepCumulativeMeters[this.activeStepIndex] ?? 0;
      return Math.max(0, endCum - this.simDistanceTraveled);
    }
    return haversineMeters(this.currentPosition, step.endLocation);
  }

  public getSnapshot(): NavigationSnapshot | null {
    if (!this.route) return null;

    const distToNext = this.computeDistanceToNextManeuver();
    let remainingDist = distToNext;
    let remainingSec = 0;

    const activeStep = this.route.steps[this.activeStepIndex];
    if (activeStep && activeStep.distanceMeters > 0) {
      const ratio = Math.min(1, distToNext / activeStep.distanceMeters);
      remainingSec += activeStep.durationSeconds * ratio;
    }

    for (let i = this.activeStepIndex + 1; i < this.route.steps.length; i++) {
      remainingDist += this.route.steps[i].distanceMeters;
      remainingSec += this.route.steps[i].durationSeconds;
    }

    if (this.arrived) {
      remainingDist = 0;
      remainingSec = 0;
    }

    const total = Math.max(1, this.route.totalDistanceMeters);
    const progressRatio = Math.max(0, Math.min(1, 1 - remainingDist / total));

    return {
      route: this.route,
      position: this.currentPosition,
      headingDeg: this.headingDeg,
      headingSource: this.headingSource,
      speedMps: this.displayedSpeedMps,
      accuracyMeters: this.accuracyMeters,
      lastFixAt: this.lastFixAt,
      activeStepIndex: this.activeStepIndex,
      distanceToNextManeuverMeters: distToNext,
      remainingDistanceMeters: remainingDist,
      remainingDurationSeconds: remainingSec,
      progressRatio,
      offRoute: this.offRoute,
      arrived: this.arrived,
      isSimulating: this.isSimulating,
      simPaused: this.simPaused,
      simSpeedMultiplier: this.simSpeedMultiplier,
    };
  }

  private emitSnapshot(): void {
    const snap = this.getSnapshot();
    if (snap) {
      this.callbacks.onUpdate(snap);
    }
  }
}
