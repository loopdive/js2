// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9738) Small gaps of RegExp, String and Date that test262's staging files found, compared with node.

import { describe, expect, it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const GETTER = 'var get = Object.getOwnPropertyDescriptor(RegExp.prototype, "flags").get;';
const programs: Record<string, string> = {
  "a repeat count no text reaches, compiled ahead":
    "var out = [/x{2147483648}x/.test('1'), /x{2147483647,2147483648}x/.test('1'), 'aa'.match(/a{1,4294967296}/) + '', " +
    "''.match(/(?:(?=g)).{2147483648,}/) + ''].join();",
  "the same, compiled at run time":
    "function t(p, s) { return new RegExp(p).test(s); }" +
    "var out = [t('x{2147483648}x', '1'), t('^a{1,4294967296}$', 'aa'), t('x{99999999999999}', 'x')].join();" +
    " try { new RegExp('a{600000000,550000000}'); } catch (e) { out += e.name; }",
  "the flags of a proxy, each read through its trap":
    `${GETTER} var out = [get.call(new Proxy({}, { get() { return true; } })), get.call(new Proxy({ global: 1 }, {})),` +
    " get.call(new Proxy(/a/iy, { get(t, k) { return t[k]; } })), get.call({ unicode: 1 }), get.call(/a/g)].join();",
  "a trap of a flag that throws": `${GETTER} var out = ""; try { get.call(new Proxy({}, { get(t, k) { throw k; } })); } catch (e) { out = e; }`,
  "a replacement longer than any string":
    'var x = "1", rep = "$1", out = ""; while (x.length < 1 << 20) x += x; while (rep.length < 1 << 16) rep += rep;' +
    " try { x.replace(/(.+)/g, rep); } catch (e) { out = e.name + (e instanceof RangeError); }",
  "trimLeft, trimRight and toGMTString held as values":
    'var l = String.prototype["trimLeft"], r = String.prototype["trimRight"], g = Date.prototype["toGMTString"];' +
    'var out = l.call(" a ") + "|" + r.call(" a ") + "|" + g.call(new Date(0)); try { l.call(null); } catch (e) { out += e.name; }',
  "the same methods called by these names":
    'var o = { trimLeft() { return "own"; } }; var out = [" a ".trimLeft() + "|", "|" + " a ".trimRight(), new Date(0).toGMTString(), o.trimLeft()].join();',
  "dates as texts that only the fallback reads":
    "var out = ['Jan 5 1998 10:00', '12/25/1995', '1997-3-8', '1997-3-8 10:00 PM', '24-Jun-2026', '5 Jan 98', 'Jan 5 49', " +
    "'1997-03-08 11:19:20.123456', '1997-03-08 1:2:3 GMT+0100', 'Mon, 5 Jan 1998 10:00 EST', '+002000-01-01T00:00Z', " +
    "'2000-01-01-', '2000-01-01-December', '2000-01-01-,', '2000-01-01 x', '1 2 3 4', '13/13/2000'].map(Date.parse).join();",
  "every method of a prototype, read by its key":
    'var names = Object.getOwnPropertyNames(String.prototype).sort(), out = ""; for (var k of names) if (k !== "length")' +
    ' try { out += String.prototype[k].call(null) + "|"; } catch (e) { out += k + e.name + "|"; }',
  "a constructor read off its prototype and called":
    'var k = "constructor"; var out = String.prototype[k].call(null) + "|" + Array.prototype.constructor.call(null, 1, 2);',
};

describe("#9738 small gaps of RegExp, String and Date", () => {
  for (const [name, program] of Object.entries(programs))
    it(name, () => agreesWithNode(program, true, runnerOptions()), 120_000);
});
