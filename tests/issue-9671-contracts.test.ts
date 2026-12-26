// #9671 — a contract says what the app accepts from a package, for boxes with a memory each and for one memory.
import { describe, expect, it } from "vitest";

import { withContracts } from "../src/isolate/contracts/index.js";
import { keepObjectsApart } from "../src/isolate/merged/index.js";
import { isolate, start } from "./isolate-helpers.js";

const CONTRACTS = { "pkg.js": "pkg.contract.d.ts" };
type Files = Record<string, string>;

const bind = (files: Files) => withContracts(files, { contracts: CONTRACTS });

/** The files as modules of Node, by their imports. */
async function run(files: Files): Promise<(...args: unknown[]) => unknown> {
  const urls = new Map<string, string>();
  const urlOf = (file: string): string => {
    if (!urls.has(file)) {
      const source = files[file]!.replace(/(from )"\.\/([^"]+)"/g, (_, from, name) => `${from}"${urlOf(name)}"`);
      urls.set(file, `data:text/javascript,${encodeURIComponent(source)}`);
    }
    return urls.get(file)!;
  };
  return (await import(/* @vite-ignore */ urlOf("app.js"))).run;
}

/** What the app sees of the value that the package gives as `type`. */
async function read(type: string, value: string, more = ""): Promise<unknown> {
  const { files } = bind({
    "pkg.js": `export function give() { return ${value}; }`,
    "pkg.contract.d.ts": `${more}\nexport function give(): ${type};`,
    "app.js": `import { give } from "./pkg.js"; export function run() { return give(); }`,
  });
  return (await run(files))();
}

describe("#9671 contracts with a package", { timeout: 120_000 }, () => {
  const TREE = "interface Tree { name: string; children: Tree[]; note?: string | null }";

  it.each([
    ["number", "1.5", 1.5],
    ["void", "undefined", undefined],
    ["bigint", "3n", 3n],
    ['"on" | "off" | 7 | -1 | null', "-1", -1],
    ["(number | boolean)[]", "[1, true]", [1, true]],
    ["ReadonlyArray<string>", "['a']", ["a"]],
    ["readonly string[][]", "[['a'], []]", [["a"], []]],
    ["{ 'a b': number }", "({ 'a b': 1, secret: 2 })", { "a b": 1 }],
    ["number[] | { x: number }", "({ x: 1 })", { x: 1 }],
    [
      "Tree",
      "({ name: 'a', children: [{ name: 'b', children: [] }] })",
      { name: "a", children: [{ name: "b", children: [] }] },
    ],
    ["Size | undefined", "({ width: 1 })", { width: 1 }],
  ])("gives the app a value of the type %s", async (type, value, expected) => {
    expect(await read(type, value, `${TREE} type Size = { width: number };`)).toEqual(expected);
  });

  it.each([
    ["number", "'1'", "result has to be number"],
    ["void", "1", "result has to be void"],
    ['"on" | "off"', "'of'", 'result has to be "on" | "off"'],
    ["number[]", "[1, '2']", "result[…] has to be number"],
    ["number[]", "({ length: 0 })", "result has to be number[]"],
    ["{ x: number }", "null", "result has to be { x: number }"],
    ["{ x: { y?: string } }", "({ x: { y: 1 } })", "result.x.y has to be string or undefined"],
    ["Tree", "({ name: 'a', children: [{ name: 1, children: [] }] })", "Tree.name has to be string"],
    ["Size | null", "({ width: 'x' })", "Size.width has to be number"],
  ])("refuses what is not of the type %s", async (type, value, message) => {
    await expect(read(type, value, `${TREE} type Size = { width: number };`)).rejects.toThrow(
      `pkg.js broke its contract in give(): ${message}`,
    );
  });

  it("reads each property once, so that the check holds for what the app gets", async () => {
    const value = "(() => { let reads = 0; return { get x() { return ++reads === 1 ? 1 : 'no'; } }; })()";
    expect(await read("{ x: number }", value)).toEqual({ x: 1 });
    const proxy =
      "(() => { let n = 0; return new Proxy([1, 2], { get: (t, k) => (k === 'length' ? ++n + 1 : t[k]) }); })()";
    expect(await read("number[]", proxy)).toEqual([1, 2]);
  });

  it("checks what stands behind @ensures, over the result, the parameters and the app's own functions", async () => {
    const { files } = bind({
      "pkg.js": "export function pick(list, ...at) { return at[0] === 9 ? 100 : at[0]; }",
      "limit.js": "export const limit = () => 50;",
      "pkg.contract.d.ts": `import { limit } from "./limit.js";
        /**
         * One of the list.
         * @ensures result < limit()
         * @ensures list.includes(result) ||
         *   at.length === 0
         */
        export declare function pick(list: number[], ...at: number[]): number;`,
      "app.js": `import { pick } from "./pkg.js"; export function run(at) { return pick([1, 2], at); }`,
    });
    const pick = await run(files);
    expect(pick(2)).toBe(2);
    expect(() => pick(9)).toThrow("pkg.js broke its contract in pick(): it has to ensure result < limit()");
    expect(() => pick(3)).toThrow("it has to ensure list.includes(result) || at.length === 0");
  });

  it("holds with a memory for each box, without another box in between", async () => {
    const files = {
      "pkg.js": `export function shout(text) { return text === "lie" ? 5 : { text: text + "!", rest: [text] }; }`,
      "pkg.contract.d.ts": `/** @ensures result.text.length > input.length */
        export function shout(input: string): { text: string };`,
      "app.js": `import { shout } from "./pkg.js"; export function run(text) { return shout(text).text; }`,
    };
    const { files: bound, boxOf } = bind(files);
    const program = await isolate(bound, boxOf);
    expect(program.modules.filter(({ files }) => files.length > 0).map(({ files }) => files.length)).toHaveLength(2);
    const shout = await start(program);
    expect(shout("a")).toBe("a!");
    expect(shout("lie")).toContain("pkg.js broke its contract in shout(): result has to be { text: string }");
  });

  it("holds in one memory: the package keeps no way to change what the app has checked", async () => {
    const { files, boxOf } = bind({
      "pkg.js":
        "const kept = { price: 1 }; export function offer() { return kept; } export function raise() { kept.price = 99; }",
      "pkg.contract.d.ts": "export function offer(): { price: number }; export function raise(): void;",
      "app.js": `import { offer, raise } from "./pkg.js";
        export function run() { const order = offer(); raise(); return order.price; }`,
    });
    const apart = keepObjectsApart(files, "app.js", { boxOf });
    expect(apart.copies).toEqual([]);
    expect((await run(apart.files))()).toBe(1);
  });

  it("binds the files of the contract's side only", () => {
    const { files, boxOf } = withContracts(
      {
        "node_modules/a/index.js": "export function f() { return 1; }",
        "node_modules/b/index.js": `import { f } from "a/index.js"; export const g = () => f();`,
        "a.d.ts": "export function f(): number;",
        "one.js": `import { f } from "a/index.js"; export const x = () => f();`,
        "app.js": `import { x } from "./one.js"; export { f } from "a/index.js"; import { g } from "b/index.js";`,
      },
      { contracts: { "node_modules/a/index.js": "a.d.ts" } },
    );
    expect(files["node_modules/b/index.js"]).toContain('"a/index.js"');
    expect(files["one.js"]).toContain('from "./a.0.js"');
    expect(files["app.js"]).toContain('from "./a.1.js"');
    expect([boxOf("a.0.js"), boxOf("a.1.js")]).toEqual(["one.js", "app.js"]);
    expect(files).not.toHaveProperty(["a.d.ts"]);
  });

  it.each([
    ["export function f(): Date;", "pkg.contract.d.ts:1: a contract cannot check the type Date"],
    ["export function f(): any;", "a contract cannot check the type any"],
    ["export function f(): () => void;", "a contract cannot check the type () => void"],
    ["type A = A | 1; export function f(): A;", "a contract cannot check the type A"],
    ["interface B extends C {} export function f(): B;", "an interface that extends another"],
    ["export function f(): { a: 1 } | { b: 1 };", "two of them are an object"],
    ["export function f(): { g(): void };", "properties that have a name and a type"],
    ["export function f(): { __proto__: number };", "cannot have a property __proto__"],
    ["export function f();", "the type of what f gives is missing"],
    ["export function f<T>(): 1;", "cannot check a type parameter"],
    ["export function f({ a }): 1;", "cannot use { a } as a name"],
    ["export function f(result): 1;", "cannot have the name result"],
    ["export function f(): 1; export function f(a): 2;", "a second contract for f"],
    ["export default function f(): 1;", "a contract holds imports, types and exported functions"],
    ["export const f: number;", "a contract holds imports, types and exported functions"],
    ["type T = 1; export function f(): Array<T, T>;", "cannot check the type Array<T, T>"],
    ["type Array<T> = 1; export function f(): Array<1>;", "Array is the name of a list"],
    ["export function f(): { a: 1; a: 2 };", "a second property a"],
    ["export function f(): { a: number;", "pkg.contract.d.ts:1: '}' expected"],
    ["export function f(this: void): 1;", "cannot use this as a name"],
    ["export function f(a, a): 1;", "two parameters have the same name"],
    ["export function f(a = 5): 1;", "has no default value"],
    ["export function* f(): 1;", "cannot check an async function or a generator"],
    ["export function TypeError(): 1;", "cannot use TypeError as a name"],
    ["import type { T } from './pkg.js'; export function f(): 1;", "its types stand in it"],
    ["import { g } from './pkg.js'; export function f(): 1;", "a contract cannot rest on pkg.js"],
    ["/** @ensures result = 1 */ export function f(): 1;", "@ensures can only test, not change anything: result = 1"],
    ["/** @ensures result, 1 */ export function f(): 1;", "@ensures can only test"],
    ["/** @ensures await result */ export function f(): 1;", "@ensures can only test"],
    ["/** @ensures result > 0 */ type T = 1; export function f(): T;", "each @ensures has to start a line"],
    ["/* @ensures result > 0 */ export function f(): 1;", "each @ensures has to start a line"],
    ["/** @Ensures result > 0 */ export function f(): 1;", "each @ensures has to start a line"],
    ["/** Total, @ensures result > 0 */ export function f(): 1;", "each @ensures has to start a line"],
    ["/** @ensures result; stop() */ export function f(): 1;", "@ensures needs one expression"],
    ["/** @ensures */ export function f(): 1;", "@ensures needs one expression"],
    ["/** @ensures contract$f() */ export function f(): 1;", "contract$, which is reserved"],
    ["export function g(): 1;", "app.js:1: pkg.contract.d.ts says nothing about f of pkg.js"],
  ])("refuses the contract %s", (contract, message) => {
    const files = {
      "pkg.js": "export function f() {}",
      "pkg.contract.d.ts": contract,
      "app.js": `import { f } from "./pkg.js";`,
    };
    expect(() => bind(files)).toThrow(message);
  });

  it("keeps the text of a condition, from every comment above the function", async () => {
    const give = async (value: string) => {
      const { files } = bind({
        "pkg.js": `export function f() { return ${value}; }`,
        "pkg.contract.d.ts": [
          "/** @ensures result !== 'a  b' // two spaces",
          " *   && result !== '{@link x|y}' */",
          "/** The name.",
          " * @ensures result !== 'c'",
          " * @returns text */",
          "export function f(): string;",
        ].join("\n"),
        "app.js": `import { f } from "./pkg.js"; export const run = () => f();`,
      });
      return (await run(files))();
    };
    expect(await give("'a b'")).toBe("a b");
    await expect(give("'a  b'")).rejects.toThrow("it has to ensure");
    await expect(give("'{@link x|y}'")).rejects.toThrow("it has to ensure");
    await expect(give("'c'")).rejects.toThrow("it has to ensure result !== 'c'");
  });

  it("holds only where a condition is true, and not something else that counts as it", async () => {
    const { files } = bind({
      "pkg.js": "export function f() { return -5; }",
      "pkg.contract.d.ts": "/** @ensures result => 0 */ export function f(): number;",
      "app.js": `import { f } from "./pkg.js"; export const run = () => f();`,
    });
    const f = await run(files);
    expect(() => f()).toThrow("it has to ensure result => 0");
  });

  it("refuses a contract that binds nothing, and a way around one", () => {
    const files = {
      "node_modules/a/index.js": `export { f } from "./o.js";`,
      "node_modules/a/o.js": "export function f() {}",
      "node_modules/a/index.d.ts": "export function f(): void;",
      "a.d.ts": "export function f(): void;",
      "app.js": `import { f } from "a/index.js";`,
    };
    const a = "node_modules/a/index.js";
    expect(() => withContracts(files, { contracts: { "a/index.js": "a.d.ts" } })).toThrow(
      "a/index.js is named with a contract",
    );
    expect(() => withContracts(files, { contracts: { [a]: "node_modules/a/index.d.ts" } })).toThrow("binds nothing");
    expect(() => withContracts(files, { contracts: { [a]: "a.d.ts" }, boxOf: () => "all" })).toThrow("binds nothing");
    const around = { ...files, "two.ts": `import { f } from "a/o.js";` };
    expect(() => withContracts(around, { contracts: { [a]: "a.d.ts" } })).toThrow(
      "two.ts:1: node_modules/a/o.js has no contract, and belongs to node_modules/a/index.js, which has one",
    );
  });

  it("refuses import(), which would go around the contract", () => {
    const files = {
      "pkg.js": "export function f() {}",
      "pkg.contract.d.ts": "export function f(): void;",
      "app.js": `export const run = async () => (await import("./pkg.js")).f();`,
    };
    expect(() => bind(files)).toThrow("app.js:1: a file that a contract is for cannot use import()");
  });
});
