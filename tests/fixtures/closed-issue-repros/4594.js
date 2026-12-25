function F() {
  this.a = 1;
  return { b: 2 };
}
var o = new F();
var out = "" + o.a + o.b;
