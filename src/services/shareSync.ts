import type { LatLng, TravelMode } from '../types';

export interface ParsedGoogleShare {
  label: string;
  address: string;
  location?: LatLng;
  travelMode?: TravelMode;
}

export interface IncomingSyncCommand {
  id: string;
  timestamp: number;
  label: string;
  address: string;
  location?: LatLng | null;
  travelMode?: TravelMode | null;
}

export function looksLikeGoogleMapsShare(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    lower.includes('maps.app.goo.gl') ||
    lower.includes('goo.gl/maps') ||
    lower.includes('google.com/maps') ||
    lower.includes('google.it/maps') ||
    lower.includes('maps.google.') ||
    /^\s*-?\d+\.\d+\s*,\s*-?\d+\.\d+\s*$/.test(text)
  );
}

/** Local client-side fallback parser for full Google Maps URLs or coordinates. */
function parseLocalGoogleShare(rawInput: string, title = ''): ParsedGoogleShare | null {
  const trimmed = rawInput.trim();
  const cleanTitle = title && !title.toLowerCase().includes('google maps') ? title.trim() : '';

  // Direct "lat, lng"
  const directCoords = trimmed.match(/^\s*(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)\s*$/);
  if (directCoords) {
    const loc = { lat: Number(directCoords[1]), lng: Number(directCoords[2]) };
    return {
      label: cleanTitle || `${loc.lat.toFixed(5)}, ${loc.lng.toFixed(5)}`,
      address: `${loc.lat.toFixed(5)}, ${loc.lng.toFixed(5)}`,
      location: loc,
    };
  }

  let location: LatLng | undefined;
  let travelMode: TravelMode | undefined;
  let label = '';

  const pinMatch = trimmed.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/);
  if (pinMatch) {
    location = { lat: Number(pinMatch[1]), lng: Number(pinMatch[2]) };
  } else {
    const atMatch = trimmed.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
    if (atMatch) {
      location = { lat: Number(atMatch[1]), lng: Number(atMatch[2]) };
    }
  }

  const modeToken = trimmed.match(/!3e([0-3])/);
  if (modeToken) {
    travelMode =
      modeToken[1] === '0'
        ? 'DRIVING'
        : modeToken[1] === '1'
          ? 'BICYCLING'
          : modeToken[1] === '2'
            ? 'WALKING'
            : 'TRANSIT';
  }

  const urlMatch = trimmed.match(/https?:\/\/[^\s"'<>]+/i);
  if (urlMatch) {
    try {
      const parsed = new URL(urlMatch[0]);
      const tm = (parsed.searchParams.get('travelmode') || '').toLowerCase();
      if (tm === 'walking') travelMode = 'WALKING';
      else if (tm === 'driving') travelMode = 'DRIVING';
      else if (tm === 'bicycling') travelMode = 'BICYCLING';
      else if (tm === 'transit') travelMode = 'TRANSIT';

      const qDest =
        parsed.searchParams.get('destination') ||
        parsed.searchParams.get('daddr') ||
        parsed.searchParams.get('query') ||
        parsed.searchParams.get('q') ||
        '';
      if (qDest) {
        label = qDest.trim();
      } else {
        const dirMatch = parsed.pathname.match(/\/maps\/dir\/([^/]*)\/([^/@]+)/i);
        const placeMatch = parsed.pathname.match(/\/maps\/place\/([^/@]+)/i);
        const rawSeg = dirMatch?.[2] || placeMatch?.[1] || '';
        if (rawSeg && rawSeg !== 'data=') {
          label = decodeURIComponent(rawSeg.replace(/\+/g, ' ')).trim();
        }
      }
    } catch {
      // ignore malformed URL
    }
  }

  const textOnly = trimmed.replace(/https?:\/\/[^\s"'<>]+/gi, '').replace(/\s+/g, ' ').trim();
  const finalLabel = cleanTitle || label || textOnly;
  if (!finalLabel && !location) return null;

  return {
    label: finalLabel || `${location!.lat.toFixed(5)}, ${location!.lng.toFixed(5)}`,
    address: textOnly || finalLabel || `${location!.lat.toFixed(5)}, ${location!.lng.toFixed(5)}`,
    location,
    travelMode,
  };
}

/** Resolve Google Maps link/share via Vercel /api/resolve-maps (handles maps.app.goo.gl), with local fallback. */
export async function resolveSharedGoogleMaps(
  input: string,
  title = '',
): Promise<ParsedGoogleShare | null> {
  const trimmed = input.trim();
  if (!trimmed && !title.trim()) return null;

  try {
    const resp = await fetch('/api/resolve-maps', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: trimmed, title }),
    });
    if (resp.ok) {
      const data = (await resp.json()) as {
        label?: string;
        address?: string;
        location?: LatLng | null;
        travelMode?: TravelMode | null;
      };
      if (data.label || data.location) {
        return {
          label: data.label || data.address || 'Destinazione Google Maps',
          address: data.address || data.label || '',
          location: data.location ?? undefined,
          travelMode: data.travelMode ?? undefined,
        };
      }
    }
  } catch {
    // Fall through to local parser
  }

  return parseLocalGoogleShare(trimmed, title);
}

/** Read incoming Android PWA Web Share Target parameters from /share?shared_... */
export function consumeIncomingPwaShare(): { title: string; text: string; url: string } | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const title = (params.get('shared_title') || '').trim();
    const text = (params.get('shared_text') || '').trim();
    const url = (params.get('shared_url') || '').trim();
    if (!title && !text && !url) return null;

    // Clean /share?... back to root so refreshing doesn't re-trigger
    window.history.replaceState({ screen: 'home' }, '', '/');
    return { title, text, url };
  } catch {
    return null;
  }
}

/** Push a destination from Smartphone to the paired Meta Ray-Ban Display glasses. */
export async function sendDestinationToGlasses(
  syncCode: string,
  payload: ParsedGoogleShare,
): Promise<{ ok: boolean; storage?: string; error?: string }> {
  const room = syncCode.trim().toUpperCase();
  if (room.length < 3) {
    return { ok: false, error: 'Imposta un Codice Sync (min. 3 caratteri) nelle Impostazioni.' };
  }

  try {
    const resp = await fetch('/api/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        room,
        label: payload.label,
        address: payload.address,
        location: payload.location ?? null,
        travelMode: payload.travelMode ?? null,
      }),
    });
    const data = (await resp.json()) as { ok?: boolean; storage?: string; error?: string };
    if (!resp.ok || !data.ok) {
      return { ok: false, error: data.error || 'Errore invio agli occhiali.' };
    }
    return { ok: true, storage: data.storage };
  } catch {
    return { ok: false, error: 'Server sync non raggiungibile.' };
  }
}

/**
 * Lightweight poller running on Meta Ray-Ban Display to receive destinations
 * shared from Google Maps on the paired Android smartphone.
 */
export class GlassesSyncPoller {
  private room = '';
  private timerId: number | null = null;
  private lastTimestamp = Date.now() - 8000;
  private lastCommandId = '';
  private inFlight = false;
  private onCommand: (cmd: IncomingSyncCommand) => void;

  constructor(onCommand: (cmd: IncomingSyncCommand) => void) {
    this.onCommand = onCommand;
  }

  public start(syncCode: string): void {
    const normalized = syncCode.trim().toUpperCase();
    if (normalized.length < 3) {
      this.stop();
      return;
    }
    if (this.room === normalized && this.timerId !== null) return;

    this.stop();
    this.room = normalized;
    this.lastTimestamp = Date.now() - 8000;
    this.timerId = window.setInterval(() => {
      void this.pollOnce();
    }, 2500);
    void this.pollOnce();
  }

  public stop(): void {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    this.room = '';
  }

  public markHandled(timestamp: number, id?: string): void {
    this.lastTimestamp = Math.max(this.lastTimestamp, timestamp);
    if (id) this.lastCommandId = id;
  }

  private async pollOnce(): Promise<void> {
    if (!this.room || this.inFlight || document.visibilityState === 'hidden') return;
    this.inFlight = true;
    try {
      const resp = await fetch(
        `/api/sync?room=${encodeURIComponent(this.room)}&after=${this.lastTimestamp}`,
        { cache: 'no-store' },
      );
      if (!resp.ok) return;
      const data = (await resp.json()) as {
        hasUpdate?: boolean;
        command?: IncomingSyncCommand | null;
      };
      if (data.hasUpdate && data.command && data.command.id !== this.lastCommandId) {
        this.lastCommandId = data.command.id;
        this.lastTimestamp = Math.max(this.lastTimestamp, data.command.timestamp);
        this.onCommand(data.command);
      }
    } catch {
      // Silent retry on next tick
    } finally {
      this.inFlight = false;
    }
  }
}
