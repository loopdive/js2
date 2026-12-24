// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { vi } from "vitest";
import * as startup from "../../src/backend/wasmgc/startup/evaluated-startup.js";
import { compile, type Test262CompileOptions } from "../../src/test262/test262-prepared-entry.js";
import * as sharedLocals from "../../src/wasm/physical/shared-locals.js";
import { yieldToRpc } from "./prepared-node-agreement.js";

/** (#7682) The dynamic carrier as a closed module emits it: `projectClosedEqref` narrows its `anyref`. */
export const DYNAMIC_LOCAL = "eqref";

/**
 * `name:type` for the locals of `source` that have one of `names`, in the order of the module. (#8757, #9059) Read before
 * locals share a slot, which has the name of the first one, and before a function that only the start calls loses its
 * body. The test restores the mocks.
 */
export async function localTypes(
  source: string,
  names: readonly string[],
  options: Test262CompileOptions,
): Promise<string[]> {
  vi.spyOn(sharedLocals, "shareLocals").mockImplementation((mod) => mod);
  vi.spyOn(startup, "evaluateStartup").mockImplementation((mod) => mod);
  await yieldToRpc();
  const { wat = "" } = await compile(source, { ...options, emitWat: true });
  return [...wat.matchAll(/\(local \$\$slot_(\w+) (\w+)\)/g)].flatMap(([, name, type]) =>
    names.includes(name!) ? [`${name}:${type}`] : [],
  );
}
