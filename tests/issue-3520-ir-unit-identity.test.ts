// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { elideDeadTopLevelBindings } from "../src/deadcode-elide.js";
import { PositionMap, type CompilerSourceOriginSpan } from "../src/position-map.js";
import { ts } from "../src/ts-api.js";
import {
  buildIrUnitInventory,
  compareIrIdentity,
  createDerivedIrClassId,
  createDerivedIrUnitId,
  createIrBindingId,
  createIrClassId,
  createIrSourceId,
  createIrUnitId,
  type IrUnitInventory,
} from "../src/ir/identity.js";
import {
  buildIrPlanningIdentityContext,
  IrPlanningIdentityInvariantError,
  requireIrPlanningOwnerUnitId,
  type IrPlanningIdentityInvariantCode,
} from "../src/ir/planning-identity.js";

function source(fileName: string, text: string): ts.SourceFile {
  return ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

function collectNodes<T extends ts.Node>(root: ts.Node, predicate: (node: ts.Node) => node is T): T[] {
  const result: T[] = [];
  const visit = (node: ts.Node): void => {
    if (predicate(node)) result.push(node);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return result;
}

function expectPlanningInvariant(fn: () => unknown, code: IrPlanningIdentityInvariantCode): void {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(IrPlanningIdentityInvariantError);
  expect(caught).toMatchObject({ code });
}

function taggedSyntheticInventory(entries: readonly { text: string; role: string }[]): IrUnitInventory {
  let text = "";
  const compilerOrigins: CompilerSourceOriginSpan[] = [];
  for (const entry of entries) {
    const start = text.length;
    text += `${entry.text}\n`;
    compilerOrigins.push({
      start,
      end: start + entry.text.length,
      origin: { producer: "iterator-statics-prelude", role: entry.role },
    });
  }
  const positionMap = new PositionMap([{ origStart: 0, origEnd: 0, newLength: text.length, compilerOrigins }]);
  const fixture = source("synthetic.ts", text);
  return buildIrUnitInventory([fixture], {
    entrySource: fixture,
    compilerOriginAt: (_sourceFile, offset) => positionMap.compilerOriginAtOutputOffset(offset),
  });
}

describe("#3520 structural IR identity", () => {
  it("is checkout-root independent and dependency-first regardless of caller insertion order", () => {
    const make = (root: string, reverse: boolean): IrUnitInventory => {
      const entry = source(`${root}/project/src/a.ts`, `import { z } from "./z"; export function a() { return z(); }`);
      const dependency = source(`${root}/project/src/z.ts`, `export function z() { return 1; }`);
      const disconnected = source(`${root}/project/src/m.ts`, `export function m() { return 2; }`);
      const inputs = reverse ? [disconnected, dependency, entry] : [entry, dependency, disconnected];
      return buildIrUnitInventory(inputs, { entrySource: entry });
    };

    const left = make("/checkout-one", false);
    const reversed = make("/checkout-one", true);
    const otherRoot = make("/different/checkout-two", false);
    const identityRows = (inventory: IrUnitInventory) =>
      inventory.sources.map(({ sourceKey, kind, order, id }) => ({ sourceKey, kind, order, id }));

    expect(left.sources.map((record) => record.sourceKey)).toEqual(["z.ts", "a.ts", "m.ts"]);
    expect(identityRows(reversed)).toEqual(identityRows(left));
    expect(identityRows(otherRoot)).toEqual(identityRows(left));
    expect(reversed.terminalUnits.map((unit) => unit.id)).toEqual(left.terminalUnits.map((unit) => unit.id));
  });

  it("orders import-cycle members by the raw canonical source key", () => {
    const a = source("/repo/a.ts", `import { b } from "./b"; export function a() { return b(); }`);
    const b = source("/repo/b.ts", `import { a } from "./a"; export function b() { return a(); }`);
    const forward = buildIrUnitInventory([a, b], { entrySource: a });
    const reversed = buildIrUnitInventory([b, a], { entrySource: a });

    expect(forward.sources.map((record) => record.sourceKey)).toEqual(["a.ts", "b.ts"]);
    expect(reversed.sources.map(({ sourceKey, id }) => ({ sourceKey, id }))).toEqual(
      forward.sources.map(({ sourceKey, id }) => ({ sourceKey, id })),
    );
  });

  it("orders uniquely resolved bare module edges before their importers", () => {
    const entry = source("/repo/entry.ts", `import { z } from "z"; export function main() { return z(); }`);
    const dependency = source("/repo/z.ts", `export function z() { return 1; }`);
    const inventory = buildIrUnitInventory([entry, dependency], { entrySource: entry });

    expect(inventory.sources.map((record) => record.sourceKey)).toEqual(["z.ts", "entry.ts"]);
  });

  it("treats exact resolved dependency entries as authoritative", () => {
    const entry = source("/repo/a.ts", `import { z } from "./z"; export function a() { return z(); }`);
    const middle = source("/repo/m.ts", `export function m() { return 1; }`);
    const syntactic = source("/repo/z.ts", `export function z() { return 2; }`);

    const syntacticInventory = buildIrUnitInventory([entry, middle, syntactic], { entrySource: entry });
    const emptyExact = buildIrUnitInventory([entry, middle, syntactic], {
      entrySource: entry,
      resolvedDependencies: new Map([[entry, []]]),
    });
    const alternateExact = buildIrUnitInventory([entry, middle, syntactic], {
      entrySource: entry,
      resolvedDependencies: new Map([[entry, [middle]]]),
    });

    expect(syntacticInventory.sources.map((record) => record.sourceKey)).toEqual(["z.ts", "a.ts", "m.ts"]);
    expect(emptyExact.sources.map((record) => record.sourceKey)).toEqual(["a.ts", "m.ts", "z.ts"]);
    expect(alternateExact.sources.map((record) => record.sourceKey)).toEqual(["m.ts", "a.ts", "z.ts"]);
  });

  it("does not syntactically rebind a checker-resolved external module", () => {
    const entry = source("/repo/a.ts", `import { value } from "react"; export function a() { return value; }`);
    const unrelated = source("/repo/react.ts", `export const value = 1;`);
    const external = source("/node_modules/react/index.d.ts", `export declare const value: number;`);
    const externalDeclaration = external.statements[0]!;
    const checker = {
      getSymbolAtLocation: () => ({ flags: ts.SymbolFlags.ValueModule, declarations: [externalDeclaration] }),
    } as unknown as ts.TypeChecker;

    expect(
      buildIrUnitInventory([entry, unrelated], { entrySource: entry }).sources.map((row) => row.sourceKey),
    ).toEqual(["react.ts", "a.ts"]);
    expect(
      buildIrUnitInventory([entry, unrelated], { entrySource: entry, checker }).sources.map((row) => row.sourceKey),
    ).toEqual(["a.ts", "react.ts"]);
  });

  it("keeps external declaration-library keys independent of checkout roots and rejects collisions", () => {
    const make = (projectRoot: string, libraryRoot: string) => {
      const entry = source(
        `${projectRoot}/src/entry.ts`,
        `import { dep } from "./dep"; export function main() { return dep(); }`,
      );
      const dependency = source(`${projectRoot}/src/dep.ts`, `export function dep() { return 1; }`);
      const library = source(`${libraryRoot}/types/lib.external.d.ts`, `declare const externalValue: number;`);
      return buildIrUnitInventory([library, entry, dependency], { entrySource: entry });
    };
    const first = make("/checkout-one/project", "/sdk-one");
    const relocated = make("/different/checkout/project", "/relocated/sdk");
    const rows = (inventory: IrUnitInventory) =>
      inventory.sources.map(({ kind, sourceKey, id }) => ({ kind, sourceKey, id }));

    expect(rows(relocated)).toEqual(rows(first));
    expect(first.sources.find((record) => record.kind === "library")?.sourceKey).toBe("@library/lib.external.d.ts");

    const duplicateA = source("/sdk/types/lib.external.d.ts", `declare const a: number;`);
    const duplicateB = source("/sdk/types/lib.external.d.ts", `declare const b: number;`);
    expect(() => buildIrUnitInventory([duplicateA, duplicateB])).toThrow(/duplicate canonical IR source key/);
  });

  it("orders every canonical numeric ID component beyond one digit", () => {
    const sourceIds = Array.from({ length: 12 }, (_, order) =>
      createIrSourceId({ kind: order === 10 ? "entry" : "synthetic", order, sourceKey: `source-${order}.ts` }),
    );
    const owner = sourceIds[0]!;
    const regularUnits = Array.from({ length: 12 }, (_, ordinal) =>
      createIrUnitId({ sourceId: owner, lexicalOwnerId: null, kind: "top-level-function", ordinal }),
    );
    const derivedUnits = Array.from({ length: 12 }, (_, ordinal) =>
      createDerivedIrUnitId({ parentId: owner, role: "lifted-closure", ordinal }),
    );
    const regularClasses = Array.from({ length: 12 }, (_, ordinal) =>
      createIrClassId({ sourceId: owner, lexicalOwnerId: null, declarationKind: "declaration", ordinal }),
    );
    const derivedClasses = Array.from({ length: 12 }, (_, ordinal) =>
      createDerivedIrClassId({ parentId: owner, role: "compiler-class:import-wrapper:test", ordinal }),
    );
    const bindings = Array.from({ length: 12 }, (_, ordinal) =>
      createIrBindingId({ ownerId: owner, domain: "support", role: "test", ordinal }),
    );
    const expectCanonicalOrder = (ids: readonly Parameters<typeof compareIrIdentity>[0][]) =>
      expect([...ids].reverse().sort((a, b) => compareIrIdentity(a, b))).toEqual(ids);

    expectCanonicalOrder(sourceIds);
    expectCanonicalOrder(regularUnits);
    expectCanonicalOrder(derivedUnits);
    expectCanonicalOrder(regularClasses);
    expectCanonicalOrder(derivedClasses);
    expectCanonicalOrder(bindings);
    expect(sourceIds[2]! < sourceIds[10]!).toBe(true);
  });

  it("keeps tagged helper identities stable when unrelated compiler helpers reorder", () => {
    const first = taggedSyntheticInventory([
      { text: "function alpha() { return 1; }", role: "alpha-helper" },
      { text: "function beta() { return 2; }", role: "beta-helper" },
    ]);
    const reversed = taggedSyntheticInventory([
      { text: "function beta() { return 2; }", role: "beta-helper" },
      { text: "function alpha() { return 1; }", role: "alpha-helper" },
    ]);
    const idsByLabel = (inventory: IrUnitInventory) =>
      Object.fromEntries(inventory.terminalUnits.map((unit) => [unit.displayName, unit.id]));

    expect(idsByLabel(reversed)).toEqual(idsByLabel(first));
    expect(first.terminalUnits.every((unit) => unit.kind === "synthetic-support")).toBe(true);
  });

  it("uses producer roles rather than equal display labels as synthetic identity", () => {
    const inventory = taggedSyntheticInventory([
      { text: "function same() { return 1; }", role: "first-semantic-role" },
      { text: "function same() { return 2; }", role: "second-semantic-role" },
    ]);

    expect(inventory.terminalUnits.map((unit) => unit.displayName)).toEqual(["same", "same"]);
    expect(new Set(inventory.terminalUnits.map((unit) => unit.id)).size).toBe(2);
    expect(new Set(inventory.terminalUnits.map((unit) => unit.syntheticRole)).size).toBe(2);
  });

  it("propagates tagged insertion provenance through later replacements only", () => {
    const origin = { producer: "iterator-statics-prelude" as const, role: "helper" };
    const inserted = new PositionMap([
      {
        origStart: 0,
        origEnd: 0,
        newLength: 20,
        compilerOrigins: [{ start: 0, end: 20, origin }],
      },
    ]);
    const laterReplacement = new PositionMap([{ origStart: 4, origEnd: 8, newLength: 6 }]);
    const composed = laterReplacement.compose(inserted);
    const userReplacement = new PositionMap([{ origStart: 4, origEnd: 8, newLength: 6 }]);

    expect(composed.compilerOriginAtOutputOffset(5)).toEqual(origin);
    expect(userReplacement.compilerOriginAtOutputOffset(5)).toBeUndefined();
  });

  it("distinguishes same names by source and lexical owner without using display labels", () => {
    const a = source(
      "/repo/a.ts",
      `
        export function same() { return 1; }
        export function outer() {
          function same() { return 2; }
          class C { m() { return same(); } }
          return new C().m();
        }
        export class C { m() { return 3; } }
      `,
    );
    const b = source(
      "/repo/b.ts",
      `
        export function same() { return 4; }
        export function outer() {
          function same() { return 5; }
          class C { m() { return same(); } }
          return new C().m();
        }
        export class C { m() { return 6; } }
      `,
    );
    const inventory = buildIrUnitInventory([b, a], { entrySource: b });
    const sameUnits = inventory.allUnits.filter((unit) => unit.displayName === "same");
    const cClasses = inventory.classes.filter((record) => record.displayName === "C");

    expect(sameUnits).toHaveLength(4);
    expect(new Set(sameUnits.map((unit) => unit.id)).size).toBe(4);
    expect(new Set(sameUnits.map((unit) => unit.sourceId)).size).toBe(2);
    expect(sameUnits.filter((unit) => unit.kind === "nested-function").every((unit) => unit.lexicalOwnerId)).toBe(true);
    expect(cClasses).toHaveLength(4);
    expect(new Set(cClasses.map((record) => record.id)).size).toBe(4);
    expect(cClasses.filter((record) => record.lexicalOwnerId !== null)).toHaveLength(2);
  });

  it("gives field evaluation, nested callable, and implicit-constructor units distinct AST anchors", () => {
    const fixture = source(
      "field-callables.ts",
      `
        class Fields {
          static fromArrow = () => 1;
          fromFunction = function () { return 2; };
        }
      `,
    );
    const inventory = buildIrUnitInventory([fixture], { entrySource: fixture });
    const context = buildIrPlanningIdentityContext(inventory);
    const declaration = collectNodes(fixture, ts.isClassDeclaration)[0]!;
    const staticField = collectNodes(fixture, ts.isPropertyDeclaration).find(
      (field) => ts.isIdentifier(field.name) && field.name.text === "fromArrow",
    )!;
    const instanceField = collectNodes(fixture, ts.isPropertyDeclaration).find(
      (field) => ts.isIdentifier(field.name) && field.name.text === "fromFunction",
    )!;
    const arrow = collectNodes(fixture, ts.isArrowFunction)[0]!;
    const expression = collectNodes(fixture, ts.isFunctionExpression)[0]!;
    const unitKindAt = (node: ts.Node) => context.unitByUnitId.get(context.unitIdByDeclaration.get(node)!)?.kind;

    expect(unitKindAt(declaration)).toBe("class-implicit-constructor");
    expect(unitKindAt(staticField)).toBe("class-static-field-initializer");
    expect(unitKindAt(instanceField)).toBe("class-instance-field-initializer");
    expect(unitKindAt(arrow)).toBe("arrow-function");
    expect(unitKindAt(expression)).toBe("function-expression");
    expect(requireIrPlanningOwnerUnitId(context, arrow.body)).toBe(context.moduleInitUnitIdBySourceFile.get(fixture));
    expect(requireIrPlanningOwnerUnitId(context, expression.body)).toBe(context.unitIdByDeclaration.get(declaration));
    expect(context.unitIdByDeclaration.size).toBe(context.declarationByUnitId.size);
    expect(context.declarationByUnitId.size).toBe(inventory.allUnits.length - 1);
  });

  it("joins initialized fields to the exact terminal constructor without widening unsupported nested classes", () => {
    const fixture = source(
      "/repo/field-constructor-owners.ts",
      `
        function seed() { return 1; }
        class TopExplicit {
          value = 1;
          constructor() {}
          read() { return this.value; }
        }
        class TopImplicit {
          value = 2;
          read() { return this.value; }
        }
        function outer() {
          class NestedExplicit {
            value = 3;
            constructor() {}
            read() { return this.value; }
          }
          class NestedImplicit {
            value = 4;
            read() { return this.value; }
          }
          class UnsupportedNestedExplicit {
            value = seed();
            constructor() {}
            read() { return this.value; }
          }
          return 0;
        }
      `,
    );
    const inventory = buildIrUnitInventory([fixture], { entrySource: fixture });
    const context = buildIrPlanningIdentityContext(inventory);
    const sourceId = context.sourceIdBySourceFile.get(fixture)!;
    expect(context.sourceFileBySourceId.get(sourceId)).toBe(fixture);
    const outer = collectNodes(fixture, ts.isFunctionDeclaration).find(
      (declaration) => declaration.name?.text === "outer",
    )!;
    const outerId = context.unitIdByDeclaration.get(outer)!;
    const classes = collectNodes(fixture, ts.isClassDeclaration);
    const classByName = (name: string): ts.ClassDeclaration => {
      const declaration = classes.find((candidate) => candidate.name?.text === name);
      if (!declaration) throw new Error(`missing class ${name}`);
      return declaration;
    };

    const expectTerminalFieldOwner = (name: string, containingOwnerId: typeof outerId | null): void => {
      const declaration = classByName(name);
      const explicitConstructor = declaration.members.find(ts.isConstructorDeclaration);
      const constructorDeclaration = explicitConstructor ?? declaration;
      const field = declaration.members.find(
        (member): member is ts.PropertyDeclaration =>
          ts.isPropertyDeclaration(member) && ts.isIdentifier(member.name) && member.name.text === "value",
      )!;
      const classId = context.classIdByDeclaration.get(declaration)!;
      const constructorId = context.unitIdByDeclaration.get(constructorDeclaration)!;
      const fieldId = context.unitIdByDeclaration.get(field)!;
      const classRecord = inventory.classes.find((record) => record.id === classId)!;
      const constructorRecord = context.unitByUnitId.get(constructorId)!;
      const fieldRecord = context.unitByUnitId.get(fieldId)!;

      expect(context.declarationByClassId.get(classId)).toBe(declaration);
      expect(context.declarationByUnitId.get(constructorId)).toBe(constructorDeclaration);
      expect(context.declarationByUnitId.get(fieldId)).toBe(field);
      expect(classRecord).toMatchObject({
        id: classId,
        sourceId,
        lexicalOwnerId: containingOwnerId,
      });
      expect(constructorRecord).toMatchObject({
        id: constructorId,
        sourceId,
        lexicalOwnerId: classId,
        terminal: true,
        terminalOwnerId: constructorId,
      });
      if (containingOwnerId === null) {
        expect(constructorRecord).not.toHaveProperty("containingTerminalOwnerId");
      } else {
        expect(constructorRecord).toMatchObject({ containingTerminalOwnerId: containingOwnerId });
      }
      expect(context.terminalByUnitId.get(constructorId)).toBe(constructorRecord);
      expect(fieldRecord).toMatchObject({
        id: fieldId,
        sourceId,
        lexicalOwnerId: classId,
        kind: "class-instance-field-initializer",
        terminal: false,
        terminalOwnerId: constructorId,
      });
      expect(requireIrPlanningOwnerUnitId(context, field.initializer!)).toBe(constructorId);
    };

    expectTerminalFieldOwner("TopExplicit", null);
    expectTerminalFieldOwner("TopImplicit", null);
    expectTerminalFieldOwner("NestedExplicit", outerId);
    expectTerminalFieldOwner("NestedImplicit", outerId);

    const unsupported = classByName("UnsupportedNestedExplicit");
    const unsupportedClassId = context.classIdByDeclaration.get(unsupported)!;
    const unsupportedConstructor = unsupported.members.find(ts.isConstructorDeclaration)!;
    const unsupportedField = unsupported.members.find(ts.isPropertyDeclaration)!;
    const unsupportedConstructorId = context.unitIdByDeclaration.get(unsupportedConstructor)!;
    const unsupportedFieldId = context.unitIdByDeclaration.get(unsupportedField)!;
    const unsupportedConstructorRecord = context.unitByUnitId.get(unsupportedConstructorId)!;
    const unsupportedFieldRecord = context.unitByUnitId.get(unsupportedFieldId)!;

    expect(context.declarationByClassId.get(unsupportedClassId)).toBe(unsupported);
    expect(context.declarationByUnitId.get(unsupportedConstructorId)).toBe(unsupportedConstructor);
    expect(context.declarationByUnitId.get(unsupportedFieldId)).toBe(unsupportedField);
    expect(inventory.classes.find((record) => record.id === unsupportedClassId)).toMatchObject({
      sourceId,
      lexicalOwnerId: outerId,
    });
    expect(unsupportedConstructorRecord).toMatchObject({
      sourceId,
      lexicalOwnerId: unsupportedClassId,
      terminal: true,
      terminalOwnerId: unsupportedConstructorId,
      containingTerminalOwnerId: outerId,
    });
    expect(context.terminalByUnitId.get(unsupportedConstructorId)).toBe(unsupportedConstructorRecord);
    expect(unsupportedFieldRecord).toMatchObject({
      sourceId,
      lexicalOwnerId: unsupportedClassId,
      terminal: false,
      terminalOwnerId: unsupportedConstructorId,
    });
    expect(requireIrPlanningOwnerUnitId(context, unsupportedConstructor.body!)).toBe(unsupportedConstructorId);
    expect(requireIrPlanningOwnerUnitId(context, unsupportedField.initializer!)).toBe(unsupportedConstructorId);
  });

  it("keeps planning declaration identities stable when source input order reverses", () => {
    const makeRows = (reverse: boolean) => {
      const a = source(
        "/repo/a.ts",
        `import { same } from "./z"; export function outer() { const fn = () => same(); return fn(); }`,
      );
      const z = source(
        "/repo/z.ts",
        `export function same() { const nested = function same() { return 1; }; return nested(); }
         export class Same { m() { return 2; } }`,
      );
      const inventory = buildIrUnitInventory(reverse ? [z, a] : [a, z], { entrySource: a });
      const context = buildIrPlanningIdentityContext(inventory);
      return {
        sources: inventory.sources.map(({ id, sourceKey, order }) => ({ id, sourceKey, order })),
        units: inventory.allUnits.map((unit) => {
          const declaration = context.declarationByUnitId.get(unit.id);
          return {
            id: unit.id,
            sourceId: unit.sourceId,
            kind: unit.kind,
            declarationKind: declaration?.kind ?? null,
            declarationStart: declaration?.getStart(declaration.getSourceFile()) ?? null,
          };
        }),
        classes: inventory.classes.map((record) => {
          const declaration = context.declarationByClassId.get(record.id)!;
          return { id: record.id, sourceId: record.sourceId, declarationStart: declaration.getStart() };
        }),
      };
    };

    const forward = makeRows(false);
    const reversed = makeRows(true);
    expect(forward.units.length).toBeGreaterThan(3);
    expect(forward.classes.length).toBeGreaterThan(0);
    expect(reversed).toEqual(forward);
  });

  it("rejects duplicate or non-exact planning inventories deterministically", () => {
    const duplicateUnitSource = source(
      "duplicate-units.ts",
      `export function first() { return 1; } export function second() { return 2; }`,
    );
    const duplicateUnits = buildIrUnitInventory([duplicateUnitSource], {
      entrySource: duplicateUnitSource,
      canonicalUnitOrdinalAt: (_sourceFile, _start, _end, kind) => (kind === "top-level-function" ? 0 : undefined),
    });
    expectPlanningInvariant(() => buildIrPlanningIdentityContext(duplicateUnits), "duplicate-unit-id");

    const duplicateClassSource = source("duplicate-classes.ts", `declare class First {} declare class Second {}`);
    const duplicateClasses = buildIrUnitInventory([duplicateClassSource], {
      entrySource: duplicateClassSource,
      canonicalClassOrdinalAt: () => 0,
    });
    expectPlanningInvariant(() => buildIrPlanningIdentityContext(duplicateClasses), "duplicate-class-id");

    const exactSource = source("exact.ts", `export function main() { return 1; }`);
    const exact = buildIrUnitInventory([exactSource], { entrySource: exactSource });
    const copied = Object.freeze({
      sources: exact.sources,
      classes: exact.classes,
      allUnits: exact.allUnits,
      terminalUnits: exact.terminalUnits,
    }) satisfies IrUnitInventory;
    expectPlanningInvariant(() => buildIrPlanningIdentityContext(copied), "untracked-inventory");

    (exactSource as { fileName: string }).fileName = "renamed-after-inventory.ts";
    expectPlanningInvariant(() => buildIrPlanningIdentityContext(exact), "source-record-mismatch");
  });

  it("encodes static, instance, accessor, private, and computed members as distinct units", () => {
    const fixture = source(
      "/repo/members.ts",
      `
        const computed = "dynamic";
        class Shape {
          m() { return 1; }
          static m() { return 2; }
          get x() { return 3; }
          set x(value: number) {}
          static get x() { return 4; }
          static set x(value: number) {}
          #secret() { return 5; }
          [computed]() { return 6; }
        }
      `,
    );
    const inventory = buildIrUnitInventory([fixture], { entrySource: fixture });
    const members = inventory.terminalUnits.filter((unit) => unit.observedKind === "class-member");

    expect(members.map((unit) => unit.kind)).toEqual([
      "class-instance-method",
      "class-static-method",
      "class-instance-getter",
      "class-instance-setter",
      "class-static-getter",
      "class-static-setter",
      "class-instance-method",
      "class-instance-method",
    ]);
    expect(new Set(members.map((unit) => unit.id)).size).toBe(members.length);
    // #3522 W1-A (PR #5545): a private member carries its mangled name, so only
    // the genuinely computed member is `<computed>`. Before that fix every
    // private member collapsed onto `<computed>` and two members shared one
    // legacy match name — the collision this pin used to encode.
    expect(members.filter((unit) => unit.legacyMatchName === "Shape_<computed>")).toHaveLength(1);
    expect(members.filter((unit) => unit.legacyMatchName === "Shape___priv_secret")).toHaveLength(1);
    expect(new Set(members.map((unit) => unit.legacyKey)).size).toBe(members.length);
  });

  it("requires producer provenance before promoting a timer shim terminal", () => {
    const text = `// #1501 timer host-import shim (auto-injected)
function setTimeout(callback: () => void) { callback(); }
export function user() { return 1; }
`;
    const fixture = source("timer.ts", text);
    const raw = buildIrUnitInventory([fixture], { entrySource: fixture });
    const timerDeclaration = fixture.statements.find(
      (statement): statement is ts.FunctionDeclaration =>
        ts.isFunctionDeclaration(statement) && statement.name?.text === "setTimeout",
    )!;
    const positionMap = new PositionMap([
      {
        origStart: 0,
        origEnd: 0,
        newLength: text.length,
        compilerOrigins: [
          {
            start: timerDeclaration.getStart(fixture),
            end: timerDeclaration.end,
            origin: { producer: "timer-shim", role: "set-timeout" },
          },
        ],
      },
    ]);
    const tagged = buildIrUnitInventory([fixture], {
      entrySource: fixture,
      compilerOriginAt: (_sourceFile, offset) => positionMap.compilerOriginAtOutputOffset(offset),
    });
    const rawTimer = raw.allUnits.find((unit) => unit.displayName === "setTimeout");
    const timer = tagged.allUnits.find((unit) => unit.displayName === "setTimeout");
    const expectedTimerId = createDerivedIrUnitId({
      parentId: tagged.sources[0]!.id,
      role: "compiler-unit:timer-shim:set-timeout",
      ordinal: 0,
    });

    expect(raw.terminalUnits.map((unit) => unit.legacyMatchName)).toEqual(["setTimeout", "user"]);
    expect(rawTimer).toMatchObject({
      terminal: true,
      kind: "top-level-function",
    });
    expect(rawTimer).not.toHaveProperty("syntheticRole");
    expect(tagged.terminalUnits.map((unit) => unit.legacyMatchName)).toEqual(["setTimeout", "user"]);
    expect(timer).toMatchObject({
      id: expectedTimerId,
      terminal: true,
      kind: "synthetic-support",
      syntheticRole: "compiler-unit:timer-shim:set-timeout",
      terminalOwnerId: expectedTimerId,
    });
  });

  it("preserves retained support ordinals across host-free dead-binding elision", async () => {
    const text = `
      const dead = () => 0;
      const live = () => 1;
      export function main() { return live(); }
    `;
    const raw = source("dce-support.ts", text);
    const canonical = buildIrUnitInventory([raw], { entrySource: raw });
    const elision = elideDeadTopLevelBindings(text);
    const elided = source("dce-support.ts", elision.source);
    const unitOrdinals = new Map(
      canonical.allUnits.map((unit) => [
        `${unit.declarationStart}\u0000${unit.declarationEnd}\u0000${unit.kind}`,
        unit.ordinal,
      ]),
    );
    const classOrdinals = new Map(
      canonical.classes.map((record) => [
        `${record.declarationStart}\u0000${record.declarationEnd}\u0000${record.declarationKind}`,
        record.ordinal,
      ]),
    );
    const unanchored = buildIrUnitInventory([elided], { entrySource: elided });
    const anchored = buildIrUnitInventory([elided], {
      entrySource: elided,
      canonicalUnitOrdinalAt: (_sourceFile, declarationStart, declarationEnd, kind) =>
        unitOrdinals.get(`${declarationStart}\u0000${declarationEnd}\u0000${kind}`),
      canonicalClassOrdinalAt: (_sourceFile, declarationStart, declarationEnd, declarationKind) =>
        classOrdinals.get(`${declarationStart}\u0000${declarationEnd}\u0000${declarationKind}`),
    });
    const canonicalLive = canonical.allUnits.find((unit) => unit.displayName === "live")!;

    expect(elision.elided).toEqual(["dead"]);
    expect(unanchored.allUnits.find((unit) => unit.displayName === "live")?.id).not.toBe(canonicalLive.id);
    expect(anchored.allUnits.find((unit) => unit.displayName === "live")?.id).toBe(canonicalLive.id);
    expect(anchored.allUnits.some((unit) => unit.displayName === "dead")).toBe(false);

    const gc = await compile(text, { fileName: "dce-support.ts", target: "standalone" });
    const standalone = await compile(text, { fileName: "dce-support.ts", target: "standalone" });
    expect(gc.success, JSON.stringify(gc.errors)).toBe(true);
    expect(standalone.success, JSON.stringify(standalone.errors)).toBe(true);
  });

  it("compiles a program with Iterator to the same bytes again", async () => {
    const text = `export function main() { return Iterator.from([1]).next().value; }`;
    const gc = await compile(text, { fileName: "iterator-target.ts" });
    const standalone = await compile(text, { fileName: "iterator-target.ts", target: "standalone" });
    const wasi = await compile(text, { fileName: "iterator-target.ts", target: "wasi" });
    const standaloneUntracked = await compile(text, { fileName: "iterator-target.ts", target: "standalone" });
    const wasiUntracked = await compile(text, { fileName: "iterator-target.ts", target: "wasi" });

    expect(gc.success).toBe(true);
    expect(standalone.success).toBe(true);
    expect(wasi.success).toBe(true);
    expect(standalone.binary).toEqual(standaloneUntracked.binary);
    expect(wasi.binary).toEqual(wasiUntracked.binary);
  });

  it("inventories implicit constructors and definition/call-time initializer closures under the right owner", () => {
    const fixture = source(
      "definition-expressions.ts",
      `
        class Empty {}
        class Derived extends ((factory: () => any) => factory())(() => class {}) {
          [(() => "computed")()]() {}
          method(value = () => 1, { nested = () => 2 } = {}) {}
        }
      `,
    );
    const inventory = buildIrUnitInventory([fixture], { entrySource: fixture });
    const implicitConstructors = inventory.allUnits.filter((unit) => unit.kind === "class-implicit-constructor");
    const arrows = inventory.allUnits.filter((unit) => unit.kind === "arrow-function");
    const method = inventory.terminalUnits.find((unit) => unit.legacyMatchName === "Derived_method")!;

    expect(inventory.sources).toHaveLength(1);
    expect(inventory.classes).toHaveLength(3);
    expect(inventory.allUnits).toHaveLength(10);
    expect(inventory.terminalUnits.map((unit) => unit.legacyMatchName)).toEqual([
      "Derived_<computed>",
      "Derived_method",
    ]);
    expect(implicitConstructors).toHaveLength(3);
    expect(
      implicitConstructors.every(
        (unit) => unit.terminalOwnerId === null && unit.unownedReason === "no-r0-attempt-root",
      ),
    ).toBe(true);
    expect(arrows.filter((unit) => unit.terminalOwnerId === null)).toHaveLength(3);
    expect(arrows.filter((unit) => unit.terminalOwnerId === method.id)).toHaveLength(2);
    expect(arrows.every((unit) => unit.lexicalOwnerId !== null)).toBe(true);
  });

  it.each(["export default", "export ="])("keeps %s expressions unowned beside the module-init terminal", (form) => {
    const fixture = source("default-export.ts", `${form} (() => 1);`);
    const inventory = buildIrUnitInventory([fixture], { entrySource: fixture });

    // #5332: export evaluation owns a module-init terminal, but the export
    // statement is not a lowerable function-body statement. Its support units
    // must not be assigned to that terminal merely because it now exists.
    expect(inventory.terminalUnits).toHaveLength(1);
    const terminal = inventory.terminalUnits[0]!;
    expect(terminal).toMatchObject({
      kind: "module-init",
      terminal: true,
      terminalOwnerId: terminal.id,
      lexicalOwnerId: null,
      displayName: "<module-init>",
    });
    expect(inventory.allUnits.map((unit) => unit.kind)).toEqual(["export-assignment", "arrow-function", "module-init"]);
    const supportUnits = inventory.allUnits.filter((unit) => unit.id !== terminal.id);
    expect(supportUnits).toHaveLength(2);
    expect(
      supportUnits.every((unit) => unit.terminalOwnerId === null && unit.unownedReason === "no-r0-attempt-root"),
    ).toBe(true);
    expect(supportUnits[0]!.lexicalOwnerId).toBeNull();
    expect(supportUnits[1]!.lexicalOwnerId).toBe(supportUnits[0]!.id);
  });

  it("keeps heritage/computed/decorator expressions unowned beside an unrelated module-init root", () => {
    const fixture = source(
      "decorators.ts",
      `
        const unrelated = 1;
        @((target: unknown) => target)
        class Decorated extends (() => class {})() {
          @((target: unknown, key: string) => undefined)
          [(() => "method")()]() {}
        }
      `,
    );
    const inventory = buildIrUnitInventory([fixture], { entrySource: fixture });
    const decorators = inventory.allUnits.filter((unit) => unit.kind === "arrow-function");

    expect(inventory.terminalUnits.map((unit) => unit.legacyMatchName)).toEqual([
      "Decorated_<computed>",
      "<module-init>",
    ]);
    expect(decorators).toHaveLength(4);
    expect(
      decorators.every((unit) => unit.terminalOwnerId === null && unit.unownedReason === "no-r0-attempt-root"),
    ).toBe(true);
  });
});
