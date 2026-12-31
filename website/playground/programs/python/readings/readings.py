import math


class Summary:
    def __init__(self, count, low, high, mean, deviation):
        self.count = count
        self.low = low
        self.high = high
        self.mean = mean
        self.deviation = deviation

    def spread(self):
        return self.high - self.low


def summarize(readings):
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


def smooth(readings, width=3):
    # The mean of each reading and those before it, `width` in all.
    result = []
    total = 0.0
    for i in range(len(readings)):
        total += readings[i]
        if i >= width:
            total -= readings[i - width]
        result.append(total / min(i + 1, width))
    return result
