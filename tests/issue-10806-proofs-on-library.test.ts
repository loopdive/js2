// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10806: a program on a compiled library keeps what is proven of its objects, where the library leaves the built-ins. */
import { setImmediate } from "node:timers/promises";
import { format } from "node:util";
import { createContext, runInContext } from "node:vm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HOST_IMAGE, WEB_IMAGE } from "../src/compiler/library-image.js";
import { decodeLibrary } from "../src/compiler/program-library.js";
import { compileProgram } from "../src/run/run-program.js";
import { printedText } from "../src/shared/contracts/native-output.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { structsIn } from "./helpers/sealed-programs.js";
import { storedLibrary } from "./helpers/stored-library.js";

/** Each class is read often enough that structs are worth it. */
const PROGRAMS: readonly (readonly [name: string, source: string, structs: readonly string[]])[] = [
  [
    "instances in a list, and the list",
    `class V { constructor(x) { this.x = x; this.name = "v" + x; } sum() { return this.x + this.x; } }
     const all = []; for (let i = 0; i < 4; i++) all.push(new V(i));
     let sum = 0; for (const each of all) sum += each.sum(); console.log({ sum }, all, all[1]);`,
    ["V"],
  ],
  [
    "(#10837) instances and null in lists that are copied, and the lists",
    `class V { constructor(x) { this.x = x; this.list = [null]; } add(v) { this.list.push(v, null); return this.list.length + this.x; } }
     const a = new V(1), b = new V(2), all = [a, b]; all.push(a); const some = all.slice(1);
     console.log(a.add(b) + b.add(new V(3)) + some[0].x, a, some.length); a.list[7] = b; console.log(a.list[5] === undefined, a.list.pop().x);`,
    ["V"],
  ],
  [
    "constructors with prototypes, one above the other",
    `function A(x) { this.x = x; } A.prototype.get = function () { return this.x; };
     function B(x) { A.call(this, x); this.y = x; } B.prototype = Object.create(A.prototype);
     B.prototype.both = function () { return this.get() + this.y; };
     const b = new B(3), c = new B(4); console.log({ both: b.both() + c.both(), x: b.x + c.y });`,
    ["B"],
  ],
  [
    "a library's class beside its own",
    `class V { constructor(x) { this.x = x; this.y = 1; } sum() { return this.x + this.y; } }
     const bytes = new TextEncoder().encode("é"); console.log([new V(bytes.length).sum(), new V(2).sum()]);`,
    ["V"],
  ],
  [
    "a built-in that the program changes",
    `class V { constructor(x) { this.x = x; this.y = 1; } sum() { return this.x + this.y; } }
     Array.prototype.push = function (each) { each.x = "pushed"; this[this.length] = each; };
     const all = []; all.push(new V(1)); all.push(new V(2)); console.log(all.map((each) => each.sum()), all);`,
    // The library finds the program's `push` too, and gives it what is no V.
    [],
  ],
  [
    "tests and texts of the program's own, which the console finds too",
    `class V { constructor(x) { this.x = x; this.y = 1; } sum() { return this.x + this.y; } }
     const isArray = Array.isArray, text = JSON.stringify;
     Array.isArray = (each) => isArray(each) || (each && each.tag === "list");
     JSON.stringify = (each, ...more) => text(each, ...more);
     const v = new V(1), w = new V(2); console.log(v, [w]); console.log("%j", v); console.log(v.sum() + w.sum());`,
    [],
  ],
  [
    "an object that says itself how it is shown",
    `class V { constructor(x) { this.x = x; this.y = 1; } sum() { return this.x + this.y; }
       [Symbol.for("nodejs.util.inspect.custom")](depth, options, inspect) { inspect.prototype; return "V " + this.x; } }
     const v = new V(1), w = new V(2); console.log(v.sum() + w.sum(), { v }, [w]);`,
    [],
  ],
];

function inNode(source: string): string {
  const lines: string[] = [];
  const realm = createContext({ TextEncoder, console: { log: (...args: unknown[]) => lines.push(format(...args)) } });
  runInContext(source, realm);
  return lines.map((line) => `${line}\n`).join("");
}

describe("#10806 a program on a compiled image", { timeout: 120_000 }, () => {
  let image: ReturnType<typeof decodeLibrary>;
  const checksItself = preparedValidationEnabled();
  afterAll(() => setPreparedValidation(checksItself));
  beforeAll(async () => {
    setPreparedValidation(false);
    image = decodeLibrary(await storedLibrary(HOST_IMAGE.text, "mjs"));
  }, 300_000);

  it.each(PROGRAMS)("has structs and prints what Node prints: %s", async (_, source, expected) => {
    await setImmediate(); // A build holds the thread for seconds, and the test runner has to hear from it in between.
    const files = { entry: "a.js", linked: { "a.js": source }, importable: {}, linksModules: false };
    const images = [{ source: HOST_IMAGE, load: () => image }];
    const { result, names } = await structsIn(() =>
      compileProgram(files, { module: false, libraries: [], images, prefer: "quick-build" }),
    );
    expect(result.errors).toEqual([]);
    expect(names).toEqual(expected);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource));
    (exports.__module_init as () => void)();
    expect(printedText(exports)).toBe(inNode(source));
  });
});

/** Every property of the built-ins of `realm`, by its path. */
const SNAPSHOT = `(() => {
  const paths = new Map(), found = {};
  const visit = (value, path) => {
    if ((typeof value !== "object" && typeof value !== "function") || value === null || paths.has(value)) return;
    paths.set(value, path);
    for (const key of Reflect.ownKeys(value)) {
      const { value: held, get, set, ...flags } = Object.getOwnPropertyDescriptor(value, key);
      const place = path + "." + String(key);
      for (const each of [held, get, set]) visit(each, place);
      const text = (each) => paths.get(each) ?? (typeof each === "bigint" ? "bigint" : String(each));
      found[place] = [held, get, set].map(text).join() + JSON.stringify(flags);
    }
    visit(Object.getPrototypeOf(value), path + ".[[Prototype]]");
  };
  visit(globalThis, "globalThis");
  return JSON.stringify(found);
})()`;

describe("#10806 the image of the web platform", () => {
  it("only adds to the realm, also where a program composes the name of what is not proven", async () => {
    const realm = createContext();
    const snapshot = (): Record<string, string> => JSON.parse(runInContext(SNAPSHOT, realm) as string);
    const before = snapshot();
    runInContext(`"use strict"; ${WEB_IMAGE.text.replaceAll("export {};\n", "")}`, realm);
    runInContext(
      `const all = [Object.prototype, Array.prototype, Map.prototype, { a: [1], __proto__: null, b: new Map([[1, new Set([2])]]) }];
       for (const each of all) globalThis["structured" + "Clone"](each);
       const writer = new globalThis["Writable" + "Stream"]({ write(each, controller) { controller.extra = each; } }).getWriter();
       writer.write(Object.prototype); writer.write(Array.prototype); writer.close();`,
      realm,
    );
    await setImmediate();
    const isOwn = (path: string): boolean =>
      [...WEB_IMAGE.globals.map((name) => `globalThis.${name}`), "globalThis.console"].some(
        (own) => path === own || path.startsWith(`${own}.`),
      );
    const after = snapshot();
    const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
      (path) => before[path] !== after[path] && !isOwn(path),
    );
    expect(Object.keys(before).length).toBeGreaterThan(1000);
    expect(changed).toEqual([]);
  });
});
