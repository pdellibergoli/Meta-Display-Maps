import type { MapOrientation, NavigationSnapshot } from '../types';
import { normalizeAngle, projectToLocalMeters, shortestAngleDelta } from '../services/geo';

/**
 * Additive-light optical waveguide mini-map renderer.
 * Pure #000000 pixels remain optically transparent on Meta Ray-Ban Display.
 */
export class HudMiniMapRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private renderedRotationDeg = 0;
  private initializedRotation = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('2D canvas context not available');
    }
    this.ctx = context;
  }

  public render(snapshot: NavigationSnapshot, orientation: MapOrientation, nowMs: number): void {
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

    // Pure transparent-black clear for additive display
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    const cx = cssWidth * 0.5;
    const cy = cssHeight * 0.64; // Forward look-ahead bias

    const targetRot = orientation === 'heading-up' ? snapshot.headingDeg : 0;
    if (!this.initializedRotation) {
      this.renderedRotationDeg = targetRot;
      this.initializedRotation = true;
    } else {
      const delta = shortestAngleDelta(this.renderedRotationDeg, targetRot);
      this.renderedRotationDeg = normalizeAngle(this.renderedRotationDeg + delta * 0.18);
    }

    const rotRad = (this.renderedRotationDeg * Math.PI) / 180;
    // Scale: walking ~ 1.45 px/m (~165m lookahead), driving ~ 0.65 px/m (~370m lookahead)
    const scale = snapshot.route.travelMode === 'DRIVING' ? 0.68 : 1.38;

    const toCanvas = (lat: number, lng: number): { x: number; y: number } => {
      const local = projectToLocalMeters(snapshot.position, { lat, lng });
      // Rotate world (east=+x, north=+y) by -heading so heading points straight UP (-canvasY)
      const cos = Math.cos(rotRad);
      const sin = Math.sin(rotRad);
      const rx = local.x * cos - local.y * sin;
      const ry = local.x * sin + local.y * cos;
      return {
        x: cx + rx * scale,
        y: cy - ry * scale,
      };
    };

    // 1. Subtle additive range arcs (50m and 110m rings)
    ctx.save();
    const ringMeters = snapshot.route.travelMode === 'DRIVING' ? [100, 220] : [50, 110];
    ringMeters.forEach((m, idx) => {
      const r = m * scale;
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

    // 2. Full route polyline — dimmed past + luminous glowing upcoming route
    const allPts = snapshot.route.fullPath.map((pt) => toCanvas(pt.lat, pt.lng));
    const currentStep = snapshot.route.steps[snapshot.activeStepIndex];
    const remainingPts: Array<{ x: number; y: number }> = [{ x: cx, y: cy }];

    for (let i = snapshot.activeStepIndex; i < snapshot.route.steps.length; i++) {
      const step = snapshot.route.steps[i];
      for (let j = i === snapshot.activeStepIndex ? 1 : 0; j < step.path.length; j++) {
        remainingPts.push(toCanvas(step.path[j].lat, step.path[j].lng));
      }
    }

    // Subtle past path trace
    if (allPts.length >= 2) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(allPts[0].x, allPts[0].y);
      for (let i = 1; i < allPts.length; i++) {
        ctx.lineTo(allPts[i].x, allPts[i].y);
      }
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
      ctx.lineWidth = 5;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.restore();
    }

    // Active upcoming route corridor glow + crisp core
    if (remainingPts.length >= 2) {
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // Soft additive halo
      ctx.beginPath();
      ctx.moveTo(remainingPts[0].x, remainingPts[0].y);
      for (let i = 1; i < remainingPts.length; i++) {
        ctx.lineTo(remainingPts[i].x, remainingPts[i].y);
      }
      ctx.strokeStyle = snapshot.offRoute
        ? 'rgba(255, 176, 32, 0.32)'
        : 'rgba(0, 229, 160, 0.28)';
      ctx.lineWidth = 14;
      ctx.stroke();

      // Core high-luminance route vector
      ctx.beginPath();
      ctx.moveTo(remainingPts[0].x, remainingPts[0].y);
      for (let i = 1; i < remainingPts.length; i++) {
        ctx.lineTo(remainingPts[i].x, remainingPts[i].y);
      }
      ctx.strokeStyle = snapshot.offRoute ? '#FFB020' : '#00E5A0';
      ctx.lineWidth = 5.5;
      ctx.stroke();

      // White specular center filament for daylight legibility
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.restore();
    }

    // 3. Next maneuver turn node highlight
    if (currentStep && !snapshot.arrived) {
      const turnPt = toCanvas(currentStep.endLocation.lat, currentStep.endLocation.lng);
      const imminent = snapshot.distanceToNextManeuverMeters <= 45;
      const pulse = 0.5 + 0.5 * Math.sin(nowMs / 240);

      ctx.save();
      ctx.beginPath();
      ctx.arc(turnPt.x, turnPt.y, 10 + pulse * 6, 0, Math.PI * 2);
      ctx.strokeStyle = imminent
        ? `rgba(255, 176, 32, ${0.4 + pulse * 0.45})`
        : `rgba(56, 189, 248, ${0.3 + pulse * 0.35})`;
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(turnPt.x, turnPt.y, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = imminent ? '#FFB020' : '#FFFFFF';
      ctx.fill();
      ctx.restore();
    }

    // 4. Destination beacon
    const destCoord = snapshot.route.fullPath[snapshot.route.fullPath.length - 1];
    if (destCoord) {
      const destPt = toCanvas(destCoord.lat, destCoord.lng);
      ctx.save();
      ctx.beginPath();
      ctx.arc(destPt.x, destPt.y, 8, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(destPt.x, destPt.y, 3.8, 0, Math.PI * 2);
      ctx.fillStyle = '#000000';
      ctx.fill();
      ctx.restore();
    }

    // 5. Wearer directional field-of-view cone & position chevron
    const userChevronAngleRad =
      orientation === 'heading-up'
        ? 0
        : ((snapshot.headingDeg - this.renderedRotationDeg) * Math.PI) / 180;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(userChevronAngleRad);

    // Subtle forward gaze cone
    const coneGrad = ctx.createRadialGradient(0, 0, 4, 0, -28, 52);
    coneGrad.addColorStop(0, 'rgba(56, 189, 248, 0.42)');
    coneGrad.addColorStop(1, 'rgba(56, 189, 248, 0.0)');
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, 52, -Math.PI * 0.72, -Math.PI * 0.28);
    ctx.closePath();
    ctx.fillStyle = coneGrad;
    ctx.fill();

    // Crisp white navigation arrow
    ctx.beginPath();
    ctx.moveTo(0, -13);
    ctx.lineTo(10, 9);
    ctx.lineTo(0, 4);
    ctx.lineTo(-10, 9);
    ctx.closePath();
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.restore();

    // 6. Floating North compass indicator (top-right corner of mini-map)
    const compX = cssWidth - 28;
    const compY = 26;
    const northAngle = -rotRad;
    ctx.save();
    ctx.translate(compX, compY);

    ctx.beginPath();
    ctx.arc(0, 0, 17, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.26)';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    ctx.rotate(northAngle);
    // North red-amber pointer
    ctx.beginPath();
    ctx.moveTo(0, -11);
    ctx.lineTo(4, -2);
    ctx.lineTo(-4, -2);
    ctx.closePath();
    ctx.fillStyle = '#FF5A5F';
    ctx.fill();

    // South subtle pointer
    ctx.beginPath();
    ctx.moveTo(0, 11);
    ctx.lineTo(3.5, 2);
    ctx.lineTo(-3.5, 2);
    ctx.closePath();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.32)';
    ctx.fill();
    ctx.restore();

    // Static 'N' caption below compass dial
    ctx.save();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
    ctx.font = '700 9px "Inter", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(orientation === 'heading-up' ? 'BUSSOLA' : 'NORD', compX, compY + 29);
    ctx.restore();

    ctx.restore();
  }
}
