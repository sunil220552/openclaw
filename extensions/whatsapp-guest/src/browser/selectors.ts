// Centralized DOM selectors for WhatsApp guest web client.
// WhatsApp frequently changes class names; keep selectors broad and attribute-based.

export const SELECTORS = {
  // ── Guest registration flow ──
  tosAcceptButton: {
    texts: ["Continue as guest", "Accept and continue", "Continue"],
  },
  nameInput: 'input[type="text"]',
  nameInputContentEditable: "[contenteditable='true'][data-tab]",

  // ── Chat interface ──
  chatInput: '[contenteditable="true"][aria-label="Type a message"]',
  chatInputFallback: 'footer [contenteditable="true"]',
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

// Button text patterns for the ToS / "Continue as guest" screen.
export const TOS_BUTTON_TEXTS = SELECTORS.tosAcceptButton.texts;
