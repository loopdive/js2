// Compile the three translation units directly from the Node revision used by js2.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compileC } from "../../../src/compiler/c-program.ts";

const args = process.argv.slice(2);
const root = args.find((arg) => !arg.startsWith("--"));
const { commit } = JSON.parse(readFileSync(new URL("../../../scripts/node-tests/pin.json", import.meta.url), "utf8"));
const files = {
  "include/llhttp.h": "47ecc66bbd19aa6a50c16d4e3a1b3ece50a687a4bbc08defd719056a5e5f6d1a",
  "src/api.c": "5991f488c37fd8ac14a6601ec66cf314894c3ab17136bf1b4a334fd56ad8996c",
  "src/http.c": "a1f2b23168f8e9b5bfa464c89027d3ca259fc649ae3d7e72bfff997d1aeb5d72",
  "src/llhttp.c": "a40d8546ea80981acab811bade686fbeaf2d595ffce158de81f965ddd189f36b",
};
async function source([name, digest]) {
  const path = "deps/llhttp/" + name;
  let bytes;
  if (root) bytes = readFileSync(join(root, path));
  else {
    const response = await fetch(`https://raw.githubusercontent.com/nodejs/node/${commit}/${path}`);
    if (!response.ok) throw new Error(`${path}: ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
  }
  if (createHash("sha256").update(bytes).digest("hex") !== digest) throw new Error("Unexpected contents of " + path);
  return { name: path, text: bytes.toString("utf8") };
}
const [header, ...units] = await Promise.all(Object.entries(files).map(source));
const text = readFileSync(new URL("./callbacks.c", import.meta.url), "utf8");
const binary = compileC(
  { name: "callbacks.c", text },
  {
    units,
    include: (name) => (name === "llhttp.h" ? header : undefined),
    exports: ["buffer", "events", "reset", "parse", "finish"],
  },
);
const module = new WebAssembly.Module(binary);
if (args.includes("--check")) {
  const { compare } = await import("./compare.mjs");
  compare(module, [header, ...units]);
}
writeFileSync(new URL("./llhttp.wasm", import.meta.url), binary);
console.log(`llhttp.wasm (${binary.length} bytes) from Node ${commit}`);
