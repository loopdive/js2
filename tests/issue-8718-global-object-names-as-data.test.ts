// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8718 — the names a program puts on the global object are data the kernel's bodies walk. So no body of the kernel
// depends on them, a name the realm's own globals share is modelled like any other, and a Module declares none.
import { expect, it } from "vitest";
import {
  abortBodies,
  abortsAtRunTime,
  agreesWithNode,
  refusal,
  runnerOptions,
  runPrepared,
  scriptRealmOut,
} from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";

const SLOW = 300_000;

/** The text of each function of `source`'s module: callees by name, globals and types without their number. */
async function functionTexts(source: string): Promise<ReadonlyMap<string, string>> {
  const { wat, errors } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
  expect(errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
  const names = [...wat.matchAll(/^ {2}\((?:import .*?\()?func (\S+)/gm)].map(([, name]) => name!);
  return new Map(
    [...wat.matchAll(/^ {2}\(func (\S+).*?^ {2}\)$/gms)].map(([text, name]) => [
      name!,
      text
        .replace(/\bglobal\.(get|set) \d+/g, "global.$1")
        .replace(/\b(ref|ref null|type|struct\.\w+|array\.\w+|call_ref|ref\.null) \d+/g, "$1")
        .replace(/\b(call|ref\.func) (\d+)/g, (_, op, index) => `${op} ${names[Number(index)]}`),
    ]),
  );
}

it(
  "programs with other names, and another number of them, have the same kernel",
  async () => {
    const uses = (key: string) => `
      var out = ""; for (var k in this) out += k;
      created${key} = 1; delete this["created" + "${key}"];
      out = ("a" + "${key}" in this) + Object.prototype.hasOwnProperty.call(this, "${key}");
      Object.getOwnPropertyDescriptor(this, "o" + "ut");`;
    const few = await functionTexts(`function f() {} ${uses("One")}`);
    const many = await functionTexts(`var a, b, c; function g() {} function h() {} function i() {} ${uses("Two")}`);
    const kernel = [...few.keys()].filter((name) => name.startsWith("$native-realm:"));
    for (const role of ["findOwn", "deleteOwn", "lookup", "has", "initialize", "globalKeyState"])
      expect(kernel).toContain(`$native-realm:builtins:${role}`);
    expect(kernel).toContain("$native-realm:source-objects:js.object.for-in-keys");
    expect(kernel.filter((name) => few.get(name) !== many.get(name))).toEqual([]);
  },
  SLOW,
);

it(
  "what is known of other keys is data too: a program that looks for none has the same globalKeyState",
  async () => {
    const [plain, computed] = await Promise.all(
      [`var x = 1; this.x;`, `var x = 1; ("no" + "pe") in this;`].map(async (source) =>
        // Without the numbers of types, which differ between programs that hold other objects.
        (await functionTexts(source)).get("$native-realm:builtins:globalKeyState")!.replace(/\d+/g, ""),
      ),
    );
    expect(plain).toBe(computed);
  },
  SLOW,
);

it.each([
  [
    "a declaration's and a created key by computed names",
    `var v = 1; function f() {} w = 2; var o = this; var out = "";
     var keys = ["v", "f", "w", "nope", "parseInt"];
     for (var i = 0; i < keys.length; i++) out += (keys[i] in o) + "," + Object.prototype.hasOwnProperty.call(o, keys[i]) + ";";
     out += (delete o["v" + ""]) + "," + (delete o["w" + ""]) + "," + ("w" + "" in o) + "," + (delete o["no" + "pe"]);`,
  ],
  [
    "a function named like one of the realm's globals is enumerable, a var changes nothing",
    `function parseInt() { return 7; } var escape; w = 1; var o = this; var out = ""; for (var k in o) out += k + ",";
     out += o["w" + ""] + "," + o["no" + "pe"] + "," + ("esc" + "ape" in o) + ",";
     out += Object.prototype.propertyIsEnumerable.call(o, "parse" + "Int") + ",";
     out += Object.prototype.propertyIsEnumerable.call(o, "esc" + "ape");`,
  ],
  [
    "(#7672) a var of a realm global nobody stores keeps the built-in",
    `var Math; w = 1; var out = ""; for (var k in this) out += k + ",";
     out += typeof Math + ("Math" in this) + ("Ma" + "th" in this);`,
  ],
  ["a missing computed key beside a created one", `w = 1; var out = ("no" + "pe" in this) + "," + ("w" + "" in this);`],
])("%s", async (_name, body) => agreesWithNode(body, true, runnerOptions(), scriptRealmOut), SLOW);

it(
  "a descriptor by a computed key",
  async () => {
    // Expected as in a real global: the vm context of `scriptRealmOut` makes a var configurable.
    const source = `var globalObject = this; function describeKey(key) {
      var d = Object.getOwnPropertyDescriptor(globalObject, key);
      return d === undefined ? "none;" : typeof d.value + d.writable + d.enumerable + d.configurable + ";";
    }
    var v = 1; w = 2; var out = describeKey("v") + describeKey("w") + describeKey("no" + "pe");`;
    const expected = "numbertruetruefalse;numbertruetruetrue;none;";
    expect(await runPrepared(`${source} if (out !== "${expected}") throw 1;`, runnerOptions())).toBe("returned");
  },
  SLOW,
);

it(
  "more names than one array literal of an engine can hold",
  async () => {
    const names = Array.from({ length: 5000 }, (_, index) => `n${index}`);
    const source = `var ${names.join()}; var o = this; var count = 0; for (var k in o) count++;
      if (count !== 5003 || "no" + "pe" in o || !("n" + "4999" in o)) throw 1;`;
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  },
  SLOW,
);

it(
  "a Module's declarations are no properties of globalThis",
  async () => {
    const moduleOptions = { ...runnerOptions(), scriptGoal: false, inferModuleStrictArguments: true };
    const program = (answer: string) => `var x = 1; function f() {} var out = "";
      for (var k in globalThis) out = out + k + ",";
      out = out + ("x" in globalThis) + "," + ("f" in globalThis) + "," + ("Ma" + "th" in globalThis);
      if (out !== "${answer}") throw out;
      export {};`;
    // Node answers the same for this module in a file of its own, after the names its host adds.
    expect(await runPrepared(program("false,false,true"), moduleOptions)).toBe("returned");
    expect(await runPrepared(program("x,f,out,k,true,true,true"), moduleOptions)).toBe("threw");
  },
  SLOW,
);

it.each([
  ["read by its own update", `var parseFloat; parseFloat++; var out = parseFloat;`],
  ["in its own initializer", `var parseInt = parseInt || 3; for (var k in this); var out = typeof parseInt;`],
  ["stored under a condition", `var escape; for (var k in this) if (k === "x") escape = 1; var out = typeof escape;`],
  ["in a function called before the store", `var out = f(); var isNaN = 5; function f() { return typeof isNaN; }`],
  ["stored in the branch beside it", `var escape; var t = 0; var out; if (t) escape = 1; else out = typeof escape;`],
  ["stored in the value beside it", `var escape; var t = 0; var out = t ? (escape = 1) : typeof escape;`],
  [
    "stored in the case above",
    `var escape; var t = 1; var out; switch (t) { case 0: escape = 1; break; case 1: out = typeof escape; }`,
  ],
  [
    "stored in the try block",
    `var escape; var out; try { if (this) throw 1; escape = 1; } catch (e) { out = typeof escape; }`,
  ],
  [
    "stored in a branch of a function",
    `var parseInt; var out = f(0); function f(t) { if (t) parseInt = 1; else return parseInt("42px", 10); }`,
  ],
  ["stored after a break", `var escape; for (var i of [1]) { if (i) break; escape = 1; } var out = typeof escape;`],
  ["in the default of its own pattern", `var escape; ({ escape = typeof escape } = {}); var out = escape;`],
  ["in the key its value is stored under", `var o = {}; var escape; o[typeof escape] = escape = 1; var out = o;`],
])("refuses a var of a realm global read without a value: %s", async (_name, body) => {
  expect(await refusal(body, runnerOptions())).toMatch(/binds the global's existing/);
});

it(
  "a function that reads such a var too early ends the program only where it is called",
  async () => {
    const program = `var escape; var host = { run: function (text) { return escape(text); } };
      function kind() { return typeof escape; }
      if (typeof host.run !== typeof kind) throw 1; escape = kind;`;
    const bodies = await abortBodies(program, runnerOptions());
    expect(bodies.join("\n")).toMatch(
      /kind.*existing escape.*\n.*existing escape|existing escape.*\n.*kind.*existing escape/,
    );
    expect(await runPrepared(program, runnerOptions())).toBe("returned");
    await abortsAtRunTime(`${program} kind();`, runnerOptions());
  },
  SLOW,
);

it(
  "a var of a realm global that holds a value where it is read",
  async () =>
    agreesWithNode(
      `var escape; escape = 5; var isNaN = function (n) { return n === 0 || isNaN(n - 1); };
       var unescape; [unescape] = ["u"]; var decodeURI; for (decodeURI of [1]) out += decodeURI;
       for (var encodeURI in { a: 1 }) out += encodeURI;
       for (var encodeURIComponent = 0; encodeURIComponent < 2; encodeURIComponent++) out += "i";
       var decodeURIComponent; if ((decodeURIComponent = 1)) out += "s";
       out += escape + "," + isNaN(2) + "," + unescape + "," + decodeURI + "," + ("escape" in this);
       out += encodeURIComponent + decodeURIComponent;
       var out = "" + out;`,
      true,
      runnerOptions(),
      scriptRealmOut,
    ),
  SLOW,
);

it(
  "a Module's var is no property a read or a delete finds",
  async () => {
    const moduleOptions = { ...runnerOptions(), scriptGoal: false, inferModuleStrictArguments: true };
    const program = `var x = 1; var parseInt; if (parseInt !== undefined || globalThis.x !== undefined) throw 1;
      if (delete globalThis["x"] !== true || x !== 1) throw 2;
      export {};`;
    expect(await runPrepared(program, moduleOptions)).toBe("returned");
  },
  SLOW,
);
