// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10692) An audit that is only asked whether anything of a kind is there ends with the first one. The objects above
// another one, which are found once for all that ask, keep their order.
import type ts from "typescript";
import { expect, it } from "vitest";
import { Audit, type Finding } from "../src/ir/analysis/object-flow/audit.js";
import { objectsOf } from "../src/ir/analysis/object-flow/known.js";
import { knownTypes, knownTypesInTime } from "../src/ir/analysis/object-flow/known-types.js";
import { analyzeSource } from "../src/checker/index.js";

const CHANGES = "Array.prototype.one = 1; function next() { Array.prototype.two = 2; } next();";

class EndingAtChange extends Audit {
  protected override answers = ({ kind }: Finding): boolean => kind === "change";
}

function audited(text: string, audit = new Audit()) {
  const { sourceFile, checker } = analyzeSource(text, "input.js", { allowJs: true });
  const types = knownTypesInTime(sourceFile, checker, { isScript: true, audit });
  return { isDone: types !== undefined, changes: audit.findings.filter(({ kind }) => kind === "change").length };
}

it("finds every change without such a kind", () => {
  expect(audited(CHANGES)).toEqual({ isDone: true, changes: 2 });
});

it("follows no call after the first finding of the kind", () => {
  expect(audited(CHANGES, new EndingAtChange())).toEqual({ isDone: false, changes: 1 });
});

it("ends as before where there is none", () => {
  expect(audited("const list = [1]; list.push(2);", new EndingAtChange())).toEqual({ isDone: true, changes: 0 });
});

it("lists the prototypes of a prototype before the next one of the object", () => {
  const { sourceFile, checker } = analyzeSource(
    `const top = { a: 1 }; const one = Object.create(top); const two = { b: 1 };
     const made = Object.create(one); Object.setPrototypeOf(made, two); made;`,
    "input.js",
    { allowJs: true },
  );
  const last = sourceFile.statements.at(-1) as ts.ExpressionStatement;
  const [made] = objectsOf(knownTypes(sourceFile, checker, { isScript: true }).expression(last.expression));
  const own = [...made!.chain()].filter(({ isBuiltIn }) => !isBuiltIn);
  const names = own.map((each) => ["a", "b"].find((name) => each.names()?.includes(name)) ?? "");
  expect(names).toEqual(["", "", "a", "b"]);
});
