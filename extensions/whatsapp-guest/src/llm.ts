// Phase 1 only: direct Claude API integration for standalone mode.
// In Phase 2, messages route through OpenClaw's agent runtime instead.

type ConversationMessage = {
  role: "user" | "assistant";
  content: string;
};

const DEFAULT_SYSTEM_PROMPT = `You are a helpful AI assistant chatting on WhatsApp.
Keep responses concise and conversational -- WhatsApp is a messaging app, not a document editor.
Do not use markdown formatting (no headers, bold, code blocks, etc.).
Use plain text only. Keep responses under 500 words unless the user explicitly asks for detail.
Use line breaks for readability but avoid bullet lists.`;

const MAX_HISTORY_TURNS = 20;

export class LlmClient {
  private client: unknown;
  private history: ConversationMessage[] = [];
  private systemPrompt: string;

  constructor(apiKey: string, systemPrompt?: string) {
    // Dynamic import at construction to avoid top-level import errors when SDK isn't installed.
    this.systemPrompt = systemPrompt ?? DEFAULT_SYSTEM_PROMPT;
    this.initClient(apiKey);
  }

  private async initClient(apiKey: string): Promise<void> {
    try {
      const mod = await import("@anthropic-ai/sdk");
      const Anthropic = mod.default ?? mod;
      this.client = new Anthropic({ apiKey });
    } catch {
      throw new Error(
        "@anthropic-ai/sdk is required for standalone mode. Run: npm install @anthropic-ai/sdk",
      );
    }
  }

  private async ensureClient(): Promise<{
    messages: { create: (params: unknown) => Promise<unknown> };
  }> {
    // Wait briefly for async init if needed.
    for (let i = 0; i < 50 && !this.client; i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    if (!this.client) {
      throw new Error("Anthropic client not initialized");
    }
    return this.client as { messages: { create: (params: unknown) => Promise<unknown> } };
  }

  async getResponse(userMessage: string): Promise<string> {
    this.history.push({ role: "user", content: userMessage });

    if (this.history.length > MAX_HISTORY_TURNS * 2) {
      this.history = this.history.slice(-MAX_HISTORY_TURNS * 2);
    }

    const client = await this.ensureClient();

    const response = (await client.messages.create({
      model: "claude-sonnet-4-20250514",
      max_tokens: 1024,
      system: this.systemPrompt,
      messages: this.history.map((m) => ({ role: m.role, content: m.content })),
    })) as { content: Array<{ type: string; text?: string }> };

    const text =
      response.content
        .filter((block) => block.type === "text" && block.text)
        .map((block) => block.text!)
        .join("\n") || "(No response generated)";

    this.history.push({ role: "assistant", content: text });

    return text;
  }

  clearHistory(): void {
    this.history = [];
  }
}
