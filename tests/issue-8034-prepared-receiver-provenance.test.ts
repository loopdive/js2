// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "./helpers/absolute-func-index.js";
import type { Instr, WasmModule } from "../src/ir/types.js";
import { nativeStringLiteralHash } from "../src/shared/contracts/ordinary-record-layout.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { compileFixture, scanner } from "./helpers/prepared-ascii-scanner.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
import { lastEmitted } from "./helpers/emitted-module.js";

// A large prototype enables receiver layouts. Visit each exit twice on the same scanner.
const source =
  scanner +
  `
// Keep primitive wrappers reachable so this module also uses the fused property reader.
function read(value) { return value.tag; }
read(new Number(1)); read(new Boolean(false)); read(new String("s"));
${Array.from({ length: 130 }, (_, i) => `methods.slot${i} = ${i};`).join("\n")}
export function witness() {
  var scan = new Scanner();
  scan.next(); scan.next();
  if (scan.result !== 100) throw 1;
  scan.input = "?";
  scan.next(); scan.next();
  if (scan.result !== 63) throw 2;
  scan.input = "((";
  scan.next(); scan.next();
  if (scan.result !== 43) throw 3;

  // Change the bound parent cell in place. The getter runs after advance and
  // before the argument read. Its own replacement must win only on the next call.
  scan.pos = 0;
  Object.defineProperty(methods, "finish", { get: function() {
    if (this !== scan || this.pos !== 1) throw 4;
    kinds.paren = 73;
    Object.defineProperty(this, "finish", { value: function(kind) {
      if (this !== scan) throw 5;
      this.result = 100 + kind + this.pos;
    }});
    return function(kind) {
      if (this !== scan) throw 6;
      this.result = kind + this.pos;
    };
  }});
  scan.next();
  if (scan.result !== 74) throw 7;
  scan.next();
  return +scan.result;
}
`;
const driver = `import { witness } from "./scanner.mjs";
export function run(): number { return +witness(); }`;

function run(wasm: WebAssembly.Module) {
  const { exports } = new WebAssembly.Instance(wasm);
  (exports.__module_init as () => void)();
  expect((exports.run as () => number)()).toBe(175);
  return (key: string) => (exports[key] as WebAssembly.Global).value;
}

function observe(mod: WasmModule) {
  const region = mod.functions.findIndex((fn) => fn.name?.endsWith("js.object.try-ascii-token-region"));
  const bind = mod.functions.findIndex((fn) => fn.name === "__bind_layout");
  if (region < 0) throw new Error("Missing token region");
  if (bind < 0) throw new Error("Missing receiver layout");
  const calls = (op: Instr, target: number) => op.op === "call" && absoluteFuncIndex(mod, op.funcIdx) === target;
  const body = mod.functions[region]!.body;
  expect(body.at(-1)).toMatchObject({ op: "i32.const", value: -1 });
  body.unshift(...counter(mod, "entered"));
  body.splice(-1, 0, ...counter(mod, "rejected"));

  // Each exit reads a method the receiver's layout holds and looks it up only when nothing is held. Count the look-ups
  // in the region's caller alone: the ordinary source dispatch also names these methods.
  const exits = ["word", "other", "finish"];
  const lookups = exits.map((key) => ({ hash: nativeStringLiteralHash(key), add: counter(mod, key) }));
  const countLookups = (ops: Instr[]) => {
    const at = ops.findIndex((op) => calls(op, bind));
    const key = ops.slice(0, Math.max(at, 0)).findLast((op) => op.op === "global.get");
    if (key?.op !== "global.get") return;
    const { init } = mod.globals[key.index]!;
    for (const { hash, add } of lookups)
      if (init.some((item) => item.op === "i32.const" && item.value === hash)) ops.splice(at, 0, ...add);
  };
  for (const { body } of mod.functions.filter((fn) => fn.body.some((op) => calls(op, region)))) {
    walkInstructionDag(body, (op) => {
      if (op.op === "block") countLookups(op.body);
    });
  }
  const count = run(new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod))));
  expect(count("entered")).toBe(8);
  expect(count("rejected")).toBe(0);
  // Every exit runs twice on one scanner. The getter and the own method that replaces it are never held.
  expect(exits.map(count)).toEqual([1, 1, 3]);
}

it("reuses the scanner receiver on all three successful exits and observes a replaced terminal", async () => {
  const emission = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileFixture(source, driver);
    if (!result.success) throw new Error(JSON.stringify(result.errors));
    expect(requiredPreparedEmission(result)?.target).toBe("standalone");
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = new WebAssembly.Module(result.binary as BufferSource);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    run(mod);
    observe(structuredClone(lastEmitted(emission)!));
  } finally {
    emission.mockRestore();
  }
}, 90_000);
