var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function b(n: number, r: string): string {
  let s = "";
  for (let i = 0; i < n; i++) {
    s += r.charAt(i);
  }
  return s;
}
function test(): number {
  return b(3, "").length;
}

try {
  __log(test() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
