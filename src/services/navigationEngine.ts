import type { LatLng, NavigationRoute, NavigationSnapshot } from '../types';
import {
  computeBearing,
  haversineMeters,
  interpolateAlongPath,
  normalizeAngle,
  snapToPolyline,
} from './geo';

export interface NavigationCallbacks {
  onUpdate: (snapshot: NavigationSnapshot) => void;
  onVoiceCue: (text: string, dedupKey: string) => void;
  onOffRoute?: (position: LatLng) => void;
}

/**
 * Core navigation engine driving both Live GPS tracking and smooth Demo GPS simulation.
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

  private currentPosition: LatLng = { lat: 45.46421, lng: 9.19005 };
  private lastHeadingFixPosition: LatLng | null = null;
  private headingDeg = 0;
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
    this.lastFixAt = simulate ? Date.now() : initialPosition ? Date.now() : null;

    // Precompute cumulative distance at the end of each step
    let acc = 0;
    this.stepCumulativeMeters = route.steps.map((s) => {
      acc += s.distanceMeters;
      return acc;
    });

    const first = route.fullPath[0] ?? { lat: 45.46421, lng: 9.19005 };
    const second = route.fullPath[1] ?? first;
    this.currentPosition = !simulate && initialPosition ? { ...initialPosition } : { ...first };
    this.lastHeadingFixPosition = { ...this.currentPosition };
    this.headingDeg = computeBearing(first, second);
    this.headingSource = simulate ? 'sim' : 'gps';

    // Initial voice cue
    const firstStep = route.steps[0];
    if (firstStep) {
      this.callbacks.onVoiceCue(
        `Navigazione avviata verso ${route.title}. ${firstStep.instruction}`,
        `start-${route.id}`,
      );
    }

    this.emitSnapshot();

    if (simulate) {
      this.lastTickMs = performance.now();
      this.rafId = requestAnimationFrame(this.simLoop);
    }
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
    this.arrived = step.maneuver === 'ARRIVE';
    if (step.path.length >= 2) {
      this.headingDeg = computeBearing(step.path[0], step.path[1]);
    }
    this.callbacks.onVoiceCue(step.instruction, `jump-${nextIdx}-${Date.now()}`);
    this.emitSnapshot();
  }

  /** Feed real compass reading from Meta Ray-Ban Display orientation sensor. */
  public updateCompassHeading(headingDeg: number): void {
    this.compassHeadingOverride = normalizeAngle(headingDeg);
    if (this.route) {
      this.headingDeg = this.compassHeadingOverride;
      this.headingSource = 'compass';
      this.emitSnapshot();
    }
  }

  /** Feed real GPS position from paired phone via navigator.geolocation. */
  public updateLiveGps(position: LatLng, accuracyMeters: number | null, gpsHeading: number | null): void {
    if (!this.route || this.isSimulating) return;

    this.currentPosition = position;
    this.accuracyMeters = accuracyMeters;
    this.lastFixAt = Date.now();

    if (this.compassHeadingOverride !== null) {
      this.headingDeg = this.compassHeadingOverride;
      this.headingSource = 'compass';
    } else if (gpsHeading !== null) {
      this.headingDeg = gpsHeading;
      this.headingSource = 'gps';
      this.lastHeadingFixPosition = { ...position };
    } else if (this.lastHeadingFixPosition) {
      // Derive smooth course-over-ground bearing when walking/driving and hardware heading is null
      const movedMeters = haversineMeters(this.lastHeadingFixPosition, position);
      if (movedMeters >= 3.5) {
        this.headingDeg = computeBearing(this.lastHeadingFixPosition, position);
        this.headingSource = 'gps';
        this.lastHeadingFixPosition = { ...position };
      }
    } else {
      this.lastHeadingFixPosition = { ...position };
    }

    const snap = snapToPolyline(position, this.route.fullPath);
    const offRouteThreshold = this.route.travelMode === 'DRIVING' ? 65 : 45;
    this.offRoute = snap.crossTrackMeters > offRouteThreshold;

    if (this.offRoute && Date.now() - this.lastRerouteTriggerMs > 15000) {
      this.lastRerouteTriggerMs = Date.now();
      this.callbacks.onVoiceCue('Fuori percorso. Ricalcolo in corso.', `offroute-${this.lastRerouteTriggerMs}`);
      this.callbacks.onOffRoute?.(position);
    }

    // Advance step based on along-track progress or direct proximity to step end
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
      this.activeStepIndex = this.route.steps.length - 1;
      this.callbacks.onVoiceCue(`Sei arrivato a ${this.route.title}.`, `arrived-${this.route.id}`);
    }

    this.checkTurnVoiceCues();
    this.emitSnapshot();
  }

  private simLoop = (nowMs: number): void => {
    if (!this.route || !this.isSimulating) return;

    const dtSec = Math.min(0.1, Math.max(0, (nowMs - this.lastTickMs) / 1000));
    this.lastTickMs = nowMs;

    if (!this.simPaused && !this.arrived) {
      const baseMps =
        this.route.travelMode === 'DRIVING'
          ? 9.0
          : this.route.travelMode === 'BICYCLING'
            ? 5.0
            : 1.65;

      this.simDistanceTraveled += baseMps * this.simSpeedMultiplier * dtSec;
      const interp = interpolateAlongPath(this.route.fullPath, this.simDistanceTraveled);
      this.currentPosition = interp.point;
      this.headingDeg = normalizeAngle(interp.bearing + this.manualHeadingOffsetDeg);
      this.headingSource = 'sim';
      this.accuracyMeters = 4;

      // Update active step index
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
