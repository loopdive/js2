// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

it(
  "dispatches original wrapper methods in a realm without user callbacks",
  () =>
    agrees(`
  var a = [1,2], out = "";
  a.length = new Boolean(false); out += a.length;
  a.length = new Number(3); out += "|" + a.length;
  a.length = new String("4"); out += "|" + a.length;
  try { a.length = new Number(2.5); } catch (e) {out += "|" + (e instanceof RangeError);}
  out += "|" + a.length;
`),
  180000,
);

it(
  "reads valueOf again after a wrapper method changes itself during assignment",
  () =>
    agrees(`
  var a = [], out = "", v = new Number(3);
  v.valueOf = function () { out += "first"; delete this.valueOf; return 3; };
  a.length = v; out += "|" + a.length;
  var key = "len" + "gth";
  a[key] = {valueOf: function () { out += "!"; return 2; }};
  out += "|" + a.length;
`),
  180000,
);
