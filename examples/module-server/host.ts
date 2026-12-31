/** Starts a compiled program in a browser or another JavaScript host. `prepare.mts` bundles it to site/host.js. */
import { splitValueBridge } from "../../src/runtime/value-bridge.ts";

/** The functions that the program exports. They take and return copies of plain values. */
export async function start(url: string, integrity: string): Promise<Record<string, unknown>> {
  const response = await fetch(url, { integrity });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return started(await response.arrayBuffer());
}

/** No import object: a program that asks for something does not start. */
export async function started(binary: BufferSource): Promise<Record<string, unknown>> {
  const { instance } = await WebAssembly.instantiate(binary);
  const { wrapped, remaining, afterCall } = splitValueBridge(instance.exports, true);
  // Functions of numbers alone need no copies, so the bridge leaves them as they are.
  for (const name of remaining) {
    const exported = instance.exports[name];
    if (typeof exported !== "function" || name.startsWith("__")) continue;
    wrapped[name] = (...args: unknown[]) => {
      const result = exported(...args);
      afterCall();
      return result;
    };
  }
  return wrapped;
}
