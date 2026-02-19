# WhatsApp Guest Experience Adapter for OpenClaw

## Overview

A new channel adapter (`whatsapp-guest`) that automates WhatsApp's Guest Experience feature via Playwright + the user's installed Chrome. No phone number, no unofficial libraries, no ban risk.

- **Channel ID:** `whatsapp-guest`
- **Extension path:** `extensions/whatsapp-guest/`
- **Does NOT modify** the existing `extensions/whatsapp/` adapter.

---

## Architecture

```
Phase 1 (Standalone PoC):
  WhatsApp <-> Guest Web Client (Chrome via CDP) <-> standalone.ts <-> Claude API

Phase 2 (OpenClaw Integration):
  WhatsApp <-> Guest Web Client (Chrome via CDP) <-> gateway.startAccount() <-> OpenClaw Agent Runtime <-> LLM
```

---

## File Structure

```
extensions/whatsapp-guest/
├── .gitignore                      # Excludes sessions/, screenshots/, node_modules/
├── package.json                    # Extension manifest + deps (playwright-core, @anthropic-ai/sdk)
├── openclaw.plugin.json            # Channel registration metadata
├── index.ts                        # Plugin entry point (Phase 2)
├── src/
│   ├── standalone.ts               # Phase 1: PoC entry point (run directly)
│   ├── config.ts                   # Env var loading (Phase 1)
│   ├── types.ts                    # Shared type definitions
│   ├── browser/
│   │   ├── launch.ts               # Chrome launch via CDP (anti-detection)
│   │   ├── guest-flow.ts           # Guest registration automation
│   │   ├── selectors.ts            # Centralized DOM selectors
│   │   └── anti-detect.ts          # navigator.webdriver + CDP artifact removal
│   ├── messaging/
│   │   ├── observer.ts             # DOM polling for incoming messages
│   │   ├── sender.ts               # Type & send messages into chat input
│   │   └── dedup.ts                # SHA256 hash-based message deduplication
│   ├── llm.ts                      # Claude API wrapper (Phase 1 only)
│   ├── session.ts                  # Session state metadata + health checks
│   ├── channel.ts                  # ChannelPlugin implementation (Phase 2)
│   ├── runtime.ts                  # Runtime getter/setter (Phase 2)
│   └── inbound.ts                  # Bridge observer -> dispatch pipeline (Phase 2)
├── sessions/                       # Chrome userDataDir (gitignored)
└── screenshots/                    # Debug screenshots (gitignored)
```

---

## Implementation Details

### Browser Engine Constraint

**Only the user's real Chrome works.** All other engines fail:

| Engine              | Failure Reason                                                |
| ------------------- | ------------------------------------------------------------- |
| Playwright Chromium | WhatsApp detects automation, blocks guest experience          |
| Playwright WebKit   | Correct TLS fingerprint but WASM/SharedArrayBuffer fails      |
| Playwright Firefox  | Wrong TLS fingerprint (JA3/JA4), WhatsApp rejects invite code |
| User's Chrome       | Works with stealth flags applied                              |

### Anti-Detection Measures

| Measure                                         | File                                       |
| ----------------------------------------------- | ------------------------------------------ |
| `--disable-blink-features=AutomationControlled` | `browser/launch.ts` (Chrome args)          |
| `navigator.webdriver = false`                   | `browser/anti-detect.ts` (addInitScript)   |
| Remove `window.cdc_*` CDP artifacts             | `browser/anti-detect.ts` (addInitScript)   |
| User's real Chrome (correct TLS/JA3)            | `browser/launch.ts` (executable detection) |
| Never navigate to `web.whatsapp.com`            | `browser/guest-flow.ts` (URL validation)   |
| Persistent `userDataDir`                        | `browser/launch.ts` + `session.ts`         |
| Human-like typing delays (10ms)                 | `messaging/sender.ts`                      |

### WhatsApp Guest Detection Methods

- **TLS fingerprinting (JA3/JA4)** -- blocks non-real-Chrome engines
- **`sec-ch-ua` header** -- Chromium sends "Chromium" brand, can't be stripped via Playwright routes
- **`navigator.webdriver` flag** -- primary automation detection
- **CDP artifacts (`window.cdc_*`)** -- Chrome DevTools Protocol traces
- **`Sec-Fetch-*` / `Sec-CH-*` headers** -- added at network stack level, Playwright `context.route()` CANNOT strip them

### Invite Code + Session Lifecycle

- Invite code is **not server-side expirable** -- becomes "invalid" when browser storage is lost/corrupted
- As long as `userDataDir` is intact, same invite link reuses session (straight to chat)
- If storage is corrupted (e.g. by navigating to `web.whatsapp.com` main app), WhatsApp reports `error_invite_code_invalid`
- **NEVER navigate to `web.whatsapp.com` (main app)** -- writes main-app IndexedDB/service workers that corrupt guest session
- `context.storageState()` only captures cookies + localStorage; IndexedDB/Service Workers preserved by Chrome persistent context only
- To recover from corruption: wipe `userDataDir` and re-register

### Key DOM Selectors (`browser/selectors.ts`)

- **ToS / Continue button:** `["Continue as guest", "Accept and continue", "Continue"]`
- **Chat input:** `[contenteditable="true"][aria-label="Type a message"]`
- **Incoming messages:** `[class*="message-in"]`
- **Outgoing messages:** `[class*="message-out"]`
- **Message text:** `span.selectable-text`

### Message Observation (`messaging/observer.ts`)

- Polls DOM every 500ms via `page.evaluate()` (not WebSocket -- WA's binary protobuf is too fragile)
- Counts `[class*="message-in"]` elements; when count increases, extracts new messages from the tail
- Deduplicates via SHA256 hash + 120s TTL cache
- First poll captures baseline count (no processing)

### Message Sending (`messaging/sender.ts`)

- Short messages (<=200 chars): `keyboard.type()` with 10ms delay (natural appearance)
- Long messages (>200 chars): `input.fill()` for performance
- Chunks at 4000 chars on paragraph boundaries (`\n\n` > `\n` > space > hard split)

### Session Persistence (`session.ts`)

- **Primary persistence:** Chrome's `userDataDir` (IndexedDB, cookies, service workers -- automatic)
- **Metadata:** `session-state.json` inside `userDataDir` tracks registration state, last message time, errors, message count
- **Health check:** Verifies `Local State` and `Default/Preferences` files exist
- **Recovery:** `wipeSession()` removes entire `userDataDir` for re-registration

---

## Phase 1: Standalone PoC (`standalone.ts`)

Wires together: config -> LLM -> Chrome launch -> guest flow -> message observer + sender.

- Prevents concurrent LLM calls (sequential processing)
- Graceful shutdown on SIGINT/SIGTERM
- Records message activity and errors to session state

### Running Phase 1

```bash
cd extensions/whatsapp-guest
npm install
WHATSAPP_GUEST_INVITE_URL="https://whatsapp.com/dl/code=...?mode=g" \
ANTHROPIC_API_KEY="sk-ant-..." \
npx tsx src/standalone.ts
```

### Phase 1 Environment Variables

| Variable                          | Required | Default                         | Description                |
| --------------------------------- | -------- | ------------------------------- | -------------------------- |
| `WHATSAPP_GUEST_INVITE_URL`       | Yes      | --                              | Invite link                |
| `ANTHROPIC_API_KEY`               | Yes      | --                              | Claude API key             |
| `WHATSAPP_GUEST_NAME`             | No       | `OpenClaw Assistant`            | Guest display name         |
| `WHATSAPP_GUEST_HEADLESS`         | No       | `false`                         | Run headless               |
| `WHATSAPP_GUEST_CHROME_PATH`      | No       | Auto-detect                     | Chrome executable path     |
| `WHATSAPP_GUEST_USER_DATA_DIR`    | No       | `./sessions/whatsapp-guest`     | Persistent browser profile |
| `WHATSAPP_GUEST_SCREENSHOT_DIR`   | No       | `./screenshots`                 | Debug screenshots          |
| `WHATSAPP_GUEST_SYSTEM_PROMPT`    | No       | Default WA-friendly prompt      | Custom system prompt       |
| `WHATSAPP_GUEST_GREETING_MESSAGE` | No       | `Hello! I'm an AI assistant...` | Initial greeting           |

---

## Phase 2: OpenClaw Integration

### Plugin Registration (`index.ts`)

- Registers `whatsappGuestPlugin` via `api.registerChannel()`
- Stores `PluginRuntime` via standard getter/setter pattern (`runtime.ts`)

### Channel Plugin (`channel.ts`)

- **ID:** `whatsapp-guest`
- **Capabilities:** `{ chatTypes: ["direct"] }`
- **Outbound:** `deliveryMode: "gateway"`, text chunk limit 4000 chars
- **Gateway:** `startAccount()` launches Chrome, completes guest flow, starts inbound bridge
- **Status:** Tracks running/connected/lastError/lastMessageAt
- **Config:** Reads from `cfg.channels["whatsapp-guest"]` (inviteUrl, guestName, userDataDir)
- Module-level `Map<string, BrowserSession>` stores active sessions per account

### Inbound Dispatch Pipeline (`inbound.ts`)

Follows the same pattern as `extensions/irc/src/inbound.ts`:

1. `startMessageObserver()` fires callback on new incoming messages
2. `resolveAgentRoute()` -- determines which agent handles this conversation
3. `formatAgentEnvelope()` -- wraps message with channel/timestamp metadata
4. `finalizeInboundContext()` -- builds the full inbound context payload
5. `recordInboundSession()` -- persists session metadata
6. `dispatchReplyWithBufferedBlockDispatcher()` -- invokes agent runtime with `deliver` callback that calls `sendMessage(page)`

### Running Phase 2

Add to OpenClaw config (`~/.openclaw/config.yaml`):

```yaml
channels:
  whatsapp-guest:
    inviteUrl: "https://whatsapp.com/dl/code=...?mode=g"
    guestName: "OpenClaw Assistant"
    userDataDir: "./sessions/whatsapp-guest"
```

The gateway picks it up automatically on startup.

---

## Key Reference Files (OpenClaw Core)

| File                                             | Relevance                                               |
| ------------------------------------------------ | ------------------------------------------------------- |
| `extensions/irc/src/inbound.ts:232-333`          | Inbound dispatch pattern followed by `inbound.ts`       |
| `extensions/irc/src/channel.ts`                  | Complete ChannelPlugin with gateway + config + outbound |
| `extensions/nostr/package.json`                  | External channel package.json pattern                   |
| `extensions/whatsapp/src/channel.ts`             | Existing WA adapter (reference, not modified)           |
| `extensions/whatsapp/src/runtime.ts`             | Runtime getter/setter pattern                           |
| `src/browser/chrome.ts:163-295`                  | Chrome launch + CDP pattern reference                   |
| `src/channels/plugins/types.plugin.ts`           | ChannelPlugin type definition                           |
| `src/channels/plugins/types.adapters.ts:153-212` | Gateway + Outbound adapter types                        |
| `src/plugins/runtime/types.ts:179-364`           | PluginRuntime API surface                               |

---

## Verification

### Phase 1 PoC

1. Set env vars: `WHATSAPP_GUEST_INVITE_URL` + `ANTHROPIC_API_KEY`
2. Run: `cd extensions/whatsapp-guest && npx tsx src/standalone.ts`
3. Chrome opens with guest invite page (headed mode)
4. Script completes registration, sends greeting
5. Send a message from WhatsApp to the guest -- script detects it
6. Script calls Claude -- types response back -- visible in WhatsApp
7. Stop script (Ctrl+C) -- restart -- session restores without re-registration

### Phase 2 Integration

1. Add to OpenClaw config: `channels.whatsapp-guest.inviteUrl: "https://..."`
2. Start OpenClaw gateway -- guest channel starts automatically
3. Send message from WhatsApp -- routed through agent runtime -- reply delivered
4. `openclaw status` shows whatsapp-guest channel as running/connected
