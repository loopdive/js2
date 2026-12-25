var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
var obj = {};
Object.defineProperty(obj, "prop", { value: 2, writable: true, enumerable: true, configurable: true });
function test(): number {
  obj.prop &&= 99;
  return obj.prop; // expected 99 (2 is truthy → assign) — actual: 2 (unchanged)
}

try {
  __log(test() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
