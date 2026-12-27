// #10200: the playground's bundle holds this file, and a browser has no `Buffer`.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { expect, it } from "vitest";

const FILE = new URL("../src/test262/same-bytes.ts", import.meta.url);
const { code } = transformSync(readFileSync(FILE, "utf8"), { loader: "ts", format: "cjs" });

it.each([
  ["with", { Buffer }],
  ["without", {}],
])("compares bytes %s Buffer", (_, globals) => {
  const module = { exports: {} as typeof import("../src/test262/same-bytes.js") };
  runInNewContext(code, { module, ...globals });
  const { sameBytes } = module.exports;
  const bytes = Uint8Array.of(1, 2, 3);
  expect(sameBytes(bytes, Uint8Array.of(1, 2, 3))).toBe(true);
  expect(sameBytes(bytes, Uint8Array.of(1, 2, 4))).toBe(false);
  expect(sameBytes(bytes, Uint8Array.of(1, 2))).toBe(false);
});
