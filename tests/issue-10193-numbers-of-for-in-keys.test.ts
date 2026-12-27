// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10193) A number local takes what is read off the key of a for-in: `n += key.length` threw "Not supported by js2".

import { expect, it } from "vitest";
import { runWasiCommand } from "./helpers/wasi-command.js";

it("stores numbers read off the key of a for-in", async () => {
  const program = `
    const sum = (o) => { let n = 0; for (const k in o) n += k.length; return n; };
    const ofLet = (o) => { let n = 0; for (let k in o) n += k.length; return n; };
    const longest = (o) => { let n = 0; for (const k in o) if (k.length > n) n = k.length; return n; };
    const ofLocal = (o) => { let n = 0; for (const k in o) { const s = k; n += s.length; } return n; };
    const added = (o) => { let n = 0; for (const k in o) n += +k; return n; };
    const joined = (o) => { let n = 0; for (const k in o) n += k; return n; };
    for (const f of [sum, ofLet, longest, ofLocal, added, joined]) console.log(f({ 7: 1, bc: 2 }), f([5, 6]));`;
  const { out } = await runWasiCommand(program, { compile: { fileName: "program.js" } });
  expect(out.trimEnd().split("\n")).toEqual(["3 2", "3 2", "2 1", "3 2", "NaN 1", "07bc 001"]);
}, 240_000);
