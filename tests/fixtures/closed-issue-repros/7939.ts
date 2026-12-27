var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
try {
  const y = JSON.parse(`{"a":{"b":2}}`).a.b;
  const s: string = String(y);
  __log(s, 0, 0);
} catch (e) {
  __log(String(e));
}
// wasi:  TypeError: Cannot access property on null or undefined at 1:17
// node:  2

var out = __out;
