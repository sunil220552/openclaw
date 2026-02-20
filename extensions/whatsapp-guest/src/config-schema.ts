import { z } from "zod";

export const WhatsAppGuestAccountSchemaBase = z
  .object({
    name: z.string().optional(),
    enabled: z.boolean().optional(),
    inviteUrl: z.string().optional(),
    guestName: z.string().optional(),
    userDataDir: z.string().optional(),
    screenshotDir: z.string().optional(),
    greetingMessage: z.string().optional(),
    headless: z.boolean().optional(),
    chromePath: z.string().optional(),
    dmPolicy: z.enum(["open", "pairing", "allowlist"]).optional().default("open"),
    allowFrom: z.array(z.union([z.string(), z.number()])).optional(),
  })
  .strict();

export const WhatsAppGuestConfigSchema = WhatsAppGuestAccountSchemaBase.extend({
  accounts: z.record(z.string(), WhatsAppGuestAccountSchemaBase.optional()).optional(),
});
