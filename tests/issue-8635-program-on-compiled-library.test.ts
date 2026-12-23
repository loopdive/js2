// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8635) A library is compiled once and stored as a file. A program on it is a module that starts with the library's
// entries, and gives the same result as the library's text and the program's compiled together.

import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { decodeLibrary, type CompiledLibrary } from "../src/compiler/program-library.js";
import { setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { compileOnLibrary } from "./helpers/program-on-library.js";

/** In a process of its own, because the whole runtime needs more memory than a test worker has. */
async function storedLibrary(source: string): Promise<Uint8Array> {
  const directory = mkdtempSync(join(tmpdir(), "js2-library-"));
  try {
    const [input, output] = [join(directory, "library.js"), join(directory, "library.wasm")];
    writeFileSync(input, source);
    const script = join(import.meta.dirname, "helpers/compile-library.ts");
    const node = ["--max-old-space-size=6144", "--stack-size=4000", "--import", "tsx"];
    await promisify(execFile)(process.execPath, [...node, script, input, output]);
    return new Uint8Array(readFileSync(output));
  } finally {
    rmSync(directory, { recursive: true });
  }
}

async function moduleOf(source: string, library?: CompiledLibrary): Promise<Uint8Array> {
  const result = await compileOnLibrary(source, library);
  const failure = result.errors.find(({ severity }) => severity === "error");
  if (!result.success) throw new Error(`refused: ${failure?.message}`);
  return result.binary;
}

async function outcome(source: string, library?: CompiledLibrary): Promise<"passes" | "throws"> {
  const module = new WebAssembly.Module((await moduleOf(source, library)) as BufferSource);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  try {
    new WebAssembly.Instance(module, {});
    return "passes";
  } catch (error) {
    if (error instanceof WebAssembly.Exception) return "throws";
    throw error;
  }
}

/** A script variable of the library is not a property of the program's global object yet (#8718), so `Math` has it. */
const LIBRARY = `
  class Bad extends RangeError {}
  Math.L = {
    call: (f, ...args) => f(...args),
    caught(f) { try { return f() } catch (e) { return "caught " + e.message } },
    fail() { throw new Bad("bad") },
    get seven() { return 7 },
    expression: /a+/,
    symbol: Symbol("s"),
    text: "shared",
    record: () => ({ a: 1, "b c": [1, 2] }),
  };
`;

/** An expression over the library \`L\`, and what it gives. */
const CASES: readonly (readonly [string, string])[] = [
  ["(() => { let n = 0; L.call(() => { n++ }); return n })()", "1"],
  ["L.call((a) => a > 1, 2)", "true"],
  ["L.call((a) => a + 1, 2)", "3"],
  ["L.caught(() => { throw new TypeError('mine') })", "'caught mine'"],
  ["(() => { try { L.fail() } catch (e) { return e.message } })()", "'bad'"],
  ["L.seven", "7"],
  ["L.expression.test('aaa') && !/b+/.test('aaa') && /b+/.test('bbb')", "true"],
  ["typeof L.symbol", "'symbol'"],
  ["(() => { const o = {}; o[L.symbol] = 3; return Object.keys(o).length + o[L.symbol] })()", "3"],
  ["L.text === 'sha' + 'red' && L.text === 'shared'", "true"],
  ["L.record()['b c'].map((x) => x * 2).join()", "'2,4'"],
  ["(() => { const a = [1, 2, 3]; a.length = { valueOf() { return 1 } }; return a.length })()", "1"],
  ["new Map([[L.symbol, 4]]).get(L.symbol)", "4"],
];

const program = (body: string) => `(function (L) { ${body} })(Math.L);`;
/** Throws unless each case gives what is expected. */
const RIGHT = program(
  CASES.map(([value, expected], i) => `if (${value} !== ${expected}) throw new Error("${i}");`).join("\n"),
);
/** Passes only if each case fails for a wrong expectation. */
const WRONG = program(
  `let failed = 0;
  ${CASES.map(([value]) => `try { if (${value} !== "wrong") throw new Error() } catch (e) { failed++ }`).join("\n")}
  if (failed !== ${CASES.length}) throw new Error("a wrong expectation passed");`,
);

/** The entries of each section, without their count. Custom sections, which a linked module does not take over, are left out. */
function sections(module: Uint8Array): Map<number, Uint8Array> {
  const result = new Map<number, Uint8Array>();
  let position = 8;
  const u32 = () => {
    let value = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = module[position++]!;
      value += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) return value;
    }
  };
  while (position < module.length) {
    const id = module[position++]!;
    const end = u32() + position;
    if (id !== 0) {
      u32();
      result.set(id, module.slice(position, end));
    }
    position = end;
  }
  return result;
}

describe("a program on a stored library", { timeout: 300_000 }, () => {
  let stored: Uint8Array;
  let library: CompiledLibrary;
  beforeAll(async () => {
    setPreparedValidation(false);
    stored = await storedLibrary(LIBRARY);
    library = decodeLibrary(stored);
  }, 600_000);
  // A compile does not yield, and vitest gives up on a worker it does not hear from.
  afterEach(() => new Promise((resolve) => setImmediate(resolve)));

  it("gives the result of both texts compiled together", async () => {
    expect(await outcome(LIBRARY + RIGHT)).toBe("passes");
    expect(await outcome(RIGHT, library)).toBe("passes");
  });

  it("fails where the expectation is wrong", async () => {
    expect(await outcome(WRONG, library)).toBe("passes");
  });

  it("carries a program without a statement, a value or a use of the library", async () => {
    expect(await outcome("", library)).toBe("passes");
    expect(await outcome("throw 1;", library)).toBe("throws");
  });

  it("starts with the library's entries, byte for byte", async () => {
    const [held, linked] = [sections(library.module), sections(await moduleOf("Math.L.seven;", library))];
    for (const [id, entries] of held)
      expect(Buffer.compare(entries, linked.get(id)!.subarray(0, entries.length)), `section ${id}`).toBe(0);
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
    // (#8718) The realm's functions hold the names of the script's variables.
    await expect(moduleOf("var x = 1; for (var k in this) k;", library)).rejects.toThrow(
      /image holds another body of native-realm:builtins/,
    );
  });

  it("refuses a prefix that is no library's, and to defer the start", async () => {
    const resources = library.prefix.resources.filter(({ key }) => key !== "physical:library-startup");
    await expect(moduleOf("1;", { ...library, prefix: { ...library.prefix, resources } })).rejects.toThrow(
      "image lacks physical:library-startup",
    );
    await expect(compileOnLibrary("1;", library, { deferTopLevelInit: true })).rejects.toThrow(
      "cannot defer its start",
    );
  });

  it("refuses a file that is no library, has another format or is damaged", () => {
    expect(() => decodeLibrary(library.module)).toThrow("not a compiled library");
    const text = new TextDecoder("latin1").decode(stored);
    const at = text.lastIndexOf('{"format":1');
    const other = stored.slice();
    other[at + '{"format":'.length] = "9".charCodeAt(0);
    expect(() => decodeLibrary(other)).toThrow("has format 9");
    const damaged = stored.slice();
    damaged[library.module.length >> 1]! ^= 1;
    expect(() => decodeLibrary(damaged)).toThrow("damaged");
  });
});
