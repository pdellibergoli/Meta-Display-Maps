import type { AppSettings, SavedPlace } from '../types';

const SETTINGS_KEY = 'mrbd_maps_hud_settings_v1';
const RECENTS_KEY = 'mrbd_maps_hud_recents_v1';

export const DEFAULT_SETTINGS: AppSettings = {
  googleApiKey: '',
  useDemoMode: true,
  voiceEnabled: true,
  mapOrientation: 'heading-up',
  travelMode: 'WALKING',
  homeAddress: 'Piazza del Duomo, Milano',
  workAddress: 'Porta Nuova, Milano',
};

export function loadSettings(): AppSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: AppSettings): void {
  try {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore quota errors
  }
}

export function loadRecents(): SavedPlace[] {
  try {
    const raw = window.localStorage.getItem(RECENTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SavedPlace[];
    return Array.isArray(parsed) ? parsed.slice(0, 4) : [];
  } catch {
    return [];
  }
}

export function addRecentPlace(place: SavedPlace): SavedPlace[] {
  const existing = loadRecents().filter((p) => p.label !== place.label);
  const updated: SavedPlace[] = [
    { ...place, category: 'recent' as const },
    ...existing,
  ].slice(0, 4);
  try {
    window.localStorage.setItem(RECENTS_KEY, JSON.stringify(updated));
  } catch {
    // Ignore quota errors
  }
  return updated;
}
