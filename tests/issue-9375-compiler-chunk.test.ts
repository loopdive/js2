// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { resolve } from "node:path";
import { build, normalizePath } from "vite";
import { expect, it } from "vitest";
import { compilerChunk } from "../scripts/build/compiler-chunk.js";

it("#9375 keeps diagnostic text intact in one-byte compiler source", async () => {
  const entry = normalizePath(resolve("src/compiler.ts"));
  const result = await build({
    configFile: false,
    logLevel: "silent",
    plugins: [
      {
        name: "diagnostics-only",
        enforce: "pre",
        load(id) {
          if (id === entry) return 'export { codeOf, asWritten } from "./compiler/source-places.js";';
          if (id.endsWith("/src/ts-api.ts")) return "export const ts = {};";
        },
      },
      compilerChunk(),
    ],
    build: { write: false, minify: false, target: "node20", lib: { entry, formats: ["es"] } },
  });
  const output = Array.isArray(result) ? result[0] : result;
  if (!("output" in output)) throw new Error("expected a build without a watcher");
  const chunk = output.output[0];
  if (chunk.type !== "chunk") throw new Error("missing diagnostic chunk");
  expect(chunk.code).not.toMatch(/[\u0100-\uffff]/);
  const url = "data:text/javascript;base64," + Buffer.from(chunk.code).toString("base64");
  const { codeOf, asWritten } = await import(/* @vite-ignore */ url);
  const text = "東京".repeat(40);
  const place = { line: 1, code: codeOf({ getText: () => text }) };
  expect(place.code).toBe(text.slice(0, 59) + "…");
  expect(asWritten(place, text)).toBe(place);
});
