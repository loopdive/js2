// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10211) Runs every STEPth case from OFFSET on with one PROGRAM, a module for Node (`.mjs`) or a Wasm file, and writes
 * one line per run to OUT: its name, and the parts of the result that differ from the release's (none: it passes).
 *
 *   node --stack-size=60000 --import tsx part.mjs PROGRAM OUT ENTRY ROOT STEP OFFSET
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

import { sharedFiles, typescriptCases } from "./cases.mjs";

const [, , program, out, entry, root, step, offset] = process.argv;
const cases = typescriptCases(createRequire(entry)(entry), root);
const shared = sharedFiles(entry, root);
const module = program.endsWith(".wasm") ? new WebAssembly.Module(readFileSync(program)) : undefined;

const send = (api, text) => {
  for (let index = 0; index < text.length; index++) api.put(text.charCodeAt(index));
};

const CHUNK = 8192;
function received(api, length) {
  let text = "";
  for (let from = 0; from < length; from += CHUNK) {
    const codes = Array.from({ length: Math.min(CHUNK, length - from) }, (_, index) => api.at(from + index));
    text += String.fromCharCode(...codes);
  }
  return text;
}

async function start() {
  const api = module ? new WebAssembly.Instance(module).exports : await import(pathToFileURL(program).href);
  api.__module_init?.();
  for (const [name, text] of shared) {
    send(api, `${name}\0${text}`);
    api.file();
  }
  return api;
}

const lines = (text) => text.replace(/\r\n?/g, "\n");

/** The parts of a run's result (`name U+0002 text`, separated by U+0001) that are not as in the release. */
function differences(result, expected) {
  if (result.startsWith("threw ")) return [result.slice(0, 300)];
  return result
    .split("\u0001")
    .map((part) => part.split(/\u0002(.*)/s))
    .filter(([name, text]) => lines(text) !== lines(expected[name]))
    .map(([name]) => name);
}

let api = await start();
const rows = [];
for (const [index, file] of cases.files.entries()) {
  if (index % Number(step) !== Number(offset)) continue;
  const { text, runs } = cases.read(file);
  for (const run of runs) {
    const id = `${file} ${JSON.stringify(run)}`;
    try {
      send(api, `${file}\0${JSON.stringify(run)}\0${text}`);
      const result = received(api, api.test());
      rows.push({ id, differs: differences(result, cases.baselines(file, run)) });
    } catch (error) {
      rows.push({ id, differs: [`stopped: ${String(error).slice(0, 300)}`] });
      api = await start();
    }
  }
}
writeFileSync(out, rows.map((row) => `${JSON.stringify(row)}\n`).join(""));
