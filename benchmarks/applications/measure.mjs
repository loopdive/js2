import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { sha } from "./setup.mjs";

export function inputs(name, seed) {
  const count = name === "acorn" ? 1 : name === "react-ssr" ? 128 : name === "api-in-memory" ? 10000 : 1000;
  const order = Array.from({ length: count }, (_, i) => i);
  let state = seed;
  for (let i = count - 1; i > 0; i--) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const j = state % (i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

export async function load(dir, name, target) {
  const file = join(dir, name);
  const api =
    target === "node"
      ? await import(pathToFileURL(file + ".mjs"))
      : new WebAssembly.Instance(new WebAssembly.Module(readFileSync(file + "-" + target + ".wasm"))).exports;
  api.__module_init?.();
  if (name === "acorn") {
    const source = readFileSync(join(dir, "node_modules/acorn/dist/acorn.mjs"), "utf8");
    for (let i = 0; i < source.length; i++) api.append(source.charCodeAt(i));
    if (api.ready() !== source.length) throw new Error("Acorn input length mismatch");
  }
  return api;
}

export function verify(api, order, expected) {
  const outputs = [];
  const checks = [];
  for (const i of order) {
    const hash = api.run(i);
    const length = api.size();
    if (!Number.isSafeInteger(length) || length < 0 || length > 1000000) throw new Error("Invalid output length");
    let text = "";
    for (let k = 0; k < length; k++) text += String.fromCharCode(api.at(k));
    if (expected && (expected.outputs[outputs.length] !== text || expected.checks[outputs.length] !== hash))
      return { status: "divergent", passed: outputs.length, input: i };
    outputs.push(text);
    checks.push(hash);
  }
  if (expected && expected.outputs.length !== order.length) throw new Error("Incomplete reference");
  return { status: "verified", passed: order.length, digest: sha(JSON.stringify(outputs)), outputs, checks };
}

function batch(api, order, checks, repeats) {
  const start = performance.now();
  for (let n = 0; n < repeats; n++) {
    for (let i = 0; i < order.length; i++) {
      if (api.run(order[i]) !== checks[i]) throw new Error("Output changed during measurement");
    }
  }
  return performance.now() - start;
}

export function measure(api, order, checks) {
  let repeats = 1;
  for (let n = 0; n < 3; n++) {
    const elapsed = batch(api, order, checks, repeats);
    repeats = Math.max(repeats, Math.ceil(repeats * Math.min(20, 200 / elapsed)));
  }
  while (batch(api, order, checks, repeats) < 200) repeats *= 2;
  const samplesUs = Array.from(
    { length: 9 },
    () => (batch(api, order, checks, repeats) * 1000) / (order.length * repeats),
  );
  return { samplesUs, repeats };
}
