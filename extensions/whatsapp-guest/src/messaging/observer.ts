import type { Page } from "playwright-core";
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
      // On first poll, dump DOM diagnostics to help debug selectors.
      if (state.lastSeenCount === -1) {
        await dumpMessageDom(page);
      }

      const messages = await extractMessages(page);

      // On first poll, just set the baseline count.
      if (state.lastSeenCount === -1) {
        console.log(`[whatsapp-guest] Observer baseline: ${messages.length} messages found.`);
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
 * One-time diagnostic dump of message-related DOM elements.
 * Helps discover the correct selectors for the guest web client.
 */
async function dumpMessageDom(page: Page): Promise<void> {
  try {
    const info = await page.evaluate(() => {
      // Check known selectors.
      const messageIn = document.querySelectorAll('[class*="message-in"]');
      const messageOut = document.querySelectorAll('[class*="message-out"]');
      const selectableText = document.querySelectorAll("span.selectable-text");
      const copyableText = document.querySelectorAll('[class*="copyable-text"]');

      // Look for any element with role="row" (WhatsApp guest uses role="row" for messages).
      const rows = document.querySelectorAll('[role="row"]');
      const rowInfo = Array.from(rows)
        .slice(0, 10)
        .map((el) => ({
          tag: el.tagName,
          className: el.className?.toString?.()?.slice(0, 80) ?? "",
          role: el.getAttribute("role"),
          dataId: el.getAttribute("data-id"),
          textContent: el.textContent?.trim()?.slice(0, 100),
          childCount: el.children.length,
        }));

      // Look for elements with data-id attribute (WA uses data-id for message identification).
      const dataIdEls = document.querySelectorAll("[data-id]");
      const dataIdInfo = Array.from(dataIdEls)
        .slice(0, 10)
        .map((el) => ({
          tag: el.tagName,
          className: el.className?.toString?.()?.slice(0, 80) ?? "",
          dataId: el.getAttribute("data-id"),
          role: el.getAttribute("role"),
          textContent: el.textContent?.trim()?.slice(0, 100),
        }));

      // Look for list/listitem structure (guest client may use ARIA roles).
      const listItems = document.querySelectorAll('[role="listitem"]');
      const listItemInfo = Array.from(listItems)
        .slice(0, 10)
        .map((el) => ({
          tag: el.tagName,
          className: el.className?.toString?.()?.slice(0, 80) ?? "",
          textContent: el.textContent?.trim()?.slice(0, 100),
        }));

      // Look for any text nodes containing actual message content.
      // Walk the main content area for divs that contain short text (potential messages).
      const chatArea =
        document.querySelector('[role="application"]') ??
        document.querySelector("main") ??
        document.querySelector('[data-testid="conversation-panel-body"]');
      const chatAreaInfo = chatArea
        ? {
            tag: chatArea.tagName,
            className: chatArea.className?.toString?.()?.slice(0, 80) ?? "",
            role: chatArea.getAttribute("role"),
            childCount: chatArea.children.length,
          }
        : null;

      // Broad search: any element whose direct text content matches known messages.
      const potentialMessages: Array<Record<string, string | null | number>> = [];
      const allEls = document.querySelectorAll("div, span, p");
      for (const el of allEls) {
        // Check direct text (not children's text).
        const directText = Array.from(el.childNodes)
          .filter((n) => n.nodeType === Node.TEXT_NODE)
          .map((n) => n.textContent?.trim())
          .join("")
          .trim();
        // Skip very short or very long (likely containers).
        if (directText.length >= 1 && directText.length <= 200) {
          // Check if parent has message-like attributes.
          const parent = el.parentElement;
          const grandparent = parent?.parentElement;
          potentialMessages.push({
            tag: el.tagName,
            className: el.className?.toString?.()?.slice(0, 60) ?? "",
            text: directText.slice(0, 100),
            role: el.getAttribute("role"),
            dataId: el.getAttribute("data-id"),
            parentClass: parent?.className?.toString?.()?.slice(0, 60) ?? "",
            parentRole: parent?.getAttribute("role"),
            gpClass: grandparent?.className?.toString?.()?.slice(0, 60) ?? "",
            gpRole: grandparent?.getAttribute("role"),
          });
        }
        // Limit output.
        if (potentialMessages.length >= 30) break;
      }

      return {
        messageInCount: messageIn.length,
        messageOutCount: messageOut.length,
        selectableTextCount: selectableText.length,
        copyableTextCount: copyableText.length,
        rowCount: rows.length,
        rows: rowInfo,
        dataIdCount: dataIdEls.length,
        dataIdEls: dataIdInfo,
        listItemCount: listItems.length,
        listItems: listItemInfo,
        chatArea: chatAreaInfo,
        potentialMessages,
      };
    });
    console.log("[whatsapp-guest] Message DOM debug info:", JSON.stringify(info, null, 2));
  } catch (err) {
    console.warn(`[whatsapp-guest] Failed to dump message DOM: ${String(err)}`);
  }
}

/**
 * Extract all messages from the page.
 *
 * The WhatsApp guest web client uses a flat DOM with obfuscated class names:
 * - No `message-in` / `message-out` classes
 * - No `data-id`, `role="row"`, or `selectable-text` spans
 * - Messages are `<span>` elements whose parent also contains a timestamp
 *   sibling matching /^\d{1,2}:\d{2}\s?(AM|PM)$/i
 *
 * This function finds messages by that structural pattern.
 */
async function extractMessages(page: Page): Promise<IncomingMessage[]> {
  return await page.evaluate((sentTexts: string[]) => {
    const timePattern = /^\d{1,2}:\d{2}\s?(AM|PM)$/i;
    const results: Array<{ id: string; text: string; timestamp: number; senderName?: string }> = [];
    const seen = new Set<string>();

    // System / non-message text to skip.
    const skipTexts = [
      "end-to-end encrypted",
      "safety tools",
      "download whatsapp",
      "guest access",
      "learn more",
      "phone number from",
      "type a message",
      "more features are available",
    ];

    const sentSet = new Set(sentTexts.map((t) => t.trim().toLowerCase()));

    // Collect all parent containers that have a time-pattern child span.
    const allSpans = document.querySelectorAll("span");
    const timeParents = new Set<Element>();
    const timeMap = new Map<Element, string>(); // parent → time text

    for (const span of allSpans) {
      const text = span.textContent?.trim() ?? "";
      if (timePattern.test(text) && span.parentElement) {
        timeParents.add(span.parentElement);
        timeMap.set(span.parentElement, text);
      }
    }

    // For each time-parent, find the message text sibling.
    for (const parent of timeParents) {
      const children = parent.children;
      let messageText = "";

      for (const child of children) {
        const text = child.textContent?.trim() ?? "";
        // Skip the time span itself and empty spans.
        if (!text || timePattern.test(text)) continue;
        // Skip very long text (system blocks).
        if (text.length > 1000) continue;
        // Skip known system texts.
        if (skipTexts.some((s) => text.toLowerCase().includes(s))) continue;
        messageText = text;
        break;
      }

      if (!messageText) continue;

      const timeText = timeMap.get(parent) ?? "";
      const id = `${messageText.slice(0, 50)}-${timeText}`;
      if (seen.has(id)) continue;
      seen.add(id);

      // Filter out messages we sent ourselves.
      if (sentSet.has(messageText.trim().toLowerCase())) continue;

      results.push({
        id,
        text: messageText,
        timestamp: Date.now(),
      });
    }

    return results;
  }, getRecentSentTexts());
}

// ── Sent message tracking (to filter out our own messages) ──

const recentSentMessages: Array<{ text: string; time: number }> = [];
const SENT_TTL_MS = 60_000; // Keep for 60 seconds.

/**
 * Record a message we sent (called by sender.ts via trackSentMessage).
 */
export function trackSentMessage(text: string): void {
  recentSentMessages.push({ text: text.trim(), time: Date.now() });
  // Prune old entries.
  const cutoff = Date.now() - SENT_TTL_MS;
  while (recentSentMessages.length > 0 && recentSentMessages[0].time < cutoff) {
    recentSentMessages.shift();
  }
}

function getRecentSentTexts(): string[] {
  const cutoff = Date.now() - SENT_TTL_MS;
  return recentSentMessages.filter((m) => m.time >= cutoff).map((m) => m.text);
}
