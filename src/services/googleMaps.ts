import type { LatLng, ManeuverType, NavigationRoute, RouteStep, SavedPlace, TravelMode } from '../types';
import { polylineLengthMeters, stripHtml } from './geo';

/* eslint-disable @typescript-eslint/no-explicit-any */
declare global {
  interface Window {
    google?: any;
  }
}

let loadedKey: string | null = null;
let loadPromise: Promise<any> | null = null;

/** Dynamically load the Google Maps JavaScript API with Routes & Places libraries. */
export function loadGoogleMapsApi(apiKey: string): Promise<any> {
  const trimmed = apiKey.trim();
  if (!trimmed) {
    return Promise.reject(new Error('Google Maps API Key mancante.'));
  }

  if (window.google?.maps && loadedKey === trimmed) {
    return Promise.resolve(window.google.maps);
  }

  if (loadPromise && loadedKey === trimmed) {
    return loadPromise;
  }

  loadedKey = trimmed;
  loadPromise = new Promise((resolve, reject) => {
    const existing = document.getElementById('gmaps-js-sdk');
    if (existing) {
      existing.remove();
      if (window.google?.maps) {
        delete window.google.maps;
      }
    }

    const callbackName = `__gmapsInit_${Date.now()}`;
    (window as any)[callbackName] = () => {
      delete (window as any)[callbackName];
      if (window.google?.maps) {
        resolve(window.google.maps);
      } else {
        reject(new Error('Google Maps SDK caricato ma oggetto maps non disponibile.'));
      }
    };

    const script = document.createElement('script');
    script.id = 'gmaps-js-sdk';
    script.async = true;
    script.defer = true;
    script.src =
      `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(trimmed)}` +
      `&v=weekly&language=it&libraries=routes,places&loading=async&callback=${callbackName}`;
    script.onerror = () => {
      delete (window as any)[callbackName];
      loadPromise = null;
      reject(new Error('Impossibile caricare Google Maps API. Verifica connessione e API Key.'));
    };
    document.head.appendChild(script);
  });

  return loadPromise;
}

/** Normalize Google maneuver strings (Routes API or DirectionsService) into our ManeuverType. */
export function normalizeManeuver(raw?: string | null, instructionText = ''): ManeuverType {
  const upper = (raw || '').toUpperCase().replace(/-/g, '_');
  const lowerInstr = instructionText.toLowerCase();

  if (upper.includes('ROUNDABOUT') && upper.includes('LEFT')) return 'ROUNDABOUT_LEFT';
  if (upper.includes('ROUNDABOUT')) return 'ROUNDABOUT_RIGHT';
  if (upper.includes('UTURN_LEFT')) return 'UTURN_LEFT';
  if (upper.includes('UTURN_RIGHT') || upper.includes('UTURN')) return 'UTURN_RIGHT';
  if (upper.includes('SHARP_LEFT')) return 'SHARP_LEFT';
  if (upper.includes('SHARP_RIGHT')) return 'SHARP_RIGHT';
  if (upper.includes('SLIGHT_LEFT') || upper.includes('KEEP_LEFT') || upper.includes('RAMP_LEFT') || upper.includes('FORK_LEFT')) {
    return 'SLIGHT_LEFT';
  }
  if (upper.includes('SLIGHT_RIGHT') || upper.includes('KEEP_RIGHT') || upper.includes('RAMP_RIGHT') || upper.includes('FORK_RIGHT')) {
    return 'SLIGHT_RIGHT';
  }
  if (upper.includes('LEFT')) return 'TURN_LEFT';
  if (upper.includes('RIGHT')) return 'TURN_RIGHT';
  if (upper.includes('MERGE')) return 'MERGE';
  if (upper.includes('DEPART')) return 'DEPART';
  if (upper.includes('STRAIGHT')) return 'STRAIGHT';

  // Fallback heuristics from Italian/English instruction text
  if (lowerInstr.includes('rotonda')) return 'ROUNDABOUT_RIGHT';
  if (lowerInstr.includes('inversione')) return 'UTURN_LEFT';
  if (lowerInstr.includes('leggermente a sinistra') || lowerInstr.includes('mantieni la sinistra')) return 'SLIGHT_LEFT';
  if (lowerInstr.includes('leggermente a destra') || lowerInstr.includes('mantieni la destra')) return 'SLIGHT_RIGHT';
  if (lowerInstr.includes('sinistra')) return 'TURN_LEFT';
  if (lowerInstr.includes('destra')) return 'TURN_RIGHT';
  return 'STRAIGHT';
}

function extractStreetName(instruction: string): string {
  const match = instruction.match(/(?:su|in|verso|lungo)\s+([^,.\n(]+)/i);
  if (match && match[1]) {
    return match[1].trim().slice(0, 48);
  }
  return instruction.slice(0, 48);
}

function toLatLng(pt: any): LatLng {
  if (!pt) return { lat: 0, lng: 0 };
  const lat = typeof pt.lat === 'function' ? pt.lat() : Number(pt.lat ?? pt.latitude ?? 0);
  const lng = typeof pt.lng === 'function' ? pt.lng() : Number(pt.lng ?? pt.longitude ?? 0);
  return { lat, lng };
}

/** Search destinations using Google Maps Places (New) with Geocoder fallback. */
export async function searchGooglePlaces(
  apiKey: string,
  query: string,
  biasCenter?: LatLng | null,
): Promise<SavedPlace[]> {
  const maps = await loadGoogleMapsApi(apiKey);
  const trimmed = query.trim();
  if (!trimmed) return [];

  // 1. Try modern Places library (Place.searchByText)
  try {
    if (typeof maps.importLibrary === 'function') {
      const placesLib = await maps.importLibrary('places');
      if (placesLib?.Place?.searchByText) {
        const req: any = {
          textQuery: trimmed,
          fields: ['id', 'displayName', 'formattedAddress', 'location'],
          language: 'it',
          maxResultCount: 5,
        };
        if (biasCenter) {
          req.locationBias = {
            center: biasCenter,
            radius: 15000,
          };
        }
        const { places } = await placesLib.Place.searchByText(req);
        if (Array.isArray(places) && places.length > 0) {
          return places.map((p: any, idx: number) => ({
            id: p.id || `place-${idx}`,
            label: p.displayName || trimmed,
            address: p.formattedAddress || '',
            category: 'search' as const,
            location: p.location ? toLatLng(p.location) : undefined,
          }));
        }
      }
    }
  } catch {
    // Fall through to Geocoder fallback
  }

  // 2. Fallback to Geocoder (works even with basic Maps JS key)
  if (maps.Geocoder) {
    const geocoder = new maps.Geocoder();
    const res = await geocoder.geocode({ address: trimmed });
    const results = res?.results ?? [];
    return results.slice(0, 5).map((r: any, idx: number) => ({
      id: r.place_id || `geo-${idx}`,
      label: r.address_components?.[0]?.long_name || trimmed,
      address: r.formatted_address || trimmed,
      category: 'search' as const,
      location: r.geometry?.location ? toLatLng(r.geometry.location) : undefined,
    }));
  }

  return [];
}

/** Compute turn-by-turn route via Google Maps JS Routes library with DirectionsService fallback. */
export async function computeGoogleRoute(
  apiKey: string,
  origin: LatLng | string,
  destination: LatLng | string,
  destinationLabel: string,
  travelMode: TravelMode,
): Promise<NavigationRoute> {
  const maps = await loadGoogleMapsApi(apiKey);

  // 1. Try modern Maps JS Routes library (Route.computeRoutes)
  try {
    if (typeof maps.importLibrary === 'function') {
      const routesLib = await maps.importLibrary('routes');
      if (routesLib?.Route?.computeRoutes) {
        const { routes } = await routesLib.Route.computeRoutes({
          origin,
          destination,
          travelMode,
          fields: ['legs', 'path', 'distanceMeters', 'durationMillis'],
        });

        const primary = routes?.[0];
        const leg = primary?.legs?.[0];
        if (primary && leg && Array.isArray(leg.steps) && leg.steps.length > 0) {
          const steps: RouteStep[] = leg.steps.map((s: any, idx: number) => {
            const rawInstr = s.instructions || s.navigationInstruction?.instructions || 'Prosegui';
            const instr = stripHtml(String(rawInstr));
            const rawPath: LatLng[] = Array.isArray(s.path)
              ? s.path.map(toLatLng)
              : [toLatLng(s.startLocation), toLatLng(s.endLocation)];
            const safePath = rawPath.length >= 2 ? rawPath : [toLatLng(s.startLocation), toLatLng(s.endLocation)];
            return {
              id: idx,
              instruction: instr,
              streetName: extractStreetName(instr),
              maneuver: normalizeManeuver(s.maneuver || s.navigationInstruction?.maneuver, instr),
              distanceMeters: Number(s.distanceMeters ?? polylineLengthMeters(safePath)),
              durationSeconds: Math.max(1, Math.round(Number(s.staticDurationMillis ?? s.durationMillis ?? 30000) / 1000)),
              startLocation: safePath[0],
              endLocation: safePath[safePath.length - 1],
              path: safePath,
            };
          });

          const lastPt = steps[steps.length - 1].endLocation;
          steps.push({
            id: steps.length,
            instruction: `Sei arrivato a ${destinationLabel}`,
            streetName: destinationLabel,
            maneuver: 'ARRIVE',
            distanceMeters: 0,
            durationSeconds: 0,
            startLocation: lastPt,
            endLocation: lastPt,
            path: [lastPt],
          });

          const fullPath: LatLng[] = Array.isArray(primary.path) && primary.path.length >= 2
            ? primary.path.map(toLatLng)
            : steps.flatMap((s) => s.path);

          return {
            id: `google-${Date.now()}`,
            title: destinationLabel,
            subtitle: 'Google Maps Live',
            originName: typeof origin === 'string' ? origin : 'Posizione attuale',
            destinationName: destinationLabel,
            travelMode,
            totalDistanceMeters: Number(primary.distanceMeters ?? polylineLengthMeters(fullPath)),
            totalDurationSeconds: Math.max(60, Math.round(Number(primary.durationMillis ?? 600000) / 1000)),
            steps,
            fullPath,
            source: 'google',
          };
        }
      }
    }
  } catch {
    // Fallback to DirectionsService below
  }

  // 2. Fallback to DirectionsService (Legacy)
  if (!maps.DirectionsService) {
    throw new Error('Abilita Routes API o Directions API nel progetto Google Cloud.');
  }

  const service = new maps.DirectionsService();
  const result = await new Promise<any>((resolve, reject) => {
    service.route(
      {
        origin,
        destination,
        travelMode: maps.TravelMode?.[travelMode] ?? travelMode,
        unitSystem: maps.UnitSystem?.METRIC,
      },
      (response: any, status: string) => {
        if (status === 'OK' && response?.routes?.[0]) {
          resolve(response);
        } else {
          reject(new Error(`Google Maps ha restituito errore: ${status}`));
        }
      },
    );
  });

  const route = result.routes[0];
  const leg = route.legs[0];
  const steps: RouteStep[] = (leg.steps || []).map((s: any, idx: number) => {
    const instr = stripHtml(s.instructions || 'Prosegui');
    const stepPath: LatLng[] = Array.isArray(s.path) && s.path.length >= 2
      ? s.path.map(toLatLng)
      : [toLatLng(s.start_location), toLatLng(s.end_location)];
    return {
      id: idx,
      instruction: instr,
      streetName: extractStreetName(instr),
      maneuver: normalizeManeuver(s.maneuver, instr),
      distanceMeters: Number(s.distance?.value ?? polylineLengthMeters(stepPath)),
      durationSeconds: Number(s.duration?.value ?? 30),
      startLocation: stepPath[0],
      endLocation: stepPath[stepPath.length - 1],
      path: stepPath,
    };
  });

  const endLoc = toLatLng(leg.end_location);
  steps.push({
    id: steps.length,
    instruction: `Sei arrivato a ${destinationLabel}`,
    streetName: destinationLabel,
    maneuver: 'ARRIVE',
    distanceMeters: 0,
    durationSeconds: 0,
    startLocation: endLoc,
    endLocation: endLoc,
    path: [endLoc],
  });

  const fullPath: LatLng[] = Array.isArray(route.overview_path) && route.overview_path.length >= 2
    ? route.overview_path.map(toLatLng)
    : steps.flatMap((s) => s.path);

  return {
    id: `google-dir-${Date.now()}`,
    title: destinationLabel,
    subtitle: 'Google Maps Live',
    originName: leg.start_address || 'Posizione attuale',
    destinationName: destinationLabel,
    travelMode,
    totalDistanceMeters: Number(leg.distance?.value ?? polylineLengthMeters(fullPath)),
    totalDurationSeconds: Number(leg.duration?.value ?? 600),
    steps,
    fullPath,
    source: 'google',
  };
}
