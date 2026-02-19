import type { Page } from "playwright-core";
import { SELECTORS } from "../browser/selectors.js";

const MAX_CHUNK_LENGTH = 4000;

/**
 * Send a message by typing into the chat input and pressing Enter.
 * Short messages are typed character-by-character for natural appearance.
 * Long messages use fill() for performance and are chunked at paragraph boundaries.
 */
export async function sendMessage(page: Page, text: string): Promise<void> {
  const chunks = chunkMessage(text, MAX_CHUNK_LENGTH);
  for (const chunk of chunks) {
    await sendSingleMessage(page, chunk);
    // Small delay between chunks to avoid rate limiting.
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

  if (text.length <= 200) {
    // Short messages: type with a delay for natural appearance.
    await page.keyboard.type(text, { delay: 10 });
  } else {
    // Long messages: use fill() for speed.
    // For contenteditable, we need to select all first, then type.
    await page.keyboard.press("Control+A");
    await page.keyboard.press("Backspace");
    await input.fill(text);
  }

  await page.keyboard.press("Enter");

  // Brief wait to let the message send.
  await page.waitForTimeout(200);
}

async function findChatInput(page: Page) {
  return (await page.$(SELECTORS.chatInput)) ?? (await page.$(SELECTORS.chatInputFallback)) ?? null;
}

/**
 * Chunk a message into segments that fit within the character limit.
 * Prefers splitting at paragraph boundaries (double newline), then single newlines,
 * then at the limit.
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

    // Try to split at paragraph boundary.
    let splitIdx = remaining.lastIndexOf("\n\n", limit);
    if (splitIdx <= 0) {
      // Try single newline.
      splitIdx = remaining.lastIndexOf("\n", limit);
    }
    if (splitIdx <= 0) {
      // Try space.
      splitIdx = remaining.lastIndexOf(" ", limit);
    }
    if (splitIdx <= 0) {
      // Hard split.
      splitIdx = limit;
    }

    chunks.push(remaining.slice(0, splitIdx));
    remaining = remaining.slice(splitIdx).trimStart();
  }

  return chunks;
}
