var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
class P {
  who() {
    return "P";
  }
}
class Q extends P {
  who() {
    return "Q";
  }
}
const K: typeof P = Q;
__log(new K().who()); // node: Q — we: P

const pick = (b: boolean): P => (b ? new Q() : new P());
__log(pick(true).who()); // node: Q — reported wrong

var out = __out;
