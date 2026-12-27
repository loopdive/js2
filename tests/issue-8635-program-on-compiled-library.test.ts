// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8635) A library is compiled once and stored as a file. A program on it is a module that starts with the library's
// entries, and gives the same result as the library's text and the program's compiled together.

import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { decodeLibrary, type CompiledLibrary } from "../src/compiler/program-library.js";
import { setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { SECTION } from "../src/emit/opcodes.js";
import { readSections, readU32 } from "../src/emit/wasm-sections.js";
import { decodeModule } from "../src/native/decode-module.js";
import { compileRealmLibrary } from "../src/test262/compile-realm-library.js";
import { linearResult } from "../src/test262/test262-prepared-entry.js";
import { emittedFunctionBodies } from "../src/wasm/code-immediates.js";
import { compileOnLibrary } from "./helpers/program-on-library.js";
import { storedLibrary } from "./helpers/stored-library.js";
import { yieldToRpc } from "./helpers/yield-to-rpc.js";

afterEach(yieldToRpc);

const FOR_LINEAR_MEMORY = { target: "linear", backend: "linear" } as const;

async function moduleOf(source: string, library?: CompiledLibrary, options = {}): Promise<Uint8Array> {
  const result = await compileOnLibrary(source, library, options);
  const failure = result.errors.find(({ severity }) => severity === "error");
  if (!result.success) throw new Error(`refused: ${failure?.message}`);
  return result.binary;
}

async function outcome(source: string, library?: CompiledLibrary, options = {}): Promise<"passes" | "throws"> {
  const module = new WebAssembly.Module((await moduleOf(source, library, options)) as BufferSource);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  try {
    new WebAssembly.Instance(module, {});
    return "passes";
  } catch (error) {
    if (error instanceof WebAssembly.Exception) return "throws";
    throw error;
  }
}

const LIBRARY = `
  var shared = 1;
  var unread = 7;
  String.prototype.trim = () => "trimmed";
  String.prototype.charCodeAt = () => "c";
  Object.prototype.inherited = "inherited";
  Object.create = () => ({ made: "library" });
  BigInt.prototype.own = "big";
  Symbol.prototype.toString = () => "symbol";
  class Bad extends RangeError {}
  Math.max = () => 5;
  Math.L = {
    call: (f, ...args) => f(...args),
    construct: (C, ...args) => new C(...args),
    caught(f) { try { return f() } catch (e) { return "caught " + e.message } },
    Bad,
    error: new Bad("bad"),
    fail() { throw new Bad("bad") },
    prepare(f) { Error.prepareStackTrace = f },
    make: (C, x) => new C(x),
    get seven() { return 7 },
    get shared() { return shared },
    expression: /a+/,
    symbol: Symbol("s"),
    text: "shared",
    record: () => ({ a: 1, "b c": [1, 2] }),
    parse: (text) => JSON.parse(text),
  };
`;

const NAMES = Array.from({ length: 1500 }, (_, i) => `w${i}x`).join("|");

/** An expression over the library \`L\`, and what it gives. */
const CASES: readonly (readonly [string, string])[] = [
  ["(() => { let n = 0; L.call(() => { n++ }); return n })()", "1"],
  ["L.call((a) => a > 1, 2)", "true"],
  ["L.call((a) => a + 1, 2)", "3"],
  ["L.caught(() => { throw new TypeError('mine') })", "'caught mine'"],
  ["(() => { try { L.fail() } catch (e) { return e.message } })()", "'bad'"],
  ["L.caught(17)", "'caught called value is not a function'"],
  ["L.seven", "7"],
  ["L.expression.test('aaa') && !/b+/.test('aaa') && /b+/.test('bbb')", "true"],
  // Its table is so long that a function makes it at its first read (#8969).
  [`/^(?:${NAMES})$/.test("w1499x") && !/^(?:${NAMES})$/.test("w1500x")`, "true"],
  ["typeof L.symbol", "'symbol'"],
  ["(() => { const o = {}; o[L.symbol] = 3; return Object.keys(o).length + o[L.symbol] })()", "3"],
  ["L.text === 'sha' + 'red' && L.text === 'shared'", "true"],
  ["L.record()['b c'].map((x) => x * 2).join()", "'2,4'"],
  ["(() => { const a = [1, 2, 3]; a.length = { valueOf() { return 1 } }; return a.length })()", "1"],
  ["new Map([[L.symbol, 4]]).get(L.symbol)", "4"],
  ["L.error instanceof RangeError && L.error instanceof L.Bad && !(L.error instanceof TypeError)", "true"],
  ["Math.max(1, 2) + Math.min(1, 2)", "6"],
  ["L.make(TypeError, 'made').message + (L.make(TypeError) instanceof TypeError)", "'madetrue'"],
  ["L.make(Date, 5).getTime() + L.make(Set, [1, 1]).size + L.make(Array, 3).length", "9"],
  ["/(b)+c/.exec('abbc')[0] + L.expression.test('caa') + /x|y/i.test('Y')", "'bbctruetrue'"],
  // A table of over 8,192 words, which code makes.
  [`/${"abcdefghij".repeat(280)}/.test("${"abcdefghij".repeat(281)}")`, "true"],
  ["typeof L.make(Number, 2) + L.make(RegExp, 'a+').test('aa')", "'objecttrue'"],
  ["[1, 2].map(String).join('-')", "'1-2'"],
  // (#9724) One helper joins each number of texts from three to eight, and this library itself joins at most five.
  ...[3, 4, 5, 6, 7, 8].map((count): readonly [string, string] => [
    `(() => { const t = String(L.text); return (${Array(count).fill("t").join(" + ")}).length })()`,
    String(6 * count),
  ]),
  ["unread + globalThis.unread + typeof unread", "'14number'"],
  // What the library changed of a built-in, by each route that takes the built-in where nothing changes it.
  ["' x '.trim() + 'abc'.charCodeAt(0)", "'trimmedc'"],
  ["(() => { const s = 'abc'; let n = 0; for (let i = 0; i < 3; i++) n += s.charCodeAt(i); return n })()", "'0ccc'"],
  ["(() => { const { inherited } = { q: 1 }; return inherited })()", "'inherited'"],
  ["Object.create(null).made", "'library'"],
  ["(5n).own + Symbol('k').toString()", "'bigsymbol'"],
  ["(() => { const a = [1, 2]; a.push(3); return a.length + a[2] })()", "6"],
  // (#9623) The library's parser starts with the names of the program, which the library's module does not hold.
  [`(() => { const o = L.parse('{"mine":1,"shared":2,"\\\\u006dine":3}'); return o.mine + o.shared })()`, "5"],
];

const program = (body: string) => `(function (L) { ${body} })(Math.L);`;
/** Throws unless each case gives what is expected. */
const expecting = (cases: typeof CASES) =>
  program(cases.map(([value, expected], i) => `if (${value} !== ${expected}) throw new Error("${i}");`).join("\n"));
const RIGHT = expecting(CASES);
const WRONG = expecting(CASES.map(([value, expected], i) => [value, i < CASES.length - 1 ? expected : "7"]));

/** The entries of a section, without their count. */
const entries = (section: Uint8Array) => section.subarray(readU32(section, 0, "vector").next);

describe("a program on a stored library", { timeout: 300_000 }, () => {
  let stored: Uint8Array;
  let library: CompiledLibrary;
  beforeAll(async () => {
    setPreparedValidation(false);
    stored = await storedLibrary(LIBRARY, "js", { besideLinear: true });
    library = decodeLibrary(stored);
  }, 600_000);

  it("gives the result of both texts compiled together", async () => {
    expect(await outcome(LIBRARY + RIGHT)).toBe("passes");
    expect(await outcome(RIGHT, library)).toBe("passes");
  });

  it("fails where one expectation is wrong", async () => {
    expect(await outcome(WRONG, library)).toBe("throws");
  });

  it("gives the same result in linear memory (#9840)", async () => {
    expect(await outcome(RIGHT, library, FOR_LINEAR_MEMORY)).toBe("passes");
    expect(await outcome(WRONG, library, FOR_LINEAR_MEMORY)).toBe("throws");
  });

  it("leaves the library its table slots in linear memory (#10160)", async () => {
    const tableOf = async (closures: number) => {
      const source = Array.from({ length: closures }, (_, i) => `var f${i} = (a) => a + ${i}; f${i}(1);`).join("\n");
      return decodeModule(await moduleOf(source, library, FOR_LINEAR_MEMORY)).tables;
    };
    expect(await tableOf(1)).toEqual(await tableOf(20));
  });

  it("gives linear memory the same program after others as alone (#10183)", async () => {
    const strict = "function down(n) { 'use strict'; return n ? L.call(down, n - 1) : 0 } if (down(9)) throw down;";
    const named = "function __call_fn_method_1__tail(a) { return a } __call_fn_method_1__tail(1);";
    const sources = [
      "throw 1;",
      program("L.record();"),
      program(strict),
      program("L.record().a = {};"),
      named,
      "throw 1;",
    ];
    for (const source of sources)
      expect(await moduleOf(source, library, FOR_LINEAR_MEMORY)).toEqual(
        await moduleOf(source, decodeLibrary(stored), FOR_LINEAR_MEMORY),
      );
  });

  it("is lowered for linear memory beside WasmGC, on a library that has the bodies (#9840)", async () => {
    const grows = 'var text = ""; for (var i = 0; i < 99; i++) text += "part" + i; if (text.length < 99) throw text;';
    const both = await compileOnLibrary(grows, library, { besideLinear: true });
    expect(both.binary).toEqual(await moduleOf(grows, library));
    expect(linearResult(both)?.binary).toEqual(await moduleOf(grows, library, FOR_LINEAR_MEMORY));
    expect(await outcome(grows, library, FOR_LINEAR_MEMORY)).toBe("passes");
    const withoutBodies = { ...library, bodies: undefined };
    expect(linearResult(await compileOnLibrary(grows, withoutBodies, { besideLinear: true }))).toBeUndefined();
    await expect(moduleOf(grows, withoutBodies, FOR_LINEAR_MEMORY)).rejects.toThrow("for WasmGC only");
  });

  it("carries a program without a statement, a value or a use of the library", async () => {
    expect(await outcome("", library)).toBe("passes");
    expect(await outcome("throw 1;", library)).toBe("throws");
  });

  it("starts with the library's entries, byte for byte", async () => {
    const linked = readSections(await moduleOf("Math.L.seven;", library), "the linked module");
    for (const { id, content } of readSections(library.module, "the library").filter(
      ({ id }) => id !== SECTION.custom,
    )) {
      const held = entries(content);
      const joined = entries(linked.find((section) => section.id === id)!.content);
      expect(Buffer.compare(held, joined.subarray(0, held.length)), `section ${id}`).toBe(0);
    }
  });

  it("keeps the numbers of the library's functions and starts it first, also with the self-checks", async () => {
    setPreparedValidation(true);
    try {
      expect(
        await outcome("function add(a, b) { return a + b } if (add(1, Math.L.seven) !== 8) throw add;", library),
      ).toBe("passes");
    } finally {
      setPreparedValidation(false);
    }
  });

  it("refuses what the library's runtime does not have", async () => {
    const parameters = Array.from({ length: 17 }, (_, index) => `p${index}`).join();
    await expect(
      moduleOf(`var held = [function (${parameters}) { return p16 }]; held[0](1);`, library),
    ).rejects.toThrow(/image (lacks|holds another body of) native-source-closures:invocation/);
  });

  // (#8718) The names a script gives the global object are the program's own table, which its start stores.
  it.each([
    ["its own names", 'var x = 1, n = ""; for (n in this) if (n === "x") x = 2; if (x !== 2) throw x;', "passes"],
    ["a name nothing creates", "created;", "throws"],
    ["the library's names", "if (this.shared !== 1) throw 1; shared = 2; if (Math.L.shared !== 2) throw 2;", "passes"],
  ] as const)("reads %s off the global object", async (_, source, expected) => {
    expect(await outcome(source, library)).toBe(expected);
  });

  // V8's hook is in the body that answers an unheld key and in the one that reads `stack`.
  it("shares V8's hook for `stack`, whichever of the two names it", async () => {
    const reads = 'if (new Error("a").stack !== "Ha" || Math.L.make(Error, "b").stack !== "Hb") throw 1;';
    expect(await outcome(`Math.L.prepare((error) => "H" + error.message); ${reads}`, library)).toBe("passes");
    expect(await outcome(`Error.prepareStackTrace = (error) => "H" + error.message; ${reads}`, library)).toBe("passes");
  });

  it("constructs in the library what only the program names", async () => {
    const source = "if (Math.L.construct(Map, [[1, 2]]).get(1) !== 2 || Math.L.make(Date, 5).getTime() !== 5) throw 1;";
    expect(await outcome(source, library)).toBe("passes");
  });

  it("calls in the library a built-in that only the program names", async () => {
    const source = `if (Math.L.call(String.fromCharCode, 97) !== "a") throw 1;
      const text = (value, name, digits) => value[name](digits);
      if (Math.L.call(text, 1.25, "toFixed", 1) !== "1.3" || Math.L.call(text, 5, "toExponential", 0) !== "5e+0") throw 2;`;
    expect(await outcome(source, library)).toBe("passes");
  });

  it("leaves the start to the host where the program does", async () => {
    const { binary } = await compileOnLibrary(
      "if (L.seven !== 7) throw 1; throw 2;".replace("L.", "Math.L."),
      library,
      {
        deferTopLevelInit: true,
      },
    );
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource), {});
    expect(() => (exports.__module_init as () => void)()).toThrow(WebAssembly.Exception);
  });

  it("calls a global function directly in a program that writes computed keys, and stops where it is replaced", async () => {
    const write = "function set(target, key, value) { target[key] = value }\n";
    const reads = 'if (!isNaN(NaN) || isNaN(1) || typeof globalThis["is" + "NaN"] !== "function") throw 1;';
    expect(await outcome(`${write} set({}, "x", 1); ${reads}`, library)).toBe("passes");
    await expect(outcome(`${write} set(globalThis, "isNaN", 1); isNaN(1);`, library)).rejects.toThrow("unreachable");
  });

  it.each(["var isNaN = 5; isNaN;", "function parseInt() {} parseInt;"])(
    "refuses a program that declares a global function: %s",
    (source) => expect(moduleOf(source, library)).rejects.toThrow("a program on a library binds the realm's global"),
  );

  // An engine takes 50,000 locals in a function; unshared, each statement would add its own.
  it("shares the locals of a program's function", async () => {
    const localGroups = async (statements: number) => {
      const body = "n += Math.L.call((a) => a + n, 1);".repeat(statements);
      const module = await moduleOf(`var n = 0; (function () { ${body} })();`, library);
      const own = [...emittedFunctionBodies(module)].slice([...emittedFunctionBodies(library.module)].length);
      return Math.max(...own.map((code) => readU32(code, 0, "locals").value));
    };
    expect(await localGroups(20)).toBe(await localGroups(10));
  });

  it("refuses a prefix that is no library's, and to print the module", async () => {
    const resources = library.prefix.resources.filter(({ key }) => key !== "physical:library-startup");
    await expect(moduleOf("1;", { ...library, prefix: { ...library.prefix, resources } })).rejects.toThrow(
      "image lacks physical:library-startup",
    );
    await expect(compileOnLibrary("1;", library, { emitWat: true })).rejects.toThrow("has no text form");
  });

  it("refuses a library that binds one of the realm's globals", async () => {
    await expect(compileRealmLibrary("Array = function () {};", { scriptGoal: true })).rejects.toThrow(
      "binds the realm's global 'Array'",
    );
  });

  it("refuses a file that is no library, has another format or is damaged", () => {
    expect(() => decodeLibrary(library.module)).toThrow("not a compiled library");
    const text = new TextDecoder("latin1").decode(stored);
    const record = text.lastIndexOf("js2.library") + "js2.library".length;
    const changed = (at: number, byte = stored[at]! ^ 1) => stored.with(at, byte);
    expect(() => decodeLibrary(changed(record, "9".charCodeAt(0)))).toThrow("has format 9");
    expect(() => decodeLibrary(changed(library.module.length >> 1))).toThrow("damaged");
    expect(() => decodeLibrary(changed(text.indexOf('"internedSignatures"', record) + 25))).toThrow("damaged");
    expect(() => decodeLibrary(stored.slice(0, -1))).toThrow("malformed Wasm section length");
  });
});
