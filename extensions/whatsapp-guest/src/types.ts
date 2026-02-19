import type { ChildProcess } from "node:child_process";
import type { Page, BrowserContext, Browser } from "playwright-core";

// ── Configuration ──

export type WhatsAppGuestConfig = {
  inviteUrl: string;
  guestName: string;
  headless: boolean;
  chromePath?: string;
  userDataDir: string;
  screenshotDir: string;
  systemPrompt?: string;
  anthropicApiKey?: string;
  greetingMessage?: string;
};

// ── Browser session ──

export type BrowserSession = {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  process: ChildProcess;
  userDataDir: string;
  cdpPort: number;
  cleanup: () => Promise<void>;
};

// ── Session state ──

export type GuestSessionState = {
  registered: boolean;
  registeredAt: string | null;
  guestName: string | null;
  inviteUrl: string | null;
  lastMessageAt: string | null;
  lastError: string | null;
  messageCount: number;
};

// ── Messages ──

export type IncomingMessage = {
  id: string;
  text: string;
  timestamp: number;
  senderName?: string;
};

// ── Phase 2: resolved account ──

export type ResolvedWhatsAppGuestAccount = {
  accountId: string;
  name?: string;
  enabled: boolean;
  inviteUrl: string;
  guestName: string;
  userDataDir: string;
  screenshotDir: string;
  greetingMessage?: string;
};
