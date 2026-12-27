// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9902) A program keeps the source text of a function only if a function object of it can become text.
import { describe, expect, it } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { wasmGcStringLiterals } from "./helpers/wat-string-literals.js";

type Backend = "wasmgc" | "linear";
const BACKENDS = ["wasmgc", "linear"] as const;
const SLOW = 60_000;

/** Long enough for the analysis (`whole-program.ts`), with a value of its own that nothing reads. */
const PADDING = `function padding() { return [${"'padding', ".repeat(400)}]; } if (padding().length !== 400) throw 1;`;
/** `marked` may become text or not; the text of `other` is read, so the program holds the code that reads one. */
const FUNCTIONS = `
function other(value) { return value; }
function marked(value) { return value + 1; }
if (String(other) !== "function other(value) { return value; }" || marked(1) !== 2) throw "unmarked";
`;
const CHECK = `
const TEXT = "function marked(value) { return value + 1; }";
const check = (text) => { if (text !== TEXT) throw text; };
`;

async function compiled(use: string, backend: Backend, goal: object = { scriptGoal: true }) {
  const result = await compile(`${PADDING}\n${FUNCTIONS}\n${use}`, {
    ...laneOptions(backend),
    wholeProgram: { kind: "prepared-program-required", version: 1 },
    fileName: "test.js",
    allowJs: true,
    ...goal,
    emitWat: true,
    skipSemanticDiagnostics: true,
    // Else the top-level code runs while compiling, and the module has nothing left of it (#9059).
    deferTopLevelInit: true,
  });
  expect(result.errors.map((error) => error.message)).toEqual([]);
  return result;
}

const keepsText = ({ binary, wat }: Awaited<ReturnType<typeof compiled>>, backend: Backend, mark: string): boolean =>
  backend === "wasmgc"
    ? wasmGcStringLiterals(wat!).some((text) => text.includes(mark))
    : Buffer.from(binary).includes(Buffer.from(mark, "utf16le"));

const runs = (binary: Uint8Array) => {
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource));
  (exports.__module_init as () => void)();
};

/** Programs that never turn `marked` into text. */
const DROPS: Record<string, string> = {
  "calls it": `if (marked(2) !== 3) throw 1;`,
  "reads its name and length": `if (marked.name + marked.length !== "marked1") throw 1;`,
  "passes it to an array method": `if ([1, 2].map(marked)[1] !== 3) throw 1;`,
  "keeps it in an object that becomes text": `if (String({ marked }) !== "[object Object]") throw 1;`,
  "keeps it in an object used as a key": `const o = {}; o[{ marked }] = 1; if (Object.keys(o)[0] !== "[object Object]") throw 1;`,
  "writes it as JSON": `if (JSON.stringify({ a: [marked], marked }) !== '{"a":[null]}') throw 1;`,
  "compares it": `if (marked === other || marked == null || typeof marked !== "function") throw 1;`,
  "keeps it in a Map": `const map = new Map([[marked, 1]]); if (map.get(marked) !== 1) throw 1;`,
  "has it as a method beside toString": `class A { m = marked; toString() { return "A"; } } if (new A() + "" !== "A") throw 1;`,
};

/** Programs that turn it into text, each in another way. */
const KEEPS: Record<string, string> = {
  "String(f)": `check(String(marked));`,
  "f + text": `check(marked + "");`,
  "a template": "check(`${marked}`);",
  "f.toString()": `check(marked.toString());`,
  "Function.prototype.toString.call": `check(Function.prototype.toString.call(marked));`,
  "Reflect.apply": `check(Reflect.apply(Function.prototype.toString, marked, []));`,
  "a bound toString": `check(marked.toString.bind(marked)());`,
  "a borrowed toString": `const o = { toString: Function.prototype.toString.bind(marked) }; check(o + "");`,
  "a method under a name that is computed": `const names = ["call", "toString"]; check(marked[names[marked(0)]]());`,
  "map(String)": `check([marked].map(String)[0]);`,
  "an array": `check([marked] + "");`,
  "an array in an array": `check(String([[marked]]));`,
  join: `check([marked, marked].join("|").split("|")[1]);`,
  "an instance of a subclass of Array": `class List extends Array {} const list = new List(); list.push(marked); check(list + "");`,
  "an object with an array as its prototype": `check(Object.create([marked]) + "");`,
  "an object with a borrowed join": `check({ 0: marked, length: 1, toString: Array.prototype.toString, join: Array.prototype.join } + "");`,
  "a key": `const o = {}; o[marked] = 1; check(Object.keys(o)[0]);`,
  "a key of Object.fromEntries": `check(Object.keys(Object.fromEntries([[marked, 1]]))[0]);`,
  "a key of a property that is defined": `const o = {}; Object.defineProperty(o, marked, { enumerable: true }); check(Object.keys(o)[0]);`,
  "the message of an error": `check(new Error(marked).message);`,
  "an error as text": `const e = new Error(); e.message = marked; check((e + "").slice("Error: ".length));`,
  "the replacement's result": `check("x".replace("x", () => marked));`,
  "String.raw": `check(String.raw({ raw: [marked] }));`,
  concat: `check("".concat(marked));`,
  "a sort without a comparison": `const a = [marked, "a"]; a.sort(); check(a[1] + "");`,
  "== with a text": `if (marked != TEXT) throw 1;`,
  "< with a text": `if (!(marked < "g")) throw 1;`,
  "a function that a class gives": `class A { get f() { return marked; } } check(new A().f + "");`,
  "constructor of an instance": `const o = new marked(1); check(o.constructor + "");`,
  eval: `check(eval("marked + ''"));`,
  "code made while running": `check(new Function("f", "return f + ''")(marked));`,
  "a getter's own text": `const o = { get a() { return 1; } }; const { get } = Object.getOwnPropertyDescriptor(o, "a"); if (String(get) !== "get a() { return 1; }") throw 1;`,
  "a class, a method and a static method": `class A { m() {} static s() {} } if (A + "|" + A.prototype.m + "|" + A.s !== "class A { m() {} static s() {} }|m() {}|s() {}") throw 1;`,
  "a proxy's trap": `const p = new Proxy({}, { get: () => marked }); check(p.x + "");`,
  "a generator": `function* g() { yield marked; } check([...g()][0] + "");`,
  "a caught value": `try { throw marked; } catch (e) { check(e + ""); }`,
  "a regular expression": `if (!new RegExp("marked").test(marked)) throw 1;`,
  "a key of Object.groupBy": `check(Object.keys(Object.groupBy([marked], (x) => x))[0]);`,
  "a getter of an error": `class E extends Error { get message() { return marked; } } check((new E() + "").slice("Error: ".length));`,
  "a getter of an array": `class L extends Array { get 0() { return marked; } } const l = new L(); l.length = 1; check(l + "");`,
  "a getter that gives toString": `const o = { get toString() { return Array.prototype.join; }, length: 1, 0: marked }; check(o + "");`,
  __lookupGetter__: `class A { get q() { return 1; } } if (A.prototype.__lookupGetter__("q") + "" !== "get q() { return 1; }") throw 1;`,
  "arguments.callee": `function f() { return arguments.callee; } if (!String(f()).startsWith("function f()")) throw 1; check(marked + "");`,
};

describe("#9902 — source texts that no program can read", () => {
  it.each(BACKENDS.flatMap((backend) => Object.entries(DROPS).map(([name, use]) => [backend, name, use] as const)))(
    "%s leaves the text out where the program %s",
    async (backend, _name, use) => {
      const result = await compiled(use, backend);
      expect(keepsText(result, backend, "function marked(")).toBe(false);
      expect(keepsText(result, backend, "function other(")).toBe(true);
      runs(result.binary);
    },
    SLOW,
  );

  it.each(BACKENDS.flatMap((backend) => Object.entries(KEEPS).map(([name, use]) => [backend, name, use] as const)))(
    "%s keeps the text for %s",
    async (backend, _name, use) => runs((await compiled(CHECK + use, backend)).binary),
    SLOW,
  );

  it(
    "keeps the text that a file reads through its own namespace",
    async () => {
      const use = `export const same = marked; import * as own from "./test.js"; check(own.same + "");`;
      runs((await compiled(CHECK + use, "wasmgc", {})).binary);
    },
    SLOW,
  );
});
