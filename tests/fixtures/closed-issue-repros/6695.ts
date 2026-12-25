var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function f(x: number): number {
  return x * 2;
}
function test(): number {
  const cb: (x: number) => number | string = f; // runtime funcref (self, f64) -> f64
  return cb(3) as number; // standalone: throws TypeError (expected 6)
}

try {
  __log(test() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
