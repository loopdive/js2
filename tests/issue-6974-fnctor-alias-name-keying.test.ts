// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#6974) A constructor in a variable or a parameter is the one it holds, also where another function has its name.
import { describe } from "vitest";
import { scriptRowsAgreeWithNode } from "./helpers/script-rows.js";

describe("#6974: constructors by another name", () => {
  scriptRowsAgreeWithNode([
    [
      "a parameter named like another function constructs its argument",
      `
var NS = {};
(function () { function K() { this.wrong = 1; } NS.k = new K(); NS.K1 = K; })();
(function () { function m() { this.right = 1; } NS.T = m; })();
(function () { NS.make = function (K) { return new K(); }; })();
var x = NS.make(NS.T);
return (x.right === 1 ? 1 : 0) + (x.wrong === undefined ? 10 : 0);`,
    ],
    [
      "a `var K = m` constructs what it holds",
      `
var NS = {};
(function () { function K() { this.wrong = 1; } NS.k = new K(); NS.K1 = K; })();
(function () { function m() { this.right = 1; } NS.T = m; })();
(function () { function n() { this.right = 1; } var K = n; NS.make = function () { return new K(); }; })();
var y = NS.make();
return (y.right === 1 ? 1 : 0) + (y.wrong === undefined ? 10 : 0);`,
    ],
    [
      "a `var K` that an inner function reads keeps its own value",
      `
var NS = {};
(function () { function K() { this.wrong = 1; } NS.k = new K(); NS.K1 = K; })();
(function () { function m() { this.right = 1; } NS.T = m; })();
(function () { var K = NS.T; NS.get = function () { return K; }; })();
return (NS.get() === NS.T ? 1 : 0) + (NS.get() !== NS.K1 ? 10 : 0);`,
    ],
    [
      "another name for a function that is alone with its name",
      `
var NS = {};
(function () { function m() { this.right = 1; } var Q = m; NS.make = function () { return new Q(); }; })();
return NS.make().right;`,
    ],
    [
      "`new K()` beside the function itself",
      `
var NS = {};
(function () {
    function K(v) { this.v = v; }
    NS.a = new K(1);
    NS.b = new K(2);
    NS.K = K;
})();
return NS.a.v + NS.b.v * 10;`,
    ],
  ]);
});
