// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it(
  "keeps each invocation across yields and interleaved calls",
  () =>
    agreesWithNode(
      `
var out="";
function* read(x){yield arguments.length;yield arguments[1];return arguments[0];}
var a=read(12,"a"), b=read(31,"b",44);
out += a.next().value;out += b.next().value;
out += b.next().value;out += a.next().value;
out += a.next().value;out += b.next().value;
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "keeps a strict method argument independent of its reassigned formal",
  () =>
    agreesWithNode(
      `
var out="";
class C {static *g(x){x=42;yield x; return arguments[0];}}
var gen=C.g(5);
out += gen.next().value;
out += gen.next().value;
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "distinguishes missing extras from supplied undefined",
  () =>
    agreesWithNode(
      `
var out="";
var obj={*g(){yield arguments.length;return arguments[2];}};
var a=obj.g(),b=obj.g(1,2,undefined);
out += a.next().value;out += b.next().value;
out += typeof a.next().value;out += typeof b.next().value;
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "reads a mapped formal after resuming",
  () =>
    agreesWithNode(
      `
var out="";
function* g(x){yield arguments[0];x=55;return arguments[0];}
var a=g(3);out += a.next().value;out += a.next().value;
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "preserves sparse extras in access order and class method count",
  () =>
    agreesWithNode(
      `
var out="";
class C { *read(a){yield arguments[4];yield arguments.length;return arguments[1];}}
var gen=new C().read(1,"second",3,4,"fifth");
out += gen.next().value;out += gen.next().value;out += gen.next().value;
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);
