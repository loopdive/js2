// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { pristineBuiltinGlobal } from "../src/ir/realm/builtin-global-binding.js";
import { ts } from "../src/ts-api.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it.each(["", '"use strict";'])("throws before evaluating the compound RHS (%s)", async (directive) => {
  const source = `${directive}
var n = 0;
var out = "returned";
try { missingTarget += (n = 1); } catch (e) { out = "" + n + (e instanceof ReferenceError); }`;
  await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
});

it("uses the intrinsic error for prefix and postfix updates even when its name is shadowed", async () => {
  const source = `function update(ReferenceError) {
  var out = "";
  try { ++missingTarget; } catch (e) { out += e.name; }
  try { var unused = missingTarget--; } catch (e) { out += ":" + e.name; }
  return out;
}
var out = update(1);`;
  await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
});

it("keeps the write and value semantics of a declared binding", async () => {
  await agreesWithNode(
    'var n = 3; var old = n++; var next = --n; n *= 2; var out = old + ":" + next + ":" + n;',
    true,
    runnerOptions(),
    freshRealmOut,
  );
});

it("updates a global that an assignment created", async () => {
  await agreesWithNode(
    'missingTarget = 2; var old = missingTarget++; var out = old + ":" + missingTarget;',
    true,
    runnerOptions(),
    freshRealmOut,
  );
});

it("keeps updates visible to the pristine-global guard", () => {
  const isPristine = (update: string): boolean => {
    const { entryFile, checker, sourceFiles } = analyzeMultiSource(
      { "./entry.ts": `Number(1); ${update}` },
      "./entry.ts",
    );
    const statement = entryFile.statements[0]!;
    if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression))
      throw Error("fixture call missing");
    const name = statement.expression.expression;
    if (!ts.isIdentifier(name)) throw Error("fixture name missing");
    return pristineBuiltinGlobal(checker, sourceFiles)(name);
  };
  expect(isPristine("")).toBe(true);
  expect(isPristine("(Number as any)++;")).toBe(false);
  expect(isPristine("(Number as any) += 1;")).toBe(false);
});
