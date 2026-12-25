var c = [1, 0];
function g(b) {
  var v = b ? "s" : 5;
  return "" + v + typeof v;
}
var w = c[1] ? "s" : true;
var out = g(1) + g(0) + ("x" + w);
