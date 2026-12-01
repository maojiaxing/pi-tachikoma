# Tachikoma Agents (Reference Herdr Mod)

Standalone lightweight Herdr mod (MIT) for viewing and controlling `pi-tachikoma`'s in-process subagents, forks, teammates, and workflows.

Its protocol parsing (`protocol.js`) and command dispatch (`client.js`) have no UI coupling, so you can either install this mod directly or import those two modules into your own custom Paddock sidebar mod.

## Install Standalone Mod

1. Copy this folder into your Herdr mods directory (`~/.config/herdr-app/mods/` or `$HERDR_APP_HOME/mods/`):

   ```sh
   cp -R herdr-mod/tachikoma-agents ~/.config/herdr-app/mods/
   ```

2. Validate with Herdr App:

   ```sh
   herdr-app check ~/.config/herdr-app/mods/tachikoma-agents
   ```

3. Add `"mod": "tachikoma-agents"` to a sidebar or panel block in your custom layout JSON.

## Integrate Into a Custom Paddock Sidebar

Copy `protocol.js` and `client.js` alongside your Paddock mod and import them:

```js
import { parseTachikomaTerminal, buildTachikomaTree, nodeLightStatus } from "./tachikoma-protocol.js";
import { focusAndOpenNode, stopNode, messageAgentNode } from "./tachikoma-client.js";

const parsed = parseTachikomaTerminal(term.labels, Date.now());
const rows = buildTachikomaTree(parsed.nodes);
// Render each row under the parent Pi terminal; clicking calls:
// focusAndOpenNode(parent.pane, term.address, parsed.meta.sessionId, row.node);
```

See [docs/herdr-in-process-protocol.md](../../docs/herdr-in-process-protocol.md) for the complete `tachikoma.*` wire protocol specification.
