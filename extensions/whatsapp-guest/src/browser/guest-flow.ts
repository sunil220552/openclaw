import * as fs from "node:fs";
import * as path from "node:path";
import type { Page } from "playwright-core";
import type { WhatsAppGuestConfig } from "../types.js";
import { applyStealthPatches } from "./anti-detect.js";
import { SELECTORS } from "./selectors.js";

type GuestFlowResult = {
  alreadyRegistered: boolean;
  screenshotPath?: string;
};

/**
 * Complete the WhatsApp guest registration flow.
 *
 * Actual flow observed (Feb 2026):
 * 1. Landing page: "Download WhatsApp" (green) + "Chat as guest" (outlined)
 * 2. Click "Chat as guest" → modal appears with name input + "Continue as guest"
 * 3. Enter name, click "Continue as guest"
 * 4. WhatsApp in-app notification dialog ("Allow notifications") → dismiss
 * 5. Chrome browser notification popup → dismiss via page context
 * 6. Chat input appears → registration complete
 * 7. Send greeting message to finalize session
 */
export async function completeGuestFlow(
  page: Page,
  config: WhatsAppGuestConfig,
): Promise<GuestFlowResult> {
  // Apply stealth patches before any navigation.
  await applyStealthPatches(page);

  // Auto-dismiss browser notification permission popups.
  page.context().grantPermissions(["notifications"], {
    origin: "https://web.whatsapp.com",
  });

  // Validate invite URL -- NEVER navigate to web.whatsapp.com main app.
  const url = config.inviteUrl;
  if (
    url.startsWith("https://web.whatsapp.com") &&
    !url.includes("guest") &&
    !url.includes("invite_code")
  ) {
    throw new Error(
      "NEVER navigate to web.whatsapp.com main app -- this corrupts guest session storage. " +
        "Use the invite URL directly.",
    );
  }

  console.log("[whatsapp-guest] Navigating to invite URL...");
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });

  // Wait for the page to settle and SPA to hydrate.
  await page.waitForTimeout(5000);

  // Log current page URL and state for debugging.
  const currentUrl = page.url();
  console.log(`[whatsapp-guest] Current URL: ${currentUrl}`);

  // Debug: dump what elements we can find.
  const debugInfo = await page.evaluate(() => {
    const editables = document.querySelectorAll('[contenteditable="true"]');
    const textboxes = document.querySelectorAll('[role="textbox"]');
    const inputs = document.querySelectorAll("input, textarea");
    const buttons = Array.from(document.querySelectorAll("button")).map((b) =>
      b.textContent?.trim().slice(0, 50),
    );
    const editableInfo = Array.from(editables).map((el) => ({
      tag: el.tagName,
      ariaLabel: el.getAttribute("aria-label"),
      ariaPlaceholder: el.getAttribute("aria-placeholder"),
      title: el.getAttribute("title"),
      role: el.getAttribute("role"),
    }));
    const inputInfo = Array.from(inputs).map((el) => ({
      tag: el.tagName,
      type: el.getAttribute("type"),
      placeholder: el.getAttribute("placeholder"),
      ariaLabel: el.getAttribute("aria-label"),
      name: el.getAttribute("name"),
      className: el.className?.slice?.(0, 60),
    }));
    // Look for any element with "Type a message" anywhere.
    const typeMessageEls: Array<Record<string, string | null>> = [];
    const allEls = document.querySelectorAll("*");
    for (const el of allEls) {
      const attrs = [
        el.getAttribute("placeholder"),
        el.getAttribute("aria-placeholder"),
        el.getAttribute("aria-label"),
        el.getAttribute("title"),
        el.getAttribute("data-placeholder"),
      ];
      if (attrs.some((a) => a && a.toLowerCase().includes("type a message"))) {
        typeMessageEls.push({
          tag: el.tagName,
          id: el.id,
          className: el.className?.toString?.()?.slice(0, 80) ?? "",
          placeholder: el.getAttribute("placeholder"),
          ariaPlaceholder: el.getAttribute("aria-placeholder"),
          ariaLabel: el.getAttribute("aria-label"),
          contentEditable: el.getAttribute("contenteditable"),
          role: el.getAttribute("role"),
        });
      }
    }
    // Check footer area for any interactive elements.
    const footerEls = document.querySelectorAll(
      "footer *, [data-testid*='compose'], [data-testid*='input'], [data-testid*='msg']",
    );
    const footerInfo = Array.from(footerEls)
      .slice(0, 10)
      .map((el) => ({
        tag: el.tagName,
        role: el.getAttribute("role"),
        contentEditable: el.getAttribute("contenteditable"),
        dataTestid: el.getAttribute("data-testid"),
        ariaLabel: el.getAttribute("aria-label"),
        placeholder: el.getAttribute("placeholder"),
      }));
    return {
      editableCount: editables.length,
      textboxCount: textboxes.length,
      inputCount: inputs.length,
      editables: editableInfo,
      inputs: inputInfo,
      typeMessageEls,
      footerEls: footerInfo,
      buttons: buttons.filter(Boolean),
      title: document.title,
    };
  });
  console.log("[whatsapp-guest] Page debug info:", JSON.stringify(debugInfo, null, 2));

  // ── Check if already in chat (session restored from persistent context) ──

  if (await isChatReady(page)) {
    console.log("[whatsapp-guest] Session restored -- already in chat.");
    await dismissNotificationDialogs(page);
    return { alreadyRegistered: true };
  }

  // ── Step 1: Click "Chat as guest" on the landing page ──

  console.log("[whatsapp-guest] Looking for 'Chat as guest' button on landing page...");
  const step1Clicked = await clickButtonByText(page, SELECTORS.chatAsGuestButton.texts, 8000);

  if (!step1Clicked) {
    // Maybe we landed directly on the modal or chat (session partially/fully restored).
    const nameInput = await page.$(SELECTORS.nameInput);
    const continueBtn = await findButtonByText(page, SELECTORS.continueAsGuestButton.texts);
    // Also re-check chat readiness with a bit more wait.
    await page.waitForTimeout(2000);
    if (await isChatReady(page)) {
      console.log("[whatsapp-guest] Session restored (detected on retry) -- already in chat.");
      await dismissNotificationDialogs(page);
      return { alreadyRegistered: true };
    }
    if (!nameInput && !continueBtn) {
      await takeDebugScreenshot(page, config, "chat-as-guest-not-found");
      throw new Error(
        'Could not find "Chat as guest" button on landing page. Check screenshots for debug info.',
      );
    }
    console.log("[whatsapp-guest] Skipped step 1 -- already past landing page.");
  } else {
    console.log('[whatsapp-guest] Clicked "Chat as guest".');
  }

  // Wait for modal to appear.
  await page.waitForTimeout(2000);

  // ── Step 2: Enter name in the modal ──

  console.log(`[whatsapp-guest] Entering guest name: ${config.guestName}`);
  let nameEntered = false;

  // Try standard text input first (inside the modal).
  const nameInput = await page.$(SELECTORS.nameInput);
  if (nameInput) {
    await nameInput.click();
    // Clear any existing text first.
    await nameInput.fill("");
    await nameInput.fill(config.guestName);
    nameEntered = true;
  }

  // Try contenteditable input fallback.
  if (!nameEntered) {
    const ceInput = await page.$(SELECTORS.nameInputContentEditable);
    if (ceInput) {
      await ceInput.click();
      await page.keyboard.press("Control+A");
      await page.keyboard.press("Backspace");
      await page.keyboard.type(config.guestName, { delay: 30 });
      nameEntered = true;
    }
  }

  if (!nameEntered) {
    await takeDebugScreenshot(page, config, "name-input-not-found");
    throw new Error('Could not find name input field in "Chat as guest" modal.');
  }

  // ── Step 3: Click "Continue as guest" in the modal ──

  await page.waitForTimeout(500);
  console.log('[whatsapp-guest] Clicking "Continue as guest"...');
  const step3Clicked = await clickButtonByText(page, SELECTORS.continueAsGuestButton.texts, 5000);

  if (!step3Clicked) {
    await takeDebugScreenshot(page, config, "continue-as-guest-not-found");
    throw new Error(
      'Could not find "Continue as guest" button in modal. Check screenshots for debug info.',
    );
  }
  console.log('[whatsapp-guest] Clicked "Continue as guest".');

  // ── Step 4: Dismiss notification dialogs + wait for chat ──

  console.log("[whatsapp-guest] Waiting for chat interface...");

  // Proactively dismiss notification dialogs that may appear BEFORE/OVER the chat.
  // Give the page a moment to show the dialog.
  await page.waitForTimeout(2000);
  await dismissNotificationDialogs(page);

  // Now wait for chat input using all known selectors.
  const chatReady = await waitForChatReady(page, 30_000);
  if (!chatReady) {
    // Try dismissing dialogs again and retry.
    await dismissNotificationDialogs(page);
    const retryReady = await waitForChatReady(page, 10_000);
    if (!retryReady) {
      await takeDebugScreenshot(page, config, "chat-input-timeout");
      throw new Error(
        "Chat input did not appear within timeout. Registration may have failed. Check screenshots.",
      );
    }
  }

  // Dismiss any remaining notification dialogs.
  await dismissNotificationDialogs(page);

  console.log("[whatsapp-guest] Chat interface ready -- registration complete.");

  // ── Step 5: Send greeting message (finalizes guest session) ──

  if (config.greetingMessage) {
    console.log("[whatsapp-guest] Sending greeting message to finalize session...");
    await sendGreeting(page, config.greetingMessage);
  }

  return { alreadyRegistered: false };
}

// ── Helpers ──

async function isChatReady(page: Page): Promise<boolean> {
  // Try CSS selectors first.
  for (const selector of SELECTORS.chatInputSelectors) {
    try {
      const el = await page.$(selector);
      if (el) return true;
    } catch {
      // ignore
    }
  }
  // Fallback: use page.evaluate to find any element with "Type a message" text.
  return await findChatInputByText(page);
}

async function findChatInputByText(page: Page): Promise<boolean> {
  try {
    return await page.evaluate((placeholderText) => {
      // Check textarea and input elements (WhatsApp guest uses <textarea>).
      const inputs = document.querySelectorAll("textarea, input");
      for (const el of inputs) {
        const label =
          el.getAttribute("aria-label") ??
          el.getAttribute("placeholder") ??
          el.getAttribute("aria-placeholder") ??
          "";
        if (label.toLowerCase().includes(placeholderText.toLowerCase())) {
          return true;
        }
      }
      // Also check contenteditable elements (fallback for non-guest mode).
      const editables = document.querySelectorAll('[contenteditable="true"]');
      for (const el of editables) {
        const placeholder =
          el.getAttribute("aria-placeholder") ??
          el.getAttribute("aria-label") ??
          el.getAttribute("title") ??
          "";
        if (placeholder.toLowerCase().includes(placeholderText.toLowerCase())) {
          return true;
        }
      }
      // Check for #guest-chat-input directly.
      if (document.getElementById("guest-chat-input")) return true;
      return false;
    }, SELECTORS.chatInputPlaceholderText);
  } catch {
    return false;
  }
}

async function waitForChatReady(page: Page, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (await isChatReady(page)) {
      console.log("[whatsapp-guest] Chat input detected.");
      return true;
    }
    await page.waitForTimeout(500);
  }
  return false;
}

async function clickButtonByText(
  page: Page,
  texts: readonly string[],
  timeoutMs = 5000,
): Promise<boolean> {
  for (const text of texts) {
    try {
      const button = page.getByRole("button", { name: text });
      if (await button.isVisible({ timeout: timeoutMs })) {
        await button.click();
        return true;
      }
    } catch {
      // Try next text variant
    }
  }
  // Fallback: try locator with partial text match.
  for (const text of texts) {
    try {
      const button = page.locator(`button:has-text("${text}")`).first();
      if (await button.isVisible({ timeout: 2000 })) {
        await button.click();
        return true;
      }
    } catch {
      // continue
    }
  }
  // Fallback: try any clickable element (div/span used as button) with text.
  for (const text of texts) {
    try {
      const el = page.locator(`[role="button"]:has-text("${text}")`).first();
      if (await el.isVisible({ timeout: 2000 })) {
        await el.click();
        return true;
      }
    } catch {
      // continue
    }
  }
  return false;
}

async function findButtonByText(page: Page, texts: readonly string[]): Promise<boolean> {
  for (const text of texts) {
    try {
      const button = page.getByRole("button", { name: text });
      if (await button.isVisible({ timeout: 1000 })) {
        return true;
      }
    } catch {
      // continue
    }
  }
  return false;
}

async function dismissNotificationDialogs(page: Page): Promise<void> {
  // Dismiss WhatsApp in-app notification prompt ("Maybe later", "Not now").
  for (const text of SELECTORS.notificationDismiss.texts) {
    try {
      const button = page.getByRole("button", { name: text });
      if (await button.isVisible({ timeout: 1500 })) {
        await button.click();
        console.log(`[whatsapp-guest] Dismissed notification dialog ("${text}").`);
        await page.waitForTimeout(500);
      }
    } catch {
      // Not visible -- fine
    }
  }
  // Also try clicking text links (e.g., "Maybe later" as a link, not button).
  for (const text of SELECTORS.notificationDismiss.texts) {
    try {
      const link = page.locator(`text="${text}"`).first();
      if (await link.isVisible({ timeout: 1000 })) {
        await link.click();
        console.log(`[whatsapp-guest] Dismissed notification link ("${text}").`);
        await page.waitForTimeout(500);
      }
    } catch {
      // Not visible -- fine
    }
  }
}

async function sendGreeting(page: Page, message: string): Promise<void> {
  let input = null;
  for (const selector of SELECTORS.chatInputSelectors) {
    input = await page.$(selector);
    if (input) break;
  }
  if (!input) {
    console.warn("[whatsapp-guest] Could not find chat input for greeting.");
    return;
  }

  await input.click();
  await input.fill(message);

  // Click Send button. Guest client's send button contains "send" in text content.
  const sent = await page.evaluate(() => {
    const buttons = document.querySelectorAll("button");
    for (const btn of buttons) {
      const text = btn.textContent?.toLowerCase() ?? "";
      if (text.includes("send")) {
        btn.click();
        return true;
      }
    }
    return false;
  });
  if (!sent) {
    await page.keyboard.press("Enter");
  }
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
