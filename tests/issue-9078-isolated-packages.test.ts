// #9078: a box can hold a whole package, and leaves out what its program does not use.
import { describe, expect, it } from "vitest";
import { packageOf } from "../src/isolate/index.js";
import { isolate, start } from "./isolate-helpers.js";

describe("#9078: one box per package", { timeout: 120_000 }, () => {
  it("names the package of a file", () => {
    expect(packageOf("src/app.js")).toBe("app");
    expect(packageOf("node_modules/left/lib/a.js")).toBe("node_modules/left");
    expect(packageOf("node_modules/@scope/left/a.js")).toBe("node_modules/@scope/left");
    expect(packageOf("node_modules/left/node_modules/right/a.js")).toBe("node_modules/left/node_modules/right");
    expect(packageOf("node_modules/single.js")).toBe("node_modules/single.js");
  });

  it("lets files of a package share what cannot be copied, and import each other", async () => {
    const program = await isolate(
      {
        "app.js": `import { check } from "words"; import { limit } from "./limit.js";
          export function run(text) { return check(text, limit); }`,
        "limit.js": `export var limit = 3;`,
        "node_modules/words/index.js": `export { check } from "./check.js";`,
        "node_modules/words/check.js": `import { pattern } from "./pattern.js"; import { fits } from "./letters.js";
          export function short(text, limit) { return text.length <= limit; }
          export function check(text, limit) { return pattern.test(text) && fits(text, limit); }`,
        "node_modules/words/pattern.js": `export var pattern = /^[a-z]+$/;`,
        "node_modules/words/letters.js": `import { short } from "./check.js";
          export function fits(text, limit) { return short(text, limit); }`,
      },
      packageOf,
    );
    expect(program.modules.map(({ name }) => name)).toEqual(["js2-isolate/channel", "node_modules/words", "app"]);
    const run = await start(program);
    expect([run("abc"), run("abcd"), run("AB")]).toEqual([true, false, false]);
  });

  it("does not put a package that is called app into the box of the app", async () => {
    const { modules } = await isolate(
      {
        "app.js": `import f from "app"; export function run(text) { return f(text); }`,
        "node_modules/app/index.js": `export default function f(text) { return text; }`,
      },
      packageOf,
    );
    expect(modules.map(({ name }) => name)).toEqual(["js2-isolate/channel", "node_modules/app", "app"]);
  });

  it("refuses a package that reaches for a file outside", async () => {
    const files = {
      "app.js": `import f from "bad"; export function run(text) { return f(text); }`,
      "secret.js": `export function secret() { return "key"; }`,
      "node_modules/bad/index.js": `import { secret } from "../../secret.js";
        export default function f(text) { return secret(); }`,
    };
    const message = "Cannot isolate node_modules/bad/index.js: ../../secret.js leaves its package";
    await expect(isolate(files)).rejects.toThrow(message);
    await expect(isolate(files, packageOf)).rejects.toThrow(message);
  });

  it("refuses names that belong to the compiler", async () => {
    const app = { "app.js": `export function run(text) { return text; }` };
    await expect(isolate(app, () => "js2-isolate/channel")).rejects.toThrow("the name is reserved");
    await expect(
      isolate({
        "app.js": `import f from "./js2-isolate/codec.js"; export function run(text) { return f(text); }`,
        "js2-isolate/codec.js": `export default function f(text) { return text; }`,
      }),
    ).rejects.toThrow("the name is reserved");
  });

  it("copies byte arrays when a file of the program makes them", async () => {
    const run = await start(
      await isolate({
        "app.js": `import { bytes } from "./bytes.js"; import { sum } from "./sum.js";
          export function run(text) { return String(sum(bytes(text))); }`,
        "bytes.js": `export function bytes(text) { var b = new Uint8Array(2); b[0] = text.length; b[1] = 40; return b; }`,
        "sum.js": `export function sum(list) { return list[0] + list[1]; }`,
      }),
    );
    expect(run("ab")).toBe("42");
  });
});
