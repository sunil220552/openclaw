import type { Page } from "playwright-core";
import { SELECTORS } from "../browser/selectors.js";
import type { IncomingMessage } from "../types.js";
import { MessageDedup } from "./dedup.js";

export type MessageCallback = (message: IncomingMessage) => void | Promise<void>;

type ObserverState = {
  running: boolean;
  lastSeenCount: number;
  pollTimer: ReturnType<typeof setInterval> | null;
};

/**
 * Observe incoming messages by polling the DOM for new message-in elements.
 * Using DOM polling (not WebSocket interception) because WA uses binary protobuf
 * over WebSocket which is fragile to parse.
 */
export function startMessageObserver(
  page: Page,
  callback: MessageCallback,
  pollIntervalMs = 500,
): { stop: () => void } {
  const dedup = new MessageDedup(120_000);
  const state: ObserverState = {
    running: true,
    lastSeenCount: -1, // -1 means uninitialized -- first poll captures baseline
    pollTimer: null,
  };

  const poll = async () => {
    if (!state.running) return;

    try {
      const messages = await extractIncomingMessages(page);

      // On first poll, just set the baseline count.
      if (state.lastSeenCount === -1) {
        state.lastSeenCount = messages.length;
        return;
      }

      // Only process if count increased.
      if (messages.length <= state.lastSeenCount) {
        state.lastSeenCount = messages.length;
        return;
      }

      // Extract the newly appeared messages (the tail).
      const newMessages = messages.slice(state.lastSeenCount);
      state.lastSeenCount = messages.length;

      for (const msg of newMessages) {
        if (dedup.isDuplicate(msg.id)) {
          continue;
        }
        try {
          await callback(msg);
        } catch (err) {
          console.error(`[whatsapp-guest] Error in message callback: ${String(err)}`);
        }
      }
    } catch (err) {
      // Page might be navigating or closed.
      if (state.running) {
        console.warn(`[whatsapp-guest] Observer poll error: ${String(err)}`);
      }
    }
  };

  state.pollTimer = setInterval(poll, pollIntervalMs);
  // Run first poll immediately.
  void poll();

  return {
    stop: () => {
      state.running = false;
      if (state.pollTimer) {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
      }
      dedup.clear();
    },
  };
}

/**
 * Extract all incoming message texts from the page.
 */
async function extractIncomingMessages(page: Page): Promise<IncomingMessage[]> {
  return await page.evaluate(
    ({ incomingSelector, textSelector, textFallbackSelector }) => {
      const elements = document.querySelectorAll(incomingSelector);
      const results: Array<{ id: string; text: string; timestamp: number; senderName?: string }> =
        [];

      elements.forEach((el, index) => {
        // Extract text content.
        const textEl = el.querySelector(textSelector) ?? el.querySelector(textFallbackSelector);
        const text = textEl?.textContent?.trim();
        if (!text) return;

        // Generate a simple positional ID for dedup.
        const id = `msg-${index}-${text.slice(0, 32)}`;

        // Try to extract sender name (for group chats, if visible).
        const senderEl = el.querySelector("[data-pre-plain-text]");
        const senderAttr = senderEl?.getAttribute("data-pre-plain-text") ?? "";
        const senderMatch = senderAttr.match(/\] (.+?):/);
        const senderName = senderMatch?.[1] ?? undefined;

        results.push({
          id,
          text,
          timestamp: Date.now(),
          senderName,
        });
      });

      return results;
    },
    {
      incomingSelector: SELECTORS.incomingMessage,
      textSelector: SELECTORS.messageText,
      textFallbackSelector: SELECTORS.messageTextFallback,
    },
  );
}
