// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { watFunction } from "./helpers/wat-functions.js";

const head = `
var out = "";
function list() {
  var kinds = ""; for (var i = 0; i < arguments.length; i++) kinds += typeof arguments[i] + (arguments[i] === null);
  return JSON.stringify(Array.prototype.slice.call(arguments)) + kinds;
}
function show(value) { out += value + ";"; }
`;

const programs: Record<string, string> = {
  "arrays of every shape": `${head}
var long = []; for (var i = 0; i < 40; i++) long.push(i * 1.5);
var shifted = [1, 2, 3, 4]; shifted.shift(); shifted.length = 2;
var longer = [1, 2]; longer.length = 4;
var filled = new Array(4); for (var i = 3; i >= 0; i--) filled[i] = "f" + i;
var frozen = Object.freeze([1, { a: 1 }, null, undefined]);
class List extends Array {}
var all = [[], [1], ["a", {}, [2]], long, shifted, longer, [1, , 3], filled, frozen, List.from([7, 8]), new Array(3),
  { length: 2, 0: "x", 1: "y" }, { length: "2.9", 1: 1 }, new Uint8Array([3, 4, 300]), [1, 2, 3].concat([4])];
for (var a of all) { show(list.apply(null, a)); show(Reflect.apply(list, null, a)); }
show(String.fromCharCode.apply(null, [104, 105])); show(Math.max.apply(Math, long));
show([0].concat.apply([1], [[2, 3], 4, [5]])); show(list.apply(null)); show(list.apply(null, null));
(function () { show(list.apply(this, arguments)); })(1, "b", null);`,
  "code that runs while the list is read": `${head}
var holes = [1, , 3];
Object.defineProperty(Array.prototype, 1, { get: function () { out += "hole"; return "from prototype"; }, configurable: true });
show(list.apply(null, holes)); show(list.apply(null, [1, 2]));
delete Array.prototype[1];
var getter = [1, 2, 3];
Object.defineProperty(getter, 0, { get: function () { getter.length = 1; return "got"; } });
show(list.apply(null, getter));
var short = [1, 2, 3];
Object.defineProperty(short, "extra", { value: 1 });
show(list.apply(null, short));`,
  "the array and the arguments are apart": `${head}
var shared = [1, 2, 3];
function change(a) { arguments[0] = "changed"; a = a + "!"; shared[1] = "later"; shared.push(4); return list.apply(null, arguments); }
show(change.apply(null, shared)); show(shared);
function keep(...rest) { rest.push(9); return rest; }
var kept = keep.apply(null, shared); shared[0] = 0; show(kept); show(shared);
var bound = list.bind.apply(list, [null, "b"]); show(bound(2)); shared.length = 0; show(kept.length);
function Pair(a, b) { this.a = a; this.b = b; }
show(JSON.stringify(Reflect.construct(Pair, kept)));
show(list(0, ...shared, ...[1, undefined, null])); show("a1b2".replace(/([a-z])(\\d)(x)?/g, function () { return list.apply(null, arguments); }));
for (var bad of [1, "ab", true]) try { list.apply(null, bad); } catch (e) { show(e.name); }`,
};

describe("#10021 argument lists from arrays", () => {
  for (const backend of ["wasmgc", "linear"] as const)
    for (const [name, source] of Object.entries(programs))
      it(`${name} (${backend})`, async () => {
        await agreesWithNode(source, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
      });

  it("copies the elements of a dense array at once", async () => {
    const { wat, errors } = await compileAfterRpc(programs["arrays of every shape"]!, {
      ...runnerOptions(),
      emitWat: true,
    });
    expect(errors.filter((e) => e.severity !== "warning")).toEqual([]);
    expect(watFunction(wat!, "__builtin_argument_list")).toContain("array.copy");
  });
});
