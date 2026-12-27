// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The setters of %IteratorPrototype%'s `constructor` and @@toStringTag (SetterThatIgnoresPrototypeProperties) on the
// Prepared path.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const program = (
  key: string,
) => `var P = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())), key = ${key};
function kind(f) { try { return String(f()); } catch (e) { return e instanceof TypeError ? "TypeError" : "other"; } }
var set = Object.getOwnPropertyDescriptor(Iterator.prototype, key).set, sentinel = {};
var refused = [undefined, null, true, P].map(function (o) { return kind(function () { return set.call(o, ""); }); });
var assigned = kind(function () { "use strict"; P[key] = ""; });
var heir = Object.create(P); Object.freeze(P); heir[key] = sentinel;
var own = Object.getOwnPropertyDescriptor(heir, key), o = {}; o[key] = "a"; set.call(o, sentinel);
`;
const OUT = `var out = [refused, assigned, own.value === sentinel, own.writable, own.enumerable, own.configurable,
  o[key] === sentinel, Iterator.prototype.constructor === Iterator, Iterator.prototype[Symbol.toStringTag]].join();`;

it.each(["'constructor'", "Symbol.toStringTag"])(
  "%s: a TypeError at home and for a primitive, else a property of the receiver's own",
  { timeout: 60_000 },
  (key) => agreesWithNode(program(key) + OUT, false, runnerOptions()),
);

// The realm leaves `flat` out, which a freeze makes read-only: the write may not create a property.
const write = "function key(a, b) { return a + b; } var list = [], heir = Object.create(Array.prototype);";
it.each([`list[key("fl", "at")] = 1;`, `(function () { "use strict"; heir[key("fl", "at")] = 1; })();`])(
  "a frozen Array.prototype stops an inherited write of a key it leaves out: %s",
  { timeout: 60_000 },
  (body) =>
    agreesWithNode(
      `${write} Object.freeze(Array.prototype); var out = "written"; try { ${body} } catch (e) { out = e.name; }
out += [Object.keys(list), Object.keys(heir)].join();`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
);
it("any other key, and the same key past an extensible prototype, is written", { timeout: 60_000 }, () =>
  agreesWithNode(
    `${write} list[key("fl", "at")] = 1; Object.freeze(Array.prototype); heir[key("ot", "her")] = 2;
var out = [list.flat, Object.keys(list), heir.other, Object.keys(heir)].join();`,
    true,
    runnerOptions(),
    freshRealmOut,
  ),
);
