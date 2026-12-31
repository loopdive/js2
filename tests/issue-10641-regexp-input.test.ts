// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import type { Instr } from "../src/ir/types.js";
import { rewriteChildren } from "../src/wasm/model/instruction-walk.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { lastEmitted } from "./helpers/emitted-module.js";
import {
  agreesWithNode,
  compileDeferredModule,
  freshRealmOut,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";
import { counter } from "./helpers/prepared-wasm-counter.js";

const source = String.raw`
var out = "";
function check(pattern, flags, text) {
  var re = new RegExp(pattern, flags);
  var m = re.exec(text);
  out += (m ? m.index + ":" + m[0] + ":" + m[1] : "-") + "/" + re.lastIndex + ";";
}
check("((a)|b)", "y", "b");
check("((b)|a)", "y", "");
check("(?<=(ab))c", "", "abc");
check("(?<=(A))b", "i", "ab");
check("(?<=([😀-😇]))x", "u", "😅x");
check("([😀-😇])", "u", "x😀");
check("([😀-😇])", "u", "\ud83d");
check("^(.)$", "m", "a\nb");
check("(?=(a))a", "", "za");
check("(?<=^)(a?)$", "", "");
check("(.)\\1", "", "aff");
`;

describe("#10641 input reads during regular expression matching", () => {
  for (const backend of ["wasmgc", "linear"] as const) {
    it(`reads the right unit across captures and assertions on ${backend}`, async () => {
      await agreesWithNode(source, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    });

    it(`matches empty captures without reading the subject on ${backend}`, async () => {
      const spy = vi.spyOn(emitter, "emitBinary");
      try {
        await compileDeferredModule(
          `
          export function check(n:number):number {
            const re = new RegExp(n ? "([ab])" : "(())", "y");
            return re.exec("a")[1].length;
          }
        `,
          laneOptions(backend),
        );
        const mod = structuredClone(lastEmitted(spy));
        const run = mod?.functions.find((fn) => fn.name === "__regex_run");
        if (!mod || !run) throw new Error("Missing RegExp VM");
        const entries = counter(mod, "entries");
        const reads = counter(mod, "reads");
        const count = (ops: Instr[]): Instr[] =>
          ops.flatMap((op): Instr[] =>
            op.op === "array.get_u" || op.op === "i32.load16_u" ? [op, ...reads] : [rewriteChildren(op, count)],
          );
        run.body = [...entries, ...count(run.body)];
        const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod))));
        (exports.__module_init as (() => void) | undefined)?.();
        const check = exports.check as (n: number) => number;
        const units = exports.reads as WebAssembly.Global;
        expect(check(0)).toBe(0);
        expect((exports.entries as WebAssembly.Global).value).toBeGreaterThan(0);
        expect(units.value).toBe(0);
        expect(check(1)).toBe(1);
        expect(units.value).toBeGreaterThan(0);
      } finally {
        spy.mockRestore();
      }
    });
  }
});
