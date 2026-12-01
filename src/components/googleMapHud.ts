import type { MapOrientation, NavigationRoute, NavigationSnapshot } from '../types';
import { normalizeAngle, shortestAngleDelta } from '../services/geo';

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
 * inside a smoothly rotated HUD container for Meta Ray-Ban Display.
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
  private lastCenterLat = 0;
  private lastCenterLng = 0;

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
      // Ensure container is visible before creating Google Map so viewport isn't measured as 0x0
      if (this.container.style.display === 'none') {
        this.container.style.display = 'block';
      }

      const zoom = route.travelMode === 'DRIVING' ? 17 : 18;
      this.map = new maps.Map(this.mapEl, {
        center: initialPos,
        zoom,
        styles: GOOGLE_HUD_MAP_STYLES,
        disableDefaultUI: true,
        clickableIcons: false,
        gestureHandling: 'none',
        keyboardShortcuts: false,
        backgroundColor: '#000000',
      });
      this.lastCenterLat = initialPos.lat;
      this.lastCenterLng = initialPos.lng;

      // Subtle GPS accuracy halo anchored to real coordinates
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

      // Trigger resize after first layout frame to guarantee exact center alignment
      requestAnimationFrame(() => {
        if (this.map && maps.event?.trigger) {
          maps.event.trigger(this.map, 'resize');
          this.map.setCenter({ lat: this.lastCenterLat, lng: this.lastCenterLng });
        }
      });
    }

    if (this.routeId !== route.id) {
      this.routeId = route.id;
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

    // Dark blue outer casing (classic Google Maps navigation ribbon)
    this.routeCasing = new maps.Polyline({
      path,
      map: this.map,
      strokeColor: '#174EA6',
      strokeOpacity: 0.95,
      strokeWeight: 12,
      zIndex: 10,
    });

    // Vivid Google Maps Navigation Blue core
    this.routeCore = new maps.Polyline({
      path,
      map: this.map,
      strokeColor: '#4285F4',
      strokeOpacity: 1,
      strokeWeight: 7,
      zIndex: 11,
    });

    // Next turn indicator circle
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

    // Destination pin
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
      this.renderedRot = normalizeAngle(this.renderedRot + delta * 0.28);
    }

    // Rotate the oversized map container so heading points straight up
    this.rotatorEl.style.transform = `translate(-50%, -50%) rotate(${-this.renderedRot.toFixed(1)}deg)`;

    // Update wearer puck rotation (fixed up in heading-up; rotates in north-up)
    const puckRot = orientation === 'heading-up' ? 0 : snapshot.headingDeg - this.renderedRot;
    this.chevronEl.style.transform = `translate(-50%, -50%) rotate(${puckRot.toFixed(1)}deg)`;

    // Update North compass needle
    this.compassNeedleEl.style.transform = `rotate(${-this.renderedRot.toFixed(1)}deg)`;
    this.compassLabelEl.textContent = orientation === 'heading-up' ? 'BUSSOLA' : 'NORD';

    // Pan Google Map smoothly on every real position update
    const dLat = Math.abs(snapshot.position.lat - this.lastCenterLat);
    const dLng = Math.abs(snapshot.position.lng - this.lastCenterLng);
    if (dLat > 1e-6 || dLng > 1e-6) {
      this.lastCenterLat = snapshot.position.lat;
      this.lastCenterLng = snapshot.position.lng;
      this.map.setCenter(snapshot.position);
    }

    // Update live accuracy halo centered on actual GPS coordinates
    if (this.accuracyCircle) {
      this.accuracyCircle.setCenter(snapshot.position);
      const radius = snapshot.accuracyMeters
        ? Math.max(6, Math.min(40, snapshot.accuracyMeters))
        : 10;
      this.accuracyCircle.setRadius(radius);
    }

    // Update next turn highlight circle
    const curStep = snapshot.route.steps[snapshot.activeStepIndex];
    if (this.turnCircle && curStep && !snapshot.arrived) {
      const imminent = snapshot.distanceToNextManeuverMeters <= 45;
      this.turnCircle.setCenter(curStep.endLocation);
      this.turnCircle.setOptions({
        fillColor: imminent ? '#FFB020' : '#FFFFFF',
        strokeColor: imminent ? '#FFFFFF' : '#4285F4',
      });
    }

    // Update route color if off-route
    if (this.routeCore) {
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
