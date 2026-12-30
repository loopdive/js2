// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { lastEmitted } from "./helpers/emitted-module.js";
import {
  agreesWithNode,
  freshRealmOut,
  runnerOptions,
  compileDeferredModule,
} from "./helpers/prepared-node-agreement.js";
import { counter } from "./helpers/prepared-wasm-counter.js";

const body = String.raw`
var out = "";
function check(pattern, text) {
  var re = new RegExp(pattern, "g");
  var m = re.exec(text);
  out += re.lastIndex + ":";
  if (!m) { out += "-;"; return; }
  out += m.index + ":";
  for (var i = 0; i < m.length; i++) out += m[i] + "/";
  out += ";";
}
for (var round = 0; round < 4; round++) {
  check("^(?=(?=(?=(a|ab)c)(ab))ab)abc$", "abc");
  check("^(?:(?=(?=(a))ab)ax|a)(c)$", "ac");
  check("(?<=a(?<=(a)))(?!(b|c)d)(b)", "ab");
  check("^(?=(?:(ab)+X|((ab)+)Y))((ab)+)Y$", "ab".repeat(145) + "Y");
  check("^(?=(?:(ab)+X|((ab)+)Y))((ab)+)Y$", "ab".repeat(145) + "Z");
  check("^(?:a(?!(?=(b))b)c|ab)$", "ab");
}
`;

describe("#10587 nested RegExp stack pool", () => {
  for (const backend of ["wasmgc", "linear"] as const) {
    it(backend, async () => {
      await agreesWithNode(body, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    });
  }

  it.each(["linear", "wasmgc"] as const)("reuses two distinct stacks on %s", async (backend) => {
    const spy = vi.spyOn(emitter, "emitBinary");
    try {
      await compileDeferredModule(
        `
        export function check(n:number):number {
          const re = new RegExp("^(?=(a|ab)c)abc$");
          const m = re.exec(n ? "abc" : "abx");
          return m ? m[1].length : 0;
        }
      `,
        laneOptions(backend),
      );
      const mod = structuredClone(lastEmitted(spy));
      if (!mod) throw new Error("Missing module");
      const expose = (name: string) => {
        const index = mod.globals.findIndex((g) => g.name === name);
        expect(index).toBeGreaterThanOrEqual(0);
        mod.exports.push({ name, desc: { kind: "global", index } });
        return index;
      };
      const primary = expose("__re_stack_pool");
      const spare = expose("__re_stack_spare");
      const run = mod.functions.find((f) => f.name === "__regex_run");
      if (!run) throw new Error("Missing VM");
      run.body.unshift(...counter(mod, "entries"));
      if (backend === "linear") {
        // The VM allocates a fresh stack only if both slots are empty on entry.
        run.body.unshift(
          { op: "global.get", index: primary },
          { op: "global.get", index: spare },
          { op: "i32.or" },
          { op: "i32.eqz" },
          { op: "if", blockType: { kind: "empty" }, then: counter(mod, "fresh") },
        );
        expose("__heap_callLimit");
        const collect = mod.functions.find((f) => f.name === "__collect");
        if (!collect) throw new Error("Missing collector");
        collect.body.unshift(...counter(mod, "collections"));
      }
      const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod))));
      (exports.__module_init as (() => void) | undefined)?.();
      const check = exports.check as (n: number) => number;
      const exportedGlobal = (name: string) => exports[name] as WebAssembly.Global;
      const stacks = () => [exportedGlobal("__re_stack_pool").value, exportedGlobal("__re_stack_spare").value];
      // Both the successful and the failing attempt enter the child VM.
      const assertReuse = () => {
        expect(check(1)).toBe(2);
        const pair = stacks();
        // WasmGC references are opaque to JS. Compare only their identities.
        expect(pair.every(Boolean)).toBe(true);
        expect(pair[0] === pair[1]).toBe(false);
        expect(check(0)).toBe(0);
        stacks().forEach((stack, i) => expect(stack === pair[i]).toBe(true));
        return pair;
      };
      const initial = assertReuse();
      expect(exportedGlobal("entries").value).toBe(4);
      if (backend === "linear") {
        // Force a moving collection before the next call. The spare must
        // be found by the collector even though it is not the top slot.
        expect(exportedGlobal("fresh").value).toBe(2);
        const before = exportedGlobal("collections").value;
        exportedGlobal("__heap_callLimit").value = 0;
        const moved = assertReuse();
        expect(exportedGlobal("collections").value).toBeGreaterThan(before);
        expect(exportedGlobal("fresh").value).toBe(2);
        moved.forEach((stack, i) => expect(stack).not.toBe(initial[i]));
      }
    } finally {
      spy.mockRestore();
    }
  });
});
