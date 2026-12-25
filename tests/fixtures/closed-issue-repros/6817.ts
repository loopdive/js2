var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function run(): string {
  const a = [1, 2, 3];
  return JSON.stringify([a[5] === undefined, typeof a[5], a[5] ?? "dflt", a.at(7)]);
}

try {
  __log(run() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
