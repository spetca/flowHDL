"""Single-clock, out-of-context synthesis. No board pin or external IO assumptions."""
from app.services.synthesis.adapter import CATALOG
from app.services.synthesis.ecp5 import Ecp5
from app.services.synthesis.vivado import Vivado
from app.services.synthesis.xc7 import Xc7

ADAPTERS = {adapter.id: adapter for adapter in (Xc7(), Vivado(), Ecp5())}
if ADAPTERS.keys() != CATALOG.keys():
    raise RuntimeError('Every synthesis target needs both a catalog entry and an adapter')


def options(request):
    """Return the adapter, part and clock that a request asks for, or raise ValueError."""
    target = request.get('target')
    if not isinstance(target, str) or target not in ADAPTERS:
        raise ValueError('Unsupported synthesis target')
    adapter = ADAPTERS[target]
    part = request.get('part', next(iter(adapter.parts)))
    if not isinstance(part, str):
        raise ValueError('Unsupported FPGA part')
    adapter.check_part(part)
    mhz = request.get('clockMHz', 125)
    if type(mhz) not in (int, float) or not 1 <= mhz <= 1000:
        raise ValueError('Choose a clock from 1 to 1000 MHz')
    if request.get('kit') and 'kit' not in adapter.facts:
        raise ValueError(f"{adapter.facts['label']} cannot be prepared for another machine")
    return adapter, part, mhz
