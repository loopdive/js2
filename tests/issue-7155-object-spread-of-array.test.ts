// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7155 — on the no-host lanes the native `__object_assign` (object spread +
// Object.assign) treated an array source like an open object and copied the
// vec's internal fields, so `{ ...[5, 6] }` had keys `length,data` and
// stringified as `{"length":2}`. It now copies the array's index properties
// "0".."length-1" (holes skipped), integer keys first as #7148 requires.
// Pinned: each program's output equals V8's on standalone and WASI.
import { describe, expect, it, vi } from "vitest";
import { compile } from "../src/index.js";
import { readStandaloneStdout } from "./equivalence/standalone-helpers.js";
import { runWasiCommand } from "./helpers/wasi-command.js";

const PROGRAMS: Record<string, string> = {
  "spread keys": `const c = { ...[5, 6] };\nconsole.log(Object.keys(c).join());`,
  "spread JSON": `const c = { ...[5, 6] };\nconsole.log(JSON.stringify(c));`,
  "Object.assign": `const c = Object.assign({}, [5, 6]);\nconsole.log(Object.keys(c).join() + " " + JSON.stringify(c));`,
  "later key overwrites index": `const c = { ...["a", "b"], 1: "x" };\nconsole.log(JSON.stringify(c));`,
  "index overwrites earlier key": `const c = { 1: "x", ...["a", "b"] };\nconsole.log(JSON.stringify(c));`,
  "named key after spread": `const c = { ...["a", "b"], z: 1 };\nconsole.log(Object.keys(c).join());`,
  "holey array skips holes": `const h: any[] = [1, , 3];\nconst c = { ...h };\nconsole.log(Object.keys(c).join() + " " + JSON.stringify(c));`,
  "any[] mixed values": `const m: any[] = [1, "two", true, null];\nconst c = { ...m };\nconsole.log(JSON.stringify(c));`,
  "nested arrays as values": `const n = [[1, 2], [3]];\nconst c = { ...n };\nconsole.log(Object.keys(c).join() + " " + JSON.stringify(c));`,
  "number[]": `const a: number[] = [1.5, 2];\nconst c = { ...a };\nconsole.log(JSON.stringify(c));`,
  "string[]": `const a: string[] = ["p", "q", "r"];\nconst c = { ...a };\nconsole.log(JSON.stringify(c));`,
  "empty array": `const e: number[] = [];\nconst c = { ...e };\nconsole.log(String(Object.keys(c).length) + " " + JSON.stringify(c));`,
  "spread string unchanged": `const c = { ..."hi" };\nconsole.log(Object.keys(c).join() + " " + JSON.stringify(c));`,
  "spread object unchanged": `const o = { x: 1, y: 2 };\nconst c = { ...o };\nconsole.log(Object.keys(c).join() + " " + JSON.stringify(c));`,
  // An untyped receiver: a \`const c = { ...[7, 8] }\` binding still unrolls the
  // checker's \`{ [n]: number; length; push; … }\` shape statically (pre-existing).
  "for-in over spread result": `function f(o) { const ks = []; for (const k in o) ks.push(k); return ks.join(); }\nconst r = f({ ...[7, 8] });\nconsole.log(r);`,
  "any-typed array source": `function f(o) { return JSON.stringify({ ...o }) + JSON.stringify(Object.assign({}, o)); }\nconst r = f([5, 6]);\nconsole.log(r);`,
  "Object.entries": `const c = { ...[7, 8] };\nconsole.log(Object.entries(c).map((e) => e[0] + "=" + e[1]).join(";"));`,
};

/** The lines that `run` prints. */
async function printed(run: () => unknown): Promise<string[]> {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    await run();
    // Lines that belong together may arrive in one call.
    return log.mock.calls
      .flat()
      .join("\n")
      .split("\n")
      .filter((line) => line !== "");
  } finally {
    log.mockRestore();
  }
}

const runV8 = (source: string) => printed(new Function(source.replace(/: (any|number|string)\[\]/g, "")) as () => void);

async function runWasm(source: string, target: "standalone" | "wasi"): Promise<string[]> {
  const fileName = /: (any|number|string)\[\]/.test(source) ? "probe.ts" : "probe.js";
  if (target === "wasi")
    return (await runWasiCommand(source, { compile: { fileName } })).out!.split("\n").filter((line) => line !== "");
  const result = await compile(source, { fileName, target });
  expect(result.success, result.errors.map((e) => e.message).join("\n")).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, result.importObject);
  return readStandaloneStdout(instance);
}

describe("#7155 object spread / Object.assign of an array copies its indices", () => {
  for (const target of ["standalone", "wasi"] as const) {
    for (const [name, src] of Object.entries(PROGRAMS)) {
      it(`${target}: ${name}`, async () => {
        expect(await runWasm(src, target)).toEqual(await runV8(src));
      });
    }
  }
});
