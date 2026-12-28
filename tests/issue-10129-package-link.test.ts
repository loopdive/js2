// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10129, #10172) A program whose packages are compiled apart and linked does what it does when it is compiled whole. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CONSOLE_IMAGE } from "../src/compiler/library-image.js";
import { type CompileOptions, type CompileResult, compileProject } from "../src/index.js";
import { libraryQuestion, useLibraryStore } from "../src/ir-option/compiled-library-store.js";
import { answerJob, type PartJob, usePartThreads } from "../src/ir-option/part-compile.js";
import { buildCompiledImports, wrapCompiledExports } from "../src/runtime.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { instantiateProject } from "./helpers/instantiate-project.js";
import { stdoutOf } from "./helpers/prepared-stdout.js";
import { storedLibrary } from "./helpers/stored-library.js";

const checksItself = preparedValidationEnabled();
const directory = mkdtempSync(join(tmpdir(), "js2-package-link-"));
const parts = new Map<string, Uint8Array>();
let made = 0;
beforeAll(async () => {
  setPreparedValidation(false);
  const library = await storedLibrary(CONSOLE_IMAGE.text, "mjs", { asksHost: true, besideLinear: true });
  const questions = [false, true].map((besideLinear) => libraryQuestion({ text: CONSOLE_IMAGE.text, besideLinear }));
  useLibraryStore({
    read: (question) => (questions.includes(question) ? library : parts.get(question)),
    write: (question, part) => {
      made++;
      parts.set(question, part);
    },
  });
}, 400_000);
beforeEach(() => {
  made = 0;
});
afterAll(() => {
  usePartThreads(undefined);
  useLibraryStore(undefined);
  setPreparedValidation(checksItself);
  rmSync(directory, { recursive: true });
});

function write(files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    const file = join(directory, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
}

let target: CompileOptions["target"];
async function build(options: CompileOptions = {}): Promise<CompileResult> {
  await setImmediate(); // A build holds the thread for seconds, and the test runner has to hear from it in between.
  const result = await compileProject(join(directory, "main.js"), {
    ir: true,
    target,
    packageLink: "static",
    ...options,
  });
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  return result;
}

const start = async (result: CompileResult) =>
  (await instantiateProject(result, buildCompiledImports(result, { dateNow: Date.now }) as WebAssembly.Imports))
    .instance;

/** Larger than what is joined with its neighbours for being small. */
const LARGE = `// ${"x".repeat(100_000)}\n`;
const manifest = JSON.stringify({ name: "x", type: "module", main: "index.js" });
const PROGRAM = {
  "node_modules/shapes/package.json": manifest,
  "node_modules/shapes/index.js": `${LARGE}export class Shape {
  #size = 2;
  static count = 0;
  constructor() { Shape.count++; }
  get size() { return this.#size; }
  grow() { this.#size *= 2; return this; }
  static is(value) { return #size in value; }
}
export default function* sizes(shape) { while (true) yield shape.grow().size; }
export const order = ["shapes"];
Promise.resolve().then(() => order.push("job of shapes"));
`,
  "node_modules/words/package.json": manifest,
  "node_modules/words/index.js": `${LARGE}export * from "shapes";
export * as shapes from "shapes";
import { order } from "shapes";
order.push("words", Object.keys(globalThis).includes("__js2ProgramParts"));
const known = Symbol.for("words");
export const upper = (text) => text.replace(/(?<first>\\p{Ll})\\p{L}*/gu, (...found) => found.at(-1).first.toUpperCase() + found[0].slice(1));
export const matches = (text, property) => new RegExp("^\\\\p{" + property + "}+$", "u").test(text);
export const isWords = (value) => value[known] === true;
export const parse = (text) => JSON.parse(text, (key, value) => (key === "constructor" ? "seen" : value));
`,
  "own.js": `import { order } from "shapes"; order.push("own");\n`,
  "main.js": `import sizes, { order } from "shapes";
import "./own.js";
import * as own from "shapes";
import { isWords, matches, parse, Shape, shapes, upper } from "words";
class Square extends Shape { get name() { return "square " + super.size; } }
const square = new Square();
const [first, second] = sizes(square);
console.log(first, second, square.name, Shape.is(square), Shape.is({}), square instanceof shapes.Shape, Shape.count);
console.log(upper("ab cd"), isWords({ [Symbol.for("words")]: true }), parse('{"constructor":1,"groups":[2]}'));
console.log(shapes === own, matches("αβ", "Script=Greek"), /\\p{Script=Greek}/u.test("a"));
console.log(order, "__js2ProgramParts" in globalThis, Object.keys(shapes));
Promise.resolve().then(() => console.log(order.at(-1), Date.now() > 1e12));
export const greet = (name) => ({ text: upper(name), at: [square.size] });
`,
};
const PRINTED = `4 8 square 8 true false true 1
Ab Cd true { constructor: 'seen', groups: [ 2 ] }
true true false
[ 'shapes', 'own', 'words', false ] false [ 'Shape', 'default', 'order' ]
job of shapes true
`;

describe.each(["standalone", "linear"] as const)("packageLink for %s", { timeout: 240_000 }, (name) => {
  beforeAll(() => {
    target = name;
    parts.clear();
  });

  it("gives the same program, and compiles only the part that changed", async () => {
    write(PROGRAM);
    const linked = await build();
    expect(linked.errors.map(({ message }) => message)).toEqual([]);
    // The start of the parts, two packages, and the file of the program between them.
    expect(made).toBe(4);
    const instance = await start(linked);
    expect(stdoutOf(instance.exports)).toBe(PRINTED);
    const { greet } = wrapCompiledExports(linked, instance) as { greet(name: string): unknown };
    expect(greet("you")).toEqual({ text: "You", at: [8] });
    expect(stdoutOf((await start(await build({ packageLink: "whole-program" }))).exports)).toBe(PRINTED);

    write({ "main.js": PROGRAM["main.js"].replace("ab cd", "ef") });
    const edited = await build();
    expect(made).toBe(4);
    expect(stdoutOf((await start(edited)).exports)).toBe(PRINTED.replace("Ab Cd", "Ef"));

    // A part that is damaged on the disk is compiled again, and the program has the same bytes.
    const [question] = [...parts.keys()].slice(-1);
    const whole = parts.get(question!)!;
    const damaged = whole.slice();
    damaged[100]! ^= 1;
    parts.set(question!, damaged);
    expect(Buffer.compare((await build()).binary, edited.binary)).toBe(0);
    expect(made).toBe(5);
    expect(Buffer.compare(parts.get(question!)!, whole)).toBe(0);
  });

  it("keeps the warnings of a part that it does not compile again, and runs with a frozen global object", async () => {
    write({
      "node_modules/words/index.js": `${LARGE}export const load = () => /a{10001}/;\nObject.freeze(globalThis);\n`,
      "main.js": `import { load } from "words"; console.log([typeof load]);\n`,
    });
    const first = await build();
    const second = await build();
    // The start, which knows no longer of a pattern, and the package.
    expect(made).toBe(2);
    expect(second.errors).toEqual(first.errors);
    expect(stdoutOf((await start(second)).exports)).toBe("[ 'function' ]\n");
    expect(Buffer.compare(second.binary, first.binary)).toBe(0);
  });

  it("shows a later part the globals that an earlier one replaced, and hands on what packages do not reach", async () => {
    write({
      "node_modules/words/index.js": `${LARGE}export const n = 1;
globalThis.Map = class { constructor() { this.is = "replaced"; } };
globalThis.isNaN = () => "replaced";
const root = globalThis;
root.parseInt = () => "by another name";
delete globalThis.WeakRef;
globalThis.Promise = undefined;
WeakMap.prototype.get = Reflect.deleteProperty = () => false;
Object.freeze(globalThis);
`,
      // Its modules import each other, and the first one that runs reads the function of the other, which needs `n`.
      "node_modules/shapes/index.js": `${LARGE}import { k } from "./k.js"; import { n } from "words";
export function next() { return n + 1; }
export { k };
`,
      "node_modules/shapes/k.js": `import { next } from "./index.js"; export const k = next();\n`,
      "main.js": `import { n } from "words"; import { k } from "shapes";
console.log([n, k, new Map().is, isNaN(1), parseInt("1"), typeof WeakRef, typeof Promise].join());
`,
    });
    const linked = await build();
    expect(linked.errors.map(({ message }) => message)).toEqual([]);
    expect(stdoutOf((await start(linked)).exports)).toBe("1,2,replaced,replaced,by another name,undefined,undefined\n");
  });

  it("#10212 gives the same bytes and warnings when threads compile the parts, also when one fails", async () => {
    parts.clear();
    write({
      "node_modules/words/index.js": `${LARGE}export const at = [PLACE, () => /a{10001}/];\n`,
      "node_modules/shapes/index.js": `${LARGE}export function area({ width, height }) { return width * height; }\n`,
      "main.js": `import { at } from "words"; import { area } from "shapes"; console.log(at[0], area({ width: 2, height: 3 }));
try { at[1](); } catch ({ message }) { console.log(message.slice(-15)); }\n`,
    });
    // The compiled text is longer than that of the user, whose places the warnings and the thrown errors name.
    const options = { define: { PLACE: JSON.stringify("a place") } };
    const alone = await build(options);
    expect(alone.errors).not.toEqual([]);
    expect(made).toBe(3);
    parts.clear();
    const jobs: PartJob[] = [];
    let stopped = 0;
    usePartThreads(() => ({
      // As a message to a thread does, copies only data.
      compile: async (job) => (jobs.push(structuredClone(job)) === 3 ? undefined : answerJob(jobs.at(-1)!)),
      begun: async () => {},
      stop: () => void stopped++,
    }));
    const together = await build(options).finally(() => usePartThreads(undefined));
    expect([jobs.length, made, stopped]).toEqual([3, 6, 1]);
    expect(together.errors).toEqual(alone.errors);
    expect(Buffer.compare(together.binary, alone.binary)).toBe(0);
    expect(stdoutOf((await start(together)).exports)).toBe("a place 6\n/index.js:2:27)\n");
  });

  it("#10208 cuts a large file, and reports of all its pieces and the last part name the places in it", async () => {
    const filler = `"${"x".repeat(200_000)}";\n`;
    write({
      "big.js": `${filler}export const seen = [twice(2)];
function twice(n) { return add(n, n); }
${filler}function add(a, b) { return a + b; }
export let last = add(1, 2);
export const early = () => /a{10001}/;
${filler}last++;
export const late = () => [/a{10001}/, last];
`,
      "main.js": `import { early, last, late, seen } from "./big.js";
const own = () => /a{10001}/;
const place = (run) => { try { return run(); } catch ({ message }) { return message.split("/").at(-1); } };
console.log(seen, last, place(early), place(late), place(own));
`,
    });
    const linked = await build();
    // The start of the parts and a piece. The other one is in the last part.
    expect(made).toBe(2);
    const places = linked.errors.map(({ file, line, column }) => [file!.split("/").at(-1), line, column]);
    expect(places).toEqual([
      ["big.js", 7, 22],
      ["big.js", 10, 21],
      ["main.js", 2, 13],
    ]);
    expect(linked.performanceReport).toBeDefined();
    expect(stdoutOf((await start(linked)).exports)).toBe("[ 4 ] 4 big.js:7:22) big.js:10:21) main.js:2:13)\n");
  });

  it("compiles whole what cannot be cut, and says why", async () => {
    write({
      "node_modules/words/index.js": `export const name = await "words";\n`,
      "main.js": `import { name } from "words"; console.log([name]);\n`,
    });
    const result = await build();
    expect(result.errors.map(({ message }) => message)).toEqual([expect.stringContaining("awaits at its top level")]);
    expect(stdoutOf((await start(result)).exports)).toBe("[ 'words' ]\n");
    const refused = await compileProject(join(directory, "main.js"), { packageLink: "static", libraryLink: "dynamic" });
    expect(refused.success).toBe(false);
    expect(refused.errors[0]!.message).toContain("'packageLink' with");
  });
});
