// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10233) The js2 command analyzes the types of a module once, also where no object of it gets a layout. */
import { beforeEach, expect, it, vi } from "vitest";
import * as knownTypes from "../src/ir/analysis/object-flow/known-types.js";
import { compileOnIrPath } from "../src/ir-option/compile.js";
import { js2Exports } from "./helpers/both-answers.js";

vi.mock("../src/ir/analysis/object-flow/known-types.js", async (original) => {
  const module = await original<typeof knownTypes>();
  return {
    ...module,
    knownTypesWhile: vi.fn(module.knownTypesWhile),
    knownTypesInTime: vi.fn(module.knownTypesInTime),
  };
});
beforeEach(() => void vi.clearAllMocks());

/** `keys` reads the objects by names that only the run knows, so none of them gets a layout. */
const MODULE = `
  function Point(x) { this.x = x; }
  const keys = (object) => { let all = ""; for (const key in object) all += key + object[key]; return all; };
  export function isSpace(code) { return code === 32 || code === void 0; }
  export function show(text) { return keys(new Point(text)); }`;

const build = async (files: Record<string, string>) => {
  const { errors, success } = await compileOnIrPath({ files, entry: "m.js" }, { ir: true });
  expect(errors.filter(({ severity }) => severity === "error")).toEqual([]);
  expect(success).toBe(true);
};

it("one flow answers what the exports take, what the values are and how objects are laid out", async () => {
  await build({ "m.js": MODULE });
  expect(knownTypes.knownTypesWhile).toHaveBeenCalledTimes(1);
  expect(knownTypes.knownTypesInTime).not.toHaveBeenCalled();
});

it("a module keeps the types that only `caller` in another module would open", async () => {
  const other = `export const names = (at) => ["caller", "callee"][at];`;
  await build({
    "m.js": `import { names } from "./other.js"; ${MODULE} names(0);`,
    "other.js": other,
  });
  const alone = vi.mocked(knownTypes.knownTypesInTime).mock.calls.map(([{ fileName }]) => fileName);
  expect(alone.filter((file) => !file.startsWith("__js2b_"))).toEqual(["m.js"]);
});

it("a function that no code calls puts a text together in a variable that starts empty", async () => {
  const report = `
    function report(name, root) {
      return (error) => { let text; text = "Error: " + \`<\${error}>\`; root.show(text, name); };
    }`;
  const { errors, success } = await compileOnIrPath({ files: { "m.js": report }, entry: "m.js" }, { ir: true });
  expect(errors).toEqual([]);
  expect(success).toBe(true);
});

it.each([
  ["key", 0],
  ["Object.keys(o)[0]", 1],
] as const)("audits Object.keys only for a source use (%s)", async (index, expected) => {
  const api = await js2Exports(`
    export function read(key: string): any {
      const o: any = { a: 1, b: 2 };
      const C = o[["con", "structor"].join("")];
      let hits = 0;
      C.extra = o;
      Object.defineProperty(C.extra, "a", { get() { hits++; return 7; } });
      return o[${index}] + hits;
    }`);
  expect(api.read!("a")).toBe(8);
  const calls = vi.mocked(knownTypes.knownTypesInTime).mock.calls;
  expect(calls.filter(([, , options]) => options.audit)).toHaveLength(expected);
});
