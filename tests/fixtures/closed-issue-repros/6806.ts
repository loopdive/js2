var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function run(): string {
  const b = [true, false];
  const u = [1, undefined, 3];
  const t: [number, string] = [1, "x"];
  return JSON.stringify([String(b), b + "", String(u), String(t), `${t}`]);
}

try {
  __log(run() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
