var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
class E extends Error {
  code = 7;
  constructor(public tag: string) {
    super("m");
  }
}
const e = new E("t");
__log(e.code, e.tag); // node: 7 t — we: NaN (and tag missing)

var out = __out;
