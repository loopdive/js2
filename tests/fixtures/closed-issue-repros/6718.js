function id(x) {
  return x;
}
var a = [1, 2, 3];
id(a).unshift(0);
var out = a.join() + id(a).shift() + a.length;
