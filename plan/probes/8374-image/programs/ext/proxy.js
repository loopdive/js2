var t = new Temporal.PlainTime(1, 2, 3);
if (t.hour !== 1) throw new Error("h");
var p = new Proxy(
  {},
  {
    get: function (o, k) {
      return 7;
    },
  },
);
if (p.x !== 7) throw new Error("p");
