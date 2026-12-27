function* g() {
  var a = 1;
  yield 0;
  var f = () => ++a;
  f();
  yield a;
  f();
  yield a;
}
var out = [...g()].join();
