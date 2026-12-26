var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
class C {
  static id(value: any): any {
    return value;
  }
}
function t(): number {
  const v: any = (C as any).id(42);
  return v === 42 ? 1 : 0;
}

try {
  __log(t() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
