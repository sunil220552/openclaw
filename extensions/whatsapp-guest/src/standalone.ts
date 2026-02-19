/**
 * Phase 1: Standalone PoC entry point.
 *
 * Wires together browser launch, guest flow, message observer, and Claude LLM
 * into a self-contained WhatsApp guest chatbot.
 *
 * Run: cd extensions/whatsapp-guest && npx tsx src/standalone.ts
 */

import { completeGuestFlow } from "./browser/guest-flow.js";
import { launchChrome } from "./browser/launch.js";
import { loadConfigFromEnv } from "./config.js";
import { LlmClient } from "./llm.js";
import { startMessageObserver } from "./messaging/observer.js";
import { sendMessage } from "./messaging/sender.js";
import { markRegistered, recordMessageActivity, recordError } from "./session.js";
import type { BrowserSession, IncomingMessage } from "./types.js";

async function main() {
  console.log("[whatsapp-guest] Starting standalone PoC...");

  // ── Load config ──

  const config = loadConfigFromEnv();

  if (!config.anthropicApiKey) {
    throw new Error("ANTHROPIC_API_KEY is required for standalone mode.");
  }

  // ── Initialize LLM ──

  const llm = new LlmClient(config.anthropicApiKey, config.systemPrompt);

  // ── Launch Chrome ──

  console.log("[whatsapp-guest] Launching Chrome...");
  let session: BrowserSession | null = null;

  try {
    session = await launchChrome(config);
    console.log(`[whatsapp-guest] Chrome launched on CDP port ${session.cdpPort}`);

    // ── Complete guest flow ──

    const result = await completeGuestFlow(session.page, config);
    if (result.alreadyRegistered) {
      console.log("[whatsapp-guest] Using existing session.");
    } else {
      markRegistered(session.userDataDir, config.guestName, config.inviteUrl);
      console.log("[whatsapp-guest] Guest registration complete.");
    }

    // ── Set up message observer ──

    let processing = false;

    const onMessage = async (message: IncomingMessage) => {
      // Prevent concurrent LLM calls to avoid interleaved responses.
      if (processing) {
        console.log("[whatsapp-guest] Skipping message (already processing).");
        return;
      }

      console.log(`[whatsapp-guest] Incoming: "${message.text.slice(0, 80)}..."`);
      processing = true;

      try {
        recordMessageActivity(session!.userDataDir);
        const response = await llm.getResponse(message.text);
        console.log(`[whatsapp-guest] Replying: "${response.slice(0, 80)}..."`);
        await sendMessage(session!.page, response);
        recordMessageActivity(session!.userDataDir);
      } catch (err) {
        console.error(`[whatsapp-guest] Error processing message: ${String(err)}`);
        recordError(session!.userDataDir, String(err));
      } finally {
        processing = false;
      }
    };

    const observer = startMessageObserver(session.page, onMessage);

    console.log("[whatsapp-guest] Message observer started. Waiting for messages...");
    console.log("[whatsapp-guest] Press Ctrl+C to stop.");

    // ── Graceful shutdown ──

    const shutdown = async (signal: string) => {
      console.log(`\n[whatsapp-guest] Received ${signal}, shutting down...`);
      observer.stop();
      if (session) {
        await session.cleanup();
      }
      process.exit(0);
    };

    process.on("SIGINT", () => void shutdown("SIGINT"));
    process.on("SIGTERM", () => void shutdown("SIGTERM"));

    // Keep the process alive.
    await new Promise(() => {
      // Never resolves -- process stays alive until signal.
    });
  } catch (err) {
    console.error(`[whatsapp-guest] Fatal error: ${String(err)}`);
    if (session) {
      recordError(session.userDataDir, String(err));
      await session.cleanup();
    }
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(`[whatsapp-guest] Unhandled error: ${String(err)}`);
  process.exit(1);
});
