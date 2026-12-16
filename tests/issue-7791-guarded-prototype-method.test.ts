// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { compileMulti, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";

const subject = `
var Reader = function(value) { this.value = value; };
var methods = Reader.prototype;
methods.read = function(input) { return input === undefined ? this.value : input; };
methods.step = function(input) { return this.read(input); };
methods.count = function(a, b) {
  return arguments.length * 100 + (arguments.length > 2 ? +arguments[2] : 0) + (b === undefined ? 10 : 0) + this.value;
};
var Other = function(value) { this.value = value; };
Other.prototype.read = function(input) { return this.value + 100; };
/**
 * @param {number} mode
 * @returns {number}
 */
function run(mode) {
  var reader = new Reader(5);
  var other = new Other(9);
  var observed = 0;
  var original = methods.read;
  if (mode === 1) methods.read = function(input) { return +this.value + input; };
  if (mode === 2 || mode === 3) Object.defineProperty(reader, "read", {
    get: function() { observed += this === reader ? 100 : 1000; return mode === 2 ? original : other.read; }
  });
  if (mode === 4) {
    other.step = methods.step;
    return +other.step(3);
  }
  if (mode === 5) {
    delete methods.read;
    try { return +reader.step(3); } catch (e) { return e instanceof TypeError ? 11 : 12; }
  }
  if (mode === 6) {
    other.step = methods.step;
    other.read = original;
    return +other.step(undefined);
  }
  if (mode === 7) return +reader.read((methods.read = other.read, 6));
  if (mode === 8) {
    Object.defineProperty(reader, "read", {get: function() {throw 44;}});
    try { return +reader.read(++observed); } catch (e) {return +e + observed;}
  }
  if (mode === 9) {
    reader.read = 7;
    try { return +reader.step(3); } catch (e) {return e instanceof TypeError ? 13 : 14;}
  }
  if (mode === 10) return +reader.count(1);
  if (mode === 11) return +reader.count(1, 2, 3);
  return +reader.step(3) + observed;
}
`;
const subjectExports = Array.from(
  { length: 12 },
  (_, i) => `/** @returns {number} */ export function row${i}() {return +run(${i});}`,
).join("\n");
const driver =
  `import {${Array.from({ length: 12 }, (_, i) => "row" + i)}} from "./subject.mjs";` +
  Array.from({ length: 12 }, (_, i) => `export function case${i}():number {return +row${i}();}`).join("\n");

it("dispatches a proved method with its actual receiver after getters, replacement, deletion and borrowing", async () => {
  const result = await compileMulti({ "subject.mjs": subject + subjectExports, "driver.ts": driver }, "driver.ts", {
    backend: "wasmgc",
    target: "standalone",
    deferTopLevelInit: true,
    optimize: false,
    sourceMap: false,
    allowJs: true,
    skipSemanticDiagnostics: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  if (!result.success) throw new Error(JSON.stringify(result.errors));
  expect(requiredPreparedEmission(result)?.target).toBe("standalone");
  expect(Buffer.from(result.binary).includes("__guarded_method_")).toBe(true);
  const compiled = new WebAssembly.Module(result.binary as BufferSource);
  expect(WebAssembly.Module.imports(compiled)).toEqual([]);
  for (let mode = 0; mode < 12; mode++) {
    const fresh = await import(
      "data:text/javascript;base64," + Buffer.from(subject + subjectExports + "\n// " + mode).toString("base64")
    );
    const { exports } = new WebAssembly.Instance(compiled);
    (exports.__module_init as () => void)();
    expect((exports["case" + mode] as () => number)()).toBe(fresh["row" + mode]());
  }
}, 60_000);
