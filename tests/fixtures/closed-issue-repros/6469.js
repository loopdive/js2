function g() {
  var x = 0;
  x ||= { a: 5 };
  return x.a;
}
function h() {
  var y = null;
  y ??= "q";
  return y;
}
var out = g() + h();
