var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
class X {
  a = 1;
  get g() {
    return "x";
  }
}
class Y {
  b = 2;
  get g() {
    return "y";
  }
}
const v = [new X(), new Y()];
__log(v[1].g, 0, 0); // node: y — gc/standalone: trap; wasi: x

class P {
  a = 1;
  only() {}
}
class Q {
  b = 2;
}
__log(typeof new Q().only); // node: undefined — we: function

var out = __out;
