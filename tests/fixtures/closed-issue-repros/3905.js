class C {
  a;
  b = 1;
}
var c = new C();
var out = "" + c.a + ("a" in c) + delete c.b + c.b + ("b" in c);
