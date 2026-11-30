import type { LatLng, NavigationRoute, RouteStep, SavedPlace, TravelMode } from '../types';
import { polylineLengthMeters } from '../services/geo';

function buildRoute(
  id: string,
  title: string,
  subtitle: string,
  originName: string,
  destinationName: string,
  travelMode: TravelMode,
  speedMps: number,
  rawSteps: Array<{
    instruction: string;
    streetName: string;
    maneuver: RouteStep['maneuver'];
    path: LatLng[];
  }>,
): NavigationRoute {
  const steps: RouteStep[] = [];
  const fullPath: LatLng[] = [];

  rawSteps.forEach((raw, index) => {
    const dist = Math.max(12, Math.round(polylineLengthMeters(raw.path)));
    const duration = Math.max(6, Math.round(dist / speedMps));
    steps.push({
      id: index,
      instruction: raw.instruction,
      streetName: raw.streetName,
      maneuver: raw.maneuver,
      distanceMeters: dist,
      durationSeconds: duration,
      startLocation: raw.path[0],
      endLocation: raw.path[raw.path.length - 1],
      path: raw.path,
    });
    raw.path.forEach((pt, ptIdx) => {
      if (index > 0 && ptIdx === 0) return;
      fullPath.push(pt);
    });
  });

  const totalDistanceMeters = steps.reduce((sum, s) => sum + s.distanceMeters, 0);
  const totalDurationSeconds = steps.reduce((sum, s) => sum + s.durationSeconds, 0);

  return {
    id,
    title,
    subtitle,
    originName,
    destinationName,
    travelMode,
    totalDistanceMeters,
    totalDurationSeconds,
    steps,
    fullPath,
    source: 'demo',
  };
}

/** Realistic Italian demo routes with authentic GPS coordinates. */
export const DEMO_ROUTES: Record<string, NavigationRoute> = {
  'milano-duomo-castello': buildRoute(
    'milano-duomo-castello',
    'Castello Sforzesco',
    'Da Piazza del Duomo · Milano',
    'Piazza del Duomo, Milano',
    'Castello Sforzesco, Milano',
    'WALKING',
    1.35,
    [
      {
        instruction: 'Prosegui verso ovest in Piazza del Duomo',
        streetName: 'Piazza del Duomo',
        maneuver: 'DEPART',
        path: [
          { lat: 45.46421, lng: 9.19005 },
          { lat: 45.46429, lng: 9.18895 },
          { lat: 45.46437, lng: 9.18812 },
        ],
      },
      {
        instruction: 'Svolta a destra su Via Orefici',
        streetName: 'Via Orefici',
        maneuver: 'TURN_RIGHT',
        path: [
          { lat: 45.46437, lng: 9.18812 },
          { lat: 45.46485, lng: 9.18722 },
          { lat: 45.46539, lng: 9.18625 },
        ],
      },
      {
        instruction: 'Continua dritto su Via Dante',
        streetName: 'Via Dante',
        maneuver: 'STRAIGHT',
        path: [
          { lat: 45.46539, lng: 9.18625 },
          { lat: 45.46632, lng: 9.18468 },
          { lat: 45.46735, lng: 9.18298 },
          { lat: 45.46822, lng: 9.18155 },
        ],
      },
      {
        instruction: 'Alla rotonda prendi la 2ª uscita su Largo Cairoli',
        streetName: 'Largo Cairoli',
        maneuver: 'ROUNDABOUT_RIGHT',
        path: [
          { lat: 45.46822, lng: 9.18155 },
          { lat: 45.46868, lng: 9.18118 },
          { lat: 45.46905, lng: 9.18065 },
        ],
      },
      {
        instruction: 'Prosegui verso la Torre del Filarete',
        streetName: 'Piazza Castello',
        maneuver: 'SLIGHT_LEFT',
        path: [
          { lat: 45.46905, lng: 9.18065 },
          { lat: 45.46978, lng: 9.17992 },
          { lat: 45.47048, lng: 9.17935 },
        ],
      },
      {
        instruction: 'Sei arrivato al Castello Sforzesco',
        streetName: 'Castello Sforzesco',
        maneuver: 'ARRIVE',
        path: [
          { lat: 45.47048, lng: 9.17935 },
          { lat: 45.47065, lng: 9.17918 },
        ],
      },
    ],
  ),

  'roma-colosseo-venezia': buildRoute(
    'roma-colosseo-venezia',
    'Piazza Venezia',
    'Dal Colosseo · Roma',
    'Colosseo, Roma',
    'Piazza Venezia, Roma',
    'WALKING',
    1.35,
    [
      {
        instruction: 'Procedi verso nord-ovest su Piazzale del Colosseo',
        streetName: 'Piazzale del Colosseo',
        maneuver: 'DEPART',
        path: [
          { lat: 41.89021, lng: 12.49223 },
          { lat: 41.89092, lng: 12.49142 },
          { lat: 41.89158, lng: 12.49065 },
        ],
      },
      {
        instruction: 'Mantieni la sinistra su Via dei Fori Imperiali',
        streetName: 'Via dei Fori Imperiali',
        maneuver: 'SLIGHT_LEFT',
        path: [
          { lat: 41.89158, lng: 12.49065 },
          { lat: 41.89265, lng: 12.48895 },
          { lat: 41.89382, lng: 12.48692 },
          { lat: 41.89485, lng: 12.48512 },
        ],
      },
      {
        instruction: 'Svolta leggermente a destra verso Piazza della Madonna di Loreto',
        streetName: 'Piazza Madonna di Loreto',
        maneuver: 'SLIGHT_RIGHT',
        path: [
          { lat: 41.89485, lng: 12.48512 },
          { lat: 41.89558, lng: 12.48418 },
        ],
      },
      {
        instruction: 'Svolta a sinistra su Piazza Venezia',
        streetName: 'Piazza Venezia',
        maneuver: 'TURN_LEFT',
        path: [
          { lat: 41.89558, lng: 12.48418 },
          { lat: 41.89578, lng: 12.48312 },
          { lat: 41.89575, lng: 12.48232 },
        ],
      },
      {
        instruction: 'Destinazione raggiunta: Piazza Venezia',
        streetName: 'Piazza Venezia',
        maneuver: 'ARRIVE',
        path: [
          { lat: 41.89575, lng: 12.48232 },
          { lat: 41.89572, lng: 12.48212 },
        ],
      },
    ],
  ),

  'milano-centrale-brera': buildRoute(
    'milano-centrale-brera',
    'Pinacoteca di Brera',
    'Da Stazione Centrale · Auto / Bici',
    'Stazione Centrale, Milano',
    'Pinacoteca di Brera, Milano',
    'DRIVING',
    6.8,
    [
      {
        instruction: 'Parti verso sud-ovest su Piazza Duca d’Aosta',
        streetName: 'Piazza Duca d’Aosta',
        maneuver: 'DEPART',
        path: [
          { lat: 45.48588, lng: 9.20415 },
          { lat: 45.48452, lng: 9.20282 },
          { lat: 45.48318, lng: 9.20148 },
        ],
      },
      {
        instruction: 'Continua su Via Vittor Pisani fino a Piazza della Repubblica',
        streetName: 'Via Vittor Pisani',
        maneuver: 'STRAIGHT',
        path: [
          { lat: 45.48318, lng: 9.20148 },
          { lat: 45.48125, lng: 9.19942 },
          { lat: 45.47912, lng: 9.19721 },
        ],
      },
      {
        instruction: 'Alla rotonda prendi la 1ª uscita su Viale della Liberazione',
        streetName: 'Viale della Liberazione',
        maneuver: 'ROUNDABOUT_RIGHT',
        path: [
          { lat: 45.47912, lng: 9.19721 },
          { lat: 45.47965, lng: 9.19562 },
          { lat: 45.48018, lng: 9.19392 },
        ],
      },
      {
        instruction: 'Svolta a sinistra su Via Melchiorre Gioia',
        streetName: 'Via Melchiorre Gioia',
        maneuver: 'TURN_LEFT',
        path: [
          { lat: 45.48018, lng: 9.19392 },
          { lat: 45.47842, lng: 9.19242 },
          { lat: 45.47655, lng: 9.19085 },
        ],
      },
      {
        instruction: 'Svolta a destra su Via Solferino',
        streetName: 'Via Solferino',
        maneuver: 'TURN_RIGHT',
        path: [
          { lat: 45.47655, lng: 9.19085 },
          { lat: 45.47542, lng: 9.18928 },
          { lat: 45.47412, lng: 9.18815 },
        ],
      },
      {
        instruction: 'Svolta a sinistra su Via Brera',
        streetName: 'Via Brera',
        maneuver: 'TURN_LEFT',
        path: [
          { lat: 45.47412, lng: 9.18815 },
          { lat: 45.47292, lng: 9.18792 },
          { lat: 45.47202, lng: 9.18785 },
        ],
      },
      {
        instruction: 'Sei arrivato alla Pinacoteca di Brera',
        streetName: 'Via Brera, 28',
        maneuver: 'ARRIVE',
        path: [
          { lat: 45.47202, lng: 9.18785 },
          { lat: 45.47192, lng: 9.18782 },
        ],
      },
    ],
  ),
};

export const DEMO_PLACES: SavedPlace[] = [
  {
    id: 'demo-castello',
    label: 'Castello Sforzesco',
    address: 'Demo GPS · Duomo → Castello (Milano)',
    category: 'demo',
    demoRouteId: 'milano-duomo-castello',
  },
  {
    id: 'demo-venezia',
    label: 'Piazza Venezia',
    address: 'Demo GPS · Colosseo → Venezia (Roma)',
    category: 'demo',
    demoRouteId: 'roma-colosseo-venezia',
  },
  {
    id: 'demo-brera',
    label: 'Pinacoteca di Brera',
    address: 'Demo GPS · Centrale → Brera (Auto)',
    category: 'demo',
    demoRouteId: 'milano-centrale-brera',
  },
];

export function cloneDemoRouteWithMode(routeId: string, travelMode: TravelMode): NavigationRoute {
  const base = DEMO_ROUTES[routeId] ?? DEMO_ROUTES['milano-duomo-castello'];
  const speedMap: Record<TravelMode, number> = {
    WALKING: 1.35,
    BICYCLING: 4.5,
    DRIVING: 8.5,
    TRANSIT: 5.5,
  };
  const speed = speedMap[travelMode];
  const steps = base.steps.map((step) => ({
    ...step,
    durationSeconds: Math.max(5, Math.round(step.distanceMeters / speed)),
  }));
  const totalDurationSeconds = steps.reduce((sum, s) => sum + s.durationSeconds, 0);
  return {
    ...base,
    travelMode,
    steps,
    totalDurationSeconds,
  };
}
