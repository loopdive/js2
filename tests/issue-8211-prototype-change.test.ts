// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it(
  "changes live prototype chains and rejects invalid mutations in specification order",
  () =>
    agreesWithNode(
      `
var out = "", a = {}, b = { v: 1 }, c = { v: 2 }, child = Object.create(a);
var change = Object.setPrototypeOf;
function read() { return child.v; }
out += typeof read();
out += change(a, b) === a;
out += read();
Object.setPrototypeOf(a, c);
out += read();
try { change(c, child); } catch (e) { out += e.name; }
try { change(a, a); } catch (e) { out += e.name; }
out += read();
change(a, null);
out += typeof read();
out += Object.getPrototypeOf(a) === null;
Object.preventExtensions(a);
out += change(a, null) === a;
try { change(a, b); } catch (e) { out += e.name; }
out += change(Object.prototype, null) === Object.prototype;
try { change(Object.prototype, {}); } catch (e) { out += e.name; }
out += change(42, b);
try { change(42, 0); } catch (e) { out += e.name; }
try { change(null, c); } catch (e) { out += e.name; }
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "distinguishes proxy trap failure from a successful change and checks the target after the trap",
  () =>
    agreesWithNode(
      `
var out = "", a = {}, b = {}, calls = 0;
var handler = { setPrototypeOf: function (target, proto) {
  calls++;
  out += this === handler;
  out += target === a;
  out += proto === b;
  return false;
} };
var p = new Proxy(a, handler);
try { Object.setPrototypeOf(p, 0); } catch (e) { out += e.name; }
out += calls;
out += Reflect.setPrototypeOf(p, b);
try { Object.setPrototypeOf(p, b); } catch (e) { out += e.name; }
out += calls;
var f = new Proxy(a, {});
out += Object.setPrototypeOf(f, b) === f;
out += Object.getPrototypeOf(a) === b;
var trap = new Proxy(a, {setPrototypeOf: function(t, v) { Object.preventExtensions(t); return true; }});
out += Reflect.setPrototypeOf(trap, b);
try { Reflect.setPrototypeOf(trap, null); } catch (e) { out += e.name; }
out += Reflect.setPrototypeOf(a, null);
try { Reflect.setPrototypeOf(1, {}); } catch (e) { out += e.name; }
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "observes a removed array iterator after prototype replacement",
  () =>
    agreesWithNode(
      `
var out = "", a = [1];
Object.setPrototypeOf(a, {});
try { for (var x of a) { out += x; } } catch (e) { out += e.name; }
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "invalidates inherited misses after deleting an own property and replacing the prototype",
  () =>
    agreesWithNode(
      `
var out = "", parent = { x: 1 }, child = Object.create(parent), calls = 0;
child.v = 7;
function read(o) { return o.x; }
out += read(child);
delete parent.x;
out += typeof read(child);
Object.setPrototypeOf(parent, { get x() { calls++; return this.v; } });
out += read(child);
out += calls;
Object.setPrototypeOf(parent, null);
out += typeof read(child);
out += calls;
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);
