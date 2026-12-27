// #5366 — `this.field = options.value ?? new Default()` must keep the
// caller-supplied value.
//
// MECHANISM. `compileNullishCoalescing` joined the two arms by taking the RIGHT
// arm's wasm type outright (`unifiedType = rType`). The left arm was then run
// through `coerceType(lhs → rhs)`, and an unproven reference narrowing there is
// lowered as a GUARDED downcast — `ref.test $Default`, else `ref.null`. So a
// left value of some OTHER class did not trap: it silently became `null`.
//
// hono is the canonical shape:
//   this.router = options.router ?? new SmartRouter({ routers: [...] })
// `new Hono()` (the default arm, an actual SmartRouter) worked, and
// `new Hono({ router: new RegExpRouter() })` read back `app.router === null`.
// `&&`/`||` have always joined a non-numeric mismatch at externref, and the
// conditional operator joins two internal refs at their nearest declared common
// ancestor; `??` was the outlier. `nullish-join-carrier.ts` gives it the same
// discipline.
//
// Counts, measured on this branch 2026-09-12, 19 rows x 3 lanes:
//   parent  single 4 wrong / multi 4 / linked 5 = 13
//   fix     single 0 wrong / multi 0 / linked 2 = 2
// Parent's wrong rows are optionRouter "null", optionRouterIdentity
// "different", optionRouterThroughField "null" in every lane, plus
// nullishShortCircuits "THREW: dereferencing a null pointer" in the two
// single-unit lanes. The 2 that remained were the linked lane's
// baseObjectAssign / otherOptionKey — a separate cross-module defect, closed as
// #6426 (2026-09-13), so all three lanes now assert the same table.
// Every other row is an anti-vacuity control that
// already passed on the parent: the default arm, a same-class option, a
// post-construction store, and the primitive-default `??` shapes.

import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#5366 `??` joins on a carrier that holds both arms", () => {
  itAnswersAsNode([
    [
      "single module",
      `export class RegExpRouter {
  constructor() { this.name = "RegExpRouter"; this.patterns = []; }
  add(m, p) { this.patterns.push(m + " " + p); return this.patterns.length; }
}
export class SmartRouter {
  constructor(init) {
    this.name = "SmartRouter";
    this.routers = (init && init.routers) || [];
    this.activeRouter = null;
  }
  add(m, p) { return this.routers.length; }
  pick() { return this.routers.length; }
}
export class Base {
  router;
  getPath;
  constructor(options = {}) {
    const { strict, ...optionsWithoutStrict } = options;
    Object.assign(this, optionsWithoutStrict);
  }
}
export class App extends Base {
  constructor(options = {}) {
    super(options);
    this.router = options.router ?? new SmartRouter({ routers: [new RegExpRouter()] });
  }
}


const nameOf = (v) => (v === null || v === undefined ? String(v) : String(v.name));

// --- THE BUG -------------------------------------------------------------
// A class the default arm knows nothing about, handed in through the options
// object. On the parent this read back "null".
export function optionRouter() { return nameOf(new App({ router: new RegExpRouter() }).router); }
// The very same object must come back, not a copy or a null.
export function optionRouterIdentity() {
  const r = new RegExpRouter();
  return new App({ router: r }).router === r ? "same" : "different";
}
// The stored value must still be usable as the object it is.
export function optionRouterThroughField() {
  const app = new App({ router: new RegExpRouter() });
  if (app.router === null || app.router === undefined) return "null";
  app.router.add("GET", "/x");
  return app.router.name + ":" + app.router.patterns.length;
}

// --- ANTI-VACUITY CONTROLS (all correct on the parent) --------------------
// The default arm: the right operand's own type, so no downcast was involved.
export function defaultRouter() { return nameOf(new App().router); }
export function defaultRouterUsable() { const a = new App(); return a.router.name + ":" + a.router.pick(); }
// An option whose class IS the default arm's class: the guarded cast succeeded.
export function sameClassOption() {
  return nameOf(new App({ router: new SmartRouter({ routers: [] }) }).router);
}
// No \`??\` in sight — the base class's own copy of the same value.
export function baseObjectAssign() { return nameOf(new Base({ router: new RegExpRouter() }).router); }
// A plain store after construction, also without \`??\`.
export function postConstructionStore() {
  const app = new App();
  app.router = new RegExpRouter();
  return nameOf(app.router);
}
// Another option key flows through the same \`Object.assign\`.
export function otherOptionKey() { return typeof new App({ getPath: (r) => "/p" }).getPath; }

// --- \`??\` SHAPES THAT MUST NOT MOVE --------------------------------------
export function nullishNumberDefault() { const o = {}; return (o.n ?? 5) + 1; }
export function nullishNumberPresent() { const o = { n: 2 }; return (o.n ?? 5) + 1; }
export function nullishStringDefault() { const o = {}; return (o.s ?? "fallback") + "!"; }
export function nullishStringPresent() { const o = { s: "given" }; return (o.s ?? "fallback") + "!"; }
export function nullishZeroIsKept() { const o = { n: 0 }; return o.n ?? 7; }
export function nullishEmptyStringIsKept() { const o = { s: "" }; return (o.s ?? "x") + "|"; }
export function nullishArrayDefault() { const o = {}; return (o.list ?? [1, 2, 3]).length; }
export function nullishArrayPresent() { const o = { list: [1] }; return (o.list ?? [1, 2, 3]).length; }
export function nullishObjectDefault() { return nameOf(undefined ?? new SmartRouter({ routers: [] })); }
// The right operand is evaluated ONLY when the left is nullish.
export function nullishShortCircuits() {
  let n = 0;
  const bump = () => { n++; return new SmartRouter({ routers: [] }); };
  const o = { router: new RegExpRouter() };
  const picked = o.router ?? bump();
  return nameOf(picked) + ":" + n;
}`,
      {
        optionRouter: [],
        optionRouterIdentity: [],
        optionRouterThroughField: [],
        defaultRouter: [],
        defaultRouterUsable: [],
        sameClassOption: [],
        baseObjectAssign: [],
        postConstructionStore: [],
        otherOptionKey: [],
        nullishNumberDefault: [],
        nullishNumberPresent: [],
        nullishStringDefault: [],
        nullishStringPresent: [],
        nullishZeroIsKept: [],
        nullishEmptyStringIsKept: [],
        nullishArrayDefault: [],
        nullishArrayPresent: [],
        nullishObjectDefault: [],
        nullishShortCircuits: [],
      },
    ],
    [
      "two untyped .js modules in one compilation unit",
      {
        "/main.js": `import { RegExpRouter, SmartRouter, Base, App } from "./lib";

const nameOf = (v) => (v === null || v === undefined ? String(v) : String(v.name));

// --- THE BUG -------------------------------------------------------------
// A class the default arm knows nothing about, handed in through the options
// object. On the parent this read back "null".
export function optionRouter() { return nameOf(new App({ router: new RegExpRouter() }).router); }
// The very same object must come back, not a copy or a null.
export function optionRouterIdentity() {
  const r = new RegExpRouter();
  return new App({ router: r }).router === r ? "same" : "different";
}
// The stored value must still be usable as the object it is.
export function optionRouterThroughField() {
  const app = new App({ router: new RegExpRouter() });
  if (app.router === null || app.router === undefined) return "null";
  app.router.add("GET", "/x");
  return app.router.name + ":" + app.router.patterns.length;
}

// --- ANTI-VACUITY CONTROLS (all correct on the parent) --------------------
// The default arm: the right operand's own type, so no downcast was involved.
export function defaultRouter() { return nameOf(new App().router); }
export function defaultRouterUsable() { const a = new App(); return a.router.name + ":" + a.router.pick(); }
// An option whose class IS the default arm's class: the guarded cast succeeded.
export function sameClassOption() {
  return nameOf(new App({ router: new SmartRouter({ routers: [] }) }).router);
}
// No \`??\` in sight — the base class's own copy of the same value.
export function baseObjectAssign() { return nameOf(new Base({ router: new RegExpRouter() }).router); }
// A plain store after construction, also without \`??\`.
export function postConstructionStore() {
  const app = new App();
  app.router = new RegExpRouter();
  return nameOf(app.router);
}
// Another option key flows through the same \`Object.assign\`.
export function otherOptionKey() { return typeof new App({ getPath: (r) => "/p" }).getPath; }

// --- \`??\` SHAPES THAT MUST NOT MOVE --------------------------------------
export function nullishNumberDefault() { const o = {}; return (o.n ?? 5) + 1; }
export function nullishNumberPresent() { const o = { n: 2 }; return (o.n ?? 5) + 1; }
export function nullishStringDefault() { const o = {}; return (o.s ?? "fallback") + "!"; }
export function nullishStringPresent() { const o = { s: "given" }; return (o.s ?? "fallback") + "!"; }
export function nullishZeroIsKept() { const o = { n: 0 }; return o.n ?? 7; }
export function nullishEmptyStringIsKept() { const o = { s: "" }; return (o.s ?? "x") + "|"; }
export function nullishArrayDefault() { const o = {}; return (o.list ?? [1, 2, 3]).length; }
export function nullishArrayPresent() { const o = { list: [1] }; return (o.list ?? [1, 2, 3]).length; }
export function nullishObjectDefault() { return nameOf(undefined ?? new SmartRouter({ routers: [] })); }
// The right operand is evaluated ONLY when the left is nullish.
export function nullishShortCircuits() {
  let n = 0;
  const bump = () => { n++; return new SmartRouter({ routers: [] }); };
  const o = { router: new RegExpRouter() };
  const picked = o.router ?? bump();
  return nameOf(picked) + ":" + n;
}`,
        "/lib.js": `export class RegExpRouter {
  constructor() { this.name = "RegExpRouter"; this.patterns = []; }
  add(m, p) { this.patterns.push(m + " " + p); return this.patterns.length; }
}
export class SmartRouter {
  constructor(init) {
    this.name = "SmartRouter";
    this.routers = (init && init.routers) || [];
    this.activeRouter = null;
  }
  add(m, p) { return this.routers.length; }
  pick() { return this.routers.length; }
}
export class Base {
  router;
  getPath;
  constructor(options = {}) {
    const { strict, ...optionsWithoutStrict } = options;
    Object.assign(this, optionsWithoutStrict);
  }
}
export class App extends Base {
  constructor(options = {}) {
    super(options);
    this.router = options.router ?? new SmartRouter({ routers: [new RegExpRouter()] });
  }
}`,
      },
      {
        optionRouter: [],
        optionRouterIdentity: [],
        optionRouterThroughField: [],
        defaultRouter: [],
        defaultRouterUsable: [],
        sameClassOption: [],
        baseObjectAssign: [],
        postConstructionStore: [],
        otherOptionKey: [],
        nullishNumberDefault: [],
        nullishNumberPresent: [],
        nullishStringDefault: [],
        nullishStringPresent: [],
        nullishZeroIsKept: [],
        nullishEmptyStringIsKept: [],
        nullishArrayDefault: [],
        nullishArrayPresent: [],
        nullishObjectDefault: [],
        nullishShortCircuits: [],
      },
    ],
  ]);
});
