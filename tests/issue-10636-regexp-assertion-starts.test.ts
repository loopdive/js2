// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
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
  var match = re.exec(text);
  out += (match ? match.index + ":" + match[0] + ":" + match[1] : "-") + "/" + re.lastIndex + ";";
}
for (var i = 0; i < 130; ++i) {
  var text = String.fromCharCode(i);
  check("(?=[\\x1e-\\x22A-_|\\x7e-\\x84]|a|$)(.)", "sy", text);
  check("(?![\\x1e-\\x22A-_|\\x7e-\\x84]|a|$)(.)", "sy", text);
}
check("(?=z|$)", "g", "");
check("(?=z|$)", "gm", "x\ny");
check("(?=x|é|😀)(.)", "u", "à😀");
check("(?=Z|x)(.)", "i", "z");
check("(?=(a)|z)\\1", "", "a");
check("(?=b|[^c])(.)(?<=b|c)", "", "cb");
check("(?=(?=x|y)x|z)(.)", "", "xy");
check("(?=x|y)(?=x|.)x", "", "ax");
check("(?=a|b).(?=c|d).(?=e|f).", "y", "ace");
check("(?=a|b)".repeat(12) + "(.)", "", " b");
`;

describe("#10636 dynamic lookahead start sets", () => {
  for (const backend of ["wasmgc", "linear"] as const) {
    it(`matches Node across bitmap boundaries on ${backend}`, async () => {
      await agreesWithNode(source, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    });

    it(`rejects colliding ASCII units before entering the assertion on ${backend}`, async () => {
      const spy = vi.spyOn(emitter, "emitBinary");
      try {
        await compileDeferredModule(
          `
          export function check(n:number):number {
            const re = new RegExp("(?=@|a|" + (n ? "~" : "x") + ").", "y");
            return re.test(n ? "@" : " ") ? 1 : 0;
          }
        `,
          laneOptions(backend),
        );
        const mod = structuredClone(lastEmitted(spy));
        const run = mod?.functions.find((fn) => fn.name === "__regex_run");
        if (!mod || !run) throw new Error("Missing RegExp VM");
        run.body.unshift(
          { op: "local.get", index: 8 },
          { op: "if", blockType: { kind: "empty" }, then: counter(mod, "children") },
        );
        const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod))));
        (exports.__module_init as (() => void) | undefined)?.();
        const check = exports.check as (n: number) => number;
        const children = exports.children as WebAssembly.Global;
        expect(check(0)).toBe(0);
        expect(children.value).toBe(0);
        expect(check(1)).toBe(1);
        expect(children.value).toBe(1);
      } finally {
        spy.mockRestore();
      }
    });
  }
});
