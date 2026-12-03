// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7706 — a literal dynamic-code site (#7363 eval, #7487 Function) whose text is a source of the program runs no code
// the program does not hold, so it does not stop `typeof` of a name nothing declares from answering "undefined"
// (`absentProgramGlobal`). A site whose text the program does not hold still does.
import { describe, expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, preparedOptions, refusal } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const agrees = (body: string) => agreesWithNode(body, true, preparedOptions(), freshRealmOut);

describe("#7706 — literal dynamic-code sites and absent globals", () => {
  it.each([
    ["after a Function site runs", 'Function("return 1")();\nvar out = typeof anonymous;'],
    ["inside a Function body", 'var out = Function("return typeof anonymous")();'],
    ["after a literal eval", 'eval("1;");\nvar out = typeof zzz;'],
  ])("answers typeof of an undeclared name %s as node does", async (_label, body) => agrees(body), SLOW);

  it(
    "keeps refusing it when a Function text is no literal",
    async () => {
      expect(await refusal('var p = "zzz = 1";\nFunction(p)();\nvar out = typeof zzz;')).not.toBe("");
    },
    SLOW,
  );
});
