

# The component that componentize-py makes of readings.py and measure.py, which this is appended to.
import wit


@wit.guest
class Bench:
    def measure(self, rounds: int) -> float:
        return measure(rounds)
