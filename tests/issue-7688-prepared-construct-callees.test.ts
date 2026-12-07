// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7688 — `new` on a callee that is not a name, and a script `var` named like a lib global, through the strict
// Prepared entry. Each accepted program runs twice against node: its answer returns, a wrong one throws.
import { afterEach, describe, expect, it, vi } from "vitest";
import { abortBodies, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;

describe("#7688 — a script var named like a lib global (`Node`)", () => {
  it(
    "is constructed from a function and from a closure; copied by for-in (acorn's startNode / copyNode)",
    () =>
      agreesWithNode(
        "var Node = function Node(parser, pos){ this.type = ''; this.start = pos; this.end = 0; };" +
          " function mk(){ return new Node(null, 1); } var pp = {start: 7};" +
          " pp.startNode = function(){ return new Node(this, this.start); };" +
          " pp.copyNode = function(node){ var newNode = new Node(this, node.start); for (var prop in node) { newNode[prop] = node[prop]; } return newNode; };" +
          " var n = pp.startNode(); n.type = 'X'; var m = pp.copyNode(n);" +
          " var out = String(mk().start) + m.type + m.start + (m === n) + (m instanceof Node);",
      ),
    SLOW,
  );

  // Without semantic diagnostics, as the runner compiles a script: lib's type for the name does not admit a number.
  it(
    "is read and written from a closure and a function",
    () =>
      agreesWithNode(
        "var Node = 5; var get = function(){ return Node; }; function set(){ Node = 6; }" +
          " var out = String(get()); set(); out = out + get() + Node;",
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  // (#7287's rule on this path) lib declares `print` a function and `name` a const: no merge, the script var wins.
  it(
    "resolves a script var the checker binds to lib's declaration alone (`print`, `name`)",
    () =>
      agreesWithNode(
        "var log = ''; var print = function(x){ log = log + x; return 'p'; }; var name = 'nm';" +
          " function g(){ return print; } function f(){ print('a'); } var r = function(){ return name; };" +
          " var w = function(){ name = 'n2'; }; f(); var out = g()('b') + log + r(); w(); out = out + r() + name;",
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  // Left by name: a declaration's home is a function value, and the checker reports the name as a duplicate.
  it(
    "still aborts a closure that constructs a function declaration of that name",
    async () => {
      expect(
        await abortBodies("function Node(){ this.a = 1; } var f = function(){ return new Node(); }; var o = f();"),
      ).toEqual(['<module-init>__closure_0: ir/from-ast: unknown class "Node" in <module-init>__closure_0']);
    },
    SLOW,
  );
});

describe("#7688 — new on a callee that is not a name", () => {
  it(
    "reads the constructor before its arguments and checks the actual callee after reassignment",
    () =>
      agreesWithNode(
        "var log = ''; var C = function (x) { log += 'c'; this.x = x; };" +
          "var pop = Array.prototype.pop; var push = Array.prototype.push;" +
          "var getter = Object.getOwnPropertyDescriptor({ get x() { log += 'X'; } }, 'x').get;" +
          "var holder = { get ctor() { log += 'g'; return C; } };" +
          "function argument(next) { log += 'a'; C = next; return 7; }" +
          "function attempt(next) { try { return new holder.ctor(argument(next)).x; }" +
          " catch (e) { return e.name; } }" +
          "var out = String(attempt(pop)) + attempt(push) + attempt(getter) + attempt(1) + attempt(2) + log;",
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it.each([
    [
      "`this` in a static method (acorn's Parser.parse / parseExpressionAt / tokenizer)",
      "var Parser = function Parser(o, input, pos){ this.input = input; this.pos = pos; };" +
        " Parser.prototype.parse = function(){ return this.input; };" +
        " Parser.parse = function parse(input, options){ return new this(options, input).parse(); };" +
        " Parser.at = function(input, pos, options){ var parser = new this(options, input, pos); return parser.pos; };" +
        " Parser.tokenizer = function tokenizer(input, options){ return new this(options, input) };" +
        " var out = Parser.parse('q', {}) + Parser.at('z', 4, {}) + Parser.tokenizer('t', {}).input;",
    ],
    [
      "a member, a member of `this`, an element, a call result, a conditional, a chain",
      "var a = {b: function(){ this.k = 1; }, d: {c: function(x){ this.x = x; }}};" +
        " function P(){ this.C = function(){ this.k = 2; }; } P.prototype.m = function(){ return new this.C(); };" +
        " var t = [function(){ this.k = 5; }]; function mk(){ return function(v){ this.v = v; }; }" +
        " function A(){ this.k = 'a'; } function B(){ this.k = 'b'; } var yes = true; var o = new a.d.c(8);" +
        " var out = String(new a.b().k) + new P().m().k + new t[0]().k + new (mk())(3).v + new (yes ? A : B)().k + o.x + (o instanceof a.d.c);",
    ],
    [
      "a function expression, a comma expression, a parenthesized name; the callee is read before the arguments run",
      "var o = new (function(v){ this.v = v; })(3); var p = new function(){ this.w = 5; };" +
        " var a = {b: function(){ this.k = 'first'; }}; function sw(){ a.b = function(){ this.k = 'second'; }; return 's'; }" +
        " var q = new a.b(sw()); function F(v){ this.v = v; }" +
        " var out = String(o.v) + p.w + q.k + new (0, a.b)().k + new (F)(4).v;",
    ],
    [
      "a member or a number that is no function: the TypeError, after the arguments are evaluated in order",
      "var log = ''; function g(n){ log = log + n; return n; } var a = {b: 1};" +
        " try { new a.missing(g(1), g(2)); } catch (e) { log = log + e.name; }" +
        " try { new a.b(); } catch (e) { log = log + e.name; } try { new (1 + 1)(); } catch (e) { log = log + e.name; }" +
        " var out = log;",
    ],
    [
      "the driver shape: a static parse constructs the parser, whose method constructs a node",
      "var Node = function Node(parser, pos){ this.type = ''; this.start = pos; this.end = 0; };" +
        " var Parser = function Parser(options, input){ this.options = options; this.input = String(input); this.pos = 0; };" +
        " var pp = Parser.prototype; pp.startNode = function(){ return new Node(this, this.pos); };" +
        " pp.parse = function(){ var node = this.startNode(); node.type = 'Program'; node.end = 9; return node; };" +
        " Parser.parse = function parse(input, options){ return new this(options, input).parse(); };" +
        " function parse(input, options){ return Parser.parse(input, options); }" +
        " var ast = parse('let x = 1', {ecmaVersion: 2022}); var out = ast.type + ast.start + ast.end + (ast instanceof Node);",
    ],
  ])("%s", (_label, body) => agreesWithNode(body), SLOW);
});
