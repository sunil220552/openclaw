import type { Page } from "playwright-core";
import { SELECTORS } from "../browser/selectors.js";
import { trackSentMessage } from "./observer.js";

const MAX_CHUNK_LENGTH = 4000;

/**
 * Send a message by filling the textarea and pressing Enter.
 * WhatsApp guest uses a native <textarea>, not contenteditable.
 */
export async function sendMessage(page: Page, text: string): Promise<void> {
  const chunks = chunkMessage(text, MAX_CHUNK_LENGTH);
  for (const chunk of chunks) {
    await sendSingleMessage(page, chunk);
    if (chunks.length > 1) {
      await page.waitForTimeout(500);
    }
  }
}

async function sendSingleMessage(page: Page, text: string): Promise<void> {
  const input = await findChatInput(page);
  if (!input) {
    throw new Error("Chat input not found. Is the guest session active?");
  }

  await input.click();
  // Native <textarea> — use fill() which works cleanly.
  await input.fill(text);

  // Click the Send button. The guest client's send button contains SVG text
  // "wds-ic-send-filled" and is located near the textarea.
  const sent = await page.evaluate(() => {
    // Find the send button by looking for the button whose text includes "send".
    const buttons = document.querySelectorAll("button");
    for (const btn of buttons) {
      const text = btn.textContent?.toLowerCase() ?? "";
      if (text.includes("send")) {
        btn.click();
        return "send-text";
      }
    }
    // Fallback: find the button closest to the textarea (same parent container).
    const textarea =
      document.querySelector("textarea#guest-chat-input") ??
      document.querySelector('textarea[aria-label="Type a message"]');
    if (textarea) {
      // The send button shares a common ancestor with the textarea.
      // Walk up from textarea to find a container that has both.
      let container = textarea.parentElement;
      for (let i = 0; i < 8 && container; i++) {
        // Look for buttons in this container, pick the LAST one (send is typically last).
        const btns = container.querySelectorAll("button");
        if (btns.length > 0) {
          const lastBtn = btns[btns.length - 1];
          // Make sure it's not a navigation/header button by checking proximity.
          // The send button should be after the textarea in document order.
          if (textarea.compareDocumentPosition(lastBtn) & Node.DOCUMENT_POSITION_FOLLOWING) {
            lastBtn.click();
            return "last-btn";
          }
        }
        container = container.parentElement;
      }
    }
    return null;
  });

  if (sent) {
    console.log(`[whatsapp-guest] Clicked send button (strategy: ${sent}).`);
  } else {
    // Last resort: try Enter.
    await page.keyboard.press("Enter");
    console.log("[whatsapp-guest] Fallback: pressed Enter.");
  }

  // Track what we sent so the observer can filter it out.
  trackSentMessage(text);

  // Brief wait to let the message send.
  await page.waitForTimeout(200);
}

async function findChatInput(page: Page) {
  for (const selector of SELECTORS.chatInputSelectors) {
    try {
      const el = await page.$(selector);
      if (el) return el;
    } catch {
      // ignore
    }
  }
  // Fallback: find textarea/input with "Type a message" aria-label.
  try {
    const handle = await page.evaluateHandle((placeholderText) => {
      const inputs = document.querySelectorAll("textarea, input");
      for (const el of inputs) {
        const label = el.getAttribute("aria-label") ?? el.getAttribute("placeholder") ?? "";
        if (label.toLowerCase().includes(placeholderText.toLowerCase())) {
          return el;
        }
      }
      return null;
    }, SELECTORS.chatInputPlaceholderText);
    const el = handle.asElement();
    if (el) return el;
  } catch {
    // ignore
  }
  return null;
}

/**
 * Chunk a message into segments that fit within the character limit.
 * Prefers splitting at paragraph boundaries, then single newlines, then spaces.
 */
function chunkMessage(text: string, limit: number): string[] {
  if (text.length <= limit) {
    return [text];
  }

  const chunks: string[] = [];
  let remaining = text;

  while (remaining.length > 0) {
    if (remaining.length <= limit) {
      chunks.push(remaining);
      break;
    }

    let splitIdx = remaining.lastIndexOf("\n\n", limit);
    if (splitIdx <= 0) {
      splitIdx = remaining.lastIndexOf("\n", limit);
    }
    if (splitIdx <= 0) {
      splitIdx = remaining.lastIndexOf(" ", limit);
    }
    if (splitIdx <= 0) {
      splitIdx = limit;
    }

    chunks.push(remaining.slice(0, splitIdx));
    remaining = remaining.slice(splitIdx).trimStart();
  }

  return chunks;
}
