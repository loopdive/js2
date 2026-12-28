# The Python file of the page with `measure.py`, both with type annotations. Only Waspy needs them.
import math


class Summary:
    def __init__(self, count: int, low: float, high: float, mean: float, deviation: float) -> None:
        self.count = count
        self.low = low
        self.high = high
        self.mean = mean
        self.deviation = deviation

    def spread(self) -> float:
        return self.high - self.low


def summarize(readings: list[float]) -> Summary:
    if len(readings) == 0:
        raise ValueError("no readings")
    low = readings[0]
    high = readings[0]
    total = 0.0
    for reading in readings:
        total += reading
        if reading < low:
            low = reading
        if reading > high:
            high = reading
    mean = total / len(readings)
    squares = 0.0
    for reading in readings:
        difference = reading - mean
        squares += difference * difference
    return Summary(len(readings), low, high, mean, math.sqrt(squares / len(readings)))


def smooth(readings: list[float], width: int = 3) -> list[float]:
    # The mean of each reading and those before it, `width` in all.
    result: list[float] = []
    total = 0.0
    for i in range(len(readings)):
        total += readings[i]
        if i >= width:
            total -= readings[i - width]
        result.append(total / min(i + 1, width))
    return result

def measure(rounds: int) -> float:
    many: list[float] = []
    for i in range(1000):
        many.append(float(i * 7919 % 997))
    result = 0.0
    for _round in range(rounds):
        result += summarize(many).mean + smooth(many, 5)[999]
    return result
