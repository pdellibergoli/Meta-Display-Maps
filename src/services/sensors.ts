import type { LatLng } from '../types';
import { normalizeAngle, shortestAngleDelta } from './geo';

export interface GpsReading {
  position: LatLng;
  accuracyMeters: number | null;
  headingDeg: number | null;
  speedMps: number | null;
  timestamp: number;
}

export interface CompassReading {
  headingDeg: number;
  timestamp: number;
  stale: boolean;
}

/** Manages paired-phone GPS, MRBD head compass orientation, TTS, and WebMCP voice tools. */
export class WearablesSensors {
  private geoWatchId: number | null = null;
  private geoWatchdogId: number | null = null;
  private geoPollInFlight = false;
  private orientationAttached = false;
  private smoothedHeading: number | null = null;
  private lastCompassAt = 0;
  private staleTimerId: number | null = null;
  private lastSpokenKey = '';

  public gpsStatus: 'idle' | 'active' | 'denied' | 'unavailable' = 'idle';
  public compassStatus: 'idle' | 'active' | 'denied' | 'unavailable' | 'stale' = 'idle';
  public lastGps: GpsReading | null = null;

  private onGpsCallback: ((reading: GpsReading) => void) | null = null;
  private onCompassCallback: ((reading: CompassReading) => void) | null = null;
  private onStatusChange: (() => void) | null = null;

  constructor(onStatusChange?: () => void) {
    this.onStatusChange = onStatusChange ?? null;
  }

  private setGpsStatus(next: 'idle' | 'active' | 'denied' | 'unavailable'): void {
    if (this.gpsStatus !== next) {
      this.gpsStatus = next;
      this.onStatusChange?.();
    }
  }

  private handleGpsPosition = (pos: GeolocationPosition): void => {
    const now = Date.now();
    const nextPos = { lat: pos.coords.latitude, lng: pos.coords.longitude };
    let speedMps: number | null =
      typeof pos.coords.speed === 'number' && Number.isFinite(pos.coords.speed) && pos.coords.speed >= 0
        ? pos.coords.speed
        : null;

    // Derive instantaneous speed when mobile/glasses bridge reports null speed
    if (speedMps === null && this.lastGps) {
      const dtSec = (now - this.lastGps.timestamp) / 1000;
      if (dtSec >= 0.4 && dtSec <= 12) {
        const dLat = (nextPos.lat - this.lastGps.position.lat) * 111320;
        const dLng =
          (nextPos.lng - this.lastGps.position.lng) *
          111320 *
          Math.cos((nextPos.lat * Math.PI) / 180);
        const distM = Math.hypot(dLat, dLng);
        // Ignore pure sub-meter indoor jitter
        speedMps = distM >= 1.2 ? Math.min(45, distM / dtSec) : 0;
      }
    }

    const reading: GpsReading = {
      position: nextPos,
      accuracyMeters: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
      headingDeg:
        typeof pos.coords.heading === 'number' && Number.isFinite(pos.coords.heading)
          ? normalizeAngle(pos.coords.heading)
          : null,
      speedMps,
      timestamp: now,
    };
    this.lastGps = reading;
    this.setGpsStatus('active');
    this.onGpsCallback?.(reading);
  };

  private handleGpsError = (err: GeolocationPositionError): void => {
    if (err.code === err.PERMISSION_DENIED) {
      this.setGpsStatus('denied');
    } else if (!this.lastGps) {
      this.setGpsStatus('unavailable');
    }
  };

  public startGps(onReading: (reading: GpsReading) => void): void {
    this.onGpsCallback = onReading;
    if (!('geolocation' in navigator)) {
      this.setGpsStatus('unavailable');
      return;
    }

    // Keep existing watchPosition alive if already running; otherwise start fresh
    if (this.geoWatchId === null) {
      this.geoWatchId = navigator.geolocation.watchPosition(
        this.handleGpsPosition,
        this.handleGpsError,
        {
          enableHighAccuracy: true,
          maximumAge: 0,
        },
      );
    }

    // Fast 1.2s heartbeat fallback: ensures near real-time fixes even when watchPosition
    // throttles on Meta Ray-Ban Display Bluetooth bridge or Android WebView.
    if (this.geoWatchdogId === null) {
      this.geoWatchdogId = window.setInterval(() => {
        if (document.visibilityState === 'hidden' || this.gpsStatus === 'denied' || this.geoPollInFlight) {
          return;
        }
        const ageMs = this.lastGps ? Date.now() - this.lastGps.timestamp : Infinity;
        if (ageMs >= 1500) {
          this.geoPollInFlight = true;
          navigator.geolocation.getCurrentPosition(
            (pos) => {
              this.geoPollInFlight = false;
              this.handleGpsPosition(pos);
            },
            (err) => {
              this.geoPollInFlight = false;
              this.handleGpsError(err);
            },
            {
              enableHighAccuracy: true,
              maximumAge: 0,
              timeout: 5000,
            },
          );
        }
      }, 1200);
    }
  }

  public stopGps(): void {
    if (this.geoWatchId !== null && 'geolocation' in navigator) {
      navigator.geolocation.clearWatch(this.geoWatchId);
      this.geoWatchId = null;
    }
    if (this.geoWatchdogId !== null) {
      window.clearInterval(this.geoWatchdogId);
      this.geoWatchdogId = null;
    }
    this.geoPollInFlight = false;
  }

  public async requestOneShotPosition(): Promise<LatLng | null> {
    if (this.lastGps && Date.now() - this.lastGps.timestamp < 15000) {
      return this.lastGps.position;
    }
    if (!('geolocation' in navigator)) {
      return null;
    }
    return new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          this.handleGpsPosition(pos);
          resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        },
        (err) => {
          this.handleGpsError(err);
          resolve(this.lastGps?.position ?? null);
        },
        {
          enableHighAccuracy: true,
          maximumAge: 0,
          timeout: 12000,
        },
      );
    });
  }

  /** Request & start DeviceOrientation compass stream (must be called from user gesture on MRBD/iOS). */
  public async startCompass(onReading: (reading: CompassReading) => void): Promise<boolean> {
    this.onCompassCallback = onReading;
    if (typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) {
      this.compassStatus = 'unavailable';
      this.onStatusChange?.();
      return false;
    }

    try {
      const DOE = window.DeviceOrientationEvent as unknown as {
        requestPermission?: () => Promise<'granted' | 'denied'>;
      };
      if (typeof DOE?.requestPermission === 'function') {
        const result = await DOE.requestPermission();
        if (result !== 'granted') {
          this.compassStatus = 'denied';
          this.onStatusChange?.();
          return false;
        }
      }
    } catch {
      this.compassStatus = 'denied';
      this.onStatusChange?.();
      return false;
    }

    if (!this.orientationAttached) {
      window.addEventListener('deviceorientationabsolute', this.handleOrientation as EventListener, true);
      window.addEventListener('deviceorientation', this.handleOrientation as EventListener, true);
      this.orientationAttached = true;
    }

    if (this.staleTimerId === null) {
      this.staleTimerId = window.setInterval(() => {
        if (this.lastCompassAt > 0 && Date.now() - this.lastCompassAt > 6000) {
          if (this.compassStatus === 'active') {
            this.compassStatus = 'stale';
            this.onStatusChange?.();
          }
        }
      }, 2000);
    }

    return true;
  }

  public stopCompass(): void {
    if (this.orientationAttached) {
      window.removeEventListener('deviceorientationabsolute', this.handleOrientation as EventListener, true);
      window.removeEventListener('deviceorientation', this.handleOrientation as EventListener, true);
      this.orientationAttached = false;
    }
    if (this.staleTimerId !== null) {
      window.clearInterval(this.staleTimerId);
      this.staleTimerId = null;
    }
  }

  private handleOrientation = (event: DeviceOrientationEvent & { webkitCompassHeading?: number }): void => {
    let rawHeading: number | null = null;
    if (typeof event.webkitCompassHeading === 'number' && Number.isFinite(event.webkitCompassHeading)) {
      rawHeading = normalizeAngle(event.webkitCompassHeading);
    } else if (typeof event.alpha === 'number' && Number.isFinite(event.alpha)) {
      rawHeading = normalizeAngle(360 - event.alpha);
    }

    if (rawHeading === null) return;

    if (this.smoothedHeading === null) {
      this.smoothedHeading = rawHeading;
    } else {
      const delta = shortestAngleDelta(this.smoothedHeading, rawHeading);
      this.smoothedHeading = normalizeAngle(this.smoothedHeading + delta * 0.25);
    }

    this.lastCompassAt = Date.now();
    if (this.compassStatus !== 'active') {
      this.compassStatus = 'active';
      this.onStatusChange?.();
    }

    this.onCompassCallback?.({
      headingDeg: this.smoothedHeading,
      timestamp: this.lastCompassAt,
      stale: false,
    });
  };

  /** Speak Italian turn-by-turn directions through open-ear glasses speakers via Web Speech API. */
  public speak(text: string, dedupKey: string, enabled: boolean): void {
    if (!enabled || !('speechSynthesis' in window)) return;
    if (dedupKey && dedupKey === this.lastSpokenKey) return;
    this.lastSpokenKey = dedupKey;

    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'it-IT';
      utterance.rate = 1.04;
      utterance.pitch = 1.0;
      window.speechSynthesis.speak(utterance);
    } catch {
      // Ignore TTS host errors
    }
  }

  public resetSpeechDedup(): void {
    this.lastSpokenKey = '';
  }

  public destroy(): void {
    this.stopGps();
    this.stopCompass();
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }
}

/** Register Meta Ray-Ban Display WebMCP agent tools on document.modelContext when supported. */
export function registerWebMcpTools(handlers: {
  navigateTo: (destination: string) => Promise<string>;
  stopNavigation: () => string;
  toggleVoice: () => string;
  toggleOrientation: () => string;
}): AbortController | null {
  const doc = document as unknown as {
    modelContext?: {
      registerTool?: (tool: Record<string, unknown>, options?: { signal?: AbortSignal }) => void;
    };
  };

  if (!doc.modelContext || typeof doc.modelContext.registerTool !== 'function') {
    return null;
  }

  const controller = new AbortController();
  const { signal } = controller;

  try {
    doc.modelContext.registerTool(
      {
        name: 'navigate_to',
        description: 'Avvia la navigazione turn-by-turn verso una destinazione su Maps HUD.',
        inputSchema: {
          type: 'object',
          properties: {
            destination: {
              type: 'string',
              description: 'Nome del luogo o indirizzo di destinazione',
            },
          },
          required: ['destination'],
        },
        execute: async (args: { destination?: string }) => {
          const dest = (args?.destination || '').trim();
          if (!dest) return { status: 'error', message: 'Destinazione vuota' };
          const msg = await handlers.navigateTo(dest);
          return { status: 'ok', message: msg };
        },
      },
      { signal },
    );

    doc.modelContext.registerTool(
      {
        name: 'stop_navigation',
        description: 'Termina la navigazione attiva su Maps HUD.',
        inputSchema: { type: 'object', properties: {} },
        execute: () => ({ status: 'ok', message: handlers.stopNavigation() }),
      },
      { signal },
    );

    doc.modelContext.registerTool(
      {
        name: 'toggle_voice_guidance',
        description: 'Attiva o disattiva la guida vocale delle svolte.',
        inputSchema: { type: 'object', properties: {} },
        execute: () => ({ status: 'ok', message: handlers.toggleVoice() }),
      },
      { signal },
    );

    doc.modelContext.registerTool(
      {
        name: 'toggle_map_orientation',
        description: 'Alterna orientamento mini-mappa tra Bussola (Heading-Up) e Nord fisso.',
        inputSchema: { type: 'object', properties: {} },
        execute: () => ({ status: 'ok', message: handlers.toggleOrientation() }),
      },
      { signal },
    );
  } catch {
    // Graceful no-op if WebMCP draft signature differs
  }

  return controller;
}
