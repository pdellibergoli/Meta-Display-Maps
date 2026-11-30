type ApiRequest = {
  method?: string;
  query?: Record<string, string | string[] | undefined>;
  body?: unknown;
};

type ApiResponse = {
  status: (code: number) => ApiResponse;
  json: (payload: unknown) => void;
  setHeader: (name: string, value: string) => void;
  end: () => void;
};

const ALLOWED_GOOGLE_HOSTS = new Set([
  'maps.app.goo.gl',
  'goo.gl',
  'google.com',
  'www.google.com',
  'maps.google.com',
  'google.it',
  'www.google.it',
  'maps.google.it',
  'google.co.uk',
  'www.google.co.uk',
  'maps.google.co.uk',
]);

function isAllowedGoogleMapsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    return ALLOWED_GOOGLE_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function extractFirstUrl(input: string): string | null {
  const match = input.match(/https?:\/\/[^\s"'<>]+/i);
  return match ? match[0].replace(/[),.;]+$/, '') : null;
}

function parseTravelModeFromUrl(urlStr: string): 'WALKING' | 'DRIVING' | 'BICYCLING' | 'TRANSIT' | null {
  try {
    const u = new URL(urlStr);
    const tm = (u.searchParams.get('travelmode') || u.searchParams.get('dirflg') || '').toLowerCase();
    if (tm === 'walking' || tm === 'w') return 'WALKING';
    if (tm === 'driving' || tm === 'd') return 'DRIVING';
    if (tm === 'bicycling' || tm === 'b') return 'BICYCLING';
    if (tm === 'transit' || tm === 'r') return 'TRANSIT';
  } catch {
    // ignore
  }
  // Google Maps data token encoding: !3e0=driving, !3e1=bicycling, !3e2=walking, !3e3=transit
  const dataMode = urlStr.match(/!3e([0-3])/);
  if (dataMode) {
    if (dataMode[1] === '0') return 'DRIVING';
    if (dataMode[1] === '1') return 'BICYCLING';
    if (dataMode[1] === '2') return 'WALKING';
    if (dataMode[1] === '3') return 'TRANSIT';
  }
  return null;
}

function parseGoogleUrlDetails(urlStr: string): {
  label: string;
  address: string;
  location: { lat: number; lng: number } | null;
  travelMode: 'WALKING' | 'DRIVING' | 'BICYCLING' | 'TRANSIT' | null;
} {
  let label = '';
  let address = '';
  let location: { lat: number; lng: number } | null = null;
  const travelMode = parseTravelModeFromUrl(urlStr);

  // 1. Exact pin coordinates (!3dLAT!4dLNG) are more accurate than viewport @LAT,LNG
  const pinMatch = urlStr.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/);
  if (pinMatch) {
    location = { lat: Number(pinMatch[1]), lng: Number(pinMatch[2]) };
  }

  // 2. Fallback to @LAT,LNG viewport center
  if (!location) {
    const atMatch = urlStr.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
    if (atMatch) {
      location = { lat: Number(atMatch[1]), lng: Number(atMatch[2]) };
    }
  }

  try {
    const parsed = new URL(urlStr);

    // Check query params: destination, daddr, q, query
    const qDest =
      parsed.searchParams.get('destination') ||
      parsed.searchParams.get('daddr') ||
      parsed.searchParams.get('query') ||
      parsed.searchParams.get('q') ||
      '';

    if (qDest) {
      const coordMatch = qDest.match(/^\s*(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)\s*$/);
      if (coordMatch) {
        location = { lat: Number(coordMatch[1]), lng: Number(coordMatch[2]) };
      } else {
        label = qDest.trim();
        address = qDest.trim();
      }
    }

    // Check /maps/dir/<origin>/<destination>
    const dirMatch = parsed.pathname.match(/\/maps\/dir\/([^/]*)\/([^/@]+)/i);
    if (dirMatch && dirMatch[2]) {
      const decoded = decodeURIComponent(dirMatch[2].replace(/\+/g, ' ')).trim();
      if (decoded && decoded !== 'data=') {
        const coordMatch = decoded.match(/^\s*(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)\s*$/);
        if (coordMatch) {
          location = { lat: Number(coordMatch[1]), lng: Number(coordMatch[2]) };
        } else {
          label = decoded;
          address = decoded;
        }
      }
    }

    // Check /maps/place/<Place+Name>/
    if (!label) {
      const placeMatch = parsed.pathname.match(/\/maps\/place\/([^/@]+)/i);
      if (placeMatch && placeMatch[1]) {
        const decoded = decodeURIComponent(placeMatch[1].replace(/\+/g, ' ')).trim();
        if (decoded) {
          label = decoded;
          address = decoded;
        }
      }
    }

    // Check /maps/search/<Query>/
    if (!label) {
      const searchMatch = parsed.pathname.match(/\/maps\/search\/([^/@]+)/i);
      if (searchMatch && searchMatch[1]) {
        const decoded = decodeURIComponent(searchMatch[1].replace(/\+/g, ' ')).trim();
        if (decoded) {
          label = decoded;
          address = decoded;
        }
      }
    }
  } catch {
    // ignore malformed URL
  }

  return { label, address, location, travelMode };
}

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  let rawInput = '';
  let sharedTitle = '';

  if (req.method === 'POST' && req.body && typeof req.body === 'object') {
    const body = req.body as Record<string, unknown>;
    rawInput = String(body.input || body.url || body.text || '').trim();
    sharedTitle = String(body.title || '').trim();
  } else {
    const q = req.query || {};
    rawInput = String(q.url || q.text || q.input || '').trim();
    sharedTitle = String(q.title || '').trim();
  }

  if (!rawInput && !sharedTitle) {
    res.status(400).json({ error: 'Nessun link o testo Google Maps fornito.' });
    return;
  }

  const candidateUrl = extractFirstUrl(rawInput);
  const textWithoutUrl = rawInput.replace(/https?:\/\/[^\s"'<>]+/gi, '').replace(/\s+/g, ' ').trim();

  let resolvedUrl = candidateUrl || '';
  if (candidateUrl && isAllowedGoogleMapsUrl(candidateUrl)) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const response = await fetch(candidateUrl, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36',
          'Accept-Language': 'it-IT,it;q=0.9,en;q=0.8',
        },
      });
      clearTimeout(timer);
      if (response.url && isAllowedGoogleMapsUrl(response.url)) {
        resolvedUrl = response.url;
      }
    } catch {
      // Fallback to original URL & shared text
    }
  }

  const parsed = resolvedUrl
    ? parseGoogleUrlDetails(resolvedUrl)
    : { label: '', address: '', location: null, travelMode: null };

  // Prefer human-readable shared text/title when available
  const cleanTitle = sharedTitle && !sharedTitle.toLowerCase().includes('google maps') ? sharedTitle : '';
  const finalLabel =
    cleanTitle ||
    parsed.label ||
    textWithoutUrl ||
    (parsed.location ? `${parsed.location.lat.toFixed(5)}, ${parsed.location.lng.toFixed(5)}` : '');
  const finalAddress = textWithoutUrl || parsed.address || finalLabel;

  if (!finalLabel && !parsed.location) {
    res.status(422).json({
      error: 'Non sono riuscito a leggere la destinazione dal link condiviso.',
      resolvedUrl,
    });
    return;
  }

  res.status(200).json({
    label: finalLabel.slice(0, 120),
    address: finalAddress.slice(0, 200),
    location: parsed.location,
    travelMode: parsed.travelMode,
    resolvedUrl,
  });
}
