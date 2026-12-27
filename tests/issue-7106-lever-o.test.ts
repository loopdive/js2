// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7106 — whether built-in objects and primitives are frozen, sealed or extensible, also after a script changed them
// or the functions that say so.

import { describe, expect, it } from "vitest";
import { objectIntegrityCallFold } from "../src/ir/objects/object-integrity.js";
import { ts } from "../src/ts-api.js";
import { scriptLines } from "./helpers/script-lines.js";

const ASSERT = `var is = Object.is, assert = { sameValue: function (actual, expected) {
  if (!is(actual, expected)) { throw new Error("expected " + String(expected) + ", got " + String(actual)); }
} };
`;

/** The fold's verdict on the body's last integrity call, with `Object` ambient and no dynamic code. */
function foldOfLastCall(body: string): ReturnType<typeof objectIntegrityCallFold> {
  const source = ts.createSourceFile("test.js", body, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  let last: ts.CallExpression | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && /^Object\.is(Frozen|Sealed|Extensible)$/.test(node.expression.getText()))
      last = node;
    ts.forEachChild(node, visit);
  };
  visit(source);
  return objectIntegrityCallFold(last!, { isAmbientBinding: () => true, dynamicCodeMayRun: false });
}

const UNCHANGED: Record<string, string> = {
  // A pristine ES5 intrinsic: extensible, neither sealed nor frozen.
  sealedIntrinsic:
    "assert.sameValue(Object.isSealed(Array), false);\nvar b = Object.isSealed(SyntaxError);\nassert.sameValue(b, false);",
  sealedPrototype: "assert.sameValue(Object.isSealed(Error.prototype), false);",
  extensibleIntrinsic:
    "var e = Object.isExtensible(Math);\nassert.sameValue(e, true);\nassert.sameValue(Object.isExtensible(JSON), true);",
  extensiblePrototype: "assert.sameValue(Object.isExtensible(String.prototype), true);",
  frozenIntrinsic: "assert.sameValue(Object.isFrozen(Number), false);",
  // `Object` as a test's operand is read and nothing else (#3776's `isFrozen/15.2.3.12-3-2`).
  objectAsTestOperand:
    "var b = Object.isFrozen(Object);\nassert.sameValue(b, false);\nassert.sameValue(Object.isExtensible(Object), true);",
  // A primitive (§20.1.2.12–14): frozen and sealed, not extensible.
  frozenPrimitives:
    'assert.sameValue(Object.isFrozen(0), true);\nassert.sameValue(Object.isFrozen("abc"), true);\nassert.sameValue(Object.isFrozen(null), true);\nassert.sameValue(Object.isFrozen(undefined), true);',
  sealedPrimitives:
    "assert.sameValue(Object.isSealed(true), true);\nvar s = Object.isSealed(undefined);\nassert.sameValue(s, true);",
  extensiblePrimitives:
    "assert.sameValue(Object.isExtensible(1.5), false);\nassert.sameValue(Object.isExtensible(null), false);\nvar x = Object.isExtensible('');\nassert.sameValue(x, false);",
  // A mutator of a primitive literal returns it.
  freezePrimitive: 'assert.sameValue(Object.freeze("abc"), "abc");\nassert.sameValue(Object.freeze(false), false);',
  sealPrimitive: "assert.sameValue(Object.seal(1.5), 1.5);",
  preventExtensionsPrimitive: "Object.preventExtensions(0);\nassert.sameValue(Object.preventExtensions(true), true);",
  literalMutatorBesideTest: "assert.sameValue(Object.freeze(7), 7);\nassert.sameValue(Object.isFrozen(7), true);",
};

const CHANGED: Record<string, string> = {
  mutatedIntrinsic: "Object.preventExtensions(Boolean);\nassert.sameValue(Object.isExtensible(Boolean), false);",
  nullishMutator: "assert.sameValue(Object.freeze(null), null);\nassert.sameValue(Object.seal(undefined), undefined);",
  dynamicOperand: "assert.sameValue(Object.isSealed(this), false);",
  reassignedStatic: "if (false) Object.isSealed = null;\nassert.sameValue(Object.isSealed(Array), false);",
  evalMutatorInFunction:
    'function setup() { eval("Object.preventExtensions(JSON)"); }\nsetup();\nassert.sameValue(Object.isExtensible(JSON), false);',
  evalMutator: 'eval("Object.seal(Date)");\nassert.sameValue(Object.isSealed(Date), true);',
  functionConstructorMutator:
    'Function("Object.preventExtensions(Math)")();\nassert.sameValue(Object.isExtensible(Math), false);',
  computedMutator: 'Object["pre" + "ventExtensions"](Boolean);\nassert.sameValue(Object.isExtensible(Boolean), false);',
  getOwnPropertyDescriptor:
    "var d = Object.getOwnPropertyDescriptor(Math, 'PI');\nassert.sameValue(d.writable, false);",
  keys: "assert.sameValue(Object.keys('ab').length, 2);",
  getPrototypeOf: "assert.sameValue(Object.getPrototypeOf(RangeError), Error);",
};

/** Scripts that replace `Object` or one of its functions, by every way there is. */
const REPLACED: Record<string, string> = {
  deletedStatic:
    'var r;\ntry { delete Object.isFrozen; r = Object.isFrozen(1); } catch (e) { r = "threw"; }\nassert.sameValue(r, "threw");',
  definePropertyOnObject:
    'Object.defineProperty(Object, "isSealed", { value: function () { return 7; } });\nassert.sameValue(Object.isSealed(Array), 7);',
  elementAssignedStatic:
    'Object["isExtensible"] = function () { return 7; };\nassert.sameValue(Object.isExtensible(Array), 7);',
  aliasAssignedStatic:
    "var o = Object;\no.isFrozen = function () { return 7; };\nassert.sameValue(Object.isFrozen(Array), 7);",
  parenthesizedTarget: "(Object).isFrozen = function () { return 7; };\nassert.sameValue(Object.isFrozen(1), 7);",
  globalThisObject:
    "globalThis.Object = { isFrozen: function () { return 7; } };\nassert.sameValue(Object.isFrozen(Array), 7);",
  thisObject: "this.Object = { isSealed: function () { return 7; } };\nassert.sameValue(Object.isSealed(Array), 7);",
  withObject:
    "with ({ Object: { isFrozen: function () { return 7; } } }) { assert.sameValue(Object.isFrozen(Array), 7); }",
  protoConstructorStatic:
    "Object.prototype.constructor.isFrozen = function () { return 7; };\nassert.sameValue(Object.isFrozen(1), 7);",
  literalConstructorStatic:
    "({}).constructor.isSealed = function () { return 7; };\nassert.sameValue(Object.isSealed(1), 7);",
  getPrototypeOfConstructorStatic:
    "Object.getPrototypeOf({}).constructor.isExtensible = function () { return 7; };\nassert.sameValue(Object.isExtensible(1), 7);",
  deleteThroughConstructor:
    'var r;\ntry { delete Object.prototype.constructor.isExtensible; r = Object.isExtensible(1); } catch (e) { r = "threw"; }\nassert.sameValue(r, "threw");',
  getterRoute:
    "var o = { get g() { ({}).constructor.isFrozen = function () { return 7; }; return 0; } };\no.g;\nassert.sameValue(Object.isFrozen(1), 7);",
  functionThroughConstructor:
    '[].constructor.constructor("Object.preventExtensions(Math)")();\nassert.sameValue(Object.isExtensible(Math), false);',
  reflectRoute: 'Reflect.set(Object, "isSealed", function () { return 7; });\nassert.sameValue(Object.isSealed(1), 7);',
  protoRoute:
    "({}).__proto__.constructor.isFrozen = function () { return 7; };\nassert.sameValue(Object.isFrozen(1), 7);",
  templateKeyConstructor:
    "({})[`constructor`].isFrozen = function () { return 7; };\nassert.sameValue(Object.isFrozen(1), 7);",
};

/** Scripts that change a built-in object which only `eval` or a value names. */
const UNSEEN: ReadonlySet<string> = new Set([
  "evalMutator",
  "computedMutator",
  "protoConstructorStatic",
  "literalConstructorStatic",
  "getPrototypeOfConstructorStatic",
  "deleteThroughConstructor",
  "getterRoute",
  "functionThroughConstructor",
  "protoRoute",
  "templateKeyConstructor",
]);

describe("#7106 frozen, sealed and extensible", () => {
  for (const [name, body] of Object.entries({ computedMutator: CHANGED.computedMutator!, ...REPLACED })) {
    it(`the fold refuses an \`Object\` that is not a static read: ${name}`, () => {
      expect(foldOfLastCall(body)).toBeUndefined();
    });
  }
  it("the fold admits the same call when every `Object` is a static read", () => {
    expect(foldOfLastCall("Object.isSealed(Array);")).toEqual({ kind: "answer", value: false });
  });
  it("the fold admits a `.constructor` read only as an identity or for its name (assert.throws)", () => {
    const observed = "if (e.constructor !== C) { n = e.constructor.name; }\nObject.isSealed(Array);";
    expect(foldOfLastCall(observed)).toEqual({ kind: "answer", value: false });
    expect(foldOfLastCall("var c = e.constructor;\nObject.isSealed(Array);")).toBeUndefined();
    expect(foldOfLastCall("e.constructor.name = 'x';\nObject.isSealed(Array);")).toBeUndefined();
  });
  it("a computed member key is outside the trust boundary: the fold still admits", () => {
    const computed = 'var k = "constr" + "uctor";\n({})[k].isFrozen = f;\nObject.isFrozen(1);';
    expect(foldOfLastCall(computed)).toEqual({ kind: "answer", value: true });
  });
  it("the fold refuses any call once dynamic code may run", () => {
    const call = ts.createSourceFile("t.js", "Object.isFrozen(1);", ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS)
      .statements[0] as ts.ExpressionStatement;
    const realm = { isAmbientBinding: () => true, dynamicCodeMayRun: true };
    expect(objectIntegrityCallFold(call.expression as ts.CallExpression, realm)).toBeUndefined();
  });
  it("answer as in Node for what no script changed", async () => {
    const names = Object.keys(UNCHANGED);
    const checks = names.map((name) => `(function () { ${UNCHANGED[name]} })();\nLOG(${JSON.stringify(name)});`);
    expect(await scriptLines(ASSERT + checks.join("\n"))).toEqual(names);
  });
  it("answer as in Node inside a function and for a parameter named `undefined`", async () => {
    const source = `function f() { return Object.isSealed(Error); }
      function g(undefined) { return Object.isFrozen(undefined); }
      LOG(f() + " " + g(5));`;
    expect(await scriptLines(source)).toEqual(["false true"]);
  });
  for (const [name, body] of Object.entries({ ...CHANGED, ...REPLACED })) {
    // #8896 gap: the program stops where it changes a built-in object that its text does not name for that.
    const test = UNSEEN.has(name) ? it.fails : it;
    test(`answer as in Node: ${name}`, async () => {
      expect(await scriptLines(`${ASSERT}${body}\nLOG("ok");`)).toEqual(["ok"]);
    });
  }
});
