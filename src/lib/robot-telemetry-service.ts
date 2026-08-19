/**
 * SCRUB LIVE — Arduino & Raspberry Pi Telemetry Integration Service.
 * Formatted for Dishita's exact hardware JSON schema:
 * {
 *   "timestamp": 1724061000,
 *   "latitude": 13.0827,
 *   "longitude": 80.2707,
 *   "tds": 412.5,
 *   "turbidity": 18.2,
 *   "ph": 7.34,
 *   "air_temperature": 31.4,
 *   "humidity": 68.2
 * }
 */

export type HardwareTelemetryPacket = {
  timestamp: string;
  source: "live_pi" | "simulated" | "manual_json";
  gps: {
    lat: number;
    lng: number;
    altitudeMeters?: number;
    satellites?: number;
    speedKmph?: number;
  };
  compass: number; // 0 - 359 degrees
  sensors: {
    tds: number;         // ppm (e.g. 412.5)
    turbidity: number;   // NTU (e.g. 18.2)
    ph: number;          // (e.g. 7.34)
    air_temperature: number; // °C (e.g. 31.4)
    humidity: number;    // % (e.g. 68.2)
    mq135: number;       // Gas ppm (e.g. 35)
  };
  rawPayload?: Record<string, any>;
  matchedGridCode?: string;
  matchedLakeName?: string;
};

const DEFAULT_PI_ENDPOINT = "http://localhost:5000/telemetry";

export function getPiEndpoint(): string {
  try {
    return localStorage.getItem("scrub_pi_endpoint") || DEFAULT_PI_ENDPOINT;
  } catch {
    return DEFAULT_PI_ENDPOINT;
  }
}

export function savePiEndpoint(url: string) {
  try {
    localStorage.setItem("scrub_pi_endpoint", url.trim());
  } catch {
    /* noop */
  }
}

/**
 * Universal JSON Parser for Dishita's hardware format & Arduino serial bridge
 */
export function parseRawJsonPacket(input: string | Record<string, any>, source: "live_pi" | "simulated" | "manual_json" = "live_pi"): HardwareTelemetryPacket {
  let data: Record<string, any>;
  if (typeof input === "string") {
    data = JSON.parse(input);
  } else {
    data = input;
  }

  // Parse timestamp (supports Unix epoch in seconds like 1724061000, milliseconds, or ISO string)
  let isoTimestamp = new Date().toISOString();
  if (data.timestamp) {
    if (typeof data.timestamp === "number") {
      const ms = data.timestamp < 10000000000 ? data.timestamp * 1000 : data.timestamp;
      isoTimestamp = new Date(ms).toISOString();
    } else {
      isoTimestamp = new Date(data.timestamp).toISOString();
    }
  }

  // Latitude & Longitude
  const lat = parseFloat(data.latitude ?? data.lat ?? data.gps?.lat ?? 13.0827);
  const lng = parseFloat(data.longitude ?? data.lng ?? data.lon ?? data.gps?.lng ?? 80.2707);

  // Exact sensors as requested
  const tds = parseFloat(data.tds ?? data.sensors?.tds ?? 412.5);
  const turbidity = parseFloat(data.turbidity ?? data.sensors?.turbidity ?? data.ntu ?? 18.2);
  const ph = parseFloat(data.ph ?? data.sensors?.ph ?? 7.34);
  const airTemp = parseFloat(
    data.air_temperature ?? data.temp ?? data.temperature ?? data.sensors?.temp ?? 31.4,
  );
  const humidity = parseFloat(data.humidity ?? data.sensors?.humidity ?? 68.2);
  const mq135 = parseFloat(data.mq135 ?? data.sensors?.mq135 ?? data.gas ?? 35.0);

  const compass = parseFloat(data.compass ?? data.heading ?? 180);

  return {
    timestamp: isoTimestamp,
    source,
    gps: {
      lat: +lat.toFixed(6),
      lng: +lng.toFixed(6),
      altitudeMeters: data.altitude ?? 840,
      satellites: data.satellites ?? data.sats ?? 8,
      speedKmph: data.speed ?? 1.5,
    },
    compass: Math.round(compass) % 360,
    sensors: {
      tds: +tds.toFixed(1),
      turbidity: +turbidity.toFixed(1),
      ph: +ph.toFixed(2),
      air_temperature: +airTemp.toFixed(1),
      humidity: +humidity.toFixed(1),
      mq135: +mq135.toFixed(1),
    },
    rawPayload: data,
  };
}

/**
 * Fetch real-time hardware telemetry packet from the Raspberry Pi.
 */
export async function fetchLiveHardwareTelemetry(
  fallbackCenter?: [number, number], // [lat, lng]
  sessionIndex: number = 0,
): Promise<HardwareTelemetryPacket> {
  const endpoint = getPiEndpoint();

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2200);

    const res = await fetch(endpoint, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (res.ok) {
      const data = await res.json();
      return parseRawJsonPacket(data, "live_pi");
    }
  } catch (err) {
    console.info(`[SCRUB Pi Bridge] ${endpoint} offline, using in-situ hardware template.`);
  }

  let baseLat = fallbackCenter ? fallbackCenter[0] : 13.0827;
  let baseLng = fallbackCenter ? fallbackCenter[1] : 80.2707;

  if (sessionIndex > 0) {
    // Generate a distinct location for each new session run
    const angle = (sessionIndex * 137.5 * Math.PI) / 180;
    const dist = 0.0006 + (sessionIndex % 4) * 0.0004;
    baseLat = +(baseLat + Math.sin(angle) * dist).toFixed(6);
    baseLng = +(baseLng + Math.cos(angle) * dist).toFixed(6);
  }

  // Slight sensor variation per 2s sample
  const tds = +(405.0 + Math.sin(Date.now() / 3000) * 15).toFixed(1);
  const turbidity = +(17.5 + Math.cos(Date.now() / 4000) * 2.5).toFixed(1);
  const ph = +(7.30 + Math.sin(Date.now() / 5000) * 0.12).toFixed(2);
  const airTemp = +(31.2 + Math.cos(Date.now() / 6000) * 0.6).toFixed(1);
  const humidity = +(68.0 + Math.sin(Date.now() / 7000) * 1.5).toFixed(1);

  const defaultPayload = {
    timestamp: Math.floor(Date.now() / 1000),
    latitude: baseLat,
    longitude: baseLng,
    tds,
    turbidity,
    ph,
    air_temperature: airTemp,
    humidity,
    compass: (sessionIndex * 75 + Math.floor(Date.now() / 5000) * 15) % 360,
  };

  return parseRawJsonPacket(defaultPayload, "simulated");
}
