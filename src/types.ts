export interface LatLng {
  lat: number;
  lng: number;
}

export type TravelMode = 'WALKING' | 'DRIVING' | 'BICYCLING' | 'TRANSIT';

export type ManeuverType =
  | 'DEPART'
  | 'STRAIGHT'
  | 'SLIGHT_LEFT'
  | 'SLIGHT_RIGHT'
  | 'TURN_LEFT'
  | 'TURN_RIGHT'
  | 'SHARP_LEFT'
  | 'SHARP_RIGHT'
  | 'UTURN_LEFT'
  | 'UTURN_RIGHT'
  | 'ROUNDABOUT_LEFT'
  | 'ROUNDABOUT_RIGHT'
  | 'MERGE'
  | 'ARRIVE';

export interface RouteStep {
  id: number;
  instruction: string;
  streetName: string;
  maneuver: ManeuverType;
  distanceMeters: number;
  durationSeconds: number;
  startLocation: LatLng;
  endLocation: LatLng;
  path: LatLng[];
}

export interface NavigationRoute {
  id: string;
  title: string;
  subtitle: string;
  originName: string;
  destinationName: string;
  travelMode: TravelMode;
  totalDistanceMeters: number;
  totalDurationSeconds: number;
  steps: RouteStep[];
  fullPath: LatLng[];
  source: 'google' | 'demo';
}

export interface SavedPlace {
  id: string;
  label: string;
  address: string;
  category: 'home' | 'work' | 'demo' | 'recent' | 'search';
  location?: LatLng;
  demoRouteId?: string;
}

export type AppScreen = 'home' | 'nav' | 'steps' | 'settings';

export type MapOrientation = 'heading-up' | 'north-up';

export type MapStyle = 'streets' | 'fast' | 'radar';

export interface AppSettings {
  googleApiKey: string;
  useDemoMode: boolean;
  voiceEnabled: boolean;
  mapOrientation: MapOrientation;
  mapStyle: MapStyle;
  travelMode: TravelMode;
  homeAddress: string;
  workAddress: string;
  syncCode: string;
}

export interface NavigationSnapshot {
  route: NavigationRoute;
  position: LatLng;
  headingDeg: number;
  headingSource: 'compass' | 'gps' | 'sim';
  speedMps: number;
  accuracyMeters: number | null;
  lastFixAt: number | null;
  activeStepIndex: number;
  distanceToNextManeuverMeters: number;
  remainingDistanceMeters: number;
  remainingDurationSeconds: number;
  progressRatio: number;
  offRoute: boolean;
  arrived: boolean;
  isSimulating: boolean;
  simPaused: boolean;
  simSpeedMultiplier: number;
}
