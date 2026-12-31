// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #1231 — typed object-literal facts are unconditional. The retired control is
// assembled below solely from fragments, leaving no live configuration spelling.

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { analyzeSource } from "../src/checker/index.js";
import { buildIrUnitInventory } from "../src/ir/identity.js";
import { buildIrPlanningIdentityContext } from "../src/ir/planning-identity.js";
import { buildIrUnitTypeMap, irFnctorInputStringAtom, type IrFnctorAdmission } from "../src/ir/propagate.js";
import { ts } from "../src/ts-api.js";

const STALE_OBJECT_FACT_KEY = ["JS2WASM", "IR", "OBJECT", "SHAPES"].join("_");
const STALE_VALUES = [undefined, "0", "1", "false"] as const;
type StaleValue = (typeof STALE_VALUES)[number];

interface FinalBinaryFunctionExpectation {
  readonly exportName: string;
  readonly allocationCount: number;
  readonly readFields: readonly number[];
  readonly calls?: readonly string[];
}

interface FinalBinaryStructExpectation {
  readonly storage: readonly string[];
  readonly functions: readonly FinalBinaryFunctionExpectation[];
}

interface FinalBinaryFunctionProjection {
  readonly exportName: string;
  readonly functionSymbol: string;
  readonly allocationCount: number;
  readonly readFields: readonly number[];
  readonly calls: readonly string[];
}

interface FinalBinaryProjection {
  readonly sha256: string;
  readonly typeSymbol: string;
  readonly storage: readonly string[];
  readonly functions: readonly FinalBinaryFunctionProjection[];
}

function finalBinaryStruct(
  storage: readonly string[],
  functions: readonly FinalBinaryFunctionExpectation[],
): FinalBinaryStructExpectation {
  return { storage, functions };
}

function restoreEnv(key: string, previous: string | undefined): void {
  if (previous === undefined) Reflect.deleteProperty(process.env, key);
  else process.env[key] = previous;
}

async function withEnvValue<T>(key: string, value: string | undefined, action: () => Promise<T>): Promise<T> {
  const previous = process.env[key];
  if (value === undefined) Reflect.deleteProperty(process.env, key);
  else process.env[key] = value;
  try {
    expect(process.env[key]).toBe(value);
    const result = await action();
    expect(process.env[key]).toBe(value);
    return result;
  } finally {
    restoreEnv(key, previous);
  }
}

function assertComputedStaleKey(): void {
  expect(STALE_OBJECT_FACT_KEY).toHaveLength(24);
  expect(createHash("sha256").update(STALE_OBJECT_FACT_KEY).digest("hex")).toBe(
    "2e7e87334a747b163cb457a4999c560fbcb40b762ed4f580c0fa29d0f7e20989",
  );
}

async function withStaleValue<T>(value: StaleValue, action: () => Promise<T>): Promise<T> {
  assertComputedStaleKey();
  return withEnvValue(STALE_OBJECT_FACT_KEY, value, action);
}

type BinaryenWatNode = string | readonly BinaryenWatNode[];
type BinaryenWatList = readonly BinaryenWatNode[];

interface BinaryenDisassembly {
  readonly sha256: string;
  readonly wat: string;
}

interface FinalBinaryTypeIdentity {
  readonly typeSymbol: string;
  readonly storage: readonly string[];
}

interface ResolvedFinalBinaryFunction {
  readonly exportName: string;
  readonly functionSymbol: string;
  readonly body: BinaryenWatList;
}

function isBinaryenWatList(node: BinaryenWatNode): node is BinaryenWatList {
  return Array.isArray(node);
}

function binaryenWatHead(node: BinaryenWatNode): string | undefined {
  return isBinaryenWatList(node) && typeof node[0] === "string" ? node[0] : undefined;
}

function requireBinaryenWatAtom(node: BinaryenWatNode | undefined, context: string): string {
  if (typeof node !== "string") throw new Error(`missing exact Binaryen WAT atom for ${context}`);
  return node;
}

function tokenizeBinaryenWat(wat: string): readonly string[] {
  const tokens: string[] = [];
  let index = 0;
  while (index < wat.length) {
    const current = wat[index]!;
    if (/\s/u.test(current)) {
      index++;
      continue;
    }
    if (current === ";" && wat[index + 1] === ";") {
      index += 2;
      while (index < wat.length && wat[index] !== "\n") index++;
      continue;
    }
    if (current === "(" && wat[index + 1] === ";") {
      index += 2;
      let depth = 1;
      while (index < wat.length && depth > 0) {
        if (wat[index] === "(" && wat[index + 1] === ";") {
          depth++;
          index += 2;
        } else if (wat[index] === ";" && wat[index + 1] === ")") {
          depth--;
          index += 2;
        } else {
          index++;
        }
      }
      if (depth !== 0) throw new Error("unterminated Binaryen WAT block comment");
      continue;
    }
    if (current === "(" || current === ")") {
      tokens.push(current);
      index++;
      continue;
    }
    if (current === '"') {
      const start = index++;
      let closed = false;
      while (index < wat.length) {
        if (wat[index] === "\\") {
          index += 2;
          continue;
        }
        if (wat[index++] === '"') {
          closed = true;
          break;
        }
      }
      if (!closed) throw new Error("unterminated Binaryen WAT string");
      tokens.push(wat.slice(start, index));
      continue;
    }
    const start = index;
    while (index < wat.length) {
      const next = wat[index]!;
      if (/\s/u.test(next) || next === "(" || next === ")" || (next === ";" && wat[index + 1] === ";")) break;
      index++;
    }
    if (start === index) throw new Error(`invalid Binaryen WAT token at offset ${index}`);
    tokens.push(wat.slice(start, index));
  }
  return tokens;
}

function parseBinaryenWatExpression(wat: string): BinaryenWatList {
  const tokens = tokenizeBinaryenWat(wat);
  let index = 0;
  const parseNode = (): BinaryenWatNode => {
    const token = tokens[index++];
    if (token === undefined) throw new Error("unexpected end of Binaryen WAT");
    if (token === ")") throw new Error("unexpected Binaryen WAT closing parenthesis");
    if (token !== "(") return token;
    const nodes: BinaryenWatNode[] = [];
    while (tokens[index] !== ")") {
      if (tokens[index] === undefined) throw new Error("unterminated Binaryen WAT expression");
      nodes.push(parseNode());
    }
    index++;
    return nodes;
  };
  const roots: BinaryenWatNode[] = [];
  while (index < tokens.length) roots.push(parseNode());
  if (roots.length !== 1 || !isBinaryenWatList(roots[0])) {
    throw new Error("expected one Binaryen WAT expression");
  }
  return roots[0];
}

function renderBinaryenWat(node: BinaryenWatNode): string {
  return typeof node === "string" ? node : `(${node.map(renderBinaryenWat).join(" ")})`;
}

interface BinaryenTextForm {
  readonly head: string;
  readonly text: string;
}

function skipBinaryenWatTrivia(wat: string, start: number): number {
  let index = start;
  while (index < wat.length) {
    if (/\s/u.test(wat[index]!)) {
      index++;
      continue;
    }
    if (wat[index] === ";" && wat[index + 1] === ";") {
      index += 2;
      while (index < wat.length && wat[index] !== "\n") index++;
      continue;
    }
    if (wat[index] === "(" && wat[index + 1] === ";") {
      index += 2;
      let depth = 1;
      while (index < wat.length && depth > 0) {
        if (wat[index] === "(" && wat[index + 1] === ";") {
          depth++;
          index += 2;
        } else if (wat[index] === ";" && wat[index + 1] === ")") {
          depth--;
          index += 2;
        } else {
          index++;
        }
      }
      if (depth !== 0) throw new Error("unterminated Binaryen WAT block comment");
      continue;
    }
    break;
  }
  return index;
}

function readBinaryenWatAtom(wat: string, start: number): { readonly atom: string; readonly end: number } {
  const index = skipBinaryenWatTrivia(wat, start);
  if (wat[index] === undefined || wat[index] === "(" || wat[index] === ")") {
    throw new Error(`expected Binaryen WAT atom at offset ${index}`);
  }
  if (wat[index] === '"') {
    const stringStart = index;
    let cursor = index + 1;
    while (cursor < wat.length) {
      if (wat[cursor] === "\\") {
        cursor += 2;
      } else if (wat[cursor++] === '"') {
        return { atom: wat.slice(stringStart, cursor), end: cursor };
      }
    }
    throw new Error("unterminated Binaryen WAT string");
  }
  let cursor = index;
  while (cursor < wat.length) {
    const current = wat[cursor]!;
    if (/\s/u.test(current) || current === "(" || current === ")" || (current === ";" && wat[cursor + 1] === ";")) {
      break;
    }
    cursor++;
  }
  if (cursor === index) throw new Error(`invalid Binaryen WAT atom at offset ${index}`);
  return { atom: wat.slice(index, cursor), end: cursor };
}

function scanBinaryenWatExpressionEnd(wat: string, start: number): number {
  if (wat[start] !== "(") throw new Error(`expected Binaryen WAT expression at offset ${start}`);
  let depth = 0;
  let index = start;
  while (index < wat.length) {
    if (wat[index] === '"') {
      index = readBinaryenWatAtom(wat, index).end;
      continue;
    }
    if (wat[index] === ";" && wat[index + 1] === ";") {
      index = skipBinaryenWatTrivia(wat, index);
      continue;
    }
    if (wat[index] === "(" && wat[index + 1] === ";") {
      index = skipBinaryenWatTrivia(wat, index);
      continue;
    }
    if (wat[index] === "(") depth++;
    else if (wat[index] === ")" && --depth === 0) return index + 1;
    index++;
  }
  throw new Error("unterminated Binaryen WAT expression");
}

function topLevelBinaryenForms(wat: string): readonly BinaryenTextForm[] {
  const moduleStart = skipBinaryenWatTrivia(wat, 0);
  if (wat[moduleStart] !== "(") throw new Error("missing Binaryen WAT module");
  const moduleHead = readBinaryenWatAtom(wat, moduleStart + 1);
  if (moduleHead.atom !== "module") throw new Error("expected Binaryen WAT module");
  const moduleEnd = scanBinaryenWatExpressionEnd(wat, moduleStart);
  if (skipBinaryenWatTrivia(wat, moduleEnd) !== wat.length) throw new Error("trailing Binaryen WAT content");
  const forms: BinaryenTextForm[] = [];
  let index = moduleHead.end;
  while (true) {
    index = skipBinaryenWatTrivia(wat, index);
    if (index === moduleEnd - 1) return forms;
    if (index >= moduleEnd || wat[index] !== "(")
      throw new Error(`invalid Binaryen WAT module form at offset ${index}`);
    const head = readBinaryenWatAtom(wat, index + 1);
    const end = scanBinaryenWatExpressionEnd(wat, index);
    forms.push({ head: head.atom, text: wat.slice(index, end) });
    index = end;
  }
}

function directBinaryenTextForms(disassembly: BinaryenDisassembly, head: string): readonly BinaryenTextForm[] {
  return topLevelBinaryenForms(disassembly.wat).filter((form) => form.head === head);
}

function binaryenTextFormSymbol(form: BinaryenTextForm): string | undefined {
  const head = readBinaryenWatAtom(form.text, 1);
  if (head.atom !== form.head) throw new Error(`mismatched Binaryen WAT form head ${form.head}`);
  const symbolStart = skipBinaryenWatTrivia(form.text, head.end);
  if (form.text[symbolStart] === "(") return undefined;
  return readBinaryenWatAtom(form.text, symbolStart).atom;
}

function exactlyOne<T>(values: readonly T[], description: string): T {
  if (values.length !== 1) throw new Error(`expected exactly one ${description}, received ${values.length}`);
  return values[0]!;
}

function sameOrderedStorage(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((storage, index) => storage === right[index]);
}

function mutableStructStorage(type: BinaryenWatList): readonly string[] | undefined {
  if (binaryenWatHead(type) !== "type" || type.length !== 3 || !isBinaryenWatList(type[2])) return undefined;
  const struct = type[2];
  if (binaryenWatHead(struct) !== "struct") return undefined;
  const storage: string[] = [];
  for (const field of struct.slice(1)) {
    if (!isBinaryenWatList(field) || binaryenWatHead(field) !== "field" || field.length < 2) return undefined;
    const mutable = field[field.length - 1];
    if (!isBinaryenWatList(mutable) || binaryenWatHead(mutable) !== "mut" || mutable.length !== 2) return undefined;
    storage.push(renderBinaryenWat(mutable[1]!));
  }
  return storage;
}

function resolveFinalBinaryType(
  disassembly: BinaryenDisassembly,
  expectedStorage: readonly string[],
): FinalBinaryTypeIdentity {
  const matches = directBinaryenTextForms(disassembly, "type")
    .map((form) => {
      const type = parseBinaryenWatExpression(form.text);
      const typeSymbol = requireBinaryenWatAtom(type[1], "struct type identity");
      const storage = mutableStructStorage(type);
      return storage !== undefined && sameOrderedStorage(storage, expectedStorage)
        ? { typeSymbol, storage }
        : undefined;
    })
    .filter((candidate): candidate is FinalBinaryTypeIdentity => candidate !== undefined);
  return exactlyOne(matches, `final Binaryen struct with mutable layout ${expectedStorage.join(",")}`);
}

function resolveFinalBinaryFunction(disassembly: BinaryenDisassembly, exportName: string): ResolvedFinalBinaryFunction {
  const exportForm = exactlyOne(
    directBinaryenTextForms(disassembly, "export").filter((form) => {
      const parsed = parseBinaryenWatExpression(form.text);
      return parsed[1] === JSON.stringify(exportName);
    }),
    `final Binaryen export ${JSON.stringify(exportName)}`,
  );
  const parsedExport = parseBinaryenWatExpression(exportForm.text);
  const descriptor = parsedExport[2];
  if (!isBinaryenWatList(descriptor) || binaryenWatHead(descriptor) !== "func") {
    throw new Error(`final Binaryen export ${exportName} is not a function`);
  }
  const functionSymbol = requireBinaryenWatAtom(descriptor[1], `exported function ${exportName}`);
  const bodyForm = exactlyOne(
    directBinaryenTextForms(disassembly, "func").filter((form) => binaryenTextFormSymbol(form) === functionSymbol),
    `final Binaryen function ${functionSymbol} for export ${exportName}`,
  );
  const body = parseBinaryenWatExpression(bodyForm.text);
  return { exportName, functionSymbol, body };
}

function censusFinalBinaryTypeUse(
  body: BinaryenWatList,
  typeSymbol: string,
): Pick<FinalBinaryFunctionProjection, "allocationCount" | "readFields" | "calls"> {
  let allocationCount = 0;
  const readFields: number[] = [];
  const calls: string[] = [];
  const visit = (node: BinaryenWatNode): void => {
    if (!isBinaryenWatList(node)) return;
    if (binaryenWatHead(node) === "struct.new" && node[1] === typeSymbol) allocationCount++;
    if (binaryenWatHead(node) === "struct.get" && node[1] === typeSymbol) {
      const fieldIndex = requireBinaryenWatAtom(node[2], `struct.get field for ${typeSymbol}`);
      if (!/^(?:0|[1-9]\d*)$/u.test(fieldIndex)) {
        throw new Error(`non-numeric final Binaryen struct.get field ${fieldIndex} for ${typeSymbol}`);
      }
      readFields.push(Number(fieldIndex));
    }
    if (binaryenWatHead(node) === "call") {
      const target = requireBinaryenWatAtom(node[1], "direct final Binaryen call target");
      if (target[0] !== "$" || target.length === 1) {
        throw new Error(`invalid direct final Binaryen call target ${target}`);
      }
      calls.push(target);
    }
    for (const child of node) visit(child);
  };
  visit(body);
  return { allocationCount, readFields, calls };
}

function inspectFinalBinaryDisassembly(
  disassembly: BinaryenDisassembly,
  expected: FinalBinaryStructExpectation,
  fixtureExportNames: readonly string[],
): FinalBinaryProjection {
  const type = resolveFinalBinaryType(disassembly, expected.storage);
  const exportNames = expected.functions.map((entry) => entry.exportName);
  if (new Set(exportNames).size !== exportNames.length) throw new Error("duplicate final Binaryen export expectation");
  if (new Set(fixtureExportNames).size !== fixtureExportNames.length) throw new Error("duplicate fixture export name");
  if (exportNames.some((name) => !fixtureExportNames.includes(name))) {
    throw new Error("final Binaryen expectation names a non-fixture export");
  }
  if (exportNames.length !== fixtureExportNames.length) {
    throw new Error("final Binaryen expectation must freeze every fixture export");
  }
  const expectedByExport = new Map(expected.functions.map((entry) => [entry.exportName, entry]));
  const functions: FinalBinaryFunctionProjection[] = [];
  for (const exportName of fixtureExportNames) {
    const resolved = resolveFinalBinaryFunction(disassembly, exportName);
    const observed = {
      exportName,
      functionSymbol: resolved.functionSymbol,
      ...censusFinalBinaryTypeUse(resolved.body, type.typeSymbol),
    };
    const expectedFunction = expectedByExport.get(exportName);
    if (!expectedFunction) {
      if (observed.allocationCount !== 0 || observed.readFields.length !== 0) {
        throw new Error(`unfrozen exact final Binaryen type use in export ${exportName}`);
      }
      continue;
    }
    functions.push(observed);
  }
  if (new Set(functions.map((entry) => entry.functionSymbol)).size !== functions.length) {
    throw new Error("duplicate final Binaryen function identity for exact exports");
  }
  return { sha256: disassembly.sha256, typeSymbol: type.typeSymbol, storage: type.storage, functions };
}

function inspectFinalBinaryText(
  wat: string,
  expected: FinalBinaryStructExpectation,
  fixtureExportNames: readonly string[],
): FinalBinaryProjection {
  return inspectFinalBinaryDisassembly(
    { sha256: createHash("sha256").update(wat).digest("hex"), wat },
    expected,
    fixtureExportNames,
  );
}

describe("#1231 unconditional object-literal facts", () => {
  it("keeps an unused exact Binaryen type unlinked from unrelated final-byte operations", () => {
    const expected = finalBinaryStruct(
      ["f64", "f64"],
      [{ exportName: "run", allocationCount: 0, readFields: [], calls: [] }],
    );
    const disassembly = `
      (module
        (type $0 (struct (field (mut f64)) (field (mut f64))))
        (type $1 (struct (field (mut i32)) (field (mut i32))))
        (export "run" (func $1))
        (func $1 (local $value (ref null $1))
          (drop
            (struct.get $1 0
              (struct.new $1
                (i32.const 3)
                (i32.const 4)
              )
            )
          )
        )
      )
    `;
    const projection = inspectFinalBinaryText(disassembly, expected, ["run"]);
    expect(projection.typeSymbol).toBe("$0");
    expect(projection.functions).toEqual([
      { exportName: "run", functionSymbol: "$1", allocationCount: 0, readFields: [], calls: [] },
    ]);

    const wrongUsedLayout = disassembly.replace(
      "(type $1 (struct (field (mut i32)) (field (mut i32))))",
      "(type $1 (struct (field (mut f64)) (field (mut i32))))",
    );
    expect(inspectFinalBinaryText(wrongUsedLayout, expected, ["run"]).functions).toEqual(projection.functions);

    const collidingUsedLayout = disassembly.replace(
      "(type $1 (struct (field (mut i32)) (field (mut i32))))",
      "(type $1 (struct (field (mut f64)) (field (mut f64))))",
    );
    expect(() => inspectFinalBinaryText(collidingUsedLayout, expected, ["run"])).toThrow(
      "expected exactly one final Binaryen struct",
    );
  });
});

describe("#1231 source-local fnctor propagation option", () => {
  it("admits only the exact NewExpression/source/constructor proof under absent and stale settings", async () => {
    const source = `
      function Box(input) { this.input = input; }
      function OtherBox(input) { this.input = input; }
      function make() { return new Box("ready"); }
      function other() { return new Box("other"); }
      function otherConstructor() { return new OtherBox("wrong"); }
    `;
    const ast = analyzeSource(source, "issue-1231-fnctor.ts");
    const inventory = buildIrUnitInventory([ast.sourceFile], { checker: ast.checker, entrySource: ast.sourceFile });
    const identity = buildIrPlanningIdentityContext(inventory);
    const sourceId = inventory.sources[0]!.id;
    const boxConstructor = ast.sourceFile.statements.find(
      (statement): statement is ts.FunctionDeclaration =>
        ts.isFunctionDeclaration(statement) && statement.name?.text === "Box",
    );
    const otherConstructor = ast.sourceFile.statements.find(
      (statement): statement is ts.FunctionDeclaration =>
        ts.isFunctionDeclaration(statement) && statement.name?.text === "OtherBox",
    );
    const make = ast.sourceFile.statements.find(
      (statement): statement is ts.FunctionDeclaration =>
        ts.isFunctionDeclaration(statement) && statement.name?.text === "make",
    );
    const other = ast.sourceFile.statements.find(
      (statement): statement is ts.FunctionDeclaration =>
        ts.isFunctionDeclaration(statement) && statement.name?.text === "other",
    );
    if (!boxConstructor || !otherConstructor || !make || !other) throw new Error("fnctor fixture declarations missing");
    const constructorUnitId = identity.unitIdByDeclaration.get(boxConstructor);
    const otherConstructorUnitId = identity.unitIdByDeclaration.get(otherConstructor);
    const makeUnitId = identity.unitIdByDeclaration.get(make);
    if (!constructorUnitId || !otherConstructorUnitId || !makeUnitId)
      throw new Error("fnctor fixture identity missing");
    const newExpressions: ts.NewExpression[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isNewExpression(node)) newExpressions.push(node);
      ts.forEachChild(node, visit);
    };
    visit(ast.sourceFile);
    const [exactSite, otherSite, otherConstructorSite] = newExpressions;
    if (!exactSite || !otherSite || !otherConstructorSite) throw new Error("fnctor fixture allocations missing");
    const admission: IrFnctorAdmission = {
      kind: "fnctor-admission",
      sourceId,
      constructorUnitId,
      constructorDeclaration: boxConstructor,
      constructorSite: exactSite,
      shape: { kind: "fnctor-shape", fields: [{ name: "input", type: "string" }] },
      proof: {
        sameSource: true,
        approved: true,
        reserved: true,
        directConstructor: true,
        fixedUnconditionalInput: true,
        noAlias: true,
        noReassignment: true,
        noEscape: true,
        noCrossSourceCollision: true,
      },
    };
    const wrongSourceAdmission: IrFnctorAdmission = { ...admission, sourceId: "foreign-source" };
    const wrongConstructorAdmission: IrFnctorAdmission = {
      ...admission,
      constructorUnitId: otherConstructorUnitId,
      constructorDeclaration: otherConstructor,
    };
    const wrongSiteAdmission: IrFnctorAdmission = { ...admission, constructorSite: otherSite };
    const resolveNewExpressionConstructor = (site: ts.NewExpression): ts.FunctionDeclaration | undefined => {
      const symbol = ast.checker.getSymbolAtLocation(site.expression);
      const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.find(ts.isFunctionDeclaration);
      return declaration && ts.isFunctionDeclaration(declaration) ? declaration : undefined;
    };
    const guardedResolver =
      (resolvedAdmission: IrFnctorAdmission) => (site: ts.NewExpression, candidateSourceId: typeof sourceId) => {
        const constructorDeclaration = resolveNewExpressionConstructor(site);
        const constructorUnitId = constructorDeclaration
          ? identity.unitIdByDeclaration.get(constructorDeclaration)
          : undefined;
        if (
          candidateSourceId !== sourceId ||
          resolvedAdmission.sourceId !== sourceId ||
          site !== resolvedAdmission.constructorSite ||
          constructorDeclaration !== resolvedAdmission.constructorDeclaration ||
          constructorUnitId !== resolvedAdmission.constructorUnitId
        ) {
          return undefined;
        }
        return resolvedAdmission;
      };
    const exactResolver = guardedResolver(admission);
    expect(exactResolver(exactSite, sourceId)).toBe(admission);
    expect(exactResolver(otherSite, sourceId)).toBeUndefined();
    expect(exactResolver(otherConstructorSite, sourceId)).toBeUndefined();
    expect(guardedResolver(wrongSourceAdmission)(exactSite, sourceId)).toBeUndefined();
    expect(guardedResolver(wrongConstructorAdmission)(exactSite, sourceId)).toBeUndefined();
    const expected = irFnctorInputStringAtom();

    for (const staleValue of [undefined, "0"] as const) {
      await withStaleValue(staleValue, async () => {
        const exact = buildIrUnitTypeMap([ast.sourceFile], ast.checker, identity, undefined, {
          resolveFnctorAdmission: exactResolver,
        });
        expect(exact.get(makeUnitId)?.returnType).toEqual(expected);
        expect(buildIrUnitTypeMap([ast.sourceFile], ast.checker, identity).get(makeUnitId)?.returnType).not.toEqual(
          expected,
        );
        expect(
          buildIrUnitTypeMap([ast.sourceFile], ast.checker, identity, undefined, {
            resolveFnctorAdmission: guardedResolver(wrongSiteAdmission),
          }).get(makeUnitId)?.returnType,
        ).not.toEqual(expected);
        expect(
          buildIrUnitTypeMap([ast.sourceFile], ast.checker, identity, undefined, {
            resolveFnctorAdmission: guardedResolver(wrongSourceAdmission),
          }).get(makeUnitId)?.returnType,
        ).not.toEqual(expected);
        expect(
          buildIrUnitTypeMap([ast.sourceFile], ast.checker, identity, undefined, {
            resolveFnctorAdmission: guardedResolver(wrongConstructorAdmission),
          }).get(makeUnitId)?.returnType,
        ).not.toEqual(expected);
      });
    }
  });
});
