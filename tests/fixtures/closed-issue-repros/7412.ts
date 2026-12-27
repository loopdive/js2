var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function run(): number {
  return "aaba".replace(/a/gy, "x") === "xxba" ? 1 : 0;
}

try {
  __log(run() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
