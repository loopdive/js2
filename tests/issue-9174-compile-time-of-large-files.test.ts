// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9174 — Work of the Prepared path that a large source file paid for and no output needs: a second complete compile
// for the console library, a walk of the file per class, and the snapshots of an audit that is switched off.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { analyzeSource } from "../src/checker/index.js";
import { bindingReadsUnder } from "../src/ir/classes/class-binding-reads.js";
import * as preparation from "../src/ir/prepared-program/program-prepare-ir.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { compile as compilePrepared, requiredPreparedAbortSites } from "../src/test262/test262-prepared-entry.js";
import { ts } from "../src/ts-api.js";
import * as snapshots from "../src/wasm/physical/data-snapshot.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { createEmptyModule } from "../src/ir/types.js";

vi.mock("../src/ir/prepared-program/program-prepare-ir.js", { spy: true });
vi.mock("../src/wasm/physical/data-snapshot.js", { spy: true });

const atStart = preparedValidationEnabled();
beforeEach(() => vi.clearAllMocks());
afterEach(() => setPreparedValidation(atStart));

const compile = (source: string) =>
  compilePrepared(source, {
    fileName: "input.js",
    allowJs: true,
    skipSemanticDiagnostics: true,
    target: "standalone",
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });

describe("#9174 — the console library", () => {
  // What the module prints: `issue-7172-prepared-console-objects.test.ts`.
  it.each([
    ["an object", "console.log({ a: 1 });"],
    ["a text", 'console.log("a");'],
  ])("a program that prints %s is optimised once", async (_name, source) => {
    const result = await compile(`export function run() { ${source} }`);
    expect(result.errors).toEqual([]);
    expect(result.success).toBe(true);
    expect(preparation.prepareTypedIrProgram).toHaveBeenCalledTimes(1);
  });
  it("a program the library cannot join is compiled without it", async () => {
    const result = await compile("var Object = 1; console.log({ a: 1 });");
    expect(result.success).toBe(true);
    const sites = requiredPreparedAbortSites(result) || [];
    expect(sites.map(({ detail }) => detail)).toContain("console output of an object: node prints it by inspection");
  });
});

describe("#9174 — the reads of a class's binding", () => {
  const { sourceFile, checker } = analyzeSource(
    `new C();
class C { constructor() { new.target; C.made = 1; } C() { return this.C; } static self = () => C; }
{ class C {} new C(); }
function f(C) { return C; }
const o = { C: 1, D: C };
label: C;
export { C as E };`,
    "input.js",
    { allowJs: true },
  );
  const declaration = sourceFile.statements.find(ts.isClassDeclaration)!;
  const lines = (root: ts.Node) =>
    bindingReadsUnder(checker, declaration.name!, root).map(
      (read) => sourceFile.getLineAndCharacterOfPosition(read.getStart(sourceFile)).line,
    );

  it("are those of its own symbol, in document order", () => {
    expect(lines(sourceFile)).toEqual([0, 1, 1, 4, 5, 6]);
  });
  it("are none where a class in the body of a `with` only names other bindings", async () => {
    const source = "class B {} function f(o) { with (o) { class C extends B {} } } console.log(1);";
    expect((await compile(source)).success).toBe(true);
  });
  it("are only those under the root", () => {
    expect(lines(declaration)).toEqual([1, 1]);
  });
});

describe("#9174 — the audit of the physical module", () => {
  const fill = () => {
    const ledger = new PhysicalModuleReservations(createEmptyModule());
    const fn = ledger.reserveFunction("f", "f", { params: [], results: [] });
    ledger.freezeReservations();
    ledger.fillFunction(fn, { locals: [], body: [{ op: "nop" }] });
    fn.object.body.push({ op: "unreachable" });
    return () => ledger.seal();
  };
  it("takes no snapshot where it does not run", () => {
    setPreparedValidation(false);
    expect(fill()).not.toThrow();
    expect(snapshots.capturePhysicalDataSnapshot).not.toHaveBeenCalled();
  });
  it("finds a changed body where it does", () => {
    setPreparedValidation(true);
    expect(fill()).toThrow("altered completed function f");
  });
});
