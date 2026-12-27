var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
class P {
  constructor(public n: number) {}
}
function run(): string {
  const a = [new P(1), new P(2), new P(3)];
  return JSON.stringify([a.map((p) => p.n), a[0].n, a.map((p) => p.n * 2)]);
}

try {
  __log(run() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
