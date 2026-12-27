// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { TEST262_ASSERT, itCompletesAsNode } from "./helpers/answers-as-node.js";

/** Each script throws when something is wrong. */
const SCRIPTS = {
  literalTest: "if (!/b/.test('abc')) { throw new Test262Error('#1'); }",
  anchoredMiss: `if (/^m/.test('pairs\\u000amakes')) { throw new Test262Error('#1'); }`,
  multilineFlag: `var hit = /^m/m.test('pairs\\u000amakes');
if (!hit) { throw new Test262Error('#1'); }`,
  constructed: "if (!new RegExp('b').test('abc')) { throw new Test262Error('#1'); }",
  constructedFlags:
    "if (new RegExp('B', '').test('abc') || !new RegExp('B', 'i').test('abc')) { throw new Test262Error('#1'); }",
  emptyPattern: "if (!new RegExp().test('')) { throw new Test262Error('#1'); }",
  invalidPattern:
    "try { new RegExp('a**'); throw new Test262Error('#1'); } catch (e) { if (!(e instanceof SyntaxError)) { throw new Test262Error('#2'); } }",
  freshPerEvaluation: `function f() { var n = 0; for (var i = 0; i < 3; i++) { if (/a/g.test('aa')) { n++; } } return n; }
if (f() !== 3) { throw new Test262Error('#1'); }`,
  execMiss: "if (/a/.exec('b') !== null) { throw new Test262Error('#1'); }",
  execCaptures: `if (/a(b)/.exec('xab').length !== 2 || /a(b)/.exec('xab').index !== 1 || /a(b)/.exec('xab')[1] !== 'b') {
  throw new Test262Error('#1');
}`,
  execConstructed: "if (new RegExp('c', 'i').exec('xC')[0] !== 'C') { throw new Test262Error('#1'); }",
  execBound: `var __executed = /a(b)/.exec('xab');
assert.sameValue(__executed.length, 2);
assert.sameValue(__executed.index, 1);
assert.sameValue(__executed.input, 'xab');
assert.sameValue(__executed[1], 'b');`,
  execBoundMiss: `var __executed = /q/.exec('xab');
if (__executed !== null) { throw new Test262Error('#1'); }`,
  execConcatenated: `if (('y' + /a(b)/.exec('ab')) !== 'yab,b' || ('y' + /a/.exec('b')) !== 'ynull') {
  throw new Test262Error('#1');
}`,
  nullArgument: `assert.sameValue(null, (null));
var u = 0;
try { assert.sameValue(undefined, null); } catch (e) { u = 1; }
if (u !== 1) { throw new Test262Error('#2'); }`,
  concatLiteral: "if (('#' + /a+b/gi) !== '#/a+b/gi') { throw new Test262Error('#1'); }",
  concatLeft: "if ((/x/m + '!') !== '/x/m!') { throw new Test262Error('#1'); }",
  concatConstructed: `if (('' + new RegExp('a/b', 'g')) !== '/a\\\\/b/g') { throw new Test262Error('#1'); }`,
  concatEmpty: "if (('' + new RegExp()) !== '/(?:)/') { throw new Test262Error('#1'); }",
  concatInvalid:
    "try { throw new Test262Error('#1: ' + (new RegExp('a**'))); } catch (e) { if (!(e instanceof SyntaxError)) { throw new Test262Error('#2'); } }",
  execNumberSubject: "if (/1/.exec(1) === null) { throw new Test262Error('#1'); }",
  execArgument: "assert.compareArray(/a/.exec('a'), ['a']);",
  execLooseNull: `var __executed = /a/.exec('a');
if (!(__executed != null)) { throw new Test262Error('#1'); }`,
  execGroups: "if (/(?<x>b)/.exec('ab').groups.x !== 'b') { throw new Test262Error('#1'); }",
  execGroupsTypeof: "if (typeof /(?<x>b)/.exec('ab').groups !== 'object') { throw new Test262Error('#1'); }",
  execBoundGroups: `var __executed = /(?<x>b)/.exec('ab');
if (__executed.groups === undefined) { throw new Test262Error('#1'); }`,
  execIndices: "if (/a(b)/d.exec('xab').indices[1][0] !== 2) { throw new Test262Error('#1'); }",
  execInheritedMember: "if (typeof /a(b)/.exec('xab').join !== 'function') { throw new Test262Error('#1'); }",
  execBoundInheritedMember: `var __e = /a(b)/.exec('xab');
if (typeof __e.join !== 'function') { throw new Test262Error('#1'); }`,
  execElementUndefined: `var __e = /a(b)/.exec('xab');
if (__e[1] === undefined) { throw new Test262Error('#1'); }`,
  execOutOfRangeUndefined: `var __e = /a(b)/.exec('xab');
if (__e[5] !== undefined) { throw new Test262Error('#1'); }`,
  execNegativeKeyUndefined: `var __e = /a(b)/.exec('xab');
if (__e[-1] !== undefined) { throw new Test262Error('#1'); }`,
  execFractionKeyUndefined: `var __e = /a(b)/.exec('xab');
if (__e[0.5] !== undefined) { throw new Test262Error('#1'); }`,
  execFieldMathMax: `var __e = /a(b)/.exec('xab');
if (Math.max(__e.length, 1) !== 2) { throw new Test262Error('#1'); }`,
  execFieldStringArgument: `var __e = /a(b)/.exec('xab');
if ('zab'.indexOf(__e[0]) !== 1) { throw new Test262Error('#1'); }`,
  execFieldLooseNull: `var __e = /a/.exec('a');
if (__e[0] == null) { throw new Test262Error('#1'); }`,
  execReassigned: `var __executed = /a/.exec('a');
__executed = /b/.exec('b');
assert.sameValue(__executed[0], 'b');`,
  execRedeclared: `var __executed = /a/.exec('a');
var __executed = /b/.exec('b');
assert.sameValue(__executed[0], 'b');`,
  dynamicPattern: `var p = 'a';
if (!new RegExp(p).test('a')) { throw new Test262Error('#1'); }`,
  sourceRead: "if (/1/.source !== '1') { throw new Test262Error('#1'); }",
  plusNumber: "if ((/a/ + 1) !== '/a/1') { throw new Test262Error('#1'); }",
  plusRegExp: "if ((/a/ + /b/) !== '/a//b/') { throw new Test262Error('#1'); }",
  userRegExp: `function RegExp(p) { this.test = function () { return 'mine'; }; }
function h() { return new RegExp('a').test('a'); }
try { h(); } catch (e) {}`,
  boundScript: `var __re = new RegExp;
if (__re.global !== false) { throw new Test262Error('#1'); }`,
  boundLocal: `function h() { var re = /a/g; re.test('aa'); return re.test('aa'); }
if (!h()) { throw new Test262Error('#1'); }`,
  returnedField: `function f() { return /a(b)/.exec('xab').length; }
if (f() !== 2) { throw new Test262Error('#1'); }`,
  localGroups: `function f() { var m = /(?<x>b)/.exec('ab'); return m.groups.x; }
if (f() !== 'b') { throw new Test262Error('#1'); }`,
  localIndices: `function f() { var m = /a(b)/d.exec('xab'); return m.indices[1][0]; }
if (f() !== 2) { throw new Test262Error('#1'); }`,
};

describe("#7106 lever R — RegExp on the host-free lanes", () => {
  itCompletesAsNode(SCRIPTS, TEST262_ASSERT);
});
