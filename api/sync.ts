declare const process: { env: Record<string, string | undefined> };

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

interface SharedCommand {
  id: string;
  timestamp: number;
  label: string;
  address: string;
  location?: { lat: number; lng: number } | null;
  travelMode?: 'WALKING' | 'DRIVING' | 'BICYCLING' | 'TRANSIT' | null;
}

// Warm-instance in-memory store (works zero-config on Vercel when glasses poll the same room)
const memoryStore = new Map<string, SharedCommand>();

function sanitizeRoom(raw: unknown): string {
  return String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 24);
}

function getKvConfig(): { url: string; token: string } | null {
  const url = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '').trim();
  const token = (process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
  if (url && token) return { url: url.replace(/\/+$/, ''), token };
  return null;
}

async function kvSet(room: string, command: SharedCommand): Promise<boolean> {
  const kv = getKvConfig();
  if (!kv) return false;
  try {
    const key = `mrbd_sync_${room}`;
    const value = JSON.stringify(command);
    // Upstash / Vercel KV REST API: SET key value EX 900 (15 min TTL)
    const resp = await fetch(`${kv.url}/set/${encodeURIComponent(key)}/${encodeURIComponent(value)}?EX=900`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${kv.token}` },
    });
    return resp.ok;
  } catch {
    return false;
  }
}

async function kvGet(room: string): Promise<SharedCommand | null> {
  const kv = getKvConfig();
  if (!kv) return null;
  try {
    const key = `mrbd_sync_${room}`;
    const resp = await fetch(`${kv.url}/get/${encodeURIComponent(key)}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${kv.token}` },
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as { result?: string | null };
    if (!data?.result) return null;
    return JSON.parse(data.result) as SharedCommand;
  } catch {
    return null;
  }
}

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  const kvConfigured = Boolean(getKvConfig());

  if (req.method === 'POST') {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const room = sanitizeRoom(body.room || req.query?.room);
    if (room.length < 3) {
      res.status(400).json({ error: 'Codice sync non valido (minimo 3 caratteri).' });
      return;
    }

    const label = String(body.label || body.address || '').trim().slice(0, 120);
    const address = String(body.address || label).trim().slice(0, 200);
    if (!label) {
      res.status(400).json({ error: 'Destinazione mancante.' });
      return;
    }

    const rawLoc = body.location as { lat?: unknown; lng?: unknown } | null | undefined;
    const location =
      rawLoc &&
      typeof rawLoc.lat === 'number' &&
      typeof rawLoc.lng === 'number' &&
      Number.isFinite(rawLoc.lat) &&
      Number.isFinite(rawLoc.lng)
        ? { lat: rawLoc.lat, lng: rawLoc.lng }
        : null;

    const rawMode = String(body.travelMode || '').toUpperCase();
    const travelMode =
      rawMode === 'WALKING' || rawMode === 'DRIVING' || rawMode === 'BICYCLING' || rawMode === 'TRANSIT'
        ? rawMode
        : null;

    const command: SharedCommand = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: Date.now(),
      label,
      address,
      location,
      travelMode,
    };

    memoryStore.set(room, command);
    const savedKv = await kvSet(room, command);

    res.status(200).json({
      ok: true,
      room,
      storage: savedKv ? 'kv' : 'memory',
      command,
    });
    return;
  }

  if (req.method === 'GET') {
    const room = sanitizeRoom(req.query?.room);
    if (room.length < 3) {
      res.status(400).json({ error: 'Parametro room mancante.' });
      return;
    }

    const after = Number(req.query?.after || 0);
    let command: SharedCommand | null = null;

    if (kvConfigured) {
      command = await kvGet(room);
    }
    if (!command) {
      command = memoryStore.get(room) ?? null;
    }

    // Expire stale in-memory commands older than 15 minutes
    if (command && Date.now() - command.timestamp > 15 * 60 * 1000) {
      memoryStore.delete(room);
      command = null;
    }

    if (command && command.timestamp > after) {
      res.status(200).json({
        hasUpdate: true,
        storage: kvConfigured ? 'kv' : 'memory',
        command,
      });
      return;
    }

    res.status(200).json({
      hasUpdate: false,
      storage: kvConfigured ? 'kv' : 'memory',
      command: null,
    });
    return;
  }

  res.status(405).json({ error: 'Method not allowed' });
}
