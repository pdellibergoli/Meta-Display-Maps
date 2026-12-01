import type { MapOrientation, MapStyle, NavigationSnapshot } from '../types';
import {
  computeDynamicZoom,
  normalizeAngle,
  projectToLocalMeters,
  shortestAngleDelta,
} from '../services/geo';

interface TileEntry {
  img: HTMLImageElement;
  loaded: boolean;
  failed: boolean;
}

const TILE_SIZE = 256;
const tileCache = new Map<string, TileEntry>();

function latLngToWorldPx(lat: number, lng: number, zoom: number): { x: number; y: number } {
  const scale = TILE_SIZE * Math.pow(2, zoom);
  const x = ((lng + 180) / 360) * scale;
  const sinLat = Math.sin((lat * Math.PI) / 180);
  const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale;
  return { x, y };
}

function getDarkStreetTile(z: number, x: number, y: number): TileEntry {
  const n = Math.pow(2, z);
  const wx = ((x % n) + n) % n;
  const key = `${z}/${wx}/${y}`;
  const cached = tileCache.get(key);
  if (cached) return cached;

  const img = new Image();
  img.crossOrigin = 'anonymous';
  const entry: TileEntry = { img, loaded: false, failed: false };
  img.onload = () => {
    entry.loaded = true;
  };
  img.onerror = () => {
    entry.failed = true;
  };

  const sub = ['a', 'b', 'c', 'd'][(wx + y) & 3];
  img.src = `https://${sub}.basemaps.cartocdn.com/dark_all/${z}/${wx}/${y}@2x.png`;

  // Keep memory footprint tiny on smart glasses
  if (tileCache.size > 96) {
    const firstKey = tileCache.keys().next().value;
    if (firstKey) tileCache.delete(firstKey);
  }
  tileCache.set(key, entry);
  return entry;
}

/**
 * Dual-style HUD Canvas Mini-Map Renderer with continuous speed-based optical zoom:
 * - 'streets' / 'fast': Google Maps Night Navigation dark street tiles + Google Blue (#4285F4) route
 * - 'radar': Ultra-minimal transparent additive waveguide radar
 */
export class HudMiniMapRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private renderedRotationDeg = 0;
  private initializedRotation = false;
  private renderedZoom = 17.5;
  private initializedZoom = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('2D canvas context not available');
    }
    this.ctx = context;
  }

  public render(
    snapshot: NavigationSnapshot,
    orientation: MapOrientation,
    nowMs: number,
    mapStyle: MapStyle = 'streets',
  ): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssWidth = this.canvas.clientWidth || 544;
    const cssHeight = this.canvas.clientHeight || 242;
    const targetW = Math.round(cssWidth * dpr);
    const targetH = Math.round(cssHeight * dpr);

    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }

    const ctx = this.ctx;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    const cx = cssWidth * 0.5;
    const cy = cssHeight * 0.64; // Forward look-ahead bias like Google Maps Navigation

    const targetRot = orientation === 'heading-up' ? snapshot.headingDeg : 0;
    if (!this.initializedRotation) {
      this.renderedRotationDeg = targetRot;
      this.initializedRotation = true;
    } else {
      const delta = shortestAngleDelta(this.renderedRotationDeg, targetRot);
      this.renderedRotationDeg = normalizeAngle(this.renderedRotationDeg + delta * 0.25);
    }

    // Smooth continuous speed-based zoom (faster = zoom out, slower = zoom in)
    const targetZoom = computeDynamicZoom(
      snapshot.speedMps,
      snapshot.distanceToNextManeuverMeters,
      snapshot.arrived,
    );
    if (!this.initializedZoom) {
      this.renderedZoom = targetZoom;
      this.initializedZoom = true;
    } else {
      this.renderedZoom += (targetZoom - this.renderedZoom) * 0.07;
    }

    const rotRad = (this.renderedRotationDeg * Math.PI) / 180;
    const useStreetTiles = mapStyle === 'streets' || mapStyle === 'fast';

    // Exact continuous Web Mercator projection using fractional renderedZoom!
    const tileZ = Math.max(13, Math.min(18, Math.round(this.renderedZoom)));
    const tileScale = Math.pow(2, this.renderedZoom - tileZ);
    const metersPerPixel =
      (156543.03392 * Math.cos((snapshot.position.lat * Math.PI) / 180)) / Math.pow(2, this.renderedZoom);
    const scale = 1 / metersPerPixel;

    const centerWorld = latLngToWorldPx(snapshot.position.lat, snapshot.position.lng, this.renderedZoom);

    const toCanvas = (lat: number, lng: number): { x: number; y: number } => {
      if (useStreetTiles) {
        const ptWorld = latLngToWorldPx(lat, lng, this.renderedZoom);
        const dx = ptWorld.x - centerWorld.x;
        const dy = ptWorld.y - centerWorld.y;
        const cos = Math.cos(-rotRad);
        const sin = Math.sin(-rotRad);
        return {
          x: cx + (dx * cos - dy * sin),
          y: cy + (dx * sin + dy * cos),
        };
      }
      const local = projectToLocalMeters(snapshot.position, { lat, lng });
      const cos = Math.cos(rotRad);
      const sin = Math.sin(rotRad);
      const rx = local.x * cos - local.y * sin;
      const ry = local.x * sin + local.y * cos;
      return {
        x: cx + rx * scale,
        y: cy - ry * scale,
      };
    };

    // 1. Background layer: Continuous fractional-zoom dark street tiles OR adaptive Radar rings
    if (useStreetTiles) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(-rotRad);

      const tileCenterWorld = latLngToWorldPx(snapshot.position.lat, snapshot.position.lng, tileZ);
      const centerTileX = Math.floor(tileCenterWorld.x / TILE_SIZE);
      const centerTileY = Math.floor(tileCenterWorld.y / TILE_SIZE);
      const tileRadius = 2;
      const drawTileSize = TILE_SIZE * tileScale;

      ctx.filter = 'contrast(1.22) brightness(1.18)';

      for (let tx = centerTileX - tileRadius; tx <= centerTileX + tileRadius; tx++) {
        for (let ty = centerTileY - tileRadius; ty <= centerTileY + tileRadius; ty++) {
          const entry = getDarkStreetTile(tileZ, tx, ty);
          const drawX = (tx * TILE_SIZE - tileCenterWorld.x) * tileScale;
          const drawY = (ty * TILE_SIZE - tileCenterWorld.y) * tileScale;
          if (entry.loaded && !entry.failed) {
            ctx.drawImage(entry.img, drawX, drawY, drawTileSize + 0.5, drawTileSize + 0.5);
          }
        }
      }
      ctx.filter = 'none';
      ctx.restore();

      const vig = ctx.createRadialGradient(cx, cy, cssHeight * 0.25, cx, cy, cssWidth * 0.62);
      vig.addColorStop(0, 'rgba(0, 0, 0, 0)');
      vig.addColorStop(1, 'rgba(0, 0, 0, 0.58)');
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, cssWidth, cssHeight);
    } else {
      ctx.save();
      const kmh = snapshot.speedMps * 3.6;
      const ringMeters = kmh > 65 ? [250, 500] : kmh > 22 ? [100, 220] : [50, 110];
      ringMeters.forEach((m, idx) => {
        const r = m * scale;
        if (r < 24 || r > cssWidth) return;
        ctx.beginPath();
        ctx.arc(cx, cy, r, Math.PI * 1.08, Math.PI * 1.92);
        ctx.strokeStyle = idx === 0 ? 'rgba(255, 255, 255, 0.14)' : 'rgba(255, 255, 255, 0.08)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 6]);
        ctx.stroke();

        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.34)';
        ctx.font = '600 10px "Inter", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(`${m}m`, cx, cy - r - 4);
      });
      ctx.restore();
    }

    // 2. Full route polyline — dimmed past + vivid Google Maps Blue upcoming ribbon
    const allPts = snapshot.route.fullPath.map((pt) => toCanvas(pt.lat, pt.lng));
    const remainingPts: Array<{ x: number; y: number }> = [{ x: cx, y: cy }];

    for (let i = snapshot.activeStepIndex; i < snapshot.route.steps.length; i++) {
      const step = snapshot.route.steps[i];
      for (let j = i === snapshot.activeStepIndex ? 1 : 0; j < step.path.length; j++) {
        remainingPts.push(toCanvas(step.path[j].lat, step.path[j].lng));
      }
    }

    if (allPts.length >= 2) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(allPts[0].x, allPts[0].y);
      for (let i = 1; i < allPts.length; i++) {
        ctx.lineTo(allPts[i].x, allPts[i].y);
      }
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.32)';
      ctx.lineWidth = 6;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.restore();
    }

    // Google Maps Navigation Blue ribbon (casing + core + bright center)
    if (remainingPts.length >= 2) {
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      ctx.beginPath();
      ctx.moveTo(remainingPts[0].x, remainingPts[0].y);
      for (let i = 1; i < remainingPts.length; i++) {
        ctx.lineTo(remainingPts[i].x, remainingPts[i].y);
      }
      // Outer dark-blue Google Maps ribbon border
      ctx.strokeStyle = snapshot.offRoute ? 'rgba(180, 83, 9, 0.85)' : '#174EA6';
      ctx.lineWidth = 12;
      ctx.stroke();

      // Main Google Maps Blue fill
      ctx.strokeStyle = snapshot.offRoute ? '#FFB020' : '#4285F4';
      ctx.lineWidth = 7.5;
      ctx.stroke();

      // Subtle specular center line for bright outdoor HUD visibility
      ctx.strokeStyle = snapshot.offRoute ? 'rgba(255,255,255,0.6)' : '#8AB4F8';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    }

    // 3. Next maneuver turn node highlight
    const currentStep = snapshot.route.steps[snapshot.activeStepIndex];
    if (currentStep && !snapshot.arrived) {
      const turnPt = toCanvas(currentStep.endLocation.lat, currentStep.endLocation.lng);
      const imminent = snapshot.distanceToNextManeuverMeters <= 45;
      const pulse = 0.5 + 0.5 * Math.sin(nowMs / 240);

      ctx.save();
      ctx.beginPath();
      ctx.arc(turnPt.x, turnPt.y, 10 + pulse * 5, 0, Math.PI * 2);
      ctx.strokeStyle = imminent
        ? `rgba(255, 176, 32, ${0.45 + pulse * 0.45})`
        : `rgba(138, 180, 248, ${0.35 + pulse * 0.4})`;
      ctx.lineWidth = 2.2;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(turnPt.x, turnPt.y, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = imminent ? '#FFB020' : '#FFFFFF';
      ctx.fill();
      ctx.strokeStyle = '#174EA6';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    }

    // 4. Destination pin (Google Maps red pin circle)
    const destCoord = snapshot.route.fullPath[snapshot.route.fullPath.length - 1];
    if (destCoord) {
      const destPt = toCanvas(destCoord.lat, destCoord.lng);
      ctx.save();
      ctx.beginPath();
      ctx.arc(destPt.x, destPt.y, 8.5, 0, Math.PI * 2);
      ctx.fillStyle = '#EA4335';
      ctx.fill();
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.restore();
    }

    // 5. Google Maps Navigation User Puck (white circle + blue arrow + forward beam)
    const userChevronAngleRad =
      orientation === 'heading-up'
        ? 0
        : ((snapshot.headingDeg - this.renderedRotationDeg) * Math.PI) / 180;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(userChevronAngleRad);

    const coneGrad = ctx.createRadialGradient(0, 0, 6, 0, -28, 52);
    coneGrad.addColorStop(0, 'rgba(66, 133, 244, 0.46)');
    coneGrad.addColorStop(1, 'rgba(66, 133, 244, 0.0)');
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, 52, -Math.PI * 0.72, -Math.PI * 0.28);
    ctx.closePath();
    ctx.fillStyle = coneGrad;
    ctx.fill();

    // White navigation puck disc
    ctx.beginPath();
    ctx.arc(0, 0, 14, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Google Blue direction arrow inside puck
    ctx.beginPath();
    ctx.moveTo(0, -9);
    ctx.lineTo(7, 6);
    ctx.lineTo(0, 3);
    ctx.lineTo(-7, 6);
    ctx.closePath();
    ctx.fillStyle = '#4285F4';
    ctx.fill();
    ctx.restore();

    // 6. Floating North compass indicator (top-right corner)
    const compX = cssWidth - 28;
    const compY = 26;
    const northAngle = -rotRad;
    ctx.save();
    ctx.translate(compX, compY);

    ctx.beginPath();
    ctx.arc(0, 0, 17, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(15, 20, 26, 0.85)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    ctx.rotate(northAngle);
    ctx.beginPath();
    ctx.moveTo(0, -11);
    ctx.lineTo(4, -2);
    ctx.lineTo(-4, -2);
    ctx.closePath();
    ctx.fillStyle = '#EA4335';
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(0, 11);
    ctx.lineTo(3.5, 2);
    ctx.lineTo(-3.5, 2);
    ctx.closePath();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.36)';
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.font = '700 9px "Inter", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(orientation === 'heading-up' ? 'BUSSOLA' : 'NORD', compX, compY + 29);
    ctx.restore();

    ctx.restore();
  }
}
