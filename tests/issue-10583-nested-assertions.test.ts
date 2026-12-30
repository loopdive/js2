// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { lastEmitted } from "./helpers/emitted-module.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions, runPrepared } from "./helpers/prepared-node-agreement.js";
import { counter } from "./helpers/prepared-wasm-counter.js";

const body = String.raw`
var out = "";
function check(pattern, subject, flags) {
  var re = new RegExp(pattern, flags);
  var m = re.exec(subject);
  out += (m ? m.index + ":" + m[0] + ":" + m[1] + ":" + m[2] : "-") + "/" + re.lastIndex + ";";
}
var choices = "(?=g|(?<![q])(?:[hH]x|[fF]y)|z|$)";
for (var word of ["dg", "qhx", "qfx", "hx", "Fy", "z", "", "d", "dxz"]) {
  check(choices + "(.)?", word, "g");
  check("(?!g|(?<![q])(?:[hH]x|[fF]y)|z|$).", word, "g");
}
// A nested capture may commit, or be rolled back across the outer assertion.
check("(?=(?=(a))a|b)\\1", "a", "y");
check("(?!(?=(a))x|z)(a)", "a", "y");
check("(?=(?=(?=(a)))a|d)\\1", "a", "y");
check("(?<=(?<=([ab]))a|c)(.)", "aax", "g");
// A reference can depend on an outer capture even if the child has no writes.
check("(a)(?=(?=\\1).|z).", "aa", "y");
check("(a)(?=(?=\\1).|z).", "ab", "y");
check("(?=x|(?<![q])(?:h|f)|z).", "F", "iy");
check("(?=a|(?<=x)(?:b|(?:c|d)|e)|f).", "xe", "g");
check("(?=d|(?<=[a-z])(?:[a-z]+|[0-9])|$).", "x5", "g");
check("(?=x|(?<![z])$)", "d\n", "gm");
check("(?=x|(?<![z])|d)", "f", "g");
check("(?=x|(?<![z])(?:(?:z|q)|(?:d|m))|j).", "j", "g");
check("(?=x|(?<![z])" + "k|".repeat(80) + "f).", "f", "g");
`;

describe("#10583 nested dynamic RegExp assertions", () => {
  for (const backend of ["wasmgc", "linear"] as const) {
    it(backend, async () => {
      await agreesWithNode(body, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    });
  }

  it("preserves step exhaustion inside a non-trivial child before a mismatching unit", async () => {
    const source = `
      function check(pattern) {
        try { new RegExp(pattern).test("a".repeat(27)); } catch (error) { return error.name; }
      }
      if (check("(?=x|(?=(?:a+)+b)z)") !== "RangeError") throw 1;
    `;
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  });

  it("skips a proved miss and enters a matching read-only assertion without capture slots", async () => {
    const spy = vi.spyOn(emitter, "emitBinary");
    try {
      const result = await compileAfterRpc(
        `
        function make(p) { return new RegExp(p, "y"); }
        var re = make("(?=[gt]|\\\\b_|(?<![q])(?:[hH]x|[fF]y)|(?<![k])zz|$)(.)");
        if (re.test("d") || re.exec("Fy")[1] !== "F") throw 1;
      `,
        runnerOptions(),
      );
      expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
      const mod = structuredClone(lastEmitted(spy));
      const run = mod?.functions.find((fn) => fn.name === "__regex_run");
      if (!mod || !run) throw new Error("Missing RegExp VM");
      run.body.unshift(
        ...counter(mod, "entries"),
        { op: "local.get", index: 2 },
        { op: "i32.eqz" },
        { op: "if", blockType: { kind: "empty" }, then: counter(mod, "noSlots") },
      );
      const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod))));
      (exports.__module_init as () => void)();
      expect((exports.entries as WebAssembly.Global).value).toBe(3);
      expect((exports.noSlots as WebAssembly.Global).value).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });
});
