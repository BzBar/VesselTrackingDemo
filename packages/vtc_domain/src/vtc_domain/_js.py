"""JavaScript number semantics the ported TS code relies on (Python differs on each)."""

import math
from decimal import ROUND_HALF_UP, Decimal


def js_round(x: float) -> float:
    """Math.round: ties go toward +inf (Python round() ties to even)."""
    return math.floor(x + 0.5) if math.isfinite(x) else x


def js_to_fixed(x: float, digits: int) -> str:
    """Number.prototype.toFixed: exact binary value, ties away from zero."""
    return format(Decimal(x).quantize(Decimal(1).scaleb(-digits), ROUND_HALF_UP), "f")


def js_number_str(x: float) -> str:
    """String(number) for finite values: 12 -> "12", 12.5 -> "12.5"."""
    return str(int(x)) if float(x).is_integer() else repr(float(x))
