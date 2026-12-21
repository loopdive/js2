// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it, vi } from "vitest";
import { compile, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it(
  "passes a borrowed method receiver through a super call",
  () =>
    agreesWithNode(
      `
var out = "";
class B { m(v) { return this.x + v; } }
class C extends B { m(v) { return super.m(v); } }
var other = {x: 4, m: C.prototype.m};
out += other.m(3);
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "uses the class constructor for static super",
  () =>
    agreesWithNode(
      `
var out = "";
class B { static m() { return this.x; } }
class C extends B { static read() { return super.m(); } }
C.x = 7; out += C.read();
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "uses the original receiver of a returned arrow",
  () =>
    agreesWithNode(
      `
var out = "";
class B { get x() { return this.y; } }
class C extends B { read() { return () => super.x; } }
var c = new C(); var read = c.read(); c.y = 12; out += read();
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "calls inherited setters and getters with the instance",
  () =>
    agreesWithNode(
      `
var out = "";
class B { set x(v) { this.y = v; } get x() { return this.y; } }
class C extends B { set z(v) { super.x = v; } get z() { return super.x; } }
var c = new C(); c.z = 8; out += c.z;
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "preserves generator self when a method needs its home",
  () =>
    agreesWithNode(
      `
var out = "";
class B { m() { return 12; } }
class C extends B { *values() { yield super.m(); } }
out += new C().values().next().value;
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "throws on failed writes in strict class code",
  () =>
    agreesWithNode(
      `
var out = "";
class B { get x() { return 1; } }
class C extends B { write() { super.x = 3; } }
try { new C().write(); } catch(e) { out += e instanceof TypeError; }
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "reads root methods through computed keys",
  () =>
    agreesWithNode(
      `
var out = "";
class C { read(k) { return super[k](); } }
out += new C().read("toString");
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "observes a replacement inherited method after borrowing the child method",
  () =>
    agreesWithNode(
      `
var out = "";
class B { m() { return this.x; } }
class C extends B { read() { return super.m(); } }
var other = {x: 4, read: C.prototype.read};
out += other.read();
B.prototype.m = function(){ return this.x + 5; };
out += other.read();
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it.each(["super.x++", "super.m(...xs)"])(
  "refuses %s before class emission",
  async (operation) => {
    const result = await compile(
      `class C { m(xs){ ${operation}; } } new C().m();`,
      runnerOptions(),
      undefined,
      "refuse",
    );
    expect(requiredPreparedEmission(result)).toBeUndefined();
    expect(result.errors.some(({ message }) => message.includes("unsupported class super reference"))).toBe(true);
  },
  180000,
);

it(
  "retains computed Function prototype methods on a static home",
  () =>
    agreesWithNode(
      `
var out = "";
class C { static f(k) { return super[k](null); } }
out += typeof C.f("bi" + "nd");
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "inherits static super in a nested computed method name",
  () =>
    agreesWithNode(
      `
var out = "";
class C { static f(k) { var o = { [(out += typeof super[k](null))]() {} }; } }
C.f("bi"+"nd");
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);
