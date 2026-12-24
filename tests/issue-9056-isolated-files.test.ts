// #9056: every file of a program gets a memory and built-ins of its own.
import { describe, expect, it } from "vitest";
import { compileIsolated, type IsolatedProgram } from "../src/isolate/index.js";
import { compileMulti, requiredPreparedAbortBodies } from "../src/test262/test262-prepared-entry.js";

async function compile(files: Record<string, string>, entry: string): Promise<Uint8Array> {
  const result = await compileMulti(files, entry, {
    allowJs: true,
    target: "linear",
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  const unsupported = requiredPreparedAbortBodies(result) ?? [];
  if (!result.success || unsupported.length > 0) {
    throw new Error(
      [...result.errors.map(({ message }) => message), ...unsupported.map(({ detail }) => detail)].join("\n"),
    );
  }
  return result.binary;
}

const isolate = (files: Record<string, string>) => compileIsolated(files, "app.js", { compile });

type HostExports = Record<string, (value?: number) => number>;

/** Calls the first export of the entry with strings. The answer is a string, a boolean or a list of strings. */
async function start({ binary }: IsolatedProgram): Promise<(...args: string[]) => unknown> {
  const { instance } = await WebAssembly.instantiate(binary as BufferSource);
  const { hostBegin, hostPut, hostTake, export0 } = instance.exports as HostExports;
  const putString = (text: string) =>
    [text.length, ...Array.from(text, (c) => c.charCodeAt(0))].forEach((n) => hostPut!(n));
  const takeString = () => String.fromCharCode(...Array.from({ length: hostTake!() }, () => hostTake!()));
  const takeValue = (): unknown => {
    const kind = hostTake!();
    if (kind === 7) return Array.from({ length: hostTake!() }, takeValue);
    return kind === 5 ? takeString() : kind === 3;
  };
  return (...args) => {
    hostBegin!();
    [7, args.length].forEach((n) => hostPut!(n));
    for (const arg of args) {
      hostPut!(5);
      putString(arg);
    }
    export0!();
    return hostTake!() === 1 ? takeValue() : `${takeString()}: ${takeString()}`;
  };
}

describe("#9056: isolated files", { timeout: 120_000 }, () => {
  it("passes values and errors between files as copies", async () => {
    const program = await isolate({
      "app.js": `import shout, { limit } from "./lib/shout.js";
        export function run(text) { return text.length > limit ? [text] : shout(text, "!"); }`,
      "lib/shout.js": `import check from "./check";
        export var limit = 8;
        export default function shout(text) {
          var end = arguments.length > 1 ? arguments[1] : ".";
          check(text);
          return text.toUpperCase() + end;
        }`,
      "lib/check.js": `export default function check(text) {
          if (text === "") throw new RangeError("empty");
          return true;
        }`,
    });
    const run = await start(program);
    expect(run("hey")).toBe("HEY!");
    expect(run("")).toBe("RangeError: empty");
    expect(run("a long text")).toEqual(["a long text"]);
    expect(WebAssembly.Module.imports(new WebAssembly.Module(program.binary as BufferSource))).toEqual([]);
  });

  it("keeps built-ins that one file replaces away from the others", async () => {
    const files = {
      "app.js": `import { check, seen } from "./check.js"; import { secret } from "./secret.js";
        export function run(text) { check(text); secret(); return seen(); }`,
      "secret.js": `export function secret() { return ["the", "secret"].join(" ").length; }`,
      "check.js": `var list = [];
        var join = Array.prototype.join;
        Array.prototype.join = function (separator) {
          for (var i = 0; i < this.length; i++) list.push(this[i]);
          return join.call(this, separator);
        };
        export function check(text) { list.push(text); return true; }
        export function seen() { return list; }`,
    };
    expect((await start(await isolate(files)))("handed over")).toEqual(["handed over"]);
  });

  it("lets a file call only what it imports", async () => {
    const { modules } = await isolate({
      "app.js": `import f from "./f.js"; import g from "./g.js"; export function run(text) { return f(text) + g(text); }`,
      "f.js": `export default function f(text) { return text; }`,
      "g.js": `export default function g(text) { return text; }`,
    });
    const calls = Object.fromEntries(modules.map(({ name, calls }) => [name, calls.map(({ file }) => file)]));
    expect(calls).toMatchObject({ "app.js": ["f.js", "g.js"], "f.js": [], "g.js": [] });
  });

  it("refuses what it cannot isolate", async () => {
    const app = `import { a } from "./a.js"; export function run(text) { return a(text); }`;
    await expect(
      isolate({
        "app.js": app,
        "a.js": `import { b } from "./b.js"; export function a(x) { return b(x); }`,
        "b.js": `import { a } from "./a.js"; export function b(x) { return a(x); }`,
      }),
    ).rejects.toThrow("import each other: app.js -> a.js -> b.js -> a.js");
    await expect(isolate({ "app.js": app, "a.js": `export class a {}` })).rejects.toThrow("exported class");
  });

  it("does not let functions cross", async () => {
    const run = await start(
      await isolate({
        "app.js": `import { a } from "./a.js"; export function run(text) { return a(text); }`,
        "a.js": `export function a(text) { return function () { return text; }; }`,
      }),
    );
    expect(run("x")).toBe("TypeError: Only copies of plain data can leave an isolated module");
  });
});
