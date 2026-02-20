import * as os from "node:os";
import * as path from "node:path";
import {
  DEFAULT_ACCOUNT_ID,
  formatDocsLink,
  type ChannelOnboardingAdapter,
  type OpenClawConfig,
  type WizardPrompter,
} from "openclaw/plugin-sdk";

const channel = "whatsapp-guest" as const;

function updateConfig(
  cfg: OpenClawConfig,
  accountId: string,
  patch: Record<string, unknown>,
): OpenClawConfig {
  const current = (cfg.channels as Record<string, unknown>)?.[channel] as
    | Record<string, unknown>
    | undefined;

  if (accountId === DEFAULT_ACCOUNT_ID) {
    return {
      ...cfg,
      channels: {
        ...cfg.channels,
        [channel]: {
          ...current,
          ...patch,
        },
      },
    };
  }

  const accounts = (current?.accounts ?? {}) as Record<string, unknown>;
  return {
    ...cfg,
    channels: {
      ...cfg.channels,
      [channel]: {
        ...current,
        accounts: {
          ...accounts,
          [accountId]: {
            ...(accounts[accountId] as Record<string, unknown> | undefined),
            ...patch,
          },
        },
      },
    },
  };
}

export const whatsappGuestOnboardingAdapter: ChannelOnboardingAdapter = {
  channel,
  getStatus: async ({ cfg }) => {
    const section = (cfg.channels as Record<string, unknown>)?.[channel] as
      | Record<string, unknown>
      | undefined;
    const configured = Boolean(section?.inviteUrl);
    return {
      channel,
      configured,
      statusLines: [`WhatsApp Guest: ${configured ? "configured" : "needs invite URL"}`],
      selectionHint: configured ? "configured" : "needs invite URL",
      quickstartScore: configured ? 1 : 0,
    };
  },
  configure: async ({ cfg, prompter }) => {
    let next = cfg as OpenClawConfig;
    const accountId = DEFAULT_ACCOUNT_ID;

    const existing = (next.channels as Record<string, unknown>)?.[channel] as
      | Record<string, unknown>
      | undefined;

    await prompter.note(
      [
        "WhatsApp Guest uses an invite link to join a chat as a guest.",
        "No phone number or WhatsApp account is needed.",
        "You need: a WhatsApp guest invite URL from an existing WhatsApp user.",
        "",
        "The invite URL looks like: https://wa.me/message/... or https://whatsapp.com/dl/code=...?mode=g",
        "",
        `Docs: ${formatDocsLink("/channels/whatsapp-guest", "channels/whatsapp-guest")}`,
      ].join("\n"),
      "WhatsApp Guest setup",
    );

    const inviteUrl = String(
      await prompter.text({
        message: "WhatsApp guest invite URL",
        initialValue: (existing?.inviteUrl as string) || undefined,
        validate: (value) => {
          const v = String(value ?? "").trim();
          if (!v) return "Required";
          if (!v.startsWith("http")) return "Must be a URL starting with http";
          return undefined;
        },
      }),
    ).trim();

    const guestName = String(
      await prompter.text({
        message: "Guest display name",
        initialValue: (existing?.guestName as string) || "OpenClaw Assistant",
      }),
    ).trim();

    const defaultSessionDir = path.join(os.homedir(), ".openclaw", "sessions", "whatsapp-guest");
    const userDataDir = String(
      await prompter.text({
        message: "Browser session directory",
        initialValue: (existing?.userDataDir as string) || defaultSessionDir,
      }),
    ).trim();

    next = updateConfig(next, accountId, {
      enabled: true,
      inviteUrl,
      guestName,
      userDataDir,
      dmPolicy: "open",
      allowFrom: ["*"],
    });

    await prompter.note(
      [
        "Next: restart gateway to start the WhatsApp Guest channel.",
        "Command: openclaw gateway restart",
        `Docs: ${formatDocsLink("/channels/whatsapp-guest", "channels/whatsapp-guest")}`,
      ].join("\n"),
      "WhatsApp Guest next steps",
    );

    return { cfg: next, accountId };
  },
  disable: (cfg) => ({
    ...(cfg as OpenClawConfig),
    channels: {
      ...(cfg as OpenClawConfig).channels,
      [channel]: {
        ...(((cfg as OpenClawConfig).channels as Record<string, unknown>)?.[channel] as Record<
          string,
          unknown
        >),
        enabled: false,
      },
    },
  }),
};
