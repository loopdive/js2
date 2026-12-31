// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { finalIr } from "../scripts/annotate-ir.mts";
import { functionContents } from "../src/ir/analysis/function-contents.js";
import { irOrdinaryObjectCallableDeclaration } from "../src/ir/runtime/ordinary-object-callables.js";
import { withForcedMisses } from "../src/shared/contracts/forced-misses.js";
import { type Backend, buildNumberProgram, expectedNumber } from "./helpers/number-programs.js";
import { check, POINT } from "./helpers/sealed-programs.js";

const compare = `
function tag(x) {
  return (typeof x === "object" ? 1 : 0) + ("object" !== typeof x ? 2 : 0);
}`;
const mixed =
  compare +
  `
export function run() {
  const values = [null, {}, [], true, 1, undefined, "s", tag, new Number(3), Object.create(null)];
  let n = 0;
  for (let i=0; i<values.length; i++) n=3*n+tag(values[i]);
  return n;
}`;
const fixed =
  compare +
  `
export function run() {
  const packed = [1, 2, 3], doubles = [1.25, 3.5], refs = ["a","b"];
  const list = [];
  list.push("x");
  return tag(packed)+3*tag(doubles)+9*tag(refs)+27*tag(list)+81*tag(packed[1])+243*tag(false)+729*tag(tag)+2187*tag("y")+6561*tag(undefined)+19683*tag(null)+59049*tag({});
}`;
const proxies =
  compare +
  `
export function run() {
  const o = Proxy.revocable({}, {});
  const f = Proxy.revocable(tag, {});
  const nested = new Proxy(f.proxy,{});
  const first = tag(o.proxy) + 3*tag(nested);
  o.revoke();
  f.revoke();
  return 9*first + tag(o.proxy) + 3*tag(nested);
}`;

describe.each<Backend>(["wasmgc", "linear"])("#10597 typeof object on %s", (backend) => {
  it("uses the realm test only on the direct path", () => {
    const arrays = finalIr("arrays.js", fixed, backend).ir.functions.find((fn) => fn.name === "tag");
    const targets = functionContents(arrays!)
      .ofKind("class.instanceof")
      .map((test) => test.targetShape);
    expect(targets.some((shape) => shape.className === "SealedInstance")).toBe(true);
    expect(new Set(targets.filter((shape) => shape.elements).map((shape) => shape.classId)).size).toBe(3);
    const hasProbe = () =>
      finalIr("mixed.js", mixed, backend).ir.functions.some(
        (fn) =>
          fn.name.startsWith("tag") &&
          functionContents(fn)
            .ofKind("call")
            .some((c) => irOrdinaryObjectCallableDeclaration(c.target)?.feature === "js.object.is-ordinary-carrier"),
      );
    expect(hasProbe()).toBe(true);
    expect(withForcedMisses({ every: 1, first: 0 }, hasProbe)).toBe(false);
  });

  it.each([
    ["mixed values", mixed],
    ["array representations", fixed],
    ["revoked proxies", proxies],
  ] as const)("%s", async (_, source) => {
    expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
  });
});

it("#10597 keeps sealed structs on the object path alongside primitives", async () => {
  await check(
    `${POINT}${compare}
  function Q(x, y) { this.x = x; this.y = y; }
  Q.prototype.who = function () { return "Q"; };
  function id(x) { return x; }
  function test() {
    var p = new P(1,2), q = new Q(3,4);
    return p.who()+q.who()+tag(id(p))+tag(id(false))+tag(id(q))+tag(id(null));
  }`,
    ["P", "Q"],
  );
});
