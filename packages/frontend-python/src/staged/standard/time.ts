// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `time`: the clocks, which the host has. */
import { EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK } from "@loopdive/js2-core/shared/contracts/host-time.js";

export const TIME = `import _kernels


def time():
    return _kernels.time() / 1000


def perf_counter():
    return _kernels.perf_counter() / 1000


monotonic = perf_counter

def _nanoseconds(ms):
    from _staged import split_integer
    return split_integer(int(ms // 1000), int((ms % 1000) * 1000000))

def time_ns():
    return _nanoseconds(_kernels.time())

def perf_counter_ns():
    return _nanoseconds(_kernels.perf_counter())

monotonic_ns = perf_counter_ns

timezone = altzone = daylight = 0
tzname = ("UTC","UTC")

class struct_time(tuple):
    n_fields = 11
    n_sequence_fields = 9
    n_unnamed_fields = 0
    def __new__(cls, values, /):
        values = tuple(values)
        if len(values) < 9 or len(values)>11: raise TypeError("time.struct_time() takes a 9 to 11 sequence")
        t = tuple.__new__(cls,values[:9])
        t.tm_zone = values[9] if len(values)>9 else None
        t.tm_gmtoff = values[10] if len(values)>10 else None
        return t
    def __repr__(self):
        return ("time.struct_time(tm_year=%d, tm_mon=%d, tm_mday=%d, tm_hour=%d, tm_min=%d, tm_sec=%d, tm_wday=%d, tm_yday=%d, tm_isdst=%d)" % tuple(self))
    @property
    def tm_year(self): return self[0]
    @property
    def tm_mon(self): return self[1]
    @property
    def tm_mday(self): return self[2]
    @property
    def tm_hour(self): return self[3]
    @property
    def tm_min(self): return self[4]
    @property
    def tm_sec(self): return self[5]
    @property
    def tm_wday(self): return self[6]
    @property
    def tm_yday(self): return self[7]
    @property
    def tm_isdst(self): return self[8]

def gmtime(seconds=None, /):
    if seconds is None: seconds = time()
    seconds = int(seconds // 1)
    days = seconds // 86400
    # Number each 400-year cycle from March, so leap days are at its end.
    shifted = days + 719468
    cycle = shifted // 146097
    day = shifted % 146097
    y = (day - day//1460 + day//36524 - day//146096)//365
    march_day = day - (365*y + y//4 - y//100)
    m = (5*march_day + 2)//153
    month_day = march_day - (153*m + 2)//5 + 1
    month = (m+2)%12+1
    year = cycle*400 + y + (m+2)//12
    before = year-1
    ordinal = days + 719163 - (365*before + before//4 - before//100 + before//400)
    return struct_time((year, month, month_day, seconds//3600%24, seconds//60%60, seconds%60,
                        (days+3)%7, ordinal, 0, "UTC", 0))

def localtime(seconds=None, /):
    return gmtime(seconds)

def strftime(format, t=None, /):
    if t is None: t = localtime()
    if not isinstance(t,tuple) or len(t)!=9: raise TypeError("Tuple or struct_time argument required")
    y,m,d,h,minute,s,w,j,dst = t
    fields = {"Y":y,"m":m,"d":d,"H":h,"M":minute,"S":s,"w":(w+1)%7,"u":w+1,"j":j,"y":y%100}
    widths = {"Y":4,"j":3,"w":1,"u":1}
    out = ""
    pos = 0
    while pos < len(format):
        c = format[pos]
        pos += 1
        if c != "%":
            out += c
            continue
        width = 0
        while pos<len(format) and format[pos].isdigit():
            width = 10*width+int(format[pos])
            pos += 1
        if pos == len(format): raise ValueError("incomplete format")
        code = format[pos]
        pos += 1
        if code in fields:
            out += ("%0"+str(width or widths.get(code,2))+"d") % fields[code]
        elif code == "%": out += "%"
        elif code == "Z": out += "UTC"
        elif code == "z": out += "+0000"
        else: raise ValueError("unsupported time format directive")
    return out
`;

export const CLOCKS = `
double __embedder_${EMBEDDER_CLOCK.name}(void);
double __embedder_${EMBEDDER_MONOTONIC_CLOCK.name}(void);
double kernel_time(void) { return __embedder_${EMBEDDER_CLOCK.name}(); }
double kernel_perf_counter(void) { return __embedder_${EMBEDDER_MONOTONIC_CLOCK.name}(); }
`;
