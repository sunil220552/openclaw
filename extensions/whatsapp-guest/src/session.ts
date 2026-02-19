import * as fs from "node:fs";
import * as path from "node:path";
import type { GuestSessionState } from "./types.js";

const STATE_FILENAME = "session-state.json";

function statePath(userDataDir: string): string {
  return path.join(userDataDir, STATE_FILENAME);
}

/**
 * Read session state metadata from disk.
 */
export function readSessionState(userDataDir: string): GuestSessionState {
  const defaults: GuestSessionState = {
    registered: false,
    registeredAt: null,
    guestName: null,
    inviteUrl: null,
    lastMessageAt: null,
    lastError: null,
    messageCount: 0,
  };

  try {
    const raw = fs.readFileSync(statePath(userDataDir), "utf-8");
    return { ...defaults, ...JSON.parse(raw) };
  } catch {
    return defaults;
  }
}

/**
 * Write session state metadata to disk.
 */
export function writeSessionState(userDataDir: string, state: Partial<GuestSessionState>): void {
  const current = readSessionState(userDataDir);
  const next = { ...current, ...state };
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.writeFileSync(statePath(userDataDir), JSON.stringify(next, null, 2), "utf-8");
}

/**
 * Mark session as registered.
 */
export function markRegistered(userDataDir: string, guestName: string, inviteUrl: string): void {
  writeSessionState(userDataDir, {
    registered: true,
    registeredAt: new Date().toISOString(),
    guestName,
    inviteUrl,
    lastError: null,
  });
}

/**
 * Record that a message was sent or received.
 */
export function recordMessageActivity(userDataDir: string): void {
  const current = readSessionState(userDataDir);
  writeSessionState(userDataDir, {
    lastMessageAt: new Date().toISOString(),
    messageCount: current.messageCount + 1,
  });
}

/**
 * Check if the Chrome profile has the expected files for a valid session.
 * The primary persistence is via Chrome's userDataDir (IndexedDB, cookies, etc.).
 */
export function isSessionHealthy(userDataDir: string): boolean {
  const localStatePath = path.join(userDataDir, "Local State");
  const preferencesPath = path.join(userDataDir, "Default", "Preferences");
  return fs.existsSync(localStatePath) && fs.existsSync(preferencesPath);
}

/**
 * Wipe the session entirely (for recovery from corruption).
 */
export function wipeSession(userDataDir: string): void {
  if (fs.existsSync(userDataDir)) {
    fs.rmSync(userDataDir, { recursive: true, force: true });
    console.log(`[whatsapp-guest] Wiped session directory: ${userDataDir}`);
  }
}

/**
 * Record an error in session state.
 */
export function recordError(userDataDir: string, error: string): void {
  writeSessionState(userDataDir, { lastError: error });
}
