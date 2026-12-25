var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
class P {
  #v = 2;
  get v(): number {
    return this.#v;
  }
}
function test() {
  const d = Object.getOwnPropertyDescriptor(P.prototype, "v")!;
  try {
    d.get!.call({});
    return 1;
  } catch (e) {
    return e instanceof TypeError ? -2 : -1;
  }
}

try {
  __log(test() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
