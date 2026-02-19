import type { Page } from "playwright-core";

/**
 * Apply stealth patches to a page via addInitScript.
 * Must be called BEFORE any navigation.
 */
export async function applyStealthPatches(page: Page): Promise<void> {
  await page.addInitScript(() => {
    // Hide navigator.webdriver flag (primary automation detection).
    Object.defineProperty(navigator, "webdriver", {
      get: () => false,
      configurable: true,
    });

    // Remove Chrome DevTools Protocol artifacts that WhatsApp checks.
    // These are injected by CDP and start with "cdc_".
    const cleanCdpArtifacts = () => {
      for (const key of Object.keys(window)) {
        if (key.startsWith("cdc_") || key.startsWith("__cdc_")) {
          try {
            delete (window as unknown as Record<string, unknown>)[key];
          } catch {
            // Some properties may not be deletable
          }
        }
      }
    };
    cleanCdpArtifacts();
    // Re-run periodically since CDP may re-inject artifacts.
    setInterval(cleanCdpArtifacts, 2000);

    // Override navigator.permissions.query to report "granted" for notifications.
    const originalQuery = navigator.permissions.query.bind(navigator.permissions);
    navigator.permissions.query = async (desc: PermissionDescriptor) => {
      if (desc.name === "notifications") {
        return { state: "granted", onchange: null } as PermissionStatus;
      }
      return originalQuery(desc);
    };
  });
}

/**
 * Chrome launch arguments for anti-detection.
 */
export const STEALTH_CHROME_ARGS: string[] = [
  "--disable-blink-features=AutomationControlled",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-sync",
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-features=Translate,MediaRouter",
  "--disable-session-crashed-bubble",
  "--hide-crash-restore-bubble",
  "--password-store=basic",
];
