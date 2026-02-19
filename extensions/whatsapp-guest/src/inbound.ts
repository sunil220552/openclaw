import {
  createReplyPrefixOptions,
  type OpenClawConfig,
  type RuntimeEnv,
} from "openclaw/plugin-sdk";
import type { Page } from "playwright-core";
import { startMessageObserver } from "./messaging/observer.js";
import { sendMessage } from "./messaging/sender.js";
import { getWhatsAppGuestRuntime } from "./runtime.js";
import type { IncomingMessage, ResolvedWhatsAppGuestAccount } from "./types.js";

const CHANNEL_ID = "whatsapp-guest" as const;

type GuestGatewayOptions = {
  page: Page;
  account: ResolvedWhatsAppGuestAccount;
  config: OpenClawConfig;
  runtime: RuntimeEnv;
  abortSignal: AbortSignal;
  statusSink: (patch: Record<string, unknown>) => void;
};

/**
 * Bridge DOM message observer to OpenClaw's agent dispatch pipeline.
 * Follows the same pattern as extensions/irc/src/inbound.ts.
 */
export function startGuestGateway(opts: GuestGatewayOptions): { stop: () => void } {
  const { page, account, config, runtime, statusSink } = opts;
  const core = getWhatsAppGuestRuntime();

  const observer = startMessageObserver(page, async (message: IncomingMessage) => {
    const rawBody = message.text?.trim() ?? "";
    if (!rawBody) return;

    statusSink({ lastInboundAt: Date.now(), lastMessageAt: Date.now() });

    try {
      await dispatchInbound({
        message,
        rawBody,
        account,
        config,
        runtime,
        page,
        statusSink,
      });
    } catch (err) {
      runtime.error?.(`whatsapp-guest: dispatch failed: ${String(err)}`);
    }
  });

  // Stop observer when the abort signal fires.
  if (opts.abortSignal) {
    opts.abortSignal.addEventListener("abort", () => observer.stop(), { once: true });
  }

  return observer;
}

async function dispatchInbound(params: {
  message: IncomingMessage;
  rawBody: string;
  account: ResolvedWhatsAppGuestAccount;
  config: OpenClawConfig;
  runtime: RuntimeEnv;
  page: Page;
  statusSink: (patch: Record<string, unknown>) => void;
}): Promise<void> {
  const { message, rawBody, account, config, runtime, page, statusSink } = params;
  const core = getWhatsAppGuestRuntime();

  // Resolve agent route.
  const route = core.channel.routing.resolveAgentRoute({
    cfg: config,
    channel: CHANNEL_ID,
    accountId: account.accountId,
    peer: { kind: "direct", id: `whatsapp-guest:${account.accountId}` },
  });

  const fromLabel = message.senderName ?? "WhatsApp User";
  const storePath = core.channel.session.resolveStorePath(config.session?.store, {
    agentId: route.agentId,
  });
  const envelopeOptions = core.channel.reply.resolveEnvelopeFormatOptions(config);
  const previousTimestamp = core.channel.session.readSessionUpdatedAt({
    storePath,
    sessionKey: route.sessionKey,
  });

  const body = core.channel.reply.formatAgentEnvelope({
    channel: "WhatsApp Guest",
    from: fromLabel,
    timestamp: message.timestamp,
    previousTimestamp,
    envelope: envelopeOptions,
    body: rawBody,
  });

  const ctxPayload = core.channel.reply.finalizeInboundContext({
    Body: body,
    RawBody: rawBody,
    CommandBody: rawBody,
    From: `whatsapp-guest:${account.accountId}`,
    To: `whatsapp-guest:${account.accountId}`,
    SessionKey: route.sessionKey,
    AccountId: route.accountId,
    ChatType: "direct",
    ConversationLabel: fromLabel,
    SenderName: message.senderName ?? undefined,
    SenderId: message.senderName ?? "guest",
    Provider: CHANNEL_ID,
    Surface: CHANNEL_ID,
    MessageSid: message.id,
    Timestamp: message.timestamp,
    OriginatingChannel: CHANNEL_ID,
    OriginatingTo: `whatsapp-guest:${account.accountId}`,
    CommandAuthorized: true,
  });

  await core.channel.session.recordInboundSession({
    storePath,
    sessionKey: ctxPayload.SessionKey ?? route.sessionKey,
    ctx: ctxPayload,
    onRecordError: (err) => {
      runtime.error?.(`whatsapp-guest: failed updating session meta: ${String(err)}`);
    },
  });

  const { onModelSelected, ...prefixOptions } = createReplyPrefixOptions({
    cfg: config,
    agentId: route.agentId,
    channel: CHANNEL_ID,
    accountId: account.accountId,
  });

  await core.channel.reply.dispatchReplyWithBufferedBlockDispatcher({
    ctx: ctxPayload,
    cfg: config,
    dispatcherOptions: {
      ...prefixOptions,
      deliver: async (payload) => {
        const text = (payload as { text?: string }).text ?? "";
        if (!text.trim()) return;
        await sendMessage(page, text);
        statusSink({ lastOutboundAt: Date.now() });
      },
      onError: (err, info) => {
        runtime.error?.(`whatsapp-guest ${info.kind} reply failed: ${String(err)}`);
      },
    },
    replyOptions: {
      onModelSelected,
    },
  });
}
