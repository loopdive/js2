// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#7106) In strict code `delete` removes a property, and throws for one that cannot go.
import { rowsAgreeWithNode } from "./helpers/rows-in-one-module.js";

rowsAgreeWithNode([
  [
    "the length of an array",
    "const a: any = [1, 2]; try { return delete a.length; } catch (e) { return e instanceof TypeError; }",
  ],
  ["a property", 'const o: any = { p: 1 }; return String(delete o.p) + ("p" in o);'],
]);
