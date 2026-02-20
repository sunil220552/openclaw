// Centralized DOM selectors for WhatsApp guest web client.
// WhatsApp frequently changes class names; keep selectors broad and attribute-based.

export const SELECTORS = {
  // ── Guest registration flow (two-step) ──
  // Step 1: Landing page — "Chat as guest" button (outlined, below "Download WhatsApp")
  chatAsGuestButton: {
    texts: ["Chat as guest"],
  },
  // Step 2: Modal — name input + "Continue as guest" button
  continueAsGuestButton: {
    texts: ["Continue as guest", "Accept and continue", "Continue"],
  },
  nameInput: 'input[type="text"]',
  nameInputContentEditable: "[contenteditable='true'][data-tab]",

  // ── Notification dialogs ──
  notificationDismiss: {
    texts: ["Maybe later", "Not now", "Block"],
  },

  // ── Chat interface ──
  // WhatsApp guest uses a native <textarea> (NOT contenteditable div).
  // Primary: textarea#guest-chat-input with aria-label="Type a message".
  chatInputSelectors: [
    "textarea#guest-chat-input",
    'textarea[aria-label="Type a message"]',
    '[contenteditable="true"][aria-label="Type a message"]',
    '[contenteditable="true"][aria-placeholder="Type a message"]',
    'footer [contenteditable="true"]',
  ],
  chatInputPlaceholderText: "Type a message",
  chatInput: "textarea#guest-chat-input",
  chatInputFallback: 'textarea[aria-label="Type a message"]',
  sendButton: '[aria-label="Send"]',

  // ── Messages ──
  incomingMessage: '[class*="message-in"]',
  outgoingMessage: '[class*="message-out"]',
  messageText: "span.selectable-text",
  messageTextFallback: '[class*="copyable-text"]',

  // ── Error states ──
  downloadRedirect: 'a[href*="whatsapp.com/download"]',
  qrCodeCanvas: "canvas[aria-label]",
  errorScreen: '[data-testid="alert-notification"]',
  invalidInvite: '[class*="invalid"]',
} as const;

// All button texts across both steps (for backward compat).
export const TOS_BUTTON_TEXTS = [
  ...SELECTORS.chatAsGuestButton.texts,
  ...SELECTORS.continueAsGuestButton.texts,
];
