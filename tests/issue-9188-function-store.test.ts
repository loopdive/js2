// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9188) Functions from a store: the program is the same as without one, and a wrong answer is found out. */
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openFunctionStore } from "../src/cli-function-store.js";
import { compile } from "../src/index.js";
import type { IrFunction } from "../src/ir/core/nodes.js";
import { type FunctionStore, useFunctionStore } from "../src/ir/function-objects/function-stage.js";
import { FunctionSymbols, relocatableText, relocated } from "../src/ir/function-objects/relocatable-function.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";

const checksItself = preparedValidationEnabled();

afterEach(() => {
  useFunctionStore(undefined);
  setPreparedValidation(checksItself);
});

function memoryStore() {
  const texts = new Map<string, string>();
  const asked = { hits: 0, misses: 0 };
  const store: FunctionStore = {
    read(question) {
      const answer = texts.get(question);
      asked[answer === undefined ? "misses" : "hits"]++;
      return answer;
    },
    write: (question, answer) => void texts.set(question, answer),
  };
  return { store, texts, asked };
}

const HELPERS = `
class Point { constructor(x, y) { this.x = x; this.y = y; } sum() { return this.x + this.y; } }
function points(n) { const list = []; for (let i = 0; i < n; i++) list.push(new Point(i, 0 / 0)); return list; }
function text(n) { let s = "$i0"; for (let i = 0; i < n; i++) s = "a" + "b" + s + i; return s; }
`;
const FIRST = `${HELPERS} export function run() { return text(3) + points(2)[1].sum() + -0; }`;
const SECOND = `const before = { p: "first" }; export function other(a) { return a.length + before.p; }
${HELPERS} export function run() { return points(4).length + text(2) + JSON.stringify([1, { a: 2 }]); }`;

async function build(source: string, target?: "linear"): Promise<Uint8Array> {
  const result = await compile(source, { ir: true, fileName: "input.js", skipSemanticDiagnostics: true, target });
  expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
  return result.binary;
}

describe("#9188 the text of a function", () => {
  const roundTrip = (value: object) => {
    const symbols = new FunctionSymbols();
    const text = relocatableText(value as IrFunction, symbols);
    return { text, back: text && (relocated(text, symbols) as unknown) };
  };

  it("says every value, and the function read from it cannot change", () => {
    const bits = new DataView(new ArrayBuffer(8));
    bits.setBigUint64(0, 0xfff8000000000001n);
    const nan = bits.getFloat64(0);
    const value = { a: [-0, 1.5, Infinity, nan, 7n, undefined, null, true], b: "$i0", c: "$", d: { alloc: 12 } };
    const { back } = roundTrip(value);
    expect(back).toStrictEqual(value);
    bits.setFloat64(0, (back as typeof value).a[3] as number);
    expect(bits.getBigUint64(0)).toBe(0xfff8000000000001n);
    expect(Object.isFrozen(back) && Object.isFrozen((back as typeof value).a)).toBe(true);
  });

  it("is the same whatever the identities and sites of the program are", () => {
    const fn = (id: string, site: number) => ({ unitId: `ir-unit:v1:${id}`, body: [{ alloc: site }, { alloc: site }] });
    expect(roundTrip(fn("a", 3)).text).toBe(roundTrip(fn("b", 900)).text);
    expect(roundTrip(fn("b", 900)).back).toStrictEqual(fn("b", 900));
  });

  it("is refused for what it cannot say", () => {
    expect(roundTrip({ a: new Map() }).text).toBeUndefined();
    expect(roundTrip({ a: { [Symbol("s")]: 1 } }).text).toBeUndefined();
  });
});

describe("#9188 a program built from stored functions", () => {
  it.each([undefined, "linear"] as const)("has the bytes of one built without a store (%s)", async (target) => {
    const plain = [await build(FIRST, target), await build(SECOND, target)];
    const { store, asked } = memoryStore();
    useFunctionStore(store);
    setPreparedValidation(false);
    expect(await build(FIRST, target)).toStrictEqual(plain[0]);
    const { misses } = asked;
    expect(await build(FIRST, target)).toStrictEqual(plain[0]);
    expect(asked).toStrictEqual({ hits: expect.any(Number), misses });
    const { hits } = asked;
    expect(await build(SECOND, target)).toStrictEqual(plain[1]);
    expect(asked.hits, "the second program uses functions of the first").toBeGreaterThan(hits);
  });

  it("finds a wrong answer out where the compiler checks itself", async () => {
    const { store, texts } = memoryStore();
    useFunctionStore(store);
    setPreparedValidation(true);
    await build(FIRST);
    await build(FIRST);
    for (const question of texts.keys()) texts.set(question, "{}");
    await expect(build(FIRST)).rejects.toThrow("has another result");
  });
});

describe("#9188 the store of the command line", () => {
  it("keeps a function for the next process, and not for another compiler", () => {
    const directory = mkdtempSync(join(tmpdir(), "js2-functions-"));
    try {
      const compiler = join(directory, "..", "nowhere");
      expect(() => openFunctionStore(directory, compiler)).toThrow();
      openFunctionStore(directory, "scripts").write("question", "answer");
      expect(openFunctionStore(directory, "scripts").read("question")).toBe("answer");
      expect(openFunctionStore(directory, "scripts").read("another")).toBeUndefined();
      expect(openFunctionStore(directory, "docs").read("question")).toBeUndefined();
      expect(readdirSync(join(directory, "functions"))).toHaveLength(1);
    } finally {
      rmSync(directory, { recursive: true });
    }
  });
});
