import type { OpenClawPluginApi } from "openclaw/plugin-sdk";
import { emptyPluginConfigSchema } from "openclaw/plugin-sdk";
import { whatsappGuestPlugin } from "./src/channel.js";
import { setWhatsAppGuestRuntime } from "./src/runtime.js";

const plugin = {
  id: "whatsapp-guest",
  name: "WhatsApp Guest",
  description: "WhatsApp Guest Experience channel plugin via browser automation",
  configSchema: emptyPluginConfigSchema(),
  register(api: OpenClawPluginApi) {
    setWhatsAppGuestRuntime(api.runtime);
    api.registerChannel({ plugin: whatsappGuestPlugin });
  },
};

export default plugin;
