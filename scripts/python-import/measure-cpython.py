# `measureStart` of website/public/shared/measure.js for CPython: runs the files it is given as one program. The first
# line ends the cold time, which measure.mjs takes, and the second is the warm time of one round in microseconds.
import sys
from time import perf_counter

program: dict = {}
exec("\n".join(open(file, encoding="utf8").read() for file in sys.argv[1:]), program)
measure = program["measure"]
print(measure(1), flush=True)


def time(rounds: int) -> float:
    before = perf_counter()
    measure(rounds)
    return perf_counter() - before


rounds = 1
while time(rounds) < 0.04:
    rounds *= 2
print(min(time(rounds) for _ in range(5)) * 1e6 / rounds)
