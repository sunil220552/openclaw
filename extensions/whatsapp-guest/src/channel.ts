import * as os from "node:os";
import * as path from "node:path";
import {
  buildChannelConfigSchema,
  DEFAULT_ACCOUNT_ID,
  type ChannelPlugin,
  type OpenClawConfig,
} from "openclaw/plugin-sdk";
import type { Page } from "playwright-core";
import { completeGuestFlow } from "./browser/guest-flow.js";
import { launchChrome } from "./browser/launch.js";
import { WhatsAppGuestConfigSchema } from "./config-schema.js";
import { startGuestGateway } from "./inbound.js";
import { sendMessage } from "./messaging/sender.js";
import { whatsappGuestOnboardingAdapter } from "./onboarding.js";
import { getWhatsAppGuestRuntime } from "./runtime.js";
import { markRegistered } from "./session.js";
import type { ResolvedWhatsAppGuestAccount, BrowserSession } from "./types.js";

const CHANNEL_ID = "whatsapp-guest" as const;

// Module-level state: one browser session per accountId.
const activeSessions = new Map<string, BrowserSession>();

function resolveAccount(cfg: OpenClawConfig, accountId?: string): ResolvedWhatsAppGuestAccount {
  const section = (cfg.channels as Record<string, unknown>)?.[CHANNEL_ID] as
    | Record<string, unknown>
    | undefined;
  const accounts = (section?.accounts ?? {}) as Record<string, Record<string, unknown>>;
  const id = accountId ?? DEFAULT_ACCOUNT_ID;
  const acct = accounts[id] ?? section ?? {};

  return {
    accountId: id,
    name: (acct.name as string) ?? "WhatsApp Guest",
    enabled: acct.enabled !== false,
    inviteUrl: (acct.inviteUrl as string) ?? (section?.inviteUrl as string) ?? "",
    guestName: (acct.guestName as string) ?? (section?.guestName as string) ?? "OpenClaw Assistant",
    userDataDir:
      (acct.userDataDir as string) ??
      (section?.userDataDir as string) ??
      "./sessions/whatsapp-guest",
    screenshotDir:
      (acct.screenshotDir as string) ?? (section?.screenshotDir as string) ?? "./screenshots",
    greetingMessage: (acct.greetingMessage as string) ?? (section?.greetingMessage as string),
  };
}

export const whatsappGuestPlugin: ChannelPlugin<ResolvedWhatsAppGuestAccount> = {
  id: CHANNEL_ID,
  meta: {
    id: CHANNEL_ID,
    label: "WhatsApp Guest",
    selectionLabel: "WhatsApp Guest (invite link, no phone required)",
    blurb: "WhatsApp guest chat via invite link; no phone number or unofficial libraries needed.",
    docsPath: "/channels/whatsapp-guest",
    order: 56,
  },
  onboarding: whatsappGuestOnboardingAdapter,
  capabilities: {
    chatTypes: ["direct"],
  },
  reload: { configPrefixes: [`channels.${CHANNEL_ID}`] },
  configSchema: buildChannelConfigSchema(WhatsAppGuestConfigSchema),
  config: {
    listAccountIds: (cfg) => {
      const section = (cfg.channels as Record<string, unknown>)?.[CHANNEL_ID] as
        | Record<string, unknown>
        | undefined;
      if (!section) return [];
      const accounts = section.accounts as Record<string, unknown> | undefined;
      if (accounts && Object.keys(accounts).length > 0) {
        return Object.keys(accounts);
      }
      // If there's a top-level inviteUrl, treat as default account.
      if (section.inviteUrl) {
        return [DEFAULT_ACCOUNT_ID];
      }
      return [];
    },
    resolveAccount: (cfg, accountId) =>
      resolveAccount(cfg as OpenClawConfig, accountId ?? undefined),
    defaultAccountId: (_cfg) => DEFAULT_ACCOUNT_ID,
    isConfigured: (account) => Boolean(account.inviteUrl?.trim()),
    describeAccount: (account) => ({
      accountId: account.accountId,
      name: account.name,
      enabled: account.enabled,
      configured: Boolean(account.inviteUrl),
      inviteUrl: account.inviteUrl ? "***" : undefined,
      guestName: account.guestName,
    }),
    resolveAllowFrom: () => ["*"],
    formatAllowFrom: ({ allowFrom }) => allowFrom.map(String),
  },
  outbound: {
    deliveryMode: "gateway",
    chunker: (text, limit) => getWhatsAppGuestRuntime().channel.text.chunkText(text, limit),
    chunkerMode: "text",
    textChunkLimit: 4000,
    sendText: async ({ to, text, accountId }) => {
      const id = accountId ?? DEFAULT_ACCOUNT_ID;
      const session = activeSessions.get(id);
      if (!session) {
        throw new Error(
          `No active browser session for whatsapp-guest account "${id}". Is the gateway running?`,
        );
      }
      await sendMessage(session.page, text);
      return { channel: CHANNEL_ID, messageId: `wag-${Date.now()}` };
    },
    sendMedia: async ({ to, text, mediaUrl, accountId }) => {
      // Guest mode can only send text; include media URL inline.
      const id = accountId ?? DEFAULT_ACCOUNT_ID;
      const session = activeSessions.get(id);
      if (!session) {
        throw new Error(
          `No active browser session for whatsapp-guest account "${id}". Is the gateway running?`,
        );
      }
      const combined = mediaUrl ? `${text}\n\n${mediaUrl}` : text;
      await sendMessage(session.page, combined);
      return { channel: CHANNEL_ID, messageId: `wag-${Date.now()}` };
    },
  },
  status: {
    defaultRuntime: {
      accountId: DEFAULT_ACCOUNT_ID,
      running: false,
      connected: false,
      lastError: null,
      lastMessageAt: null,
    },
    buildChannelSummary: ({ snapshot }) => ({
      running: snapshot.running ?? false,
      connected: snapshot.connected ?? false,
      lastError: snapshot.lastError ?? null,
      lastMessageAt: snapshot.lastMessageAt ?? null,
    }),
    buildAccountSnapshot: ({ account, runtime }) => ({
      accountId: account.accountId,
      name: account.name,
      enabled: account.enabled,
      configured: Boolean(account.inviteUrl),
      running: runtime?.running ?? false,
      connected: runtime?.connected ?? false,
      lastError: runtime?.lastError ?? null,
      lastMessageAt: runtime?.lastMessageAt ?? null,
    }),
  },
  gateway: {
    startAccount: async (ctx) => {
      const account = ctx.account;
      if (!account.inviteUrl?.trim()) {
        throw new Error(
          `WhatsApp Guest is not configured for account "${account.accountId}". ` +
            `Set channels.whatsapp-guest.inviteUrl in config.`,
        );
      }

      ctx.log?.info(`[${account.accountId}] Starting WhatsApp Guest gateway...`);
      ctx.setStatus({
        accountId: account.accountId,
        running: true,
        connected: false,
        lastError: null,
      });

      // Launch browser.
      // Resolve relative paths against home directory (gateway cwd may be /).
      const home = os.homedir();
      const resolveDir = (dir: string) =>
        path.isAbsolute(dir) ? dir : path.join(home, ".openclaw", dir);

      const config = {
        inviteUrl: account.inviteUrl,
        guestName: account.guestName,
        headless: false,
        userDataDir: resolveDir(account.userDataDir),
        screenshotDir: resolveDir(account.screenshotDir),
        greetingMessage: account.greetingMessage,
      };

      const session = await launchChrome(config);
      activeSessions.set(account.accountId, session);

      try {
        // Complete guest flow.
        const result = await completeGuestFlow(session.page, config);
        if (!result.alreadyRegistered) {
          markRegistered(session.userDataDir, account.guestName, account.inviteUrl);
        }

        ctx.setStatus({
          accountId: account.accountId,
          running: true,
          connected: true,
          lastError: null,
        });
        ctx.log?.info(`[${account.accountId}] WhatsApp Guest connected.`);

        // Start inbound message bridge.
        const gateway = startGuestGateway({
          page: session.page,
          account,
          config: ctx.cfg as OpenClawConfig,
          runtime: ctx.runtime,
          abortSignal: ctx.abortSignal,
          statusSink: (patch) => ctx.setStatus({ accountId: account.accountId, ...patch }),
        });

        // Wait for abort signal to stop.
        await new Promise<void>((resolve) => {
          ctx.abortSignal.addEventListener("abort", () => {
            gateway.stop();
            resolve();
          });
        });
      } finally {
        activeSessions.delete(account.accountId);
        await session.cleanup();
        ctx.setStatus({
          accountId: account.accountId,
          running: false,
          connected: false,
        });
      }
    },
  },
};
