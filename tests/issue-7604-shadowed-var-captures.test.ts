// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it.each([
  [
    "a closure local shadows the outer parameter",
    "function f(code){var inner=function(v){var code=v+1;return code;};return inner(4)+code;} var out=String(f(100));",
  ],
  [
    "a local shadows the outer cell",
    "function f(){var x=1; function read(){return x;} var local=(function(){var x=4;return x;})(); return local+read();} var out=String(f());",
  ],
  [
    "a grandchild captures the nearest binding",
    "function f(){var x=2;return (function(){var x=7;return (function(){return x;})();})()+x;}var out=String(f());",
  ],
  [
    "a grandchild writes an outer binding",
    "function f(){var x=2; (function(){(function(){x=7;})();})(); return x;} var out=String(f());",
  ],
  [
    "a property label does not capture an unrelated local",
    "function f(){var key=2;var obj=(function(){return {key:4};})();return key+obj.key;}var out=String(f());",
  ],
])("%s", async (_, source) => {
  await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
});
