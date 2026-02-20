import { execSync, spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { chromium } from "playwright-core";
import type { BrowserSession, WhatsAppGuestConfig } from "../types.js";
import { STEALTH_CHROME_ARGS } from "./anti-detect.js";

// ── Chrome executable detection ──

const CHROME_PATHS: Record<string, string[]> = {
  darwin: [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  ],
  linux: [
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/snap/bin/chromium",
    "/usr/bin/brave-browser",
    "/usr/bin/microsoft-edge",
  ],
  win32: [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    `${os.homedir()}\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe`,
  ],
};

function findChrome(customPath?: string): string {
  if (customPath) {
    if (!fs.existsSync(customPath)) {
      throw new Error(`Chrome not found at specified path: ${customPath}`);
    }
    return customPath;
  }

  const paths = CHROME_PATHS[process.platform] ?? [];
  for (const p of paths) {
    if (fs.existsSync(p)) {
      return p;
    }
  }
  throw new Error(
    `No Chrome installation found. Set WHATSAPP_GUEST_CHROME_PATH or install Chrome.\nSearched: ${paths.join(", ")}`,
  );
}

// ── Port availability ──

async function findAvailablePort(startPort: number): Promise<number> {
  for (let port = startPort; port < startPort + 100; port++) {
    const available = await new Promise<boolean>((resolve) => {
      const server = net.createServer();
      server.listen(port, "127.0.0.1", () => {
        server.close(() => resolve(true));
      });
      server.on("error", () => resolve(false));
    });
    if (available) {
      return port;
    }
  }
  throw new Error(`No available port found starting from ${startPort}`);
}

// ── CDP readiness polling ──

async function waitForCdp(port: number, timeoutMs = 15_000): Promise<string> {
  const url = `http://127.0.0.1:${port}/json/version`;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (response.ok) {
        const data = (await response.json()) as { webSocketDebuggerUrl?: string };
        if (data.webSocketDebuggerUrl) {
          return data.webSocketDebuggerUrl;
        }
      }
    } catch {
      // Not ready yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Chrome CDP did not become ready on port ${port} within ${timeoutMs}ms`);
}

// ── Kill stale Chrome processes using our userDataDir ──

function killStaleChrome(userDataDir: string): void {
  try {
    const resolvedDir = path.resolve(userDataDir);
    // Find processes with our userDataDir in their command line.
    const output = execSync(`pgrep -f "user-data-dir=${resolvedDir}" 2>/dev/null || true`, {
      encoding: "utf-8",
      timeout: 5000,
    }).trim();
    if (!output) return;

    const pids = output
      .split("\n")
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => !isNaN(n) && n !== process.pid);

    if (pids.length > 0) {
      console.log(`[whatsapp-guest] Killing ${pids.length} stale Chrome process(es)...`);
      for (const pid of pids) {
        try {
          process.kill(pid, "SIGTERM");
        } catch {
          // Already dead
        }
      }
      // Give them a moment to exit.
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        const stillAlive = pids.some((pid) => {
          try {
            process.kill(pid, 0);
            return true;
          } catch {
            return false;
          }
        });
        if (!stillAlive) break;
        // Synchronous sleep via busy-wait (only during startup).
        const waitUntil = Date.now() + 100;
        while (Date.now() < waitUntil) {
          /* spin */
        }
      }
      // Force-kill any survivors.
      for (const pid of pids) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Already dead
        }
      }
    }
  } catch {
    // pgrep not available or other error -- proceed anyway.
  }
}

// ── Remove Chrome lock files ──

function removeLockFiles(userDataDir: string): void {
  const lockFiles = ["SingletonLock", "SingletonCookie", "SingletonSocket"];
  for (const name of lockFiles) {
    const lockPath = path.join(userDataDir, name);
    try {
      fs.unlinkSync(lockPath);
    } catch {
      // Doesn't exist or can't remove -- fine.
    }
  }
}

// ── Main launch ──

export async function launchChrome(config: WhatsAppGuestConfig): Promise<BrowserSession> {
  const chromePath = findChrome(config.chromePath);
  const userDataDir = path.resolve(config.userDataDir);
  fs.mkdirSync(userDataDir, { recursive: true });

  // Kill any stale Chrome processes using our userDataDir and clean up locks.
  killStaleChrome(userDataDir);
  removeLockFiles(userDataDir);

  const cdpPort = await findAvailablePort(19222);

  const args: string[] = [
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${userDataDir}`,
    ...STEALTH_CHROME_ARGS,
  ];

  if (config.headless) {
    args.push("--headless=new", "--disable-gpu");
  }
  if (process.platform === "linux") {
    args.push("--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage");
  }

  // Open a blank tab so CDP has a target.
  args.push("about:blank");

  console.log(`[whatsapp-guest] Spawning Chrome on CDP port ${cdpPort}...`);
  const proc = spawn(chromePath, args, {
    stdio: "pipe",
    env: { ...process.env, HOME: os.homedir() },
  });

  // Collect stderr for diagnostics on failure.
  let stderrBuf = "";
  proc.stderr?.on("data", (chunk: Buffer) => {
    stderrBuf += chunk.toString();
    if (stderrBuf.length > 4096) {
      stderrBuf = stderrBuf.slice(-2048);
    }
  });

  proc.on("error", (err) => {
    console.error(`[whatsapp-guest] Chrome process error: ${err.message}`);
  });

  // Detect early exit.
  let earlyExit = false;
  proc.on("exit", (code) => {
    if (code !== null && code !== 0) {
      earlyExit = true;
      console.error(`[whatsapp-guest] Chrome exited early with code ${code}`);
    }
  });

  let wsUrl: string;
  try {
    wsUrl = await waitForCdp(cdpPort);
  } catch (err) {
    proc.kill("SIGKILL");
    const exitInfo = earlyExit
      ? " (Chrome exited early -- is another instance using this profile?)"
      : "";
    throw new Error(
      `Failed to launch Chrome for WhatsApp guest.${exitInfo}\nChrome: ${chromePath}\nPort: ${cdpPort}\nStderr: ${stderrBuf.slice(-500)}\n${String(err)}`,
    );
  }

  // Connect Playwright via CDP.
  const browser = await chromium.connectOverCDP(wsUrl);
  const contexts = browser.contexts();
  const context = contexts[0] ?? (await browser.newContext());
  const pages = context.pages();
  const page = pages[0] ?? (await context.newPage());

  const cleanup = async () => {
    try {
      await browser.close();
    } catch {
      // Browser may already be closed
    }
    try {
      proc.kill("SIGTERM");
    } catch {
      // Process may already be dead
    }
    // Give SIGTERM a moment, then force-kill if still running.
    await new Promise((r) => setTimeout(r, 1000));
    if (proc.exitCode == null) {
      try {
        proc.kill("SIGKILL");
      } catch {
        // ignore
      }
    }
  };

  return {
    browser,
    context,
    page,
    process: proc,
    userDataDir,
    cdpPort,
    cleanup,
  };
}
