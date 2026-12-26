// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9341) Auto-accessors on the Prepared path. Node does not parse `accessor`, so each program is compared with the
// members that the proposal says it stands for.
import { expect, it } from "vitest";
import { autoAccessorEdits } from "../src/ir/classes/auto-accessor-text.js";
import { applyEdits } from "../src/shared/written-over-source.js";
import { analyzeSource } from "../src/checker/index.js";
import { checkerOracleOf } from "../src/checker/oracle.js";
import { preparedLines } from "./helpers/prepared-print-agreement.js";

const written = (source: string): string => {
  const { sourceFile, checker } = analyzeSource(source, "test.js");
  return applyEdits(source, autoAccessorEdits(sourceFile, checkerOracleOf(checker)));
};

it("#9341 an auto-accessor is a getter and a setter over a private field", async () => {
  const lines = await preparedLines(`
    class C {
      accessor x = 1
      static accessor s = 2; accessor #p = eval("3"); accessor "k y"; accessor \\u{6F} = [1];
      q() { this.#p++; return this.#p; }
    }
    class D extends C {}
    const c = new C(); c.x++; C.s = 5;
    print([c.x, C.s, c.q(), c["k y"], c.o.length, Object.keys(c).length].join());
    const { get, set, enumerable } = Object.getOwnPropertyDescriptor(C.prototype, "x");
    print([get.name, set.name, enumerable, get.call(new D())].join());
    try { D.s; } catch (e) { print(e instanceof TypeError); }
    print(String(C).includes("accessor x = 1"));
    print([get, set].every((f) => String(f).includes("[native code]")));`);
  expect(lines).toEqual(["2,5,4,,1,0", "get x,set x,false,1", "true", "true", "true"]);
});

it("#9341 serves an auto-accessor in a program that may replace `eval`", async () => {
  const lines = await preparedLines(`
    function put(o, k, v) { o[k] = v; }
    class C { accessor x = 1; }
    put(globalThis, "a" + new C().x, 1);
    print(new C().x);`);
  expect(lines).toEqual(["1"]);
});

it("#9341 leaves the members that it does not serve", () => {
  for (const member of [
    "@dec accessor x;",
    "abstract accessor x;",
    "override accessor x = 1;",
    "static accessor 'constructor' = 7;",
    "accessor [key()] = 1;",
    "accessor x = () => {};",
    "accessor = 1;",
    "accessor() {}",
  ])
    expect(written(`class C { ${member} }`)).toBe(`class C { ${member} }`);
});
