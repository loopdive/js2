// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8599) Hands the loops that threads can share to the host. The module imports `loops.<name>(passes, …)` for each of
 * them, and exports `<name>(from, to, …)`, which runs some of its passes. The host makes the memory (`loops.memory
 * <pages at the start> <most pages>`) and gives it to an instance of the module on every thread. All instances must
 * exist before the program starts: each one writes the first contents of the memory.
 */
import { SHARED_LOOP_NAMES } from "../../shared/contracts/shared-loop-names.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import { connectStubs, type HostStub, openModule, START_UP } from "./host-functions.js";

const { "loop-launch": LAUNCH, "loop-share": SHARE } = SHARED_LOOP_NAMES;
/** Of 64 KiB: 2 GiB, as an address of a shared loop has no sign. */
const MOST_PAGES = 1 << 15;

const namesWith = ({ functions }: PhysicalModuleStorage, end: string): string[] =>
  functions.flatMap(({ name }) => (name.endsWith(end) ? [name] : []));

/** What stands for the host in `module`. */
export const launchStubs = (module: PhysicalModuleStorage): HostStub[] =>
  namesWith(module, LAUNCH).map((name) => ({
    name,
    module: "loops",
    host: name.slice(0, -LAUNCH.length),
  }));

/** A finished program that is not a command, with its loops for the host. It starts when the host calls its start-up. */
export function withSharedLoops<M extends PhysicalModuleStorage>(program: M): M {
  const stubs = launchStubs(program);
  if (!stubs.length) return program;
  const module = openModule(program);
  connectStubs(module, stubs);
  if (module.startFuncIdx !== undefined)
    module.exports.push({ name: START_UP, desc: { kind: "func", index: module.startFuncIdx } });
  module.startFuncIdx = undefined;
  shareLoopsWithHost(module);
  return module;
}

/** Lets several instances of a finished module run one program, if it has loops for them. */
export function shareLoopsWithHost(module: PhysicalModuleStorage): void {
  const shares = namesWith(module, SHARE);
  const [memory] = module.memories;
  if (!shares.length || !memory) return;
  const { min } = memory;
  // JavaScript cannot ask a module how large its memory has to be, but for the name.
  const desc = { kind: "memory", min, max: MOST_PAGES, shared: true } as const;
  module.imports.push({
    module: "loops",
    name: `memory ${min} ${MOST_PAGES}`,
    desc,
  });
  module.memories = [];
  const imported = module.imports.filter(({ desc }) => desc.kind === "func").length;
  for (const share of shares) {
    const index = imported + module.functions.findIndex(({ name }) => name === share);
    module.exports.push({
      name: share.slice(0, -SHARE.length),
      desc: { kind: "func", index },
    });
  }
}
