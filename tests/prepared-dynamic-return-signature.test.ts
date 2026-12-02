// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it.each(["", '"use strict";'])(
  "uses the lowered result of a reassigned function stored as an object method (%s)",
  (directive) =>
    agreesWithNode(
      `${directive}
       var method = function () { return "old"; };
       method = function () { return { result: 2 }; };
       var holder = { method: method };
       var out = String(holder.method().result);`,
      true,
      runnerOptions(),
    ),
  180_000,
);
