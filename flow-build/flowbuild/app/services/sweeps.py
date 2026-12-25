"""Parameter sweeps: one script, run once for every combination of the values it names."""
from itertools import islice
import math
from types import SimpleNamespace

MAXIMUM_CASES = 100_000


class SweepPlan(BaseException):
    """Ends the first run of a script at sweep(). Not an Exception, so a script's own handlers do not catch it."""


def shown(value):
    """A small JSON value for tables. The script always receives its own object."""
    if hasattr(value, "item") and getattr(value, "ndim", 0) == 0:
        value = value.item()  # NumPy scalar
    if value is None or isinstance(value, (bool, str)):
        return value[:200] if isinstance(value, str) else value
    if isinstance(value, int):
        return value if abs(value) < 1 << 53 else str(value)
    if isinstance(value, float) and math.isfinite(value):
        return value
    return repr(value)[:200]


def combination(lists, index):
    """The values of one case. The last name changes fastest."""
    chosen = []
    for values in reversed(lists):
        index, position = divmod(index, len(values))
        chosen.append(values[position])
    return chosen[::-1]


class Sweep:
    """The sweep() function of one script run.

    Without a case, sweep() records the values and ends the run. With a case, it returns the values of that case.
    """
    def __init__(self, case=None):
        self.case = case
        self.plan = None

    def __call__(self, **parameters):
        if self.plan is not None:
            raise ValueError("Call sweep() once in a test")
        if not parameters:
            raise ValueError("sweep() needs at least one name, for example sweep(seed=range(10))")
        lists, total = [], 1
        for name, values in parameters.items():
            if isinstance(values, (str, bytes, dict)) or not hasattr(values, "__iter__"):
                raise ValueError(f"sweep() needs a list of values for {name!r}")
            values = list(islice(values, MAXIMUM_CASES + 1))
            if not values:
                raise ValueError(f"sweep() has no values for {name!r}")
            lists.append(values)
            total *= len(values)
        if total > MAXIMUM_CASES:
            raise ValueError(f"This sweep has {total:,} cases. The limit is {MAXIMUM_CASES:,}.")
        self.plan = {"names": list(parameters), "values": [[shown(v) for v in values] for values in lists], "total": total}
        if self.case is None:
            raise SweepPlan
        index = self.case["index"]
        if total != self.case["total"] or combination(self.plan["values"], index) != self.case["values"]:
            raise ValueError("sweep() returned different values than when the sweep started. Use values that do not change between runs.")
        return SimpleNamespace(**dict(zip(parameters, combination(lists, index))))
