// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10749) A command starts for its host, whose files and arguments it may ask for. Its first modules often do not: they
// only prepare what the others use. This gives the start one part per module and runs parts while compiling, up to the
// first that asks. The command goes on behind them.

import type { WasmExport } from "../wasm/model/module-records.js";
import type { NeutralInstr } from "../wasm/model/neutral-instructions.js";
import { MATH_RANDOM_STATE } from "../wasm/physical/math-random.js";
import type { PackedStorage } from "../wasm/physical/packed-code.js";
import type { StartedModule } from "../wasm/physical/started-module.js";
import { physicalFunctionIndex } from "../wasm/physical/validate-module.js";
import { position, START_UP } from "../runtime/platform/host-functions.js";
import { COMMAND_CONTRACTS } from "../runtime/platform/wasi/command-module.js";
import { trappingOn } from "../runtime/platform/trapping-services.js";
import type { NeutralProgram } from "./library-bodies.js";

/** The export that runs the next part, if there is one. */
const NEXT_PART = "__start_next";
/** The global that counts the parts that ran. */
const PARTS = "__started_parts";
const RANDOM = "random";

/**
 * `program`, whose start runs its parts through {@link NEXT_PART}. It keeps its list of types: the passes find what they
 * know about a program by that list.
 */
export function withStartInParts(program: NeutralProgram): NeutralProgram {
  const start = program.exports.find(({ name, desc }) => name === START_UP && desc.kind === "func");
  if (!start) return program;
  const at = physicalFunctionIndex(program, start.desc.index);
  const { body, typeIdx } = program.functions[at]!;
  const parts = body.filter(({ op }) => op === "call");
  const [ran, next] = [program.globals.length, program.functions.length];
  const runNext: NeutralInstr[] = parts.flatMap((part, before): NeutralInstr[] => [
    { op: "global.get", index: ran },
    { op: "i32.const", value: before },
    { op: "i32.eq" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [{ op: "i32.const", value: before + 1 }, { op: "global.set", index: ran }, part, { op: "return" }],
    },
  ]);
  const inParts = body.flatMap((instr): NeutralInstr[] =>
    instr.op === "call" ? [{ op: "call", funcIdx: next }] : [instr],
  );
  return {
    ...program,
    functions: [
      ...program.functions.map((fn, index) => (index === at ? { ...fn, body: inParts } : fn)),
      { name: NEXT_PART, typeIdx, locals: [], body: runNext, exported: true },
    ],
    globals: [
      ...program.globals,
      { name: PARTS, type: { kind: "i32" }, mutable: true, init: [{ op: "i32.const", value: 0 }] },
    ],
    exports: [...program.exports, { name: NEXT_PART, desc: { kind: "func", index: next } }],
  };
}

/** `module` as if its next part were all of its start, if it has parts. */
export function startingWithParts<M extends PackedStorage>(module: M): M {
  const next = module.exports.find(({ name }) => name === NEXT_PART);
  return next ? { ...module, startFuncIdx: next.desc.index } : module;
}

/**
 * Runs the parts of `module` that neither ask the host nor fail, or answers nothing when the first one does. A part that
 * stops midway leaves its traces, so the ones before it run once more, in an instance of their own.
 */
export function startParts(
  module: PackedStorage,
  instantiate: (module: PackedStorage) => (() => StartedModule) | undefined,
): StartedModule | undefined {
  const { startFuncIdx, globals } = module;
  const random = position(globals, MATH_RANDOM_STATE, (name) => name.endsWith(MATH_RANDOM_STATE));
  const ran = position(globals, PARTS)!;
  const exports: WasmExport[] = [
    ...module.exports,
    { name: NEXT_PART, desc: { kind: "func", index: startFuncIdx! } },
    { name: PARTS, desc: { kind: "global", index: ran } },
    ...(random === undefined ? [] : [{ name: RANDOM, desc: { kind: "global" as const, index: random } }]),
  ];
  const make = instantiate(trappingOn({ ...module, startFuncIdx: undefined, exports }, COMMAND_CONTRACTS));
  if (!make) return undefined;
  const run = (most: number) => {
    const started = make();
    const next = started.exports[NEXT_PART] as () => void;
    const stateOf = (name: string) => (started.exports[name] as WebAssembly.Global | undefined)?.value;
    // The host gives a command its random numbers.
    const before = stateOf(RANDOM);
    let parts = 0;
    try {
      while (parts < most) {
        next();
        if (stateOf(PARTS) === parts) break;
        if (stateOf(RANDOM) !== before) return { started, parts, stopped: true };
        parts++;
      }
    } catch {
      return { started, parts, stopped: true };
    }
    return { started, parts, stopped: false };
  };
  const { started, parts, stopped } = run(Number.POSITIVE_INFINITY);
  if (!parts) return undefined;
  return stopped ? run(parts).started : started;
}

/** `module` for its host, which starts all parts at once, and whether some of them ran already. */
export function withoutParts<M extends Pick<PackedStorage, "exports" | "globals">>(
  module: M,
): { readonly module: M; readonly started: boolean } {
  const [ran] = module.globals.find(({ name }) => name === PARTS)?.init ?? [];
  return {
    module: { ...module, exports: module.exports.filter(({ name }) => name !== NEXT_PART) },
    started: ran?.op === "i32.const" && ran.value !== 0,
  };
}
