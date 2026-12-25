var o = {
  f(a, b) {
    return a + b;
  },
};
var out = o.f(..."xy") + o?.f?.(..."pq");
