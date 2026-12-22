P='var t = new Temporal.PlainTime(1,2,3);\n'
T={
'isfinite':P+'Number.isFinite = function () { return false; }; if (Number.isFinite(1) !== false) throw new Error("own");',
'isfinite-lib':'Number.isFinite = function () { return false; }; if (new Temporal.PlainTime(4).hour !== 4) throw new Error("lib");',
'abs':P+'Math.abs = function () { return 7; }; if (Math.abs(-1) !== 7) throw new Error("own"); if (Math["a" + "bs"](-2) !== 7) throw new Error("computed");',
'slice':P+'String.prototype.slice = function () { return "9"; }; if ("abc".slice(1) !== "9") throw new Error("own");',
'slice-lib':'String.prototype.slice = function () { return "9"; }; if (Temporal.PlainTime.from("01:02:03").minute !== 2) throw new Error("lib");',
'trunc-lib':'Math.trunc = Math.floor = function () { return 0; }; if (new Temporal.PlainTime(5.5).hour !== 5) throw new Error("lib");',
'objproto':'Object.prototype.minute = 33; var t = Temporal.PlainTime.from({ hour: 1 }); if (t.minute !== 33) throw new Error("inherited"); if (({}).minute !== 33) throw new Error("own");',
'del':P+'delete Math.floor; if (Math.floor !== undefined) throw new Error("own"); if ("floor" in Math) throw new Error("in");',
'join':P+'Array.prototype.join = function () { return "J"; }; if ([1, 2].join() !== "J") throw new Error("own"); if (String([1, 2]) !== "J") throw new Error("tostring");',
'globalnum':P+'globalThis.Number = function () { return 3; }; if (Number("5") !== 3) throw new Error("own");',
'valueof':P+'Number.prototype.valueOf = function () { return 9; }; var n = new Number(1); if (n + 0 !== 9) throw new Error("own");',
'getter':'var log = 0; Object.defineProperty(Object.prototype, "second", { get: function () { log++; return 8; }, configurable: true }); if (Temporal.PlainTime.from({ hour: 1 }).second !== 8) throw new Error("s"); if (log !== 1) throw new Error("log");',
'weakmap-lib':'WeakMap.prototype.get = function () { return undefined; }; var t = new Temporal.PlainTime(6); if (t.hour !== 6) throw new Error("lib");',
}
for n,s in T.items():
    open(f'.tmp/mut/{n}.js','w').write(s+'\n'); open(f'.tmp/mut/neg-{n}.js','w').write(s+'\nthrow new Error("end");\n')
