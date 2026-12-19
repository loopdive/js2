// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7106 lever O — the six ES5 integrity statics fold where their answer is
// fixed at compile time: a test of a pristine intrinsic or of a primitive is a
// constant, a mutator of a primitive literal is that literal. Each body runs
// behind the original harness on both lanes and in node, so every claimed row
// is checked against the JS answer; the refused rows stay legacy and run.

import { runInNewContext } from "node:vm";

import { describe, expect, it } from "vitest";

import { objectIntegrityCallFold } from "../src/ir/objects/object-integrity.js";
import { buildImports } from "../src/runtime.js";
import { ts } from "../src/ts-api.js";
import { compileHarnessOn, moduleInit, runHarnessOn } from "./helpers/harness-module-init.js";
import { lane, TARGETS } from "./helpers/ambient-intrinsic-probe.js";

/** Run `body` in a fresh node realm against a two-method `assert`, so an expectation the test states is JS's own answer. */
function runInNode(body: string): void {
  const assert = Object.assign(
    (condition: unknown) => {
      if (condition !== true) throw new Error("assert failed");
    },
    {
      sameValue(actual: unknown, expected: unknown) {
        if (!Object.is(actual, expected)) throw new Error(`expected ${String(expected)}, got ${String(actual)}`);
      },
    },
  );
  runInNewContext(body, { assert });
}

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

const CLAIMED: Record<string, string> = {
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
  // A mutator of a primitive does not unsettle the intrinsic fold's realm.
  literalMutatorBesideTest: "assert.sameValue(Object.freeze(7), 7);\nassert.sameValue(Object.isFrozen(7), true);",
};

// Refused at selection; legacy runs them.
const REFUSED: Record<string, string> = {
  // A mutator named anywhere: no intrinsic is known pristine.
  mutatedIntrinsic: "Object.preventExtensions(Boolean);\nassert.sameValue(Object.isExtensible(Boolean), false);",
  // A mutator's nullish operand has no IR value without its consumer's hint.
  nullishMutator: "assert.sameValue(Object.freeze(null), null);\nassert.sameValue(Object.seal(undefined), undefined);",
  // An object that is no intrinsic keeps legacy's runtime arm.
  dynamicOperand: "assert.sameValue(Object.isSealed(this), false);",
  // A source that assigns the static (here never run) may replace the builtin.
  reassignedStatic: "if (false) Object.isSealed = null;\nassert.sameValue(Object.isSealed(Array), false);",
  // Review round 1: dynamic code the source scan cannot read.
  evalMutatorInFunction:
    'function setup() { eval("Object.preventExtensions(JSON)"); }\nsetup();\nassert.sameValue(Object.isExtensible(JSON), false);',
  evalMutator: 'eval("Object.seal(Date)");\nassert.sameValue(Object.isSealed(Date), true);',
  functionConstructorMutator:
    'Function("Object.preventExtensions(Math)")();\nassert.sameValue(Object.isExtensible(Math), false);',
  // An `Object` that is no static read (legacy answers it).
  computedMutator: 'Object["pre" + "ventExtensions"](Boolean);\nassert.sameValue(Object.isExtensible(Boolean), false);',
  // Out of scope for this lever: #7294's gOPD, and the statics with no fixed answer.
  getOwnPropertyDescriptor:
    "var d = Object.getOwnPropertyDescriptor(Math, 'PI');\nassert.sameValue(d.writable, false);",
  keys: "assert.sameValue(Object.keys('ab').length, 2);",
  getPrototypeOf: "assert.sameValue(Object.getPrototypeOf(RangeError), Error);",
};

/**
 * Review rounds 1 and 2: every `Object` must be a static read, and no
 * reflective route (`.constructor`, `getPrototypeOf`, `__proto__`, `Reflect`)
 * may reach it, or `Object` / a static may be replaced. The fold refuses each; legacy then answers wrongly, as on
 * main (identical outcome on base `cb64e11d5f`), so the run's assertion throws.
 */
const REFUSED_LEGACY_WRONG: Record<string, string> = {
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
  // Review round 2: routes to `Object` (or `Function`) that never spell it.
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
  // Review round 3: a template-literal key spells `constructor` too.
  templateKeyConstructor:
    "({})[`constructor`].isFrozen = function () { return 7; };\nassert.sameValue(Object.isFrozen(1), 7);",
};

describe("#7106 lever O: ES5 integrity statics with a fixed answer", () => {
  for (const [name, body] of Object.entries({ ...CLAIMED, ...REFUSED, ...REFUSED_LEGACY_WRONG })) {
    it(`node agrees with the stated answers: ${name}`, () => {
      runInNode(body);
    });
  }
  for (const [name, body] of Object.entries({ computedMutator: REFUSED.computedMutator!, ...REFUSED_LEGACY_WRONG })) {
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
  for (const target of TARGETS) {
    describe(lane(target), () => {
      for (const [name, body] of Object.entries(CLAIMED)) {
        it(`claims and runs: ${name}`, async () => {
          expect(await runHarnessOn(target, body)).toBe(true);
        });
      }
      it("claims and runs: a function unit", async () => {
        const body = "function f() { return Object.isSealed(Error); }\nassert.sameValue(f(), false);";
        runInNode(body);
        expect(await runHarnessOn(target, body, undefined, ["f"])).toBe(true);
      });
      it("keeps a shadowed `undefined` on legacy's runtime arm", async () => {
        const body = "function f(undefined) { return Object.isFrozen(undefined); }\nassert.sameValue(f(5), true);";
        runInNode(body);
        const result = await compileHarnessOn(target, body);
        expect(result.irOutcomes?.find((unit) => unit.displayName === "f")?.irBodyEmitted).not.toBe(true);
        await runHarnessOn(target, body);
      });
      for (const [name, body] of Object.entries(REFUSED)) {
        it(`stays legacy and runs: ${name}`, async () => {
          expect(await runHarnessOn(target, body)).toBe(false);
        });
      }
      for (const [name, body] of Object.entries(REFUSED_LEGACY_WRONG)) {
        it(`stays legacy, answering as main does: ${name}`, async () => {
          const result = await compileHarnessOn(target, body);
          expect(moduleInit(result)?.irBodyEmitted).toBe(false);
          const imports = target ? {} : buildImports(result.imports, {}, result.stringPool);
          const { instance } = await WebAssembly.instantiate(result.binary, imports as WebAssembly.Imports);
          expect(() => (instance.exports.__module_init as () => void)()).toThrow();
        });
      }
    });
  }
});
