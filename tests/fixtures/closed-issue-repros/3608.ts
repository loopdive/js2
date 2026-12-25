var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
class P {
  a = "";
}

const p = new P();
p.a = "A";
p.extra = "X"; // warning: Property 'extra' does not exist on type 'P'.

__log(p.extra, 0, 0); // js2: undefined   — V8/Node: "X"
__log("extra" in p, 0, 0); // js2: false       — V8/Node: true

var out = __out;
