// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it.each([
  [
    "uses UTF-16 whitespace boundaries and evaluates the receiver once",
    'var n=0; function text(){ n++; return "\\uFEFF\\u2001a b\\u2029"; } var out=text().trim()+":"+n+":"+"\\u3000".trim();',
  ],
  [
    "calls the property read before its argument replaces the method",
    'function replace(){ String.prototype.trim=function(){return "new";}; } var out=" old ".trim(replace())+":"+" old ".trim();',
  ],
  [
    "uses ordinary ToString for an object holding the builtin",
    'var o={trim:String.prototype.trim,toString:function(){return " Q ";}}; var out=o.trim();',
  ],
  [
    "throws the realm TypeError for a non-callable replacement",
    'String.prototype.trim=1; var out="miss"; try { "x".trim(); } catch(e){ out=e.name; }',
  ],
])(
  "%s",
  async (_, source) => agreesWithNode(source, true, runnerOptions(), (body) => String(runInNewContext(body + "\nout"))),
  120_000,
);
