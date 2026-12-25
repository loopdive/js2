function f() {
  var o = { a: 1 };
  Object.setPrototypeOf(o, { b: 2 });
  return o.b + o.a;
}
var out = "" + f();
