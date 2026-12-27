// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it, vi } from "vitest";
import { ts } from "../src/ts-api.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import type { ScopeBinding } from "../src/ir/from-ast.js";
import { analyseClosureCaptures } from "../src/ir/functions/closure-captures.js";
import { bindingObjectName } from "../src/ir/lowering/object-environment.js";
import { irDynamic } from "../src/ir/nodes.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

it("looks up the with records of a closure without scanning its enclosing locals", () => {
  const file = ts.createSourceFile("bundle.js", "() => value;", ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const statement = file.statements[0]!;
  if (!ts.isExpressionStatement(statement)) throw new Error("expected an expression");
  const closure = statement.expression;
  if (!ts.isArrowFunction(closure)) throw new Error("expected an arrow");

  const builder = new IrFunctionBuilder(createTestIrFunctionIdentityFactory("captures").next("outer"), []);
  const scope = new Map<string, ScopeBinding>();
  const bind = (name: string) => {
    const type = irDynamic();
    scope.set(name, { kind: "local", type, value: builder.addParam(name, type) });
  };
  bind("value");
  for (let i = 0; i < 128; i++) bind("other" + i);
  const scan = vi.spyOn(scope, "keys");
  const names = () => analyseClosureCaptures(closure, { builder, scope, funcName: "outer" }).map((row) => row.name);
  expect(names()).toEqual(["value"]);
  bind(bindingObjectName(0));
  bind("between");
  bind(bindingObjectName(1));
  expect(names()).toEqual(["value", bindingObjectName(0), bindingObjectName(1)]);
  expect(scan).not.toHaveBeenCalled();
});
