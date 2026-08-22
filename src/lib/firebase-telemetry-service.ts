import { initializeApp, getApps, getApp, type FirebaseApp } from "firebase/app";
import { getDatabase, ref, onValue, get, type Database } from "firebase/database";
import { getFirestore, doc, onSnapshot, getDoc, collection, query, limit, orderBy, type Firestore } from "firebase/firestore";
import { parseRawJsonPacket, type HardwareTelemetryPacket } from "./robot-telemetry-service";

export interface FirebaseConfigState {
  apiKey: string;
  databaseURL: string;
  projectId: string;
  telemetryPath: string; // e.g. "telemetry", "sensors", "live_data"
  serviceType: "rtdb" | "firestore" | "rest";
  authDomain?: string;
  storageBucket?: string;
}

export const DEFAULT_FIREBASE_CONFIG: FirebaseConfigState = {
  apiKey: (import.meta.env.VITE_FIREBASE_API_KEY as string) || "",
  databaseURL: (import.meta.env.VITE_FIREBASE_DATABASE_URL as string) || "",
  projectId: (import.meta.env.VITE_FIREBASE_PROJECT_ID as string) || "",
  telemetryPath: (import.meta.env.VITE_FIREBASE_TELEMETRY_PATH as string) || "telemetry",
  serviceType: "rtdb",
  authDomain: (import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string) || "",
  storageBucket: (import.meta.env.VITE_FIREBASE_STORAGE_BUCKET as string) || "",
};

const STORAGE_KEY = "scrub_firebase_config_v1";

export function getFirebaseConfig(): FirebaseConfigState {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      return { ...DEFAULT_FIREBASE_CONFIG, ...parsed };
    }
  } catch (err) {
    console.warn("[scrub firebase] error reading config", err);
  }
  return DEFAULT_FIREBASE_CONFIG;
}

export function saveFirebaseConfig(config: Partial<FirebaseConfigState>) {
  try {
    const current = getFirebaseConfig();
    const updated = { ...current, ...config };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
    return updated;
  } catch (err) {
    console.warn("[scrub firebase] error saving config", err);
    return getFirebaseConfig();
  }
}

/**
 * Initializes or re-initializes Firebase Client SDK App
 */
export function getOrCreateFirebaseApp(cfg?: FirebaseConfigState): FirebaseApp | null {
  const config = cfg || getFirebaseConfig();
  if (!config.apiKey && !config.projectId && !config.databaseURL) {
    return null;
  }

  const appName = "SCRUB_FIREBASE_APP";
  const existing = getApps().find((a) => a.name === appName);
  if (existing) {
    return existing;
  }

  try {
    const options: Record<string, string> = {};
    if (config.apiKey) options.apiKey = config.apiKey;
    if (config.databaseURL) options.databaseURL = config.databaseURL;
    if (config.projectId) options.projectId = config.projectId;
    if (config.authDomain) options.authDomain = config.authDomain;
    else if (config.projectId) options.authDomain = `${config.projectId}.firebaseapp.com`;
    if (config.storageBucket) options.storageBucket = config.storageBucket;
    else if (config.projectId) options.storageBucket = `${config.projectId}.appspot.com`;

    return initializeApp(options, appName);
  } catch (err) {
    console.warn("[scrub firebase] initializeApp error", err);
    return null;
  }
}

/**
 * Direct REST API / Realtime Database JSON Fetcher
 * Useful if credentials are raw REST URLs or API keys
 */
export async function fetchFirebaseTelemetryREST(cfg?: FirebaseConfigState): Promise<HardwareTelemetryPacket | null> {
  const config = cfg || getFirebaseConfig();
  let url = config.databaseURL.trim();
  if (!url) {
    if (config.projectId) {
      url = `https://${config.projectId}-default-rtdb.firebaseio.com`;
    } else {
      return null;
    }
  }

  // Normalize path
  let path = config.telemetryPath.trim().replace(/^\/+|\/+$/g, "");
  if (!path) path = "telemetry";

  // Build REST endpoint (e.g. https://<db>.firebaseio.com/telemetry.json?auth=<apiKey>)
  let restUrl = url.endsWith(".json") ? url : `${url.replace(/\/+$/, "")}/${path}.json`;
  if (config.apiKey && !restUrl.includes("auth=")) {
    restUrl += `${restUrl.includes("?") ? "&" : "?"}auth=${encodeURIComponent(config.apiKey)}`;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 4000);

  try {
    const res = await fetch(restUrl, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    if (res.ok) {
      const data = await res.json();
      if (data && typeof data === "object") {
        // If data is a collection of timestamps/keys, extract the latest entry
        let payload = data;
        if (!data.latitude && !data.lat && !data.tds) {
          const keys = Object.keys(data);
          if (keys.length > 0) {
            const lastKey = keys[keys.length - 1]!;
            payload = data[lastKey];
          }
        }
        return parseRawJsonPacket(payload, "live_pi");
      }
    }
  } catch (err) {
    clearTimeout(timeoutId);
    console.warn("[scrub firebase] REST fetch error", err);
  }

  return null;
}

/**
 * Real-time Firebase Listener (RTDB, Firestore, or REST Fallback)
 * Automatically triggers callback whenever Arduino / Pi publishes new GPS & sensor data!
 */
export function subscribeToFirebaseTelemetry(
  onData: (packet: HardwareTelemetryPacket) => void,
  onError?: (err: Error) => void,
): () => void {
  const config = getFirebaseConfig();
  const app = getOrCreateFirebaseApp(config);

  let isSubscribed = true;
  let unsubscribeFn: (() => void) | null = null;

  // 1. Try Firebase Realtime Database SDK
  if (app && config.databaseURL) {
    try {
      const db: Database = getDatabase(app);
      const path = config.telemetryPath.trim().replace(/^\/+|\/+$/g, "") || "telemetry";
      const dbRef = ref(db, path);

      unsubscribeFn = onValue(
        dbRef,
        (snapshot) => {
          if (!isSubscribed) return;
          const val = snapshot.val();
          if (val) {
            let payload = val;
            if (!val.latitude && !val.lat && !val.tds) {
              const keys = Object.keys(val);
              if (keys.length > 0) {
                payload = val[keys[keys.length - 1]!];
              }
            }
            const packet = parseRawJsonPacket(payload, "live_pi");
            onData(packet);
          }
        },
        (error) => {
          console.warn("[scrub firebase] RTDB onValue error, falling back to polling", error);
          if (onError) onError(error);
        },
      );

      return () => {
        isSubscribed = false;
        if (unsubscribeFn) unsubscribeFn();
      };
    } catch (err: any) {
      console.warn("[scrub firebase] RTDB setup error", err);
    }
  }

  // 2. Try Firestore Database SDK
  if (app && config.projectId && config.serviceType === "firestore") {
    try {
      const db: Firestore = getFirestore(app);
      const collectionName = config.telemetryPath.trim() || "telemetry";
      const docRef = doc(db, collectionName, "latest");

      unsubscribeFn = onSnapshot(
        docRef,
        (docSnap) => {
          if (!isSubscribed) return;
          if (docSnap.exists()) {
            const data = docSnap.data();
            const packet = parseRawJsonPacket(data, "live_pi");
            onData(packet);
          }
        },
        (error) => {
          console.warn("[scrub firebase] Firestore onSnapshot error", error);
          if (onError) onError(error);
        },
      );

      return () => {
        isSubscribed = false;
        if (unsubscribeFn) unsubscribeFn();
      };
    } catch (err: any) {
      console.warn("[scrub firebase] Firestore setup error", err);
    }
  }

  // 3. Fallback: Fast REST Polling every 1.5 seconds
  const intervalId = setInterval(async () => {
    if (!isSubscribed) return;
    const packet = await fetchFirebaseTelemetryREST(config);
    if (packet) {
      onData(packet);
    }
  }, 1500);

  // Initial immediate fetch
  fetchFirebaseTelemetryREST(config).then((packet) => {
    if (packet && isSubscribed) onData(packet);
  });

  return () => {
    isSubscribed = false;
    clearInterval(intervalId);
  };
}
