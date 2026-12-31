// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Compiles the first pieces of the game on /demos/drowned-gate/ (#10236) with js2's optimizer. The page starts with
 * these modules, which are committed, while it loads the compiler. Run it after changing one of them or `kit.js`:
 *
 *   npx tsx scripts/drowned-gate/build.mts
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { compilePiece } from "../../website/demos/drowned-gate/compile.ts";
import { digestOf } from "./digest.mts";

const DEMO = resolve(import.meta.dirname, "../../website/demos/drowned-gate");

const digests: Record<string, string> = {};
for (const file of readdirSync(join(DEMO, "pieces"))) {
  const id = file.replace(/\.ts$/, "");
  const piece = readFileSync(join(DEMO, "pieces", file), "utf8");
  const compiled = await compilePiece(piece, { isOptimized: true });
  if ("errors" in compiled) throw new Error(`${file}: ${JSON.stringify(compiled.errors)}`);
  writeFileSync(join(DEMO, "builds", `${id}.wasm`), compiled.binary);
  digests[id] = digestOf(piece);
  console.log(id, compiled.binary.length);
}
writeFileSync(join(DEMO, "builds", "digests.json"), `${JSON.stringify(digests, null, 2)}\n`);
