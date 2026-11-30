# Maps HUD · Meta Ray-Ban Display

Web App ottimizzata per il display ottico additivo **600×600** degli occhiali **Meta Ray-Ban Display (MRBD)**, con indicazioni turn-by-turn di **Google Maps**, mini-mappa orientata con bussola, supporto **Neural Band / touchpad** e **WebMCP** (comandi vocali).

## Funzionalità principali

- **HUD Ottico Additivo 600×600**: sfondo nero puro (`#000000`, otticamente trasparente sulle lenti), frecce di svolta ad alto contrasto, distanza tabellare dinamica con evidenziazione ambra a < 45 m dalla svolta, anteprima *Poi:* della manovra successiva ed ETA in tempo reale.
- **Mini-Mappa Canvas orientata con bussola**: alterna tra **Bussola (Heading-Up)** e **Nord (North-Up)**, con anelli di distanza 50m/110m, corridoio percorso ad alta luminosità e beacon sul nodo di svolta.
- **Google Maps Live + Demo GPS integrata**:
  - **Modalità Demo**: 3 percorsi reali in Italia (*Duomo → Castello Sforzesco*, *Colosseo → Piazza Venezia*, *Stazione Centrale → Brera*) per testare subito l'HUD e il simulatore GPS/bussola senza API Key.
  - **Modalità Google Maps Live**: inserendo la propria **Google Maps API Key** nelle impostazioni (salvata solo in `localStorage`), usa Maps JavaScript API (`Routes` + `Places` con fallback automatico su `DirectionsService` / `Geocoder`), GPS del telefono abbinato (`navigator.geolocation`), bussola (`DeviceOrientationEvent`) e ricalcolo automatico fuori percorso.
- **Navigazione direzionale Neural Band / D-pad**: tutti i controlli sono nativi e navigabili con frecce (`↑ ↓ ← →`), `Enter`/Pinch e `Esc`/Back (stack `history` conforme ai limiti MRBD).
- **Manifest Meta Wearables v1**: include `public/.well-known/meta-wearables-manifest.json` e icona monocromatica SVG 64×64 (`public/icon.svg`).
- **WebMCP (`document.modelContext`)**: espone i tool vocali `navigate_to`, `stop_navigation`, `toggle_voice_guidance` e `toggle_map_orientation` all'assistente degli occhiali.

## Avvio in locale

```bash
npm install
npm run dev
```

Apri l'URL in Chrome desktop: su schermi grandi compare automaticamente il **Simulatore Desktop** (blending ottico Nero/Sera/Giorno, D-pad Neural Band e controlli GPS/Bussola). Sugli occhiali (viewport 600×600) viene renderizzato esclusivamente l'HUD puro senza bordi.

## Configurazione Google Maps API Key

1. Vai su [Google Cloud Console](https://console.cloud.google.com/) e crea/seleziona un progetto.
2. Abilita:
   - **Maps JavaScript API**
   - **Routes API** (e/o **Directions API**)
   - **Places API (New)**
3. Crea una **API Key** e limitane l'uso tramite *HTTP referrers* al tuo dominio HTTPS di deploy.
4. **Come passare la API Key agli occhiali (senza digitarla sulle lenti)**:
   Il browser dello smartphone e la WebView dei Meta Ray-Ban Display hanno `localStorage` separati. Puoi usare uno di questi due modi:
   - **Opzione A (più veloce — via URL `#key=...`)**: apri l'app sul telefono → **API Key & Impostazioni**, incolla la chiave e tocca **Copia URL**. Poi incolla quell'URL (`https://tuo-dominio/#key=AIzaSy...`) in **Meta AI → Web Apps → Connetti Web App**. Al primo avvio sugli occhiali la chiave viene salvata automaticamente nella memoria degli occhiali e rimossa dalla barra URL.
   - **Opzione B (automatica su tutti i dispositivi)**: imposta la variabile d'ambiente `VITE_GOOGLE_MAPS_API_KEY=AIzaSy...` nelle impostazioni del tuo host di deploy (es. Vercel / Netlify) e rifai il deploy (la chiave resta comunque protetta dalla restrizione *HTTP referrers* sul tuo dominio).

## Condividi da Google Maps (Android → Occhiali live)

L'app include una **PWA Android (`Web Share Target`)** e due API serverless Vercel (`/api/resolve-maps` e `/api/sync`):

1. **Installa Maps HUD su Android**: apri la tua Web App Vercel in **Chrome su Android**, tocca il menu `⋮` → **Installa app** (o *Aggiungi a schermata Home*). In questo modo **Maps HUD** comparirà nel menu **Condividi** di Android.
2. **Abbina Telefono e Occhiali**: in **Impostazioni** imposta un **Codice Sync** a scelta (es. `PAOLO1`), premi **Copia URL** e incolla l'URL nell'app **Meta AI → Web Apps** (così occhiali e telefono condividono sia API Key sia Codice Sync).
3. **Condividi da Google Maps**: apri **Google Maps** su Android, scegli una destinazione o calcola un percorso, tocca **Condividi → Maps HUD**.
   - `/api/resolve-maps` espande automaticamente anche i link brevi `maps.app.goo.gl`, estraendo destinazione, coordinate e mezzo di trasporto.
   - `/api/sync` invia il percorso agli occhiali, che avviano automaticamente la navigazione entro 2–3 secondi.
   - *(Opzionale per persistenza cloud multi-istanza su Vercel: collega **Upstash Redis** dal tab Storage di Vercel, che imposta automaticamente `KV_REST_API_URL` e `KV_REST_API_TOKEN`.)*

## Deploy e installazione su Meta Ray-Ban Display

Meta Ray-Ban Display richiede un URL pubblico **HTTPS**.

1. Compila la build di produzione:
   ```bash
   npm run build
   ```
   Distribuisci la cartella `dist/` su **Vercel**, **Netlify**, **Cloudflare Pages** o **GitHub Pages**.
   *(Assicurati che `/.well-known/meta-wearables-manifest.json` sia servito correttamente dal tuo host.)*
2. Sul telefono apri l'app **Meta AI**:
   - Attiva la **Developer Mode** (*Impostazioni → Info app*, tocca 5 volte *Versione app*).
   - Vai su **Dispositivi → Meta Ray-Ban Display → App collegate → Web Apps → Connetti Web App**.
   - Inserisci l'URL HTTPS della tua app e salva.
