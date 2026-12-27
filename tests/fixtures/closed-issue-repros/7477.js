var o = {
  v: 2,
  get g() {
    return function () {
      return this.v;
    };
  },
};
var out = "" + o.g() + o?.g?.();
