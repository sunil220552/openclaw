import type { WhatsAppGuestConfig } from "./types.js";

export function loadConfigFromEnv(): WhatsAppGuestConfig {
  const inviteUrl = process.env.WHATSAPP_GUEST_INVITE_URL;
  if (!inviteUrl) {
    throw new Error("WHATSAPP_GUEST_INVITE_URL is required");
  }

  return {
    inviteUrl,
    guestName: process.env.WHATSAPP_GUEST_NAME ?? "OpenClaw Assistant",
    headless: process.env.WHATSAPP_GUEST_HEADLESS === "true",
    chromePath: process.env.WHATSAPP_GUEST_CHROME_PATH || undefined,
    userDataDir: process.env.WHATSAPP_GUEST_USER_DATA_DIR ?? "./sessions/whatsapp-guest",
    screenshotDir: process.env.WHATSAPP_GUEST_SCREENSHOT_DIR ?? "./screenshots",
    systemPrompt: process.env.WHATSAPP_GUEST_SYSTEM_PROMPT || undefined,
    anthropicApiKey: process.env.ANTHROPIC_API_KEY || undefined,
    greetingMessage:
      process.env.WHATSAPP_GUEST_GREETING_MESSAGE ?? "Hello! I'm an AI assistant. How can I help?",
  };
}
