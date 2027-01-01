#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9442) Makes a program compiled with `--target wasi` a component of WASI 0.3, the release whose streams, futures and
// `async func` are part of the Component Model. The program itself stays as it is: its calls of
// `wasi_snapshot_preview1` are linked to `src/component-model/preview3/calls.ts`, which answers them with the 0.3 interfaces. The
// component asks its host for WASI 0.3 only, and only for the interfaces the program can use.
//
//   node scripts/component-model/wasi-p3-component.mjs <program.wasm> [-o program.p3.wasm]
//   wasmtime run -W gc=y,function-references=y,tail-call=y,exceptions=y program.p3.wasm

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tsImport } from "tsx/esm/api";
import { resolveJco } from "./jco.mjs";

/** @param {Uint8Array} program a Preview 1 command */
export async function toPreview3Component(program, jco = resolveJco()) {
  if (!jco) throw new Error("@bytecodealliance/jco is not installed (pnpm install)");
  const { parse } = await import(pathToFileURL(jco.api).href);
  const { preview3Command } = await tsImport("../../src/component-model/preview3/command.ts", import.meta.url);
  return preview3Command(program, parse, "0.3.0");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const outAt = args.indexOf("-o");
  const [input] = args.filter((_, index) => outAt < 0 || (index !== outAt && index !== outAt + 1));
  if (!input) {
    console.error("usage: node scripts/component-model/wasi-p3-component.mjs <program.wasm> [-o program.p3.wasm]");
    process.exit(2);
  }
  const out = outAt < 0 ? input.replace(/(\.wasm)?$/, ".p3.wasm") : args[outAt + 1];
  writeFileSync(out, await toPreview3Component(readFileSync(input)));
  console.log(`wrote ${out}`);
}
