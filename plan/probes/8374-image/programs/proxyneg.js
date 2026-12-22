var log = [];
var item = new Proxy(
  { hour: 5, minute: 7 },
  {
    get: function (t, k) {
      log.push(String(k));
      return t[k];
    },
  },
);
var p = Temporal.PlainTime.from(item);
if (p.hour !== 5) throw new Error("hour " + p.hour);
if (p.minute !== 7) throw new Error("minute " + p.minute);
if (p.second !== 0) throw new Error("second " + p.second);
if (log.join() !== "hour,microsecond,millisecond,minuteX,nanosecond,second") throw new Error("log " + log.join());
