// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9746 — BigInt.prototype has a toLocaleString of its own, also without the library of Intl.
import { it } from "vitest";
import { agreesWithNode } from "./helpers/prepared-node-agreement.js";

const answers = (...expressions: string[]) => `
  const answer = (f) => { try { return String(f()) } catch (e) { return e.name } };
  var out = [${expressions.map((expression) => `answer(() => ${expression})`)}].join("|");`;

it.each([
  [
    "as a property",
    answers(
      "JSON.stringify(Object.getOwnPropertyDescriptor(BigInt.prototype, 'toLocaleString'))",
      "Object.getOwnPropertyNames(BigInt.prototype)",
      "BigInt.prototype.toLocaleString.name + BigInt.prototype.toLocaleString.length",
    ),
  ],
  [
    "of numbers of any size",
    answers(
      "(1234567n).toLocaleString()",
      "(-(10n ** 30n)).toLocaleString()",
      "0n.toLocaleString()",
      "(-999n).toLocaleString(undefined)",
      "Object(1000n).toLocaleString()",
      "[1000n, 2n].toLocaleString()",
    ),
  ],
  [
    "of another receiver",
    answers(
      ...["undefined", "null", "'5'", "5", "{ valueOf: () => 5n }"].map(
        (v) => `BigInt.prototype.toLocaleString.call(${v})`,
      ),
    ),
  ],
])("%s", { timeout: 60_000 }, (_, code) => agreesWithNode(code));
