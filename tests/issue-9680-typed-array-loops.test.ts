// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9680: a loop that only reads arrays (#9074) takes typed arrays as it takes dense ones: one test in front of it.
import { describe, expect, it } from "vitest";
import { agreesOnEveryTypedArray } from "./helpers/array-loop-programs.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction, watFunctionNames, watFunctionVersions } from "./helpers/wat-functions.js";

const SLOW = 300_000;

const ROWS: readonly (readonly [title: string, source: string])[] = [
  [
    "a sum, with the length asked for in each pass, once and not at all",
    `each(function (a) { var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return s; });
each(function (a) { var s = 0; for (var i = 0, n = a.length; i < n; i++) s = s * 2 + a[i]; return s; });
each(function (a) { var s = 0; for (var i = 0; i < 3; i++) s += a[i]; return s; });`,
  ],
  [
    "indices that are no place of the array",
    `each(function (a) { var s = 0; for (var i = -2; i < 6; i++) s += a[i]; return s; });
each(function (a) { var s = 0; for (var i = 0; i < 2; i += 0.5) s += a[i]; return s; });
each(function (a) { var s = 0; for (var i = 4294967294; i < 4294967298; i++) s -= a[i]; return s; });
each(function (a) { var s = 0; for (var i = -0; i < 2; i++) s -= a[i * -1 + 1]; return 1 / s; });`,
  ],
  [
    "two arrays of different kinds, a loop in a loop and a value that is kept",
    `var other = new Int16Array([2, -3, 4]), list = [1, 2, 3];
each(function (a) { var s = 0, last; for (var i = 0; i < a.length; i++) { last = a[i]; for (var j = 0; j < other.length; j++) s += last * other[j] - list[j]; } return s + "/" + last; });
each(function (a) { var m = a[0]; for (var i = 1; i < a.length; i++) if (a[i] > m) m = a[i]; return m; });
each(function (a) { for (var i = 0; i < a.length; i++) if (a[i] === 2) return i; return -1; });`,
  ],
  [
    "loops that change the array",
    `each(function (a) { var s = 0; for (var i = 0; i < a.length && i < 9; i++) { s += a[i]; if (typeof a === "object") a[i + 1] = s; } return s; });
each(function (a) { var s = 0; for (var i = 0; i < a.length; i++) { s += a[i]; if (i === 1 && a.buffer && a.buffer.resizable) a.buffer.resize(1); } return s; });`,
  ],
  [
    "a changed prototype",
    `function sum(a) { var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return s; } each(sum);
Object.defineProperty(Uint8Array.prototype, "length", { get: function () { asked++; return 1; }, configurable: true }); each(sum);
delete Uint8Array.prototype.length; Object.defineProperty(Object.getPrototypeOf(Uint8Array.prototype), "length", { value: 2 }); each(sum);`,
  ],
];

describe("#9680 loops on the elements of typed arrays", () => {
  it.each(ROWS)("%s", (_, source) => agreesOnEveryTypedArray(source), SLOW);

  it.each([
    ["with dense arrays", "[1]"],
    ["without", "3"],
  ])(
    "read the element without a test of the array, in a program %s",
    async (_, other) => {
      const source = `var out = ""; function sum(a) { var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return s; }
out += sum(new Uint8Array(3)); out += sum(${other}); out += sum("ab");`;
      const { wat, errors } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
      expect(errors.filter((error) => error.severity !== "warning")).toEqual([]);
      const read = watCallTargets(wat!, watFunctionVersions(wat!, "sum")).find((name) =>
        name.includes("steady-number"),
      );
      expect(watFunctionNames(wat!)).toContain(read);
      const targets = watCallTargets(wat!, watFunction(wat!, read!));
      expect(targets).toEqual([expect.stringContaining("typed-array-held-read")]);
    },
    SLOW,
  );
});
