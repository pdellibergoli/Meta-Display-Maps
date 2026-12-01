import './styles/hud.css';
import type {
  AppScreen,
  AppSettings,
  LatLng,
  NavigationRoute,
  NavigationSnapshot,
  SavedPlace,
  TravelMode,
} from './types';
import { DEMO_PLACES, cloneDemoRouteWithMode } from './data/demoRoutes';
import { getManeuverSvg, getTravelModeIcon, getTravelModeLabel } from './components/maneuverIcons';
import { GoogleMapHudRenderer } from './components/googleMapHud';
import { HudMiniMapRenderer } from './components/miniMap';
import { formatDistance, formatDuration, formatEta } from './services/geo';
import { computeGoogleRoute, loadGoogleMapsApi, searchGooglePlaces } from './services/googleMaps';
import { NavigationEngine } from './services/navigationEngine';
import { WearablesSensors, registerWebMcpTools } from './services/sensors';
import {
  GlassesSyncPoller,
  consumeIncomingPwaShare,
  looksLikeGoogleMapsShare,
  resolveSharedGoogleMaps,
  sendDestinationToGlasses,
  type IncomingSyncCommand,
} from './services/shareSync';
import {
  attachHudKeyboardNavigation,
  focusInitialControl,
  moveSpatialFocus,
} from './services/spatialNav';
import {
  addRecentPlace,
  buildGlassesLaunchUrl,
  loadRecents,
  loadSettingsWithBootstrap,
  saveSettings,
} from './services/storage';

const TRAVEL_MODES: TravelMode[] = ['WALKING', 'DRIVING', 'BICYCLING', 'TRANSIT'];

class MetaMapsHudApp {
  private root: HTMLElement;
  private shellEl!: HTMLElement;
  private stageEl!: HTMLElement;
  private hudEl!: HTMLElement;
  private toastEl!: HTMLElement;
  private simSidebarEl!: HTMLElement;

  private settings: AppSettings;
  private importedKeyFromUrl = false;
  private recents: SavedPlace[] = loadRecents();
  private screen: AppScreen = 'home';
  private searchQuery = '';
  private searchResults: SavedPlace[] = [];
  private isSearching = false;
  private isRouting = false;
  private previewBackdrop: 'black' | 'daylight' | 'night' = 'night';
  private pureGlassesMode = false;
  private sharedBanner: { label: string; address: string; status: string } | null = null;

  private sensors: WearablesSensors;
  private navEngine: NavigationEngine;
  private syncPoller: GlassesSyncPoller;
  private latestSnapshot: NavigationSnapshot | null = null;
  private miniMap: HudMiniMapRenderer | null = null;
  private googleMapHud: GoogleMapHudRenderer | null = null;
  private toastTimer: number | null = null;
  private webMcpController: AbortController | null = null;

  // Live HUD DOM references + dirty-check cache for zero-flicker 30fps updates
  private navDom: {
    maneuverCard?: HTMLElement;
    maneuverArrow?: HTMLElement;
    maneuverDistance?: HTMLElement;
    maneuverInstruction?: HTMLElement;
    thenStrip?: HTMLElement;
    thenText?: HTMLElement;
    offRouteBadge?: HTMLElement;
    etaTime?: HTMLElement;
    etaMeta?: HTMLElement;
    orientBtn?: HTMLButtonElement;
    voiceBtn?: HTMLButtonElement;
    lastManeuver?: string;
    lastDistanceHtml?: string;
    lastInstruction?: string;
    lastThen?: string;
    lastBadge?: string;
    lastBadgeWarn?: boolean;
    lastEtaTime?: string;
    lastEtaMeta?: string;
  } = {};

  constructor(root: HTMLElement) {
    this.root = root;
    const incomingShare = consumeIncomingPwaShare();
    const boot = loadSettingsWithBootstrap();
    this.settings = boot.settings;
    this.importedKeyFromUrl = boot.importedFromUrl;

    this.sensors = new WearablesSensors(() => {
      this.updateSensorStatusInPlace();
    });

    this.navEngine = new NavigationEngine({
      onUpdate: (snapshot) => {
        this.latestSnapshot = snapshot;
        if (this.screen === 'nav') {
          this.updateNavHudFrame(snapshot);
        }
        this.updateSimControls();
      },
      onVoiceCue: (text, dedupKey) => {
        this.sensors.speak(text, dedupKey, this.settings.voiceEnabled);
      },
      onOffRoute: (pos) => {
        void this.handleAutoReroute(pos);
      },
    });

    this.syncPoller = new GlassesSyncPoller((cmd) => {
      void this.handleIncomingGlassesCommand(cmd);
    });

    this.mountShell();
    this.setupHistoryAndInput();
    this.setupWebMcp();
    this.renderScreen(true);

    if (this.importedKeyFromUrl) {
      this.showToast(`Config importata · Sync ${this.settings.syncCode}`);
    }

    // Register lightweight Service Worker for Android PWA Web Share Target
    if ('serviceWorker' in navigator && window.location.protocol === 'https:') {
      navigator.serviceWorker.register('/sw.js').catch(() => {
        // Non-critical if SW registration is unavailable
      });
    }

    // Start background GPS watch silently if already live-capable
    if (!this.settings.useDemoMode && this.settings.googleApiKey) {
      this.startLiveSensors();
    }

    // Start live sync listener for paired phone <-> glasses handoff
    this.syncPoller.start(this.settings.syncCode);

    // Process incoming Android Google Maps Share Target if opened via /share
    if (incomingShare) {
      void this.handleIncomingPwaShare(incomingShare);
    }
  }

  private mountShell(): void {
    this.root.innerHTML = `
      <div class="shell" id="app-shell">
        <main class="glasses-stage bg-${this.previewBackdrop}" id="glasses-stage" aria-label="Display Meta Ray-Ban 600x600">
          <div class="world-backdrop" aria-hidden="true"></div>
          <section class="hud-viewport" id="hud-viewport"></section>
          <div class="hud-toast" id="hud-toast" role="status" aria-live="polite"></div>
        </main>
        <aside class="sim-sidebar" id="sim-sidebar" aria-label="Simulatore Desktop Meta Ray-Ban Display"></aside>
      </div>
    `;

    this.shellEl = document.getElementById('app-shell')!;
    this.stageEl = document.getElementById('glasses-stage')!;
    this.hudEl = document.getElementById('hud-viewport')!;
    this.toastEl = document.getElementById('hud-toast')!;
    this.simSidebarEl = document.getElementById('sim-sidebar')!;

    this.renderSimSidebar();
  }

  private setupHistoryAndInput(): void {
    try {
      window.history.replaceState({ screen: 'home' }, '');
    } catch {
      // Ignore in restricted sandboxed iframe previews
    }

    window.addEventListener('popstate', (event) => {
      const next = (event.state?.screen as AppScreen | undefined) ?? 'home';
      this.applyScreen(next, false);
    });

    attachHudKeyboardNavigation(this.hudEl, () => this.goBack());
  }

  private setupWebMcp(): void {
    this.webMcpController = registerWebMcpTools({
      navigateTo: async (destination: string) => {
        await this.navigateToQuery(destination);
        return `Navigazione avviata verso ${destination}`;
      },
      stopNavigation: () => {
        this.endNavigation();
        return 'Navigazione terminata';
      },
      toggleVoice: () => {
        this.toggleVoice();
        return this.settings.voiceEnabled ? 'Guida vocale attivata' : 'Guida vocale disattivata';
      },
      toggleOrientation: () => {
        this.toggleMapOrientation();
        return this.settings.mapOrientation === 'heading-up'
          ? 'Mappa orientata con bussola'
          : 'Mappa orientata a nord';
      },
    });

    window.addEventListener('beforeunload', () => {
      this.webMcpController?.abort();
      this.syncPoller.stop();
      this.sensors.destroy();
      this.navEngine.stop();
    });
  }

  private navigateScreen(next: AppScreen): void {
    if (this.screen === next) return;
    try {
      window.history.pushState({ screen: next }, '');
    } catch {
      // Sandboxed preview fallback
    }
    this.applyScreen(next, true);
  }

  private goBack(): void {
    if (this.screen === 'steps') {
      this.applyScreen('nav', true);
      return;
    }
    if (this.screen === 'settings') {
      this.applyScreen(this.navEngine.isActive() ? 'nav' : 'home', true);
      return;
    }
    if (this.screen === 'nav') {
      this.endNavigation();
    }
  }

  private applyScreen(next: AppScreen, resetFocus: boolean): void {
    this.screen = next;
    this.renderScreen(resetFocus);
  }

  private showToast(message: string): void {
    this.toastEl.textContent = message;
    this.toastEl.classList.add('is-visible');
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
    }
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.remove('is-visible');
    }, 2800);
  }

  private startLiveSensors(): void {
    this.sensors.startGps((reading) => {
      this.navEngine.updateLiveGps(
        reading.position,
        reading.accuracyMeters,
        reading.headingDeg,
        reading.speedMps,
      );
    });
  }

  private async enableCompassSensor(): Promise<void> {
    const ok = await this.sensors.startCompass((reading) => {
      this.navEngine.updateCompassHeading(reading.headingDeg);
    });
    if (ok) {
      this.showToast('Bussola attiva sugli occhiali');
    } else {
      this.showToast('Bussola non disponibile su questo dispositivo');
    }
    this.updateSensorStatusInPlace();
  }

  private updateSensorStatusInPlace(): void {
    const liveReady = this.isLiveGoogleReady();
    const dot = document.getElementById('home-status-dot');
    const label = document.getElementById('home-status-label');
    if (dot && label) {
      dot.className = `status-dot ${
        liveReady ? (this.sensors.gpsStatus === 'denied' ? 'status-dot--warn' : '') : 'status-dot--demo'
      }`;
      label.textContent = liveReady
        ? this.sensors.gpsStatus === 'active'
          ? 'Google Maps · GPS'
          : 'Google Maps Live'
        : 'Demo GPS';
    }

    const compassBtn = document.getElementById('btn-enable-compass');
    if (compassBtn) {
      const active = this.sensors.compassStatus === 'active';
      compassBtn.classList.toggle('hud-btn--active', active);
      compassBtn.textContent = active ? 'Bussola Attiva' : 'Attiva Bussola';
    }

    const diag = document.getElementById('settings-diagnostics-text');
    if (diag) {
      diag.textContent = `GPS: ${this.sensors.gpsStatus} · Bussola: ${this.sensors.compassStatus} · WebMCP: ${
        'modelContext' in document ? 'supportato' : 'fallback UI'
      }`;
    }
  }

  private isLiveGoogleReady(): boolean {
    return !this.settings.useDemoMode && this.settings.googleApiKey.trim().length > 10;
  }

  private toggleVoice(): void {
    this.settings.voiceEnabled = !this.settings.voiceEnabled;
    saveSettings(this.settings);
    if (this.navDom.voiceBtn) {
      this.navDom.voiceBtn.classList.toggle('hud-btn--active', this.settings.voiceEnabled);
      this.navDom.voiceBtn.textContent = this.settings.voiceEnabled ? 'Voce ON' : 'Muto';
    }
    this.showToast(this.settings.voiceEnabled ? 'Guida vocale attiva' : 'Audio silenziato');
  }

  private toggleMapOrientation(): void {
    this.settings.mapOrientation =
      this.settings.mapOrientation === 'heading-up' ? 'north-up' : 'heading-up';
    saveSettings(this.settings);
    if (this.navDom.orientBtn) {
      this.navDom.orientBtn.textContent =
        this.settings.mapOrientation === 'heading-up' ? 'Bussola' : 'Nord';
    }
    if (this.latestSnapshot) {
      if (this.googleMapHud) {
        this.googleMapHud.update(this.latestSnapshot, this.settings.mapOrientation);
      } else if (this.miniMap) {
        this.miniMap.render(
          this.latestSnapshot,
          this.settings.mapOrientation,
          performance.now(),
          this.settings.mapStyle,
        );
      }
    }
  }

  private async handleIncomingPwaShare(share: {
    title: string;
    text: string;
    url: string;
  }): Promise<void> {
    const raw = [share.text, share.url].filter(Boolean).join(' ').trim();
    this.sharedBanner = {
      label: share.title || 'Link Google Maps condiviso',
      address: 'Risoluzione link e invio agli occhiali…',
      status: 'invio',
    };
    this.renderScreen(false);

    const parsed = await resolveSharedGoogleMaps(raw, share.title);
    if (!parsed) {
      this.sharedBanner = {
        label: 'Link non riconosciuto',
        address: 'Condividi un luogo o un percorso da Google Maps',
        status: 'errore',
      };
      this.showToast('Impossibile leggere il link condiviso');
      this.renderScreen(false);
      return;
    }

    if (parsed.travelMode) {
      this.settings.travelMode = parsed.travelMode;
      saveSettings(this.settings);
    }

    const place: SavedPlace = {
      id: `shared-${Date.now()}`,
      label: parsed.label,
      address: parsed.address,
      category: 'search',
      location: parsed.location,
    };
    this.searchResults = [place];

    // Push live to paired Meta Ray-Ban Display glasses
    const sent = await sendDestinationToGlasses(this.settings.syncCode, {
      label: parsed.label,
      address: parsed.address,
      location: parsed.location,
      travelMode: parsed.travelMode ?? this.settings.travelMode,
    });

    if (sent.ok) {
      this.syncPoller.markHandled(Date.now() + 2000);
      this.sharedBanner = {
        label: parsed.label,
        address: `Inviato agli occhiali (Codice ${this.settings.syncCode})`,
        status: 'inviato',
      };
      this.showToast(`Inviato agli occhiali: ${parsed.label}`);
    } else {
      this.sharedBanner = {
        label: parsed.label,
        address: sent.error || 'Pronto: tocca per avviare qui',
        status: 'locale',
      };
      this.showToast(sent.error || 'Link pronto');
    }
    this.renderScreen(false);
  }

  private async handleIncomingGlassesCommand(cmd: IncomingSyncCommand): Promise<void> {
    if (cmd.travelMode) {
      this.settings.travelMode = cmd.travelMode;
      saveSettings(this.settings);
    }

    const place: SavedPlace = {
      id: `sync-${cmd.id}`,
      label: cmd.label,
      address: cmd.address || cmd.label,
      category: 'search',
      location: cmd.location ?? undefined,
    };

    this.showToast(`Dal telefono: ${cmd.label}`);
    this.sensors.speak(`Nuova destinazione ricevuta: ${cmd.label}`, `sync-${cmd.id}`, this.settings.voiceEnabled);
    await this.startPlaceNavigation(place);
  }

  private async sendPlaceToGlasses(place: SavedPlace): Promise<void> {
    this.showToast(`Invio "${place.label}" agli occhiali…`);
    const res = await sendDestinationToGlasses(this.settings.syncCode, {
      label: place.label,
      address: place.address,
      location: place.location,
      travelMode: this.settings.travelMode,
    });
    if (res.ok) {
      this.syncPoller.markHandled(Date.now() + 2000);
      this.showToast(`Inviato agli occhiali (${this.settings.syncCode})!`);
    } else {
      this.showToast(res.error || 'Errore invio agli occhiali');
    }
  }

  private async handleSearchSubmit(query: string): Promise<void> {
    const trimmed = query.trim();
    this.searchQuery = trimmed;
    if (!trimmed) {
      this.searchResults = [];
      this.sharedBanner = null;
      this.renderScreen(false);
      return;
    }

    // Detect pasted Google Maps URL / share text (works even for maps.app.goo.gl!)
    if (looksLikeGoogleMapsShare(trimmed)) {
      this.isSearching = true;
      this.renderScreen(false);
      try {
        const parsed = await resolveSharedGoogleMaps(trimmed);
        if (parsed) {
          if (parsed.travelMode) {
            this.settings.travelMode = parsed.travelMode;
            saveSettings(this.settings);
          }
          const place: SavedPlace = {
            id: `maps-link-${Date.now()}`,
            label: parsed.label,
            address: parsed.address,
            category: 'search',
            location: parsed.location,
          };
          this.searchResults = [place];
          this.showToast(`Link Google Maps riconosciuto: ${parsed.label}`);
        } else {
          this.showToast('Link Google Maps non riconosciuto');
        }
      } finally {
        this.isSearching = false;
        this.renderScreen(false);
      }
      return;
    }

    if (!this.isLiveGoogleReady()) {
      // Smart local demo filtering
      const lower = trimmed.toLowerCase();
      const matched = DEMO_PLACES.filter(
        (p) =>
          p.label.toLowerCase().includes(lower) || p.address.toLowerCase().includes(lower),
      );
      this.searchResults = matched.length > 0 ? matched : DEMO_PLACES;
      this.showToast('Modalità Demo: scegli un percorso o inserisci API Key');
      this.renderScreen(false);
      return;
    }

    this.isSearching = true;
    this.renderScreen(false);
    try {
      const bias = await this.sensors.requestOneShotPosition();
      const results = await searchGooglePlaces(this.settings.googleApiKey, trimmed, bias);
      this.searchResults = results;
      if (results.length === 0) {
        this.showToast('Nessun luogo trovato su Google Maps');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Errore ricerca Google Places';
      this.showToast(msg);
      this.searchResults = [];
    } finally {
      this.isSearching = false;
      this.renderScreen(false);
    }
  }

  private async navigateToQuery(query: string): Promise<void> {
    if (!this.isLiveGoogleReady()) {
      const lower = query.toLowerCase();
      const demo =
        DEMO_PLACES.find((p) => p.label.toLowerCase().includes(lower)) ?? DEMO_PLACES[0];
      await this.startPlaceNavigation(demo);
      return;
    }
    await this.startPlaceNavigation({
      id: `voice-${Date.now()}`,
      label: query,
      address: query,
      category: 'search',
    });
  }

  private async startPlaceNavigation(place: SavedPlace): Promise<void> {
    if (this.isRouting) return;

    // 1. Demo route path
    if (place.demoRouteId || !this.isLiveGoogleReady()) {
      const routeId = place.demoRouteId ?? 'milano-duomo-castello';
      const route = cloneDemoRouteWithMode(routeId, this.settings.travelMode);
      this.recents = addRecentPlace(place);
      this.sensors.resetSpeechDedup();
      this.navEngine.start(route, true);
      this.navigateScreen('nav');
      this.updateSimControls();
      return;
    }

    // 2. Live Google Maps route
    // Start continuous GPS immediately inside the user gesture so MRBD/Android grant location reliably
    this.startLiveSensors();
    this.isRouting = true;
    this.showToast('Calcolo percorso Google Maps…');
    try {
      const originPos = await this.sensors.requestOneShotPosition();
      const origin: LatLng | string = originPos ?? this.settings.homeAddress;
      const dest: LatLng | string = place.location ?? place.address ?? place.label;

      const route: NavigationRoute = await computeGoogleRoute(
        this.settings.googleApiKey,
        origin,
        dest,
        place.label,
        this.settings.travelMode,
      );

      this.recents = addRecentPlace(place);
      this.sensors.resetSpeechDedup();
      this.navEngine.start(route, false, this.sensors.lastGps?.position ?? originPos);
      this.navigateScreen('nav');
      this.updateSimControls();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Errore calcolo percorso';
      this.showToast(msg);
    } finally {
      this.isRouting = false;
    }
  }

  private async handleAutoReroute(currentPos: LatLng): Promise<void> {
    if (!this.isLiveGoogleReady() || !this.latestSnapshot) return;
    try {
      const destName = this.latestSnapshot.route.destinationName;
      const updated = await computeGoogleRoute(
        this.settings.googleApiKey,
        currentPos,
        destName,
        this.latestSnapshot.route.title,
        this.settings.travelMode,
      );
      this.navEngine.start(updated, false, currentPos);
      this.showToast('Percorso ricalcolato');
    } catch {
      // Keep current route if temporary network blip
    }
  }

  private endNavigation(): void {
    this.navEngine.stop();
    this.latestSnapshot = null;
    this.miniMap = null;
    this.googleMapHud?.destroy();
    this.googleMapHud = null;
    this.navDom = {};
    this.applyScreen('home', true);
    this.updateSimControls();
  }

  /* ==========================================================================
     SCREEN RENDERERS
     ========================================================================== */

  private renderScreen(resetFocus: boolean): void {
    this.miniMap = null;
    this.googleMapHud?.destroy();
    this.googleMapHud = null;
    this.navDom = {};

    if (this.screen === 'home') {
      this.renderHomeScreen();
    } else if (this.screen === 'nav') {
      this.renderNavScreen();
    } else if (this.screen === 'steps') {
      this.renderStepsScreen();
    } else if (this.screen === 'settings') {
      this.renderSettingsScreen();
    }

    if (resetFocus) {
      requestAnimationFrame(() => focusInitialControl(this.hudEl));
    }
  }

  private renderHomeScreen(): void {
    const liveReady = this.isLiveGoogleReady();
    const statusDotClass = liveReady
      ? this.sensors.gpsStatus === 'denied'
        ? 'status-dot--warn'
        : ''
      : 'status-dot--demo';
    const statusLabel = liveReady
      ? this.sensors.gpsStatus === 'active'
        ? 'Google Maps · GPS'
        : 'Google Maps Live'
      : 'Demo GPS';

    const quickShortcuts: SavedPlace[] = [
      {
        id: 'shortcut-home',
        label: 'Casa',
        address: this.settings.homeAddress,
        category: 'home',
        demoRouteId: liveReady ? undefined : 'milano-duomo-castello',
      },
      {
        id: 'shortcut-work',
        label: 'Lavoro',
        address: this.settings.workAddress,
        category: 'work',
        demoRouteId: liveReady ? undefined : 'milano-centrale-brera',
      },
    ];

    const uniqueRecents = this.recents.filter(
      (r) =>
        !DEMO_PLACES.some((d) => d.label === r.label) &&
        !quickShortcuts.some((q) => q.label === r.label),
    );

    const listItems =
      this.searchResults.length > 0
        ? this.searchResults
        : [...uniqueRecents, ...DEMO_PLACES, ...quickShortcuts];

    const listHeading =
      this.searchResults.length > 0
        ? `Risultati (${this.searchResults.length})`
        : liveReady
          ? 'Destinazioni rapide & Demo'
          : 'Percorsi Demo pronti (o aggiungi API Key)';

    this.hudEl.innerHTML = `
      <div class="screen">
        <header class="hud-topbar">
          <div class="hud-brand">
            <div class="hud-brand-icon" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                <path d="M12 2L20 21L12 17.2L4 21L12 2Z" />
              </svg>
            </div>
            <h1 class="hud-title">Maps HUD</h1>
          </div>
          <div class="status-pill">
            <span class="status-dot ${statusDotClass}" id="home-status-dot"></span>
            <span id="home-status-label">${statusLabel}</span>
          </div>
        </header>

        <div class="mode-row" role="group" aria-label="Modalità di trasporto">
          ${TRAVEL_MODES.map(
            (mode) => `
              <button
                type="button"
                class="mode-chip ${this.settings.travelMode === mode ? 'is-selected' : ''}"
                data-mode="${mode}"
                aria-pressed="${this.settings.travelMode === mode}"
              >
                ${getTravelModeIcon(mode)}
                <span>${getTravelModeLabel(mode)}</span>
              </button>
            `,
          ).join('')}
        </div>

        <form class="search-form" id="search-form">
          <input
            id="dest-search-input"
            class="hud-input"
            type="search"
            placeholder="${liveReady ? 'Cerca o incolla link Google Maps…' : 'Cerca luogo o incolla link Maps…'}"
            value="${this.escapeAttr(this.searchQuery)}"
            autocomplete="off"
          />
          <button type="submit" class="hud-btn hud-btn--primary" id="search-submit-btn">
            ${this.isSearching ? '…' : 'Cerca'}
          </button>
        </form>

        ${
          this.sharedBanner
            ? `<div class="then-strip" style="padding:8px 12px;">
                 <div class="then-left">
                   <span class="then-badge">${this.sharedBanner.status === 'inviato' ? 'OCCHIALI ✓' : 'MAPS'}</span>
                   <span class="then-text"><strong>${this.escapeHtml(this.sharedBanner.label)}</strong> · ${this.escapeHtml(this.sharedBanner.address)}</span>
                 </div>
               </div>`
            : ''
        }

        <div class="section-label">${listHeading} · Sync ${this.escapeHtml(this.settings.syncCode)}</div>

        <div class="list-region" id="places-list">
          ${listItems
            .map(
              (place, idx) => `
                <div style="display:flex;gap:7px;align-items:stretch;">
                  <button
                    type="button"
                    class="hud-item"
                    style="flex:1;min-width:0;"
                    data-place-idx="${idx}"
                    ${idx === 0 ? 'data-initial-focus="true"' : ''}
                  >
                    <span class="hud-item-main">
                      <span class="hud-item-title">${this.escapeHtml(place.label)}</span>
                      <span class="hud-item-sub">${this.escapeHtml(place.address)}</span>
                    </span>
                    <span class="hud-item-tag ${place.category === 'demo' ? 'hud-item-tag--accent' : ''}">
                      ${
                        place.category === 'demo'
                          ? 'DEMO'
                          : place.category === 'home'
                            ? 'CASA'
                            : place.category === 'work'
                              ? 'LAVORO'
                              : 'VAI'
                      }
                    </span>
                  </button>
                  ${
                    this.searchResults.length > 0
                      ? `<button type="button" class="hud-btn hud-btn--active" style="flex:0 0 auto;padding:0 11px;font-size:12px;" data-send-idx="${idx}" title="Invia agli occhiali">Occhiali</button>`
                      : ''
                  }
                </div>
              `,
            )
            .join('')}
        </div>

        <footer class="dock-footer">
          <button type="button" class="hud-btn" id="btn-open-settings">
            API Key & Impostazioni
          </button>
          <button type="button" class="hud-btn ${this.sensors.compassStatus === 'active' ? 'hud-btn--active' : ''}" id="btn-enable-compass">
            ${this.sensors.compassStatus === 'active' ? 'Bussola Attiva' : 'Attiva Bussola'}
          </button>
        </footer>
      </div>
    `;

    // Wire travel mode chips
    this.hudEl.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mode as TravelMode;
        this.settings.travelMode = mode;
        saveSettings(this.settings);
        this.renderHomeScreen();
      });
    });

    // Wire search form
    const form = document.getElementById('search-form') as HTMLFormElement;
    const input = document.getElementById('dest-search-input') as HTMLInputElement;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.handleSearchSubmit(input.value);
    });

    // Wire destination buttons
    this.hudEl.querySelectorAll<HTMLButtonElement>('[data-place-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.placeIdx);
        const item = listItems[idx];
        if (item) {
          void this.startPlaceNavigation(item);
        }
      });
    });

    // Wire 1-tap Send to Glasses buttons
    this.hudEl.querySelectorAll<HTMLButtonElement>('[data-send-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.sendIdx);
        const item = listItems[idx];
        if (item) {
          void this.sendPlaceToGlasses(item);
        }
      });
    });

    document.getElementById('btn-open-settings')?.addEventListener('click', () => {
      this.navigateScreen('settings');
    });

    document.getElementById('btn-enable-compass')?.addEventListener('click', () => {
      void this.enableCompassSensor();
    });
  }

  private renderNavScreen(): void {
    const snap = this.latestSnapshot ?? this.navEngine.getSnapshot();
    if (!snap) {
      this.applyScreen('home', true);
      return;
    }

    this.hudEl.innerHTML = `
      <div class="nav-screen">
        <section class="maneuver-card" id="nav-maneuver-card" aria-live="polite">
          <div class="maneuver-arrow" id="nav-maneuver-arrow"></div>
          <div class="maneuver-info">
            <div class="maneuver-dist-row">
              <div class="maneuver-distance" id="nav-maneuver-distance"></div>
              <span class="status-pill" style="padding:3px 8px;font-size:11px;">
                <span class="status-dot ${snap.isSimulating ? 'status-dot--demo' : ''}"></span>
                <span>${snap.isSimulating ? 'DEMO' : 'LIVE'}</span>
              </span>
            </div>
            <div class="maneuver-instruction" id="nav-maneuver-instruction"></div>
          </div>
        </section>

        <div class="then-strip" id="nav-then-strip">
          <div class="then-left">
            <span class="then-badge">POI</span>
            <span class="then-text" id="nav-then-text"></span>
          </div>
          <span style="font-size:12px;color:rgba(255,255,255,0.55);">${getTravelModeLabel(snap.route.travelMode)}</span>
        </div>

        <div class="minimap-wrap" id="minimap-wrap">
          <div class="gmap-host" id="gmap-host" style="display:none;"></div>
          <canvas class="minimap-canvas" id="hud-minimap-canvas"></canvas>
          <div class="minimap-overlay-badge" id="nav-offroute-badge">
            ${snap.route.source === 'google' ? 'GOOGLE MAPS' : 'SIMULAZIONE GPS'}
          </div>
        </div>

        <div class="telemetry-bar">
          <div class="telemetry-eta">
            <span class="telemetry-time" id="nav-eta-time"></span>
            <span class="telemetry-meta" id="nav-eta-meta"></span>
          </div>
          <div class="telemetry-dest" title="${this.escapeAttr(snap.route.title)}">
            ${this.escapeHtml(snap.route.title)}
          </div>
        </div>

        <nav class="nav-dock" aria-label="Controlli navigazione">
          <button type="button" class="hud-btn" id="btn-nav-orient" data-initial-focus="true">
            ${this.settings.mapOrientation === 'heading-up' ? 'Bussola' : 'Nord'}
          </button>
          <button type="button" class="hud-btn ${this.settings.voiceEnabled ? 'hud-btn--active' : ''}" id="btn-nav-voice">
            ${this.settings.voiceEnabled ? 'Voce ON' : 'Muto'}
          </button>
          <button type="button" class="hud-btn" id="btn-nav-steps">
            Passi
          </button>
          <button type="button" class="hud-btn hud-btn--danger" id="btn-nav-end">
            Termina
          </button>
        </nav>
      </div>
    `;

    this.navDom = {
      maneuverCard: document.getElementById('nav-maneuver-card')!,
      maneuverArrow: document.getElementById('nav-maneuver-arrow')!,
      maneuverDistance: document.getElementById('nav-maneuver-distance')!,
      maneuverInstruction: document.getElementById('nav-maneuver-instruction')!,
      thenStrip: document.getElementById('nav-then-strip')!,
      thenText: document.getElementById('nav-then-text')!,
      offRouteBadge: document.getElementById('nav-offroute-badge')!,
      etaTime: document.getElementById('nav-eta-time')!,
      etaMeta: document.getElementById('nav-eta-meta')!,
      orientBtn: document.getElementById('btn-nav-orient') as HTMLButtonElement,
      voiceBtn: document.getElementById('btn-nav-voice') as HTMLButtonElement,
    };

    const canvas = document.getElementById('hud-minimap-canvas') as HTMLCanvasElement;
    const gmapHost = document.getElementById('gmap-host') as HTMLDivElement;
    this.miniMap = new HudMiniMapRenderer(canvas);

    // Mount real Google Maps Night HUD whenever API key is configured and mapStyle is 'streets'
    const hasApiKey = this.settings.googleApiKey.trim().length > 10;
    if (this.settings.mapStyle === 'streets' && hasApiKey) {
      const mountRealGoogleMap = (): void => {
        if (this.screen !== 'nav' || !document.body.contains(gmapHost)) return;
        const currentSnap = this.latestSnapshot ?? snap;
        // Make container visible BEFORE creating Google Map so it measures real 660x660 dimensions
        gmapHost.style.display = 'block';
        canvas.style.display = 'none';
        const renderer = new GoogleMapHudRenderer(gmapHost);
        if (renderer.initIfReady(currentSnap.route, currentSnap.position)) {
          this.googleMapHud = renderer;
          renderer.update(currentSnap, this.settings.mapOrientation);
        } else {
          gmapHost.style.display = 'none';
          canvas.style.display = 'block';
        }
      };

      if (window.google?.maps?.Map) {
        mountRealGoogleMap();
      } else {
        void loadGoogleMapsApi(this.settings.googleApiKey)
          .then(() => mountRealGoogleMap())
          .catch(() => {
            // Keep Carto dark street-tile Canvas map seamlessly active
          });
      }
    }

    this.navDom.orientBtn!.addEventListener('click', () => this.toggleMapOrientation());
    this.navDom.voiceBtn!.addEventListener('click', () => this.toggleVoice());
    document.getElementById('btn-nav-steps')?.addEventListener('click', () => {
      this.navigateScreen('steps');
    });
    document.getElementById('btn-nav-end')?.addEventListener('click', () => {
      this.endNavigation();
    });

    this.updateNavHudFrame(snap);
  }

  private updateNavHudFrame(snap: NavigationSnapshot): void {
    const activeStep = snap.route.steps[snap.activeStepIndex];
    const nextStep = snap.route.steps[snap.activeStepIndex + 1];

    const displayStep = snap.arrived
      ? snap.route.steps[snap.route.steps.length - 1]
      : nextStep && snap.distanceToNextManeuverMeters < 180
        ? nextStep
        : activeStep;

    const dist = formatDistance(snap.distanceToNextManeuverMeters);
    const imminent = !snap.arrived && snap.distanceToNextManeuverMeters <= 45;

    if (this.navDom.maneuverCard) {
      this.navDom.maneuverCard.classList.toggle('is-imminent', imminent);
      this.navDom.maneuverCard.classList.toggle('is-arrived', snap.arrived);
    }

    if (this.navDom.maneuverArrow && displayStep && displayStep.maneuver !== this.navDom.lastManeuver) {
      this.navDom.lastManeuver = displayStep.maneuver;
      this.navDom.maneuverArrow.innerHTML = getManeuverSvg(displayStep.maneuver, 58);
    }

    if (this.navDom.maneuverDistance) {
      const distHtml = snap.arrived
        ? 'ARRIVO'
        : `${dist.value}<span class="maneuver-unit">${dist.unit}</span>`;
      if (distHtml !== this.navDom.lastDistanceHtml) {
        this.navDom.lastDistanceHtml = distHtml;
        this.navDom.maneuverDistance.innerHTML = distHtml;
      }
    }

    if (this.navDom.maneuverInstruction && displayStep && displayStep.instruction !== this.navDom.lastInstruction) {
      this.navDom.lastInstruction = displayStep.instruction;
      this.navDom.maneuverInstruction.textContent = displayStep.instruction;
    }

    if (this.navDom.thenStrip && this.navDom.thenText) {
      const lookahead =
        displayStep === nextStep
          ? snap.route.steps[snap.activeStepIndex + 2]
          : nextStep;

      const thenVal = lookahead && !snap.arrived ? lookahead.instruction : '';
      if (thenVal !== this.navDom.lastThen) {
        this.navDom.lastThen = thenVal;
        if (thenVal) {
          this.navDom.thenStrip.style.display = 'flex';
          this.navDom.thenText.textContent = thenVal;
        } else {
          this.navDom.thenStrip.style.display = 'none';
        }
      }
    }

    if (this.navDom.offRouteBadge) {
      let badgeText = '';
      let badgeWarn = false;
      if (snap.offRoute) {
        badgeText = 'FUORI PERCORSO · RICALCOLO';
        badgeWarn = true;
      } else if (snap.arrived) {
        badgeText = 'DESTINAZIONE RAGGIUNTA';
      } else if (!snap.isSimulating && this.sensors.gpsStatus === 'denied') {
        badgeText = 'GPS NEGATO · ABILITA POSIZIONE';
        badgeWarn = true;
      } else if (!snap.isSimulating && (!snap.lastFixAt || Date.now() - snap.lastFixAt > 12000)) {
        badgeText = 'ATTESA SEGNALE GPS…';
        badgeWarn = true;
      } else if (!snap.isSimulating) {
        const kmh = Math.round(snap.speedMps * 3.6);
        const speedStr = kmh >= 2 ? ` · ${kmh} km/h` : '';
        const acc = snap.accuracyMeters && kmh < 2 ? ` ±${Math.round(snap.accuracyMeters)}m` : '';
        badgeText = `GPS LIVE${speedStr}${acc}`;
      } else {
        const kmh = Math.round(snap.speedMps * 3.6);
        badgeText = `DEMO · ${kmh} km/h (${snap.simSpeedMultiplier}×)`;
      }

      if (badgeText !== this.navDom.lastBadge || badgeWarn !== this.navDom.lastBadgeWarn) {
        this.navDom.lastBadge = badgeText;
        this.navDom.lastBadgeWarn = badgeWarn;
        this.navDom.offRouteBadge.textContent = badgeText;
        this.navDom.offRouteBadge.classList.toggle('minimap-overlay-badge--warn', badgeWarn);
      }
    }

    if (this.navDom.etaTime && this.navDom.etaMeta) {
      const nextTime = snap.arrived ? 'Arrivato' : formatDuration(snap.remainingDurationSeconds);
      const nextMeta = snap.arrived
        ? '0 m'
        : `${formatDistance(snap.remainingDistanceMeters).full} · Arrivo ${formatEta(snap.remainingDurationSeconds)}`;
      if (nextTime !== this.navDom.lastEtaTime) {
        this.navDom.lastEtaTime = nextTime;
        this.navDom.etaTime.textContent = nextTime;
      }
      if (nextMeta !== this.navDom.lastEtaMeta) {
        this.navDom.lastEtaMeta = nextMeta;
        this.navDom.etaMeta.textContent = nextMeta;
      }
    }

    if (this.googleMapHud) {
      this.googleMapHud.update(snap, this.settings.mapOrientation);
    } else if (this.miniMap) {
      this.miniMap.render(snap, this.settings.mapOrientation, performance.now(), this.settings.mapStyle);
    }
  }

  private renderStepsScreen(): void {
    const snap = this.latestSnapshot ?? this.navEngine.getSnapshot();
    if (!snap) {
      this.applyScreen('home', true);
      return;
    }

    this.hudEl.innerHTML = `
      <div class="screen">
        <header class="hud-topbar">
          <h1 class="hud-title">Indicazioni (${snap.route.steps.length})</h1>
          <button type="button" class="hud-btn" id="btn-steps-back" data-initial-focus="true">
            Torna all’HUD
          </button>
        </header>

        <div class="list-region">
          ${snap.route.steps
            .map((step, idx) => {
              const isCurrent = idx === snap.activeStepIndex;
              const isDone = idx < snap.activeStepIndex;
              const distLabel =
                step.maneuver === 'ARRIVE' ? 'Destinazione' : formatDistance(step.distanceMeters).full;
              return `
                <button
                  type="button"
                  class="step-row ${isCurrent ? 'is-current' : ''} ${isDone ? 'is-done' : ''}"
                  data-step-idx="${idx}"
                >
                  <span class="step-row-icon">${getManeuverSvg(step.maneuver, 28)}</span>
                  <span class="step-row-text">
                    <div class="step-row-instr">${this.escapeHtml(step.instruction)}</div>
                    <div class="step-row-dist">${distLabel} · ${this.escapeHtml(step.streetName)}</div>
                  </span>
                </button>
              `;
            })
            .join('')}
        </div>
      </div>
    `;

    document.getElementById('btn-steps-back')?.addEventListener('click', () => {
      this.applyScreen('nav', true);
    });

    this.hudEl.querySelectorAll<HTMLButtonElement>('[data-step-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (snap.isSimulating) {
          const targetIdx = Number(btn.dataset.stepIdx);
          this.navEngine.jumpStep(targetIdx - snap.activeStepIndex);
        }
        this.applyScreen('nav', true);
      });
    });
  }

  private renderSettingsScreen(): void {
    const hasKey = this.settings.googleApiKey.trim().length > 10;
    this.hudEl.innerHTML = `
      <div class="screen">
        <header class="hud-topbar">
          <h1 class="hud-title">Impostazioni API</h1>
          <button type="button" class="hud-btn" id="btn-settings-back" data-initial-focus="true">
            Indietro
          </button>
        </header>

        <div class="list-region">
          <div class="settings-card">
            <label class="settings-label" for="input-api-key">Google Maps Platform API Key</label>
            <input
              id="input-api-key"
              class="hud-input"
              type="password"
              placeholder="AIzaSy…"
              value="${this.escapeAttr(this.settings.googleApiKey)}"
            />
            <p class="settings-help">
              Il browser del telefono e quello degli occhiali hanno memorie separate. Inserisci la chiave qui da telefono, poi copia l’URL sotto e incollalo nell’app Meta AI → Web Apps.
            </p>
          </div>

          <div class="settings-card">
            <label class="settings-label" for="input-sync-code">Codice Sync Telefono ↔ Occhiali</label>
            <input
              id="input-sync-code"
              class="hud-input"
              type="text"
              placeholder="Es. PAOLO1"
              value="${this.escapeAttr(this.settings.syncCode)}"
            />
            <p class="settings-help">
              Usa lo stesso codice su telefono e occhiali: condividendo da Google Maps su Android la navigazione parte subito sugli occhiali.
            </p>
          </div>

          <div class="settings-card">
            <div class="settings-row-inline">
              <div>
                <div class="settings-label">Passa tutto agli occhiali (Key + Sync)</div>
                <p class="settings-help">
                  Copia l’URL con <code>#key=...&amp;room=...</code> e incollalo in Meta AI → Web Apps.
                </p>
              </div>
              <button type="button" class="hud-btn hud-btn--active" id="btn-copy-glasses-url">
                Copia URL
              </button>
            </div>
          </div>

          <div class="settings-card">
            <div class="settings-row-inline">
              <div>
                <div class="settings-label">Modalità Demo GPS</div>
                <p class="settings-help">
                  ${this.settings.useDemoMode ? 'Attiva: percorsi simulati pronti senza chiave API' : hasKey ? 'Disattiva: usa Google Maps + GPS reale del telefono' : 'Inserisci prima una API Key valida'}
                </p>
              </div>
              <button type="button" class="hud-btn ${this.settings.useDemoMode ? 'hud-btn--active' : ''}" id="btn-toggle-demo">
                ${this.settings.useDemoMode ? 'DEMO ON' : 'LIVE GPS'}
              </button>
            </div>
          </div>

          <div class="settings-card">
            <div class="settings-row-inline">
              <div>
                <div class="settings-label">Stile Mappa HUD</div>
                <p class="settings-help">
                  ${
                    this.settings.mapStyle === 'streets'
                      ? 'Google Maps live (30fps fluido con interpolazione GPS)'
                      : this.settings.mapStyle === 'fast'
                        ? 'Canvas 30fps ultra-rapida con strade reali (massima fluidità sugli occhiali)'
                        : 'Radar minimalista ad alta trasparenza'
                  }
                </p>
              </div>
              <button type="button" class="hud-btn hud-btn--active" id="btn-toggle-map-style">
                ${
                  this.settings.mapStyle === 'streets'
                    ? 'Google Maps'
                    : this.settings.mapStyle === 'fast'
                      ? 'Canvas 30fps'
                      : 'Radar'
                }
              </button>
            </div>
          </div>

          <div class="settings-card">
            <label class="settings-label" for="input-home-addr">Indirizzo rapido “Casa”</label>
            <input
              id="input-home-addr"
              class="hud-input"
              type="text"
              autocomplete="street-address"
              value="${this.escapeAttr(this.settings.homeAddress)}"
            />
          </div>

          <div class="settings-card">
            <label class="settings-label" for="input-work-addr">Indirizzo rapido “Lavoro”</label>
            <input
              id="input-work-addr"
              class="hud-input"
              type="text"
              autocomplete="street-address"
              value="${this.escapeAttr(this.settings.workAddress)}"
            />
          </div>

          <div class="settings-card">
            <div class="settings-label">Diagnostica Meta Ray-Ban Display</div>
            <p class="settings-help" id="settings-diagnostics-text">
              GPS: ${this.sensors.gpsStatus} · Bussola: ${this.sensors.compassStatus} · WebMCP: ${
                'modelContext' in document ? 'supportato' : 'fallback UI'
              }
            </p>
          </div>
        </div>

        <footer class="dock-footer">
          <button type="button" class="hud-btn hud-btn--primary" id="btn-save-settings">
            Salva configurazione
          </button>
          <button type="button" class="hud-btn hud-btn--danger" id="btn-clear-key">
            Cancella Key
          </button>
        </footer>
      </div>
    `;

    const keyInputEl = document.getElementById('input-api-key') as HTMLInputElement;
    const syncInputEl = document.getElementById('input-sync-code') as HTMLInputElement;
    const homeInputEl = document.getElementById('input-home-addr') as HTMLInputElement;
    const workInputEl = document.getElementById('input-work-addr') as HTMLInputElement;

    // Keep typed values live in state and scroll comfortably into view when virtual keyboard opens
    [keyInputEl, syncInputEl, homeInputEl, workInputEl].forEach((el) => {
      el?.addEventListener('focus', () => {
        window.setTimeout(() => {
          el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }, 180);
      });
    });

    keyInputEl?.addEventListener('input', () => {
      this.settings.googleApiKey = keyInputEl.value;
    });
    syncInputEl?.addEventListener('input', () => {
      this.settings.syncCode = syncInputEl.value.toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    });
    homeInputEl?.addEventListener('input', () => {
      this.settings.homeAddress = homeInputEl.value;
    });
    workInputEl?.addEventListener('input', () => {
      this.settings.workAddress = workInputEl.value;
    });

    document.getElementById('btn-settings-back')?.addEventListener('click', () => this.goBack());

    document.getElementById('btn-copy-glasses-url')?.addEventListener('click', async () => {
      const trimmedKey = keyInputEl.value.trim();
      const cleanedSync =
        syncInputEl.value.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '') || this.settings.syncCode;

      const tempSettings: AppSettings = {
        ...this.settings,
        googleApiKey: trimmedKey,
        syncCode: cleanedSync,
        homeAddress: homeInputEl.value.trim() || this.settings.homeAddress,
        workAddress: workInputEl.value.trim() || this.settings.workAddress,
      };
      const launchUrl = buildGlassesLaunchUrl(tempSettings);

      try {
        await navigator.clipboard.writeText(launchUrl);
        this.showToast(`URL copiato (Sync ${cleanedSync})! Incollalo in Meta AI → Web Apps`);
      } catch {
        window.prompt('Copia questo URL e incollalo in Meta AI → Web Apps:', launchUrl);
      }
    });

    document.getElementById('btn-toggle-map-style')?.addEventListener('click', () => {
      this.settings.mapStyle =
        this.settings.mapStyle === 'streets'
          ? 'fast'
          : this.settings.mapStyle === 'fast'
            ? 'radar'
            : 'streets';
      saveSettings(this.settings);
      this.renderSettingsScreen();
    });

    document.getElementById('btn-toggle-demo')?.addEventListener('click', () => {
      const trimmedKey = keyInputEl.value.trim();
      if (this.settings.useDemoMode && trimmedKey.length < 10) {
        this.showToast('Inserisci una Google Maps API Key per passare a Live GPS');
        return;
      }
      this.settings.googleApiKey = trimmedKey;
      this.settings.useDemoMode = !this.settings.useDemoMode;
      saveSettings(this.settings);
      this.renderSettingsScreen();
    });

    document.getElementById('btn-save-settings')?.addEventListener('click', () => {
      const newKey = keyInputEl.value.trim();
      const newSync =
        syncInputEl.value.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '') || this.settings.syncCode;

      this.settings.googleApiKey = newKey;
      this.settings.syncCode = newSync.length >= 3 ? newSync : this.settings.syncCode;
      this.settings.homeAddress = homeInputEl.value.trim() || 'Piazza del Duomo, Milano';
      this.settings.workAddress = workInputEl.value.trim() || 'Porta Nuova, Milano';

      if (newKey.length > 10 && this.settings.useDemoMode) {
        this.settings.useDemoMode = false;
        this.showToast(`Salvato · Live GPS & Sync ${this.settings.syncCode}`);
      } else {
        this.showToast(`Configurazione salvata · Sync ${this.settings.syncCode}`);
      }
      saveSettings(this.settings);
      this.syncPoller.start(this.settings.syncCode);
      this.applyScreen('home', true);
    });

    document.getElementById('btn-clear-key')?.addEventListener('click', () => {
      this.settings.googleApiKey = '';
      this.settings.useDemoMode = true;
      saveSettings(this.settings);
      this.showToast('API Key rimossa · Modalità Demo attiva');
      this.renderSettingsScreen();
    });
  }

  /* ==========================================================================
     DESKTOP SIMULATOR SIDEBAR (Additive Blending + Neural Band D-Pad + GPS Sim)
     ========================================================================== */

  private renderSimSidebar(): void {
    this.simSidebarEl.innerHTML = `
      <div class="sim-panel">
        <h2 class="sim-panel-title">Meta Ray-Ban Display 600×600</h2>
        <p class="sim-hint">
          Preview ottica additiva: il nero puro (#000) è trasparente sulle lenti. Usa frecce tastiera + Invio oppure il D-pad qui sotto.
        </p>
        <div class="sim-row">
          <button type="button" class="sim-chip ${this.previewBackdrop === 'black' ? 'is-active' : ''}" data-bg="black">Nero OLED</button>
          <button type="button" class="sim-chip ${this.previewBackdrop === 'night' ? 'is-active' : ''}" data-bg="night">Sera</button>
          <button type="button" class="sim-chip ${this.previewBackdrop === 'daylight' ? 'is-active' : ''}" data-bg="daylight">Giorno</button>
        </div>
      </div>

      <div class="sim-panel">
        <h2 class="sim-panel-title">Neural Band / Touchpad</h2>
        <div class="sim-dpad">
          <div></div>
          <button type="button" class="sim-dpad-btn" data-dpad="up" aria-label="Su">↑</button>
          <div></div>
          <button type="button" class="sim-dpad-btn" data-dpad="left" aria-label="Sinistra">←</button>
          <button type="button" class="sim-dpad-btn sim-dpad-btn--ok" data-dpad="enter" aria-label="Pinch Conferma">PINCH</button>
          <button type="button" class="sim-dpad-btn" data-dpad="right" aria-label="Destra">→</button>
          <div></div>
          <button type="button" class="sim-dpad-btn" data-dpad="down" aria-label="Giù">↓</button>
          <button type="button" class="sim-dpad-btn" data-dpad="back" aria-label="Indietro" style="font-size:11px;">ESC</button>
        </div>
      </div>

      <div class="sim-panel" id="sim-gps-panel">
        <h2 class="sim-panel-title">Simulatore GPS & Bussola</h2>
        <div class="sim-row">
          <button type="button" class="sim-chip" id="sim-pause-btn">Pausa</button>
          <button type="button" class="sim-chip" id="sim-speed-btn">Velocità 2×</button>
        </div>
        <div class="sim-row">
          <button type="button" class="sim-chip" id="sim-prev-step">← Passo</button>
          <button type="button" class="sim-chip" id="sim-next-step">Passo →</button>
        </div>
        <label class="sim-slider-wrap">
          <span>Rotazione testa (Bussola): <strong id="sim-heading-val">0°</strong></span>
          <input type="range" id="sim-heading-slider" min="-180" max="180" value="0" />
        </label>
      </div>

      <button type="button" class="sim-chip" id="sim-pure-toggle" style="flex:0;">
        Vista solo occhiali (600×600 puro)
      </button>
    `;

    // Backdrop switcher
    this.simSidebarEl.querySelectorAll<HTMLButtonElement>('[data-bg]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bg = btn.dataset.bg as 'black' | 'daylight' | 'night';
        this.previewBackdrop = bg;
        this.stageEl.className = `glasses-stage bg-${bg}`;
        this.simSidebarEl.querySelectorAll('[data-bg]').forEach((b) =>
          b.classList.toggle('is-active', b === btn),
        );
      });
    });

    // Virtual D-pad
    this.simSidebarEl.querySelectorAll<HTMLButtonElement>('[data-dpad]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.dpad!;
        if (action === 'up' || action === 'down' || action === 'left' || action === 'right') {
          moveSpatialFocus(this.hudEl, action);
        } else if (action === 'enter') {
          const active = document.activeElement as HTMLElement | null;
          if (active && this.hudEl.contains(active)) {
            active.click();
          } else {
            focusInitialControl(this.hudEl);
          }
        } else if (action === 'back') {
          this.goBack();
        }
      });
    });

    // GPS simulator controls
    document.getElementById('sim-pause-btn')?.addEventListener('click', () => {
      this.navEngine.toggleSimPause();
    });
    document.getElementById('sim-speed-btn')?.addEventListener('click', () => {
      this.navEngine.cycleSimSpeed();
    });
    document.getElementById('sim-prev-step')?.addEventListener('click', () => {
      this.navEngine.jumpStep(-1);
    });
    document.getElementById('sim-next-step')?.addEventListener('click', () => {
      this.navEngine.jumpStep(1);
    });

    const headingSlider = document.getElementById('sim-heading-slider') as HTMLInputElement;
    const headingVal = document.getElementById('sim-heading-val')!;
    headingSlider?.addEventListener('input', () => {
      const deg = Number(headingSlider.value);
      headingVal.textContent = `${deg}°`;
      this.navEngine.setManualHeadingOffset(deg);
    });

    document.getElementById('sim-pure-toggle')?.addEventListener('click', () => {
      this.pureGlassesMode = !this.pureGlassesMode;
      this.shellEl.classList.toggle('pure-glasses-mode', this.pureGlassesMode);
    });

    this.updateSimControls();
  }

  private updateSimControls(): void {
    const panel = document.getElementById('sim-gps-panel');
    const pauseBtn = document.getElementById('sim-pause-btn');
    const speedBtn = document.getElementById('sim-speed-btn');
    const snap = this.latestSnapshot;

    if (!panel || !pauseBtn || !speedBtn) return;
    const simActive = Boolean(snap?.isSimulating);
    panel.style.opacity = simActive ? '1' : '0.45';
    pauseBtn.textContent = snap?.simPaused ? 'Riprendi' : 'Pausa';
    speedBtn.textContent = `Velocità ${snap?.simSpeedMultiplier ?? 2}×`;
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  private escapeAttr(str: string): string {
    return this.escapeHtml(str).replace(/'/g, '&#39;');
  }
}

const appRoot = document.getElementById('app');
if (appRoot) {
  new MetaMapsHudApp(appRoot);
}
