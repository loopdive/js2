// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #4618: same-named nested class DECLARATIONS in different scopes silently
// shared ONE compiled identity — collection is name-keyed and the structMap
// guard no-oped the duplicate, so react's per-test `class Foo extends
// React.Component { … }` re-declarations all bound to the FIRST test's
// compiled class (methods answered the first declaration's bodies).
// Duplicates now get the same per-site synthetic identity class EXPRESSIONS
// use, resolved by declaration node (checker identity), with the scoped
// class VALUE bound to a same-named local at the declaration statement.
// Also fixed en route: `class Component extends React.Component` no longer
// trips the §15.7.1 own-name TDZ check on the property NAME.

import { describe, expect, it } from "vitest";

import { compile, instantiateWithRuntime } from "./equivalence/standalone-helpers.js";

async function run(source: string) {
  const result = await compile(source, {
    testRuntime: true,
    fileName: "issue-4618-scoped-classes.ts",
    skipSemanticDiagnostics: true,
  });
  expect(result.success).toBe(true);
  const instance = await instantiateWithRuntime(result);
  return instance.exports as Record<string, any> as Record<string, (...args: unknown[]) => unknown>;
}

describe("#4618 same-named nested classes are scoped per declaration", () => {
  it("each function's class answers its OWN method bodies", async () => {
    const exp = await run(`
      export function a(): any {
        class Foo { tag(): any { return "A"; } }
        return new Foo().tag();
      }
      export function b(): any {
        class Foo { tag(): any { return "B"; } }
        return new Foo().tag();
      }`);
    expect(exp.a!()).toBe("A");
    expect(exp.b!()).toBe("B");
  });

  it("a TOP-LEVEL function read as a value is not vetoed by a same-named nested class", async () => {
    // (#4618) The funcref-as-value arm's classSet veto is name-keyed, so a
    // nested `class Component` in ANY function vetoed value reads of the
    // module-level `function Component` — react's own
    // `exports.Component = Component` stored null under per-test class
    // declarations, so `React.Component` (and every class-component
    // detection) read back null. With no nested funcMap owner, a checker
    // resolution to a top-level FunctionDeclaration now lifts the veto.
    const exp = await run(`
      function Component(this: any, props: any): any { (this as any).props = props; }
      var exportsObj: any = {};
      exportsObj.Component = Component;
      export function other(): any {
        class Component { m(): any { return 1; } }
        return new Component().m();
      }
      export function t(): any {
        const v: any = exportsObj.Component;
        return v == null ? "NULL" : typeof v;
      }`);
    expect(exp.t!()).toBe("function");
    expect(exp.other!()).toBe(1);
  });

  // standalone gap #8076: `F.prototype` writes on a top-level function are not seen by dynamic reads when a same-named class exists
  it.fails("F.prototype writes/reads on a top-level function are not hijacked by a same-named class", async () => {
    // (#4618) `.prototype` dispatch is display-name keyed: with a nested
    // `class F` anywhere in the module, `F.prototype` on the TOP-LEVEL
    // `function F` routed into the CLASS's proto singleton — the write
    // `F.prototype.mark = 1` landed in the class store while dynamic reads
    // (`obj.F.prototype.mark`) used the fn sidecar. react's
    // `Component.prototype.isReactComponent = {}` split the same way, so
    // react-dom never detected compiled class components. The class arms now
    // yield when the receiver checker-resolves to a function-like decl.
    const exp = await run(`
      function F(this: any): any {}
      (F as any).prototype.mark = 1;
      var obj: any = {};
      obj.F = F;
      export function other(): any {
        class F { m(): any { return 1; } }
        return new F().m();
      }
      export function t(): any {
        return String((F as any).prototype.mark) + "|" + String(obj.F.prototype.mark) + "|" + String(obj.F === F);
      }`);
    expect(exp.t!()).toBe("1|1|true");
    expect(exp.other!()).toBe(1);
  });

  it("a class named after its parent's property does not false-trip the TDZ check", async () => {
    const exp = await run(`
      const NS: any = { Component: function (this: any) {} };
      export function t(): any {
        class Component extends NS.Component {
          tag(): any { return "ok"; }
        }
        return new Component().tag();
      }
      export function t2(): any {
        class Component extends NS.Component {
          tag(): any { return "ok2"; }
        }
        return new Component().tag();
      }`);
    expect(exp.t!()).toBe("ok");
    expect(exp.t2!()).toBe("ok2");
  });
});
