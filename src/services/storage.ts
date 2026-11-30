import type { AppSettings, SavedPlace } from '../types';

const SETTINGS_KEY = 'mrbd_maps_hud_settings_v1';
const RECENTS_KEY = 'mrbd_maps_hud_recents_v1';

const ENV_API_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '').trim();

function generateSyncCode(): string {
  const digits = Math.floor(100 + Math.random() * 900);
  return `HUD${digits}`;
}

export const DEFAULT_SETTINGS: AppSettings = {
  googleApiKey: ENV_API_KEY,
  useDemoMode: ENV_API_KEY.length <= 10,
  voiceEnabled: true,
  mapOrientation: 'heading-up',
  mapStyle: 'streets',
  travelMode: 'WALKING',
  homeAddress: 'Piazza del Duomo, Milano',
  workAddress: 'Porta Nuova, Milano',
  syncCode: '',
};

export interface LoadedSettingsResult {
  settings: AppSettings;
  importedFromUrl: boolean;
}

/**
 * Loads settings from localStorage and checks URL hash/query (#key=...&room=...)
 * so wearers can pass their API Key + Sync Code from smartphone to Meta Ray-Ban Display
 * without typing them on the glasses.
 */
export function loadSettingsWithBootstrap(): LoadedSettingsResult {
  let settings: AppSettings = { ...DEFAULT_SETTINGS };
  let needsSave = false;

  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AppSettings>;
      settings = {
        ...DEFAULT_SETTINGS,
        ...parsed,
      };
      if (!settings.googleApiKey && ENV_API_KEY.length > 10) {
        settings.googleApiKey = ENV_API_KEY;
        settings.useDemoMode = false;
      }
    }
  } catch {
    settings = { ...DEFAULT_SETTINGS };
  }

  if (!settings.syncCode || settings.syncCode.trim().length < 3) {
    settings.syncCode = generateSyncCode();
    needsSave = true;
  }

  let importedFromUrl = false;
  try {
    const hashStr = window.location.hash.startsWith('#')
      ? window.location.hash.slice(1)
      : '';
    const hashParams = new URLSearchParams(hashStr);
    const searchParams = new URLSearchParams(window.location.search);

    const urlKey = (
      hashParams.get('key') ||
      hashParams.get('apikey') ||
      searchParams.get('key') ||
      searchParams.get('apikey') ||
      ''
    ).trim();

    const urlRoom = (hashParams.get('room') || searchParams.get('room') || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, '');

    const urlHome = (hashParams.get('home') || searchParams.get('home') || '').trim();
    const urlWork = (hashParams.get('work') || searchParams.get('work') || '').trim();

    if (urlKey.length > 10) {
      settings.googleApiKey = urlKey;
      settings.useDemoMode = false;
      importedFromUrl = true;
    }
    if (urlRoom.length >= 3) {
      settings.syncCode = urlRoom;
      importedFromUrl = true;
    }
    if (urlHome) {
      settings.homeAddress = urlHome;
      importedFromUrl = true;
    }
    if (urlWork) {
      settings.workAddress = urlWork;
      importedFromUrl = true;
    }

    if (importedFromUrl) {
      saveSettings(settings);
      // Only clean hash/key params (preserve /share?shared_... if present)
      if (!searchParams.has('shared_text') && !searchParams.has('shared_url') && !searchParams.has('shared_title')) {
        const cleanUrl = `${window.location.origin}${window.location.pathname}`;
        window.history.replaceState({ screen: 'home' }, '', cleanUrl);
      }
    } else if (needsSave) {
      saveSettings(settings);
    }
  } catch {
    if (needsSave) saveSettings(settings);
  }

  return { settings, importedFromUrl };
}

export function loadSettings(): AppSettings {
  return loadSettingsWithBootstrap().settings;
}

export function buildGlassesLaunchUrl(settings: AppSettings): string {
  const base = `${window.location.origin}/`;
  const params = new URLSearchParams();
  if (settings.googleApiKey.trim()) {
    params.set('key', settings.googleApiKey.trim());
  }
  if (settings.syncCode.trim().length >= 3) {
    params.set('room', settings.syncCode.trim().toUpperCase());
  }
  if (settings.homeAddress.trim() && settings.homeAddress !== DEFAULT_SETTINGS.homeAddress) {
    params.set('home', settings.homeAddress.trim());
  }
  if (settings.workAddress.trim() && settings.workAddress !== DEFAULT_SETTINGS.workAddress) {
    params.set('work', settings.workAddress.trim());
  }
  const qs = params.toString();
  return qs ? `${base}#${qs}` : base;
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
