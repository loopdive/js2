function f() {
  return this.v;
}
var o = { v: 7 };
var out = "" + f.call(o);
