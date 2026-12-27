// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#6432 a Symbol property key in a linked standalone module", () => {
  itAnswersAsNode([
    [
      "includes the native $Symbol carrier, ahead of the $Object test",
      `function opaqueKey() { return Symbol.iterator; }
       export function f() { const o = {}; o[opaqueKey()] = 5; return o[opaqueKey()] === 5 ? 1 : 0; }`,
      {},
    ],
  ]);
});
