// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8016 — the shape of the boundary between a Prepared module and its host. A module keeps its own life cycle exactly
// when a no-host target exports start-up to the host. It then gets a private state global, `__module_closed`, and one
// entry per exported unit; only start-up and the entries touch the state, and program code still calls the units. The
// presentation's readers accept exactly the bodies the writers build.
import { CALL_BACK } from "../src/shared/contracts/page-abi.js";
import { describe, expect, it } from "vitest";
import {
  boundaryEntryTarget,
  moduleGuardHolds,
  startupAdapterCalls,
} from "../src/backend/wasmgc/program/module-boundary.js";
import {
  acceptPreparedIrProgram,
  emitAcceptedIrProgram,
  emittedModuleBoundary,
} from "../src/ir/prepared-program/program-consumer.js";
import { prepareWholeIrProgram } from "../src/ir/prepared-program/program-preparation.js";
import { moduleEnforcesStartup, type IrModuleInitInvocationKind } from "../src/ir/program/startup.js";
import { walkInstructions } from "../src/wasm/model/instruction-walk.js";
import type { Instr } from "../src/wasm/model/instructions.js";
import { replayOptions } from "./helpers/ir-whole-program-replay.js";
import { compileDeferredModule } from "./helpers/prepared-node-agreement.js";
import { liveStartupFiles, requireProgram, sourceInput } from "./helpers/typed-program-fixtures.js";

const SLOW = 120_000;
const KINDS: readonly IrModuleInitInvocationKind[] = [
  "none",
  "wasm-start",
  "deferred-export",
  "wasi-start-export",
  "called",
];

/** `liveStartupFiles` (two start-up units; `read` exported) emitted for standalone, with start-up deferred or not. */
function emitLiveStartup(deferred: boolean) {
  const input = { ...sourceInput(liveStartupFiles), deferTopLevelInit: deferred };
  const program = requireProgram(prepareWholeIrProgram(input));
  const accepted = acceptPreparedIrProgram(program, replayOptions("wasmgc", "standalone"));
  if (accepted.kind !== "accepted") throw new Error(accepted.detail);
  const emitted = emitAcceptedIrProgram(accepted);
  const boundary = emittedModuleBoundary(emitted);
  if (!boundary) throw new Error("a program with start-up code has no start-up function");
  const { module } = emitted;
  expect(module.imports).toEqual([]);
  return {
    module,
    boundary,
    named: (name: string) => module.functions.flatMap((fn, index) => (fn.name === name ? [index] : [])),
    exported: (name: string) => module.exports.find((row) => row.name === name)?.desc.index,
  };
}

/** The exports of `source`, compiled as the standalone lane compiles a typed module, after its start-up ran. */
async function started(source: string) {
  const result = await compileDeferredModule(source, { emitWat: true });
  const exports = new WebAssembly.Instance(new WebAssembly.Module(result.binary)).exports;
  (exports.__module_init as () => void)();
  return { wat: result.wat ?? "", exports: exports as Record<string, (...args: number[]) => number> };
}

describe("#8016 — the module boundary's shape", () => {
  it("a module keeps its own life cycle exactly when a no-host target exports start-up to the host", () => {
    const table = (["host", "standalone", "wasi"] as const).map((target) => [
      target,
      KINDS.filter((kind) => moduleEnforcesStartup({ target, kind, exactlyOnce: kind !== "called" })),
    ]);
    expect(table).toEqual([
      ["host", []],
      ["standalone", ["deferred-export", "wasi-start-export"]],
      ["wasi", ["deferred-export", "wasi-start-export"]],
    ]);
  });

  it("a deferred start-up adds the state, `__module_closed` and the entry of `read`, and only they use the state", () => {
    const { module, boundary, named, exported } = emitLiveStartup(true);
    const guard = boundary.guard!;
    const entry = exported("read")!;
    const last = module.functions.length - 1;
    expect(boundary).toEqual({
      startup: last,
      guard: { state: guard.state, closed: last - 2 },
      functions: [last - 2, entry, last],
    });
    expect(module.functions.slice(-3).map((fn) => fn.name)).toEqual(["__module_closed", "read:entry", "__module_init"]);
    expect(module.globals[guard.state]).toEqual({
      name: "__module_state",
      type: { kind: "i32" },
      mutable: true,
      init: [{ op: "i32.const", value: 0 }],
    });
    // The host reaches the units only through `__module_init` and the entry: neither the state nor `read` is exported.
    expect(module.exports).toEqual([
      { name: "__module_init", desc: { kind: "func", index: boundary.startup } },
      { name: "read", desc: { kind: "func", index: entry } },
    ]);
    // One function keeps the unit's name (a test that finds a unit by name still finds one), and the entry its type.
    const [read] = named("read");
    expect(named("read")).toHaveLength(1);
    expect(module.functions[entry]!.typeIdx).toBe(module.functions[read!]!.typeIdx);
    const users = module.functions.flatMap((fn, index) => {
      let uses = false;
      walkInstructions(fn.body, (instruction) => {
        if ((instruction.op === "global.get" || instruction.op === "global.set") && instruction.index === guard.state)
          uses = true;
      });
      return uses ? [index] : [];
    });
    expect(users).toEqual([entry, boundary.startup]);
  });

  it("the readers accept exactly the bodies the writers build", () => {
    const { module, boundary, named, exported } = emitLiveStartup(true);
    const guard = boundary.guard!;
    const startup = module.functions[boundary.startup]!;
    const entry = module.functions[exported("read")!]!;
    expect(startupAdapterCalls(module, startup, guard)).toEqual(named("<module-init>"));
    expect(boundaryEntryTarget(module, entry, guard, "read")).toBe(named("read")[0]);
    const accepted = Object.entries({
      "a guarded start-up read as a plain one": startupAdapterCalls(module, startup, undefined),
      "a start-up that runs again once evaluated": startupAdapterCalls(
        module,
        { ...startup, body: startup.body.slice(4) },
        guard,
      ),
      "a start-up that never marks the module evaluated": startupAdapterCalls(
        module,
        { ...startup, body: startup.body.slice(0, -2) },
        guard,
      ),
      "an entry without its state test": boundaryEntryTarget(
        module,
        { ...entry, body: entry.body.slice(4) },
        guard,
        "read",
      ),
      "an entry that tests another global": boundaryEntryTarget(
        module,
        entry,
        { ...guard, state: guard.state - 1 },
        "read",
      ),
      "an entry that calls another closing function": boundaryEntryTarget(
        module,
        entry,
        {
          ...guard,
          closed: boundary.startup,
        },
        "read",
      ),
      "an entry with a local": boundaryEntryTarget(
        module,
        { ...entry, locals: [{ name: "spare", type: { kind: "i32" } }] },
        guard,
        "read",
      ),
      "an entry of another type than its unit": boundaryEntryTarget(module, { ...entry, typeIdx: -1 }, guard, "read"),
      "an entry read as the one that opens at the start (#9298)": boundaryEntryTarget(module, entry, guard, CALL_BACK),
    }).filter(([, read]) => read !== undefined);
    expect(accepted).toEqual([]);
  });

  it("the guard reader accepts exactly the state and `__module_closed` the writers build", () => {
    const { module, boundary, exported } = emitLiveStartup(true);
    const guard = boundary.guard!;
    expect(moduleGuardHolds(module, boundary)).toBe(true);
    const state = module.globals[guard.state]!;
    const withState = (changed: Partial<typeof state>) => ({
      ...module,
      globals: module.globals.map((global, index) => (index === guard.state ? { ...global, ...changed } : global)),
    });
    const withFunction = (index: number, body: Instr[]) => ({
      ...module,
      functions: module.functions.map((fn, at) => (at === index ? { ...fn, body } : fn)),
    });
    const entry = exported("read")!;
    const held = Object.entries({
      "a state that starts evaluated": withState({ init: [{ op: "i32.const", value: 2 }] }),
      "an immutable state": withState({ mutable: false }),
      "a state of another type": withState({ type: { kind: "i64" } }),
      "a `__module_closed` that returns": withFunction(guard.closed, []),
      "an exported state": {
        ...module,
        exports: [...module.exports, { name: "state", desc: { kind: "global" as const, index: guard.state } }],
      },
      "an exported `__module_closed`": {
        ...module,
        exports: [...module.exports, { name: "closed", desc: { kind: "func" as const, index: guard.closed } }],
      },
      "an entry that sets the state": withFunction(entry, [
        ...module.functions[entry]!.body,
        { op: "i32.const", value: 2 },
        { op: "global.set", index: guard.state },
      ]),
    }).filter(([, changed]) => moduleGuardHolds(changed, boundary));
    expect(held).toEqual([]);
  });

  it("a start-up the engine runs keeps one plain start-up function, and `read` names its unit", () => {
    const { module, boundary, named, exported } = emitLiveStartup(false);
    const last = module.functions.length - 1;
    expect(boundary).toEqual({ startup: last, functions: [last] });
    expect(module.startFuncIdx).toBe(last);
    expect(module.functions[last]!.name).toBe("__module_init");
    expect(module.globals.map((global) => global.name)).not.toContain("__module_state");
    expect(exported("read")).toBe(named("read")[0]);
    expect(startupAdapterCalls(module, module.functions[last]!, undefined)).toEqual(named("<module-init>"));
  });

  it(
    "an exported unit that is also a function value compiles: closure targets are declared, not exported",
    async () => {
      const { exports } = await started(`export function two(): number { return 2; } var keep = two;`);
      expect(exports.two!()).toBe(2);
    },
    SLOW,
  );

  it(
    "an export that reads `arguments` keeps the passes over the finished module, and today's answer",
    async () => {
      const { wat, exports } = await started(
        `var seed = 1; seed = seed + 1;\nexport function f(a: number): number { return +arguments.length + seed; }`,
      );
      // The passes ran: they leave no `externref` parameter (with a non-scalar export, which keeps them off, 41 stay).
      expect(wat.match(/\(param[^)]*externref/g)).toBeNull();
      // Pre-existing, as on the base (Node: 3): no caller published an argument count, so the argument reader traps.
      let stack = "";
      try {
        exports.f!(5);
      } catch (error) {
        stack = String((error as Error).stack);
      }
      expect(stack).toMatch(/^RuntimeError: unreachable\n\s+at __closure_arguments_length /);
    },
    SLOW,
  );
});
