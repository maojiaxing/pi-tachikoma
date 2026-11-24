/** Runs orchestration without exposing Node capabilities to the script. Not a security boundary. */
import { parentPort, workerData } from "node:worker_threads";
import { createContext, Script } from "node:vm";
if (!parentPort) throw new Error("Workflow worker must run in its own thread.");
const port = parentPort;
const configuration = workerData as { body: string; args: unknown };
const context = createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false }, microtaskMode: "afterEvaluate" });
const MAX_MESSAGE_BYTES = 1_048_576;
const runtime = String.raw`
(() => {
  const outbox = [], pending = new Map();
  let sequence = 0, currentPhase = "", lastResult = null;
  const NativeDate = Date;
  const nondeterministic = () => { throw new Error("Workflow scripts cannot use nondeterministic time or randomness."); };
  const FixedDate = new Proxy(NativeDate, {
    construct(target, values) { if (!values.length) nondeterministic(); return Reflect.construct(target, values); },
    apply: nondeterministic,
    get(target, key) { return key === "now" ? nondeterministic : Reflect.get(target, key); }
  });
  Object.defineProperty(NativeDate.prototype, "constructor", { value: FixedDate });
  Object.defineProperty(globalThis, "Date", { value: FixedDate });
  Object.defineProperty(Math, "random", { value: nondeterministic });
  globalThis.agent = (prompt, options = {}) => {
    if (typeof prompt !== "string" || !prompt.trim()) return Promise.reject(new Error("agent() needs a nonempty prompt."));
    if (!options || typeof options !== "object" || Array.isArray(options)) return Promise.reject(new Error("agent() options must be an object."));
    const seq = ++sequence;
    if (seq > 1000) { const error = new Error("A workflow may start at most 1000 agents."); __workflow.fail(error); return Promise.reject(error); }
    return new Promise((resolve, reject) => {
      pending.set(seq, { resolve, reject });
      outbox.push({ type: "agent", seq, prompt, options: { ...options, phase: options.phase ?? currentPhase } });
    });
  };
  const checkItems = (items) => {
    if (!Array.isArray(items)) throw new Error("parallel()/pipeline() need an array of items.");
    if (items.length > 4096) throw new Error("parallel()/pipeline() accept at most 4096 items.");
  };
  globalThis.parallel = async (items, callback) => {
    checkItems(items);
    if (typeof callback !== "function") throw new Error("parallel() needs an item callback.");
    return Promise.all(items.map(async (item, index) => { try { return await callback(item, index); } catch { return null; } }));
  };
  globalThis.pipeline = async (items, ...stages) => {
    checkItems(items);
    if (!stages.length || stages.some(stage => typeof stage !== "function")) throw new Error("pipeline() needs stage callbacks.");
    return Promise.all(items.map(async (item, index) => {
      let value = item;
      try { for (const stage of stages) { value = await stage(value, item, index); if (value === null) return null; } }
      catch { return null; }
      return value;
    }));
  };
  globalThis.phase = (name) => { if (typeof name !== "string" || !name.trim()) throw new Error("phase() needs a name."); currentPhase = name; outbox.push({ type: "phase", name }); };
  globalThis.log = (...values) => outbox.push({ type: "log", text: values.map(value => typeof value === "string" ? value : JSON.stringify(value)).join(" ") });
  globalThis.__workflow = {
    drain() { return JSON.stringify(outbox.splice(0)); },
    receive(message) {
      const request = pending.get(message.seq);
      if (!request) return;
      pending.delete(message.seq);
      if (message.error) request.reject(new Error(message.error));
      else { lastResult = message.value; request.resolve(message.value); }
    },
    complete(value) { outbox.push({ type: "completed", value: value === undefined ? lastResult : value }); },
    fail(error) { outbox.push({ type: "failed", error: String(error?.message ?? error) }); }
  };
})();
`;
function evaluate(code: string): unknown { return new Script(code, { filename: "workflow-runtime.js" }).runInContext(context, { timeout: 1000 }); }
function drain(): void {
	const json = String(evaluate("__workflow.drain()"));
	if (Buffer.byteLength(json) > MAX_MESSAGE_BYTES) throw new Error("Workflow messages are limited to 1 MiB.");
	for (const message of JSON.parse(json) as unknown[]) port.postMessage(message);
}
function fail(error: unknown): void {
	port.postMessage({ type: "failed", error: error instanceof Error ? error.message : String(error) });
	port.close();
}
try {
	evaluate(runtime);
	evaluate("globalThis.args = JSON.parse(" + JSON.stringify(JSON.stringify(configuration.args ?? null)) + ");");
	evaluate("(async () => {" + configuration.body + "\n})().then(__workflow.complete, __workflow.fail);");
	drain();
	port.on("message", (message: unknown) => {
		try {
			const json = JSON.stringify(message);
			if (Buffer.byteLength(json) > MAX_MESSAGE_BYTES) throw new Error("Workflow replies are limited to 1 MiB.");
			evaluate("for (const message of JSON.parse(" + JSON.stringify(json) + ")) __workflow.receive(message);");
			drain();
		} catch (error) { fail(error); }
	});
} catch (error) { fail(error); }
