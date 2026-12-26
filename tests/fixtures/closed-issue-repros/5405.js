var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
let hits = 0;
class C {
  constructor() {
    hits++;
    throw new RangeError("ctor");
  }
  m() {
    throw new RangeError("m");
  } // returns `never`
}
const NS = { C: C };
function chain() {
  try {
    const v = new NS.C().m().p;
    return v === undefined ? 0 : -1;
  } catch (e) {
    return 1;
  }
}
function ctorHits() {
  return hits;
} // → 0, must be 1

try {
  __log(chain(), 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
try {
  __log(ctorHits(), 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
