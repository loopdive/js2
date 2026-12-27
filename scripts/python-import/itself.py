

# `measureStart` of website/public/shared/measure.js for a Python that runs as a program, appended to readings.py and
# measure.py. The first line ends the cold time, which measure.mjs takes, and the second is the warm time of one round in
# microseconds.
from time import perf_counter


def time(rounds: int) -> float:
    before = perf_counter()
    measure(rounds)
    return perf_counter() - before


print(measure(1), flush=True)
rounds = 1
while time(rounds) < 0.04:
    rounds *= 2
print(min(time(rounds) for _ in range(5)) * 1e6 / rounds)
