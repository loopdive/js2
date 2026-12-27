// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { compile, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { agreesWithNode, freshRealmOut, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

it(
  "shares variadic UTF-16 construction across direct and saved calls",
  () =>
    agreesWithNode(
      `
var f = String.fromCharCode;
var empty = String.fromCharCode();
var direct = String.fromCharCode(65, 66, 67, 68, 69, 70);
var wrapped = f(-1, 65.9, NaN, Infinity, 4294967361, 0xd800);
var trace = "";
function arg(x) {
  trace += x;
  return { valueOf: function () {
    trace += x + 2;
    if (String.fromCharCode(64 + x) !== (x === 1 ? "A" : "B")) throw 1;
    return 64 + x;
  } };
}
var ordered = String.fromCharCode(arg(1), arg(2));
String.fromCharCode = function () { return "override"; };
var out = empty + "|" + direct + "|" + (wrapped === "\\uffffA\\0\\0A\\ud800") + "|" +
  ordered + ":" + trace + "|" + String.fromCharCode(65) + ":" + f(65);
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  300_000,
);

it("keeps the fixed argument list scalar only after authenticating the saved callee", async () => {
  await yieldToRpc();
  const result = await compile(
    `
      function numeric(receiver) { return receiver.fromCharCode(-1, 65.9, NaN, Infinity, 4294967361, 0xd800); }
      if (numeric(String) !== "\\uffffA\\0\\0A\\ud800") throw 4;
      var custom = { fromCharCode: function(a, b, c, d, e, f) {
        return this === custom && arguments.length === 6 && a === -1 && b === 65.9 &&
          c !== c && d === Infinity && e === 4294967361 && f === 0xd800;
      }};
      if (!numeric(custom)) throw 5;
      function fixed(receiver, arg) { return receiver.fromCharCode(arg(1), arg(2)); }
      var original = String.fromCharCode;
      var trace = "";
      var active = original;
      var receiver = {
        get fromCharCode() { trace += "G"; return active; },
        result: "replacement",
      };
      function replacement(a, b) { trace += "R"; return this.result + a + b; }
      function change(i) {
        trace += i;
        active = replacement;
        return { valueOf: function () { trace += i + 2; return 64 + i; } };
      }
      function ordinary(i) { trace += i; return i; }
      if (fixed(receiver, change) !== "AB" || trace !== "G1234") throw 1;
      trace = "";
      if (fixed(receiver, ordinary) !== "replacement12" || trace !== "G12R") throw 2;
      active = original;
      function fail(i) {
        trace += i;
        return { valueOf: function () { trace += i + 2; throw i; } };
      }
      trace = "";
      var exception = 0;
      try { fixed(receiver, fail); } catch (e) { exception = e; }
      if (exception !== 1 || trace !== "G123") throw 3;
    `,
    { ...runnerOptions(), emitWat: true },
    undefined,
    "refuse",
  );
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  expect(requiredPreparedEmission(result)).toBeDefined();
  const functions = result.wat!.split(/^ {2}\(func /m).slice(1);
  const buffer = functions.findIndex((fn) => fn.split("\n", 1)[0]!.includes("js.object.string-buffer "));
  const put = functions.findIndex((fn) => fn.split("\n", 1)[0]!.includes("js.object.string-buffer-put "));
  const fallback = functions.findIndex((fn) => fn.startsWith("$__call_fn_method_2 "));
  for (const [name, index] of Object.entries({ buffer, put, fallback })) expect(index, name).toBeGreaterThanOrEqual(0);
  const fixed = functions.find((fn) => fn.startsWith("$fixed "));
  const numeric = functions.find((fn) => fn.startsWith("$numeric "));
  const calls = (index: number, body = fixed) => body?.match(new RegExp(`call ${index}\\s*$`, "gm"))?.length;
  expect(calls(buffer, numeric)).toBe(1);
  expect(calls(put, numeric)).toBe(6);
  expect(calls(buffer)).toBe(1);
  expect(calls(put)).toBe(2);
  expect(calls(fallback)).toBe(1);
  expect(fixed).not.toContain("array.new_fixed");
  const instance = new WebAssembly.Instance(new WebAssembly.Module(result.binary));
  expect(() => (instance.exports.__module_init as () => void)()).not.toThrow();
}, 300_000);
