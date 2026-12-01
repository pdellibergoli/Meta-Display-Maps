import type { MapOrientation, NavigationRoute, NavigationSnapshot } from '../types';
import { computeDynamicZoom, normalizeAngle, shortestAngleDelta } from '../services/geo';

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Google Maps Dark HUD style tuned for Meta Ray-Ban Display additive waveguide:
 * - Landscape = pure #000000 (optically transparent on the glasses)
 * - Roads, roundabouts, street labels, parks & water styled like Google Maps Night Navigation
 */
const GOOGLE_HUD_MAP_STYLES = [
  { elementType: 'geometry', stylers: [{ color: '#000000' }] },
  { elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#cbd5e1' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#000000' }, { weight: 3 }] },
  {
    featureType: 'administrative',
    elementType: 'geometry.stroke',
    stylers: [{ color: '#1e293b' }],
  },
  {
    featureType: 'poi',
    stylers: [{ visibility: 'off' }],
  },
  {
    featureType: 'poi.park',
    elementType: 'geometry',
    stylers: [{ visibility: 'on' }, { color: '#072216' }],
  },
  {
    featureType: 'road',
    elementType: 'geometry',
    stylers: [{ color: '#273240' }],
  },
  {
    featureType: 'road',
    elementType: 'geometry.stroke',
    stylers: [{ color: '#111820' }],
  },
  {
    featureType: 'road.arterial',
    elementType: 'geometry',
    stylers: [{ color: '#37495e' }],
  },
  {
    featureType: 'road.highway',
    elementType: 'geometry',
    stylers: [{ color: '#475e78' }],
  },
  {
    featureType: 'road.highway',
    elementType: 'geometry.stroke',
    stylers: [{ color: '#1d2b3a' }],
  },
  {
    featureType: 'road.local',
    elementType: 'labels.text.fill',
    stylers: [{ color: '#b6c4d6' }],
  },
  {
    featureType: 'transit.station',
    stylers: [{ visibility: 'on' }],
  },
  {
    featureType: 'transit.station',
    elementType: 'labels.text.fill',
    stylers: [{ color: '#7dd3fc' }],
  },
  {
    featureType: 'water',
    elementType: 'geometry',
    stylers: [{ color: '#071b30' }],
  },
  {
    featureType: 'water',
    elementType: 'labels.text.fill',
    stylers: [{ color: '#60a5fa' }],
  },
];

/**
 * Renders a real Google Maps instance styled like Google Maps Night Navigation
 * inside a smoothly rotated & speed-zoomed HUD container for Meta Ray-Ban Display.
 */
export class GoogleMapHudRenderer {
  private container: HTMLElement;
  private rotatorEl: HTMLDivElement;
  private mapEl: HTMLDivElement;
  private chevronEl: HTMLDivElement;
  private compassNeedleEl: SVGElement;
  private compassLabelEl: HTMLDivElement;

  private map: any = null;
  private routeCasing: any = null;
  private routeCore: any = null;
  private turnCircle: any = null;
  private accuracyCircle: any = null;
  private destMarker: any = null;
  private routeId: string | null = null;
  private renderedRot = 0;
  private rotInit = false;
  private renderedZoom = 18;
  private mapIntZoom = 18;
  private lastZoomStepAt = 0;
  private lastCenterLat = 0;
  private lastCenterLng = 0;
  private lastTurnStepId = -1;
  private lastTurnImminent: boolean | null = null;
  private lastOffRoute: boolean | null = null;
  private lastAccuracyRadius = -1;
  private lastOrientationLabel = '';
  private lastTransformStr = '';
  private lastRotApplied = NaN;
  private lastPuckApplied = NaN;

  constructor(container: HTMLElement) {
    this.container = container;
    this.container.innerHTML = `
      <div class="gmap-rotator" id="gmap-rotator">
        <div class="gmap-canvas" id="gmap-canvas"></div>
      </div>
      <div class="gmap-user-puck" id="gmap-user-puck" aria-hidden="true">
        <div class="gmap-gaze-cone"></div>
        <div class="gmap-chevron-disc">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
            <path d="M12 3L19.5 19.5L12 15.8L4.5 19.5L12 3Z" fill="#4285F4" stroke="#FFFFFF" stroke-width="1.6" stroke-linejoin="round"/>
          </svg>
        </div>
      </div>
      <div class="gmap-compass-chip" aria-hidden="true">
        <svg id="gmap-compass-needle" width="24" height="24" viewBox="0 0 24 24">
          <polygon points="12,3 15.2,11.5 8.8,11.5" fill="#FF5A5F" />
          <polygon points="12,21 14.8,12.5 9.2,12.5" fill="rgba(255,255,255,0.35)" />
        </svg>
        <div id="gmap-compass-label" class="gmap-compass-label">BUSSOLA</div>
      </div>
    `;

    this.rotatorEl = this.container.querySelector('#gmap-rotator') as HTMLDivElement;
    this.mapEl = this.container.querySelector('#gmap-canvas') as HTMLDivElement;
    this.chevronEl = this.container.querySelector('#gmap-user-puck') as HTMLDivElement;
    this.compassNeedleEl = this.container.querySelector('#gmap-compass-needle') as SVGElement;
    this.compassLabelEl = this.container.querySelector('#gmap-compass-label') as HTMLDivElement;
  }

  public initIfReady(route: NavigationRoute, initialPos: { lat: number; lng: number }): boolean {
    const maps = window.google?.maps;
    if (!maps?.Map) return false;

    if (!this.map) {
      if (this.container.style.display === 'none') {
        this.container.style.display = 'block';
      }

      const initialZoom = route.travelMode === 'DRIVING' ? 17 : 18;
      this.mapIntZoom = initialZoom;
      this.renderedZoom = initialZoom;
      this.lastZoomStepAt = Date.now();

      this.map = new maps.Map(this.mapEl, {
        center: initialPos,
        zoom: initialZoom,
        styles: GOOGLE_HUD_MAP_STYLES,
        disableDefaultUI: true,
        clickableIcons: false,
        gestureHandling: 'none',
        keyboardShortcuts: false,
        backgroundColor: '#000000',
      });
      this.lastCenterLat = initialPos.lat;
      this.lastCenterLng = initialPos.lng;

      this.accuracyCircle = new maps.Circle({
        map: this.map,
        center: initialPos,
        radius: 12,
        fillColor: '#4285F4',
        fillOpacity: 0.16,
        strokeColor: '#8AB4F8',
        strokeOpacity: 0.45,
        strokeWeight: 1,
        zIndex: 9,
      });

      requestAnimationFrame(() => {
        if (this.map && maps.event?.trigger) {
          maps.event.trigger(this.map, 'resize');
          this.map.setCenter({ lat: this.lastCenterLat, lng: this.lastCenterLng });
        }
      });
    }

    if (this.routeId !== route.id) {
      this.routeId = route.id;
      this.lastTurnStepId = -1;
      this.lastTurnImminent = null;
      this.lastOffRoute = null;
      this.drawRouteOverlays(route);
    }

    return true;
  }

  private drawRouteOverlays(route: NavigationRoute): void {
    const maps = window.google?.maps;
    if (!maps || !this.map) return;

    this.routeCasing?.setMap(null);
    this.routeCore?.setMap(null);
    this.turnCircle?.setMap(null);
    this.destMarker?.setMap(null);

    const path = route.fullPath.map((pt) => ({ lat: pt.lat, lng: pt.lng }));

    this.routeCasing = new maps.Polyline({
      path,
      map: this.map,
      strokeColor: '#174EA6',
      strokeOpacity: 0.95,
      strokeWeight: 12,
      zIndex: 10,
    });

    this.routeCore = new maps.Polyline({
      path,
      map: this.map,
      strokeColor: '#4285F4',
      strokeOpacity: 1,
      strokeWeight: 7,
      zIndex: 11,
    });

    this.turnCircle = new maps.Circle({
      map: this.map,
      center: path[0],
      radius: route.travelMode === 'DRIVING' ? 11 : 6,
      fillColor: '#FFFFFF',
      fillOpacity: 1,
      strokeColor: '#4285F4',
      strokeWeight: 3,
      zIndex: 12,
    });

    const dest = path[path.length - 1];
    if (dest && maps.Marker && maps.SymbolPath) {
      this.destMarker = new maps.Marker({
        map: this.map,
        position: dest,
        clickable: false,
        icon: {
          path: maps.SymbolPath.CIRCLE,
          scale: 8,
          fillColor: '#EA4335',
          fillOpacity: 1,
          strokeColor: '#FFFFFF',
          strokeWeight: 2.5,
        },
        zIndex: 13,
      });
    }
  }

  public update(snapshot: NavigationSnapshot, orientation: MapOrientation): void {
    if (!this.initIfReady(snapshot.route, snapshot.position)) return;

    const targetRot = orientation === 'heading-up' ? snapshot.headingDeg : 0;
    if (!this.rotInit) {
      this.renderedRot = targetRot;
      this.rotInit = true;
    } else {
      const delta = shortestAngleDelta(this.renderedRot, targetRot);
      this.renderedRot = normalizeAngle(this.renderedRot + delta * 0.35);
    }

    // Dynamic speed-based zoom (zoom out when faster, zoom in when slower / near turns)
    const targetZoom = computeDynamicZoom(
      snapshot.speedMps,
      snapshot.distanceToNextManeuverMeters,
      snapshot.arrived,
    );
    this.renderedZoom += (targetZoom - this.renderedZoom) * 0.06;

    // Step integer Google Map zoom level with hysteresis & cooldown to avoid tile flicker
    const now = Date.now();
    const desiredIntZoom = Math.max(14, Math.min(19, Math.round(this.renderedZoom)));
    if (
      desiredIntZoom !== this.mapIntZoom &&
      Math.abs(this.renderedZoom - this.mapIntZoom) >= 0.62 &&
      now - this.lastZoomStepAt >= 1500
    ) {
      this.mapIntZoom = desiredIntZoom;
      this.lastZoomStepAt = now;
      this.map.setZoom(this.mapIntZoom);
    }

    // Continuous fractional optical zoom via GPU scale between integer Google zoom tiers
    const rawScale = Math.pow(2, this.renderedZoom - this.mapIntZoom);
    const clampedScale = Math.round(Math.max(0.84, Math.min(1.32, rawScale)) * 1000) / 1000;
    const roundedRot = Math.round(this.renderedRot * 10) / 10;
    const transformStr = `translate(-50%, -50%) rotate(${-roundedRot}deg) scale(${clampedScale})`;

    if (transformStr !== this.lastTransformStr) {
      this.lastTransformStr = transformStr;
      this.rotatorEl.style.transform = transformStr;
    }

    if (roundedRot !== this.lastRotApplied) {
      this.lastRotApplied = roundedRot;
      this.compassNeedleEl.style.transform = `rotate(${-roundedRot}deg)`;
    }

    const puckRot = Math.round((orientation === 'heading-up' ? 0 : snapshot.headingDeg - this.renderedRot) * 10) / 10;
    if (puckRot !== this.lastPuckApplied) {
      this.lastPuckApplied = puckRot;
      this.chevronEl.style.transform = `translate(-50%, -50%) rotate(${puckRot}deg)`;
    }

    const orientLabel = orientation === 'heading-up' ? 'BUSSOLA' : 'NORD';
    if (orientLabel !== this.lastOrientationLabel) {
      this.lastOrientationLabel = orientLabel;
      this.compassLabelEl.textContent = orientLabel;
    }

    // Smooth real-time map pan (every ~20cm of interpolated movement)
    const dLat = Math.abs(snapshot.position.lat - this.lastCenterLat);
    const dLng = Math.abs(snapshot.position.lng - this.lastCenterLng);
    if (dLat > 2e-6 || dLng > 2e-6) {
      this.lastCenterLat = snapshot.position.lat;
      this.lastCenterLng = snapshot.position.lng;
      this.map.setCenter(snapshot.position);
      if (this.accuracyCircle) {
        this.accuracyCircle.setCenter(snapshot.position);
      }
    }

    // Dirty-checked accuracy halo radius
    if (this.accuracyCircle) {
      const radius = snapshot.accuracyMeters
        ? Math.round(Math.max(6, Math.min(40, snapshot.accuracyMeters)))
        : 10;
      if (radius !== this.lastAccuracyRadius) {
        this.lastAccuracyRadius = radius;
        this.accuracyCircle.setRadius(radius);
      }
    }

    // Dirty-checked turn circle (only updates when active step or imminent state changes)
    const curStep = snapshot.route.steps[snapshot.activeStepIndex];
    if (this.turnCircle && curStep && !snapshot.arrived) {
      const imminent = snapshot.distanceToNextManeuverMeters <= 45;
      if (curStep.id !== this.lastTurnStepId) {
        this.lastTurnStepId = curStep.id;
        this.turnCircle.setCenter(curStep.endLocation);
      }
      if (imminent !== this.lastTurnImminent) {
        this.lastTurnImminent = imminent;
        this.turnCircle.setOptions({
          fillColor: imminent ? '#FFB020' : '#FFFFFF',
          strokeColor: imminent ? '#FFFFFF' : '#4285F4',
        });
      }
    }

    // Dirty-checked off-route color
    if (this.routeCore && snapshot.offRoute !== this.lastOffRoute) {
      this.lastOffRoute = snapshot.offRoute;
      this.routeCore.setOptions({
        strokeColor: snapshot.offRoute ? '#FFB020' : '#4285F4',
      });
    }
  }

  public destroy(): void {
    this.routeCasing?.setMap(null);
    this.routeCore?.setMap(null);
    this.turnCircle?.setMap(null);
    this.accuracyCircle?.setMap(null);
    this.destMarker?.setMap(null);
    this.map = null;
    this.container.innerHTML = '';
  }
}
