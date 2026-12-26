var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function get(o: any): number {
  return o.a;
}
function n(): number {
  const o = { a: 7, b: 2 };
  return get(o);
}
// host mode: NaN   (expected 7)

try {
  __log(n() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
