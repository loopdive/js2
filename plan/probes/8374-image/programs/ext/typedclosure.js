var t = new Temporal.PlainTime(1, 2, 3);
if (t.hour !== 1) throw new Error("h");
var fs = [
  function (x) {
    return x + 1;
  },
  function (x) {
    return x + "a";
  },
];
if (fs[1](fs[0](1)) !== "2a") throw new Error("tc");
var { hour: h = 3, ...rest } = { hour: 1, z: 2 };
if (rest.z !== 2) throw new Error("rest");
