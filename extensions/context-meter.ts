/** Pi entry: context usage on the editor's top border. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerContextMeter } from "../src/hud/context-meter.ts";

export default function contextMeterExtension(extensionApi: ExtensionAPI): void {
	registerContextMeter(extensionApi);
}
