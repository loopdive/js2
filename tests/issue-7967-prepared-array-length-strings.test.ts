// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it(
  "converts primitive string lengths with the realm scanner before applying descriptor changes",
  () =>
    agreesWithNode(
      `
    var a = [0,1,2], b = [0,1], error = false;
    Object.defineProperty(a, "length", {value:"0x2"});
    Object.defineProperties(b, {length:{value:"  -0  ",writable:false}});
    try { Object.defineProperty(a, "length", {value:"1.25",writable:false}); }
    catch (e) { error=e instanceof RangeError; }
    var out=String(a.length)+":"+typeof a[2]+":"+String(error)+":"+String(Object.getOwnPropertyDescriptor(a,"length").writable)
      +":"+String(1/b.length)+":"+String(Object.getOwnPropertyDescriptor(b,"length").writable);
  `,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180_000,
);
