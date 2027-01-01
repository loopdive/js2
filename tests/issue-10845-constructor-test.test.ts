// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { NATIVE_WRAPPER_CONSTRUCTORS, realmConstructorById } from "../src/ir/program/builtin-prototype-keys.js";
import { fixedPrototype } from "../src/ir/program/dynamic-realm-calls.js";
import { NO_OBJECTS } from "../src/ir/program/dynamic-value-kinds.js";
import {
  NATIVE_REALM_CATALOG,
  modelledRow,
  realmIntrinsicSelector,
} from "../src/runtime/contracts/native-realm-catalog.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("every folded prototype names the held immutable own property", () => {
  const objects = { ...NO_OBJECTS, wrappers: new Set(NATIVE_WRAPPER_CONSTRUCTORS) };
  const folded: string[] = [];
  for (const row of NATIVE_REALM_CATALOG.intrinsics) {
    const id = fixedPrototype(realmConstructorById(row.id), objects);
    if (!id) continue;
    const property = modelledRow(row).properties.find(({ key }) => key.kind === "string" && key.value === "prototype");
    expect(property, row.id).toMatchObject({
      kind: "data",
      writable: false,
      configurable: false,
      value: { kind: "intrinsic", id },
    });
    expect(realmIntrinsicSelector(id), id).toBeGreaterThanOrEqual(0);
    folded.push(row.id);
  }
  expect(folded).toEqual(expect.arrayContaining(["%Promise%", "%Map%", "%Set%", "%String%"]));
  expect(fixedPrototype(realmConstructorById("%String%"), NO_OBJECTS)).toBeUndefined();
});

it.each([
  [
    "a method defined through an indirect symbol key handles primitive instances",
    `var s = Symbol(), key = s.constructor["hasIn" + "stance"];
     Object.defineProperty(Promise, key, { value: function(v) { return v === 7; } });
     var out = "" + (7 instanceof Promise) + ":" + (8 instanceof Promise);`,
  ],
  [
    "direct constructors keep their prototype identity while instance links and user prototypes can change",
    `function accepts(v) { return v instanceof Promise; }
     function test(Promise, v) { return v instanceof Promise; }
     function C() {}
     var v = Object.create(Promise.prototype), user = new C(), bound = C.bind(null);
     var out = "" + accepts(v) + ":" + accepts(null);
     out += ":" + Reflect.defineProperty(Promise, "prototype", { value: {} }) + ":" + accepts(v);
     Object.setPrototypeOf(v, null);
     out += ":" + accepts(v) + ":" + test(C, user) + ":" + test(bound, user);
     C.prototype = {};
     out += ":" + test(C, user) + ":" + test(bound, user) + ":" + test(C, new C());`,
  ],
  [
    "one instanceof site observes getter order, replacement, non-callable handlers and deletion",
    `function accepts(v) { return v instanceof Promise; }
     var key = Symbol.hasInstance, log = "";
     var v = new Proxy({}, { getPrototypeOf: function() { log += "p"; return Promise.prototype; } });
     Object.defineProperty(Promise, key, { configurable: true, get: function() {
       log += this === Promise ? "g" : "!";
       return function(x) { log += this === Promise ? "c" : "!"; return x === 7; };
     } });
     var out = "" + accepts(7) + ":" + accepts(v) + ":" + log;
     Object.defineProperty(Promise, key, { configurable: true, value: 1 });
     try { accepts(0); out += ":miss"; } catch (e) { out += ":" + (e instanceof TypeError); }
     Object.defineProperty(Promise, key, { configurable: true, value: null });
     out += ":" + accepts(v) + ":" + log;
     Object.defineProperty(Promise, key, { configurable: true, get: function() { throw "stop"; } });
     try { accepts(v); out += ":miss"; } catch (e) { out += ":" + e + ":" + log; }
     out += ":" + (delete Promise[key]) + ":" + accepts(v) + ":" + accepts(7) + ":" + log;`,
  ],
])("%s", async (_, source) => {
  await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
});
