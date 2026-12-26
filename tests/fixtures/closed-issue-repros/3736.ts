var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function run(): number {
  const sample = new Int32Array([1, 2]);
  sample.set([42], [1] as any); // offset arg is an array -> ToInteger -> 1
  return sample[0] * 100 + sample[1];
}

try {
  __log(run() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
