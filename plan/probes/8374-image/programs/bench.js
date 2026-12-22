function P(x, y) {
  this.x = x;
  this.y = y;
}
P.prototype.sum = function (k) {
  return this.x + this.y + k;
};
function reads(o, n) {
  var s = 0;
  for (var i = 0; i < n; i++) {
    s = (s + o.x + o.y) % 1000003;
  }
  return s;
}
function writes(o, n) {
  for (var i = 0; i < n; i++) {
    o.x = i;
    o.y = o.x;
  }
  return o.y;
}
function calls(o, n) {
  var s = 0;
  for (var i = 0; i < n; i++) {
    s = (s + o.sum(1)) % 1000003;
  }
  return s;
}
function elems(a, n) {
  var s = 0;
  for (var i = 0; i < n; i++) {
    s = (s + a[i % 8]) % 1000003;
  }
  return s;
}
function news(C, n) {
  var s = 0;
  for (var i = 0; i < n; i++) {
    s = (s + new C(i, 1).y) % 1000003;
  }
  return s;
}
function typed(n) {
  var s = 0;
  for (var i = 0; i < n * 20; i++) {
    s = (s + i * 3) % 1000003;
  }
  return s;
}
function pushes(a, n) {
  for (var i = 0; i < n; i++) {
    a.push(i);
  }
  return a.length;
}
var W = 0;
var N = 200000;
var r;
if (W === 1) r = reads(new P(1, 2), N);
if (W === 2) r = writes(new P(1, 2), N);
if (W === 3) r = calls(new P(1, 2), N);
if (W === 4) r = elems([1, 2, 3, 4, 5, 6, 7, 8], N);
if (W === 5) r = news(P, N);
if (W === 6) r = typed(N);
if (W === 7) r = pushes([], N / 10);
