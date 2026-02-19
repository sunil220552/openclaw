import type { PluginRuntime } from "openclaw/plugin-sdk";

let runtime: PluginRuntime | null = null;

export function setWhatsAppGuestRuntime(next: PluginRuntime) {
  runtime = next;
}

export function getWhatsAppGuestRuntime(): PluginRuntime {
  if (!runtime) {
    throw new Error("WhatsApp Guest runtime not initialized");
  }
  return runtime;
}
