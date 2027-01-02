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
// A failed preferred assertion must leave older choices and captures intact.
check("^([ab]*?)(?:(?=z|b).|c)X$", "y", "abbbX");
check("^(?:a(?:(?=x|y)x|z)|a)(b)$", "g", "ab");
check("^(?:(?!x|y)(a)|b)$", "y", "a");
// After a single unit the fallback must see the original position.
// Keep the older lazy exit and any capture written before the split.
check("^([ab]*?)(?:[ab](?=x)|b)X$", "y", "abbbX");
check("^([ab]*?)(?:[ab](?=x|y)|b)X$", "y", "abbbX");
check("^(?:.(?!x|y)z|(.))x$", "y", "ax");
check("^(?:a(?=b|c)z|(a))b$", "y", "ab");
check("^(?:a(?=bc)b|(a))b$", "y", "ab");
check("^(?:a(?=b)b|(a))b$", "y", "ab");
check("^(?:a(?=b)|(a))$", "y", "a");
check("^(?:.(?<=a)z|(.))x$", "y", "bx");
check("(?<=(?:(?<=x)a|(a)))b", "g", "ab");
check("(?<=(?:(?=a|x)a|(a)))b", "g", "ab");
check("(?<=(?:(?=x|y)a|(a)))b", "g", "ab");
check("^(?:a(?=(b))z|a)b$", "y", "ab");
check("^(?:a(?=(b))b|a)$", "y", "ab");
check("^(?:a+(?=a)a|b)$", "y", "aa");
check("^(?:.(?=é|a)é|z)$", "u", "xé");
check("^(?:.(?=$)|z)$", "y", "x");
// The initial character is possible, but the rest can still fail.
// On success an older alternative must survive a later mismatch.
check("^(?:(?=ax|by).|(.))$", "y", "a");
check("^(?:(?!ax|by)(.)|.)$", "y", "a");
check("^(?:(?!ax|by)..|(..))$", "y", "ax");
check("^(?:(?=ax|by).z|(..))$", "y", "ax");
check("^(?:(?=ax|by)(..)|..)$", "y", "by");
check("^(?:(?=é|a)(.)|.)$", "u", "é");
check("^(?:(?=a|$)()|b)$", "g", "");
check("(?<=a(?:(?=b|X)|b))X", "g", "aX");
check("a(?:(?<=a|b)(.)|z)", "g", "az");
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
          export function choice(n:number):number {
            const arm = n === 3 ? " (?=a|x)" : n ? "(?=@|a|x)@" : "@";
            const re = new RegExp("^(?:" + arm + "| ) $", "y");
            return re.test(n === 2 ? "@ " : "  ") ? 1 : 0;
          }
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
        const dispatch = run.body.find((op) => op.op === "loop");
        if (!dispatch || dispatch.op !== "loop") throw new Error("Missing VM dispatch loop");
        // Observe the charged steps on entry to the final dispatch.
        const loadSteps = dispatch.body[0];
        if (loadSteps?.op !== "local.get") throw new Error("Missing step counter");
        const storeSteps = counter(mod, "steps").slice(-1);
        dispatch.body.unshift(...counter(mod, "turns"), loadSteps, ...storeSteps);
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
        // Both choices can reject their first arm in the split itself.
        const choice = exports.choice as (n: number) => number;
        const turns = exports.turns as WebAssembly.Global;
        turns.value = 0;
        expect(choice(0)).toBe(1);
        const steps = exports.steps as WebAssembly.Global;
        const directSteps = steps.value;
        const direct = turns.value;
        expect(direct).toBeGreaterThan(0);
        // An assertion can also reject a single matched unit in the same dispatch.
        for (const n of [1, 3]) {
          turns.value = 0;
          expect(choice(n)).toBe(1);
          expect(turns.value, String(n)).toBe(direct);
          expect(steps.value).toBe(directSteps + (n === 1 ? 0 : 1));
        }
        expect(children.value).toBe(1);
        expect(choice(2)).toBe(1);
        expect(children.value).toBe(2);
      } finally {
        spy.mockRestore();
      }
    });
  }
});
