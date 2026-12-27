// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10106) The website's compiler runs in a browser, so nothing in it may need a module of Node.js. */
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { artifactHash } from "../src/compiler/artifact-hash.js";
import websiteConfig from "../website/playground/vite.config.js";

it("#10106: the website's compiler imports no module of Node.js", async () => {
  const { alias } = (await websiteConfig()).resolve;
  const { metafile } = await build({
    entryPoints: [fileURLToPath(new URL("../website/playground/snippet-worker.ts", import.meta.url))],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "esnext",
    metafile: true,
    external: ["node:*"],
    alias,
  });
  const imports = Object.values(metafile.outputs).flatMap((output) => output.imports);
  // A `require` that the compiler guards stays, and never runs in a browser.
  expect(imports.filter(({ kind }) => kind === "import-statement").map(({ path }) => path)).toEqual([]);
});

it("#10106: the hash of an artifact is its SHA-256", () => {
  for (const size of [0, 55, 56, 64, 1000]) {
    const bytes = Uint8Array.from({ length: size }, (_, index) => index * 7);
    expect(artifactHash(bytes)).toBe(createHash("sha256").update(bytes).digest("hex"));
  }
});
