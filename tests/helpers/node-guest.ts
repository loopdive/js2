// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { constants, createContext, runInContext } from "node:vm";
import { expect } from "vitest";
import { END } from "../../scripts/node-lib/commonjs.mts";
import { NodeLibrary } from "../../scripts/node-lib/lib-source.mts";
import { FILES, MODULE_IDS, STAND_INS } from "../../src/node-library/generated/node-files.js";

// Use the checked-in library sources with the CommonJS loader from scripts/.
export class GuestLibrary extends NodeLibrary {
  override ids(): string[] {
    return [...MODULE_IDS];
  }

  protected override text(id: string, standIn: boolean): string | undefined {
    return (standIn ? STAND_INS : FILES)[id];
  }
}
/** Run a fresh instance, keeping the program's output and the default warning handler's output separate. */
export function runGuest(...scripts: string[]) {
  const log: string[] = [];
  const warnings: string[] = [];
  const context = createContext(constants.DONT_CONTEXTIFY);
  Object.assign(context, {
    console: { log: (line: string) => log.push(line), error: (line: string) => warnings.push(line) },
    __js2wasm_has_slot: () => false,
    __js2wasm_slot() {},
    __js2wasm_async_context() {},
    __js2wasm_track_rejections() {},
    __js2wasm_run_jobs() {},
  });
  for (const script of scripts) runInContext(script, context);
  const final = log.pop();
  expect(final?.startsWith(END)).toBe(true);
  return { log, warnings, reason: JSON.parse(final!.slice(END.length)) as string | null };
}
