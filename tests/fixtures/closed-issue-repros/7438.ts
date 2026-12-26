var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function f(): number {
  // @ts-ignore
  return Math.atan();
}

try {
  __log(f() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
