// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9856 — Object.prototype has a key `__proto__`. A copy of all its own keys to another object calls that accessor's
// setter, although no text of the program spells the key.
import { expect, it } from "vitest";
import { runOnIrPath } from "./helpers/ir-path-program.js";

const SLOW = 300_000;
const prints = async (source: string, printed: string) =>
  expect(await runOnIrPath(source)).toEqual({ printed: `${printed}\n`, errors: [] });

it.concurrent(
  "Object.assign of the root's descriptors sets the prototype",
  () =>
    prints(
      `const descriptors: any = Object.getOwnPropertyDescriptors(Object.getPrototypeOf({}));
       const copy: any = Object.assign({}, descriptors);
       console.log(typeof copy.toString, Object.hasOwn(copy, "valueOf"), typeof copy.get, typeof copy.set);`,
      "object true function function",
    ),
  SLOW,
);

it.concurrent(
  "a loop over Reflect.ownKeys sets the prototype",
  () =>
    prints(
      `const copy: any = {};
       for (const key of Reflect.ownKeys(Object.prototype)) copy[key] = { inherited: 5 };
       console.log(copy.inherited, Object.hasOwn(copy, "inherited"), Object.keys(copy).length);`,
      "5 false 11",
    ),
  SLOW,
);

it.concurrent(
  "a read of every key, and a root that only a copied method answers",
  () =>
    prints(
      `const copyProps = (src: any, prefix: string, dest: any) => {
         for (const key of Reflect.ownKeys(src))
           if (typeof key === "string") dest[prefix + key[0].toUpperCase() + key.slice(1)] = src[key];
       };
       const primordials: any = {};
       copyProps(Reflect, "Reflect", primordials);
       const { ReflectGetPrototypeOf, ReflectOwnKeys } = primordials;
       const root = ReflectGetPrototypeOf({});
       const copy: any = {};
       const read: any[] = [];
       for (const key of ReflectOwnKeys(root)) {
         read.push(root[key]);
         copy[key] = { inherited: 5 };
       }
       console.log(copy.inherited === 5 ? "yes" : "no", read.includes(null));`,
      "yes true",
    ),
  SLOW,
);

it.concurrent(
  "a copy of another object's descriptors stays as it was",
  () =>
    prints(
      `const clone = (o: any): any => Object.create(Object.getPrototypeOf(o), Object.getOwnPropertyDescriptors(o));
       class Point { constructor(public x: number) {} get twice() { return this.x * 2; } }
       const copy = clone(new Point(4));
       console.log(copy.twice, copy instanceof Point, Object.keys(copy).join());`,
      "8 true x",
    ),
  SLOW,
);
