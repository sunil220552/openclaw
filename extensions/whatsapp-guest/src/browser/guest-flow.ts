import * as fs from "node:fs";
import * as path from "node:path";
import type { Page } from "playwright-core";
import type { WhatsAppGuestConfig } from "../types.js";
import { applyStealthPatches } from "./anti-detect.js";
import { SELECTORS, TOS_BUTTON_TEXTS } from "./selectors.js";

type GuestFlowResult = {
  alreadyRegistered: boolean;
  screenshotPath?: string;
};

/**
 * Complete the WhatsApp guest registration flow:
 * 1. Apply stealth patches
 * 2. Navigate to invite URL
 * 3. Check for error states / existing session
 * 4. Click "Continue as guest" / ToS acceptance
 * 5. Enter guest name
 * 6. Wait for chat input (registration complete)
 * 7. Send greeting message
 */
export async function completeGuestFlow(
  page: Page,
  config: WhatsAppGuestConfig,
): Promise<GuestFlowResult> {
  // Apply stealth patches before any navigation.
  await applyStealthPatches(page);

  // Validate invite URL -- NEVER navigate to web.whatsapp.com main app.
  const url = config.inviteUrl;
  if (!url.includes("/dl/") && !url.includes("mode=g")) {
    console.warn(
      "[whatsapp-guest] Warning: invite URL does not look like a guest invite link. " +
        "Expected URL containing /dl/ or mode=g.",
    );
  }
  if (url.startsWith("https://web.whatsapp.com") && !url.includes("mode=g")) {
    throw new Error(
      "NEVER navigate to web.whatsapp.com main app -- this corrupts guest session storage. " +
        "Use the invite URL directly.",
    );
  }

  console.log("[whatsapp-guest] Navigating to invite URL...");
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });

  // Wait for the page to settle.
  await page.waitForTimeout(2000);

  // ── Check error states ──

  // Download redirect means corrupted session.
  const downloadLink = await page.$(SELECTORS.downloadRedirect);
  if (downloadLink) {
    throw new Error(
      "WhatsApp redirected to download page. Session is corrupted. " +
        "Delete the userDataDir and restart to re-register.",
    );
  }

  // QR code means wrong URL (main app instead of guest invite).
  const qrCanvas = await page.$(SELECTORS.qrCodeCanvas);
  if (qrCanvas) {
    throw new Error(
      "WhatsApp is showing a QR code login page. " +
        "This means the URL is not a guest invite link. Check WHATSAPP_GUEST_INVITE_URL.",
    );
  }

  // ── Check if already in chat (session restored) ──

  const chatInput = await page.$(SELECTORS.chatInput);
  if (chatInput) {
    console.log("[whatsapp-guest] Session restored -- already in chat.");
    return { alreadyRegistered: true };
  }
  // Also check fallback selector.
  const chatInputFallback = await page.$(SELECTORS.chatInputFallback);
  if (chatInputFallback) {
    console.log("[whatsapp-guest] Session restored -- already in chat (fallback selector).");
    return { alreadyRegistered: true };
  }

  // ── Click "Continue as guest" / ToS button ──

  console.log("[whatsapp-guest] Looking for ToS / Continue as guest button...");
  let tosClicked = false;
  for (const text of TOS_BUTTON_TEXTS) {
    try {
      const button = page.getByRole("button", { name: text });
      if (await button.isVisible({ timeout: 3000 })) {
        await button.click();
        tosClicked = true;
        console.log(`[whatsapp-guest] Clicked "${text}" button.`);
        break;
      }
    } catch {
      // Try next text variant
    }
  }

  if (!tosClicked) {
    // Fallback: try any visible button with matching partial text.
    for (const text of TOS_BUTTON_TEXTS) {
      try {
        const button = page.locator(`button:has-text("${text}")`).first();
        if (await button.isVisible({ timeout: 2000 })) {
          await button.click();
          tosClicked = true;
          console.log(`[whatsapp-guest] Clicked "${text}" button (fallback locator).`);
          break;
        }
      } catch {
        // continue
      }
    }
  }

  if (!tosClicked) {
    await takeDebugScreenshot(page, config, "tos-not-found");
    throw new Error(
      'Could not find "Continue as guest" or ToS acceptance button. ' +
        "The page may have changed. Check screenshots for debug info.",
    );
  }

  // Wait for name input to appear.
  await page.waitForTimeout(1500);

  // ── Enter guest name ──

  console.log(`[whatsapp-guest] Entering guest name: ${config.guestName}`);
  let nameEntered = false;

  // Try standard input first.
  const nameInput = await page.$(SELECTORS.nameInput);
  if (nameInput) {
    await nameInput.click();
    await nameInput.fill(config.guestName);
    nameEntered = true;
  }

  // Try contenteditable input fallback.
  if (!nameEntered) {
    const ceInput = await page.$(SELECTORS.nameInputContentEditable);
    if (ceInput) {
      await ceInput.click();
      await page.keyboard.type(config.guestName, { delay: 30 });
      nameEntered = true;
    }
  }

  if (!nameEntered) {
    await takeDebugScreenshot(page, config, "name-input-not-found");
    throw new Error("Could not find name input field after ToS acceptance.");
  }

  // Look for and click a "Next" or "Continue" or "Start chatting" button after entering name.
  await page.waitForTimeout(500);
  const nextTexts = ["Next", "Continue", "Start chatting", "Continue as guest"];
  for (const text of nextTexts) {
    try {
      const button = page.getByRole("button", { name: text });
      if (await button.isVisible({ timeout: 2000 })) {
        await button.click();
        console.log(`[whatsapp-guest] Clicked "${text}" after name entry.`);
        break;
      }
    } catch {
      // Try next
    }
  }

  // ── Wait for chat input (registration complete) ──

  console.log("[whatsapp-guest] Waiting for chat interface...");
  try {
    await page.waitForSelector(SELECTORS.chatInput, { timeout: 30_000 });
    console.log("[whatsapp-guest] Chat input visible -- registration complete.");
  } catch {
    // Try fallback.
    try {
      await page.waitForSelector(SELECTORS.chatInputFallback, { timeout: 10_000 });
      console.log("[whatsapp-guest] Chat input visible (fallback) -- registration complete.");
    } catch {
      await takeDebugScreenshot(page, config, "chat-input-timeout");
      throw new Error(
        "Chat input did not appear within timeout. Registration may have failed. Check screenshots.",
      );
    }
  }

  // ── Send greeting message (finalizes guest session) ──

  if (config.greetingMessage) {
    console.log("[whatsapp-guest] Sending greeting message to finalize session...");
    await sendGreeting(page, config.greetingMessage);
  }

  return { alreadyRegistered: false };
}

async function sendGreeting(page: Page, message: string): Promise<void> {
  const input = (await page.$(SELECTORS.chatInput)) ?? (await page.$(SELECTORS.chatInputFallback));
  if (!input) {
    console.warn("[whatsapp-guest] Could not find chat input for greeting.");
    return;
  }

  await input.click();
  await page.keyboard.type(message, { delay: 10 });
  await page.keyboard.press("Enter");
  console.log("[whatsapp-guest] Greeting sent.");
}

async function takeDebugScreenshot(
  page: Page,
  config: WhatsAppGuestConfig,
  label: string,
): Promise<string | undefined> {
  try {
    fs.mkdirSync(config.screenshotDir, { recursive: true });
    const filePath = path.join(config.screenshotDir, `${label}-${Date.now()}.png`);
    await page.screenshot({ path: filePath, fullPage: true });
    console.log(`[whatsapp-guest] Debug screenshot saved: ${filePath}`);
    return filePath;
  } catch (err) {
    console.warn(`[whatsapp-guest] Failed to take screenshot: ${String(err)}`);
    return undefined;
  }
}
