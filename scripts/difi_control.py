"""Host-side DIFI descriptor and body producers for difi_axil and difi_core.

All timestamps are (integer seconds, fraction). Supply integer Hz for frequency
arguments. The hardware owns framing, packet counters and stream handshakes.
"""
from dataclasses import dataclass

MASK = 0xffffffff
QUERY = 0xa1100000
ACK = QUERY | 0x400
LONG = (0x7fb98002, 2)
SHORT = (0x80000000,)
COUNTED = (2, 4, 5, 0x102, 0x104)


def uint(n, bits=32):
    if not 0 <= n < 1 << bits:
        raise ValueError(f"{n} does not fit u{bits}")
    return n


def wide(n):
    uint(n, 64)
    return n >> 32, n & MASK


def stamp(time):
    return uint(time[0]), *wide(time[1])


@dataclass(frozen=True)
class Descriptor:
    ic: int
    pc: int
    body: tuple[int, ...]
    pad: int = 0

    def registers(self, sid, time, tsi=1):
        if tsi not in (1, 2, 3):
            raise ValueError("Select UTC, GPS or POSIX time")
        tsf = 1 if self.ic in COUNTED else 2
        if tsf == 2 and time[1] >= 10**12:
            raise ValueError("Picoseconds must be less than one second")
        cfg = (uint(self.pc, 4) | uint(self.ic, 9) << 4 | tsi << 13 |
               tsf << 15 | uint(self.pad, 5) << 17)
        return cfg, uint(7 + len(self.body), 16), uint(sid), *stamp(time)

    def submit(self, write, read, sid, time, tsi=1, attempts=10000):
        """Blocking 32-bit MMIO callbacks. A timeout requires resetting the stream."""
        def wait(mask):
            for _ in range(attempts):
                status = read(28)
                if not status & mask:
                    return status
            raise TimeoutError("DIFI TX stalled")
        if not self.body or any(not 0 <= w <= MASK for w in self.body):
            raise ValueError("Expected a nonempty sequence of 32-bit words")
        wait(3)
        for i, word in enumerate(self.registers(sid, time, tsi)):
            write(4*i, word)
        write(28, 1)
        for word in self.body:
            if wait(2) & 4:
                raise ValueError("Descriptor rejected")
            write(24, word)
        if wait(3) & 4:
            raise ValueError("Descriptor rejected")


def context(ic, bits, sample_rate, bandwidth, rf_hz, if_hz=0, changed=True):
    if not 4 <= bits <= 16 or not 0 < bandwidth <= sample_rate:
        raise ValueError("Invalid sample format or bandwidth")
    return Descriptor(ic, 3 if ic in COUNTED else 1, (
        (int(changed) << 31) | 0x7bb98000, 75, *wide(bandwidth << 20),
        *wide(if_hz << 20), *wide(rf_hz << 20), 0, 0, 0, 0,
        *wide(sample_rate << 20), 0, 0, 0, 0, 0xa0000000 | (bits-1)*65, 0))


def version(year, day, revision=1):
    if not 1 <= day <= 366:
        raise ValueError("Invalid day of year")
    build = uint(year-2000, 7) << 25 | day << 16 | uint(revision, 6) << 10
    return Descriptor(1, 4, (0x80000002, 12, 4, build))


def timing(ic, ids, rate, adjustment_fs, capacity, level, flags=0):
    """ids = (message, controllee, controller). Level uses the wire's 12-bit units."""
    if ic not in (2, 3, 5, 6, 0x102, 0x103) or len(ids) != 3:
        raise ValueError("Invalid timing flow")
    uint(adjustment_fs + (1 << 63), 64)
    return Descriptor(ic, 5 if ic in COUNTED else 6, (
        0xa1000000, *ids, 0x40300002, 2, 75, *wide(rate << 20),
        *wide(adjustment_fs % (1 << 64)), *wide(capacity), uint(level, 12) << 4 | uint(flags, 4)))


def capabilities(ic, rate, bandwidth, rf, capacity, active_timeout, context_timeout):
    """Discrete profile with one RF point and one rate, all RX bit depths."""
    return (1 << 16 | uint(ic, 16), 1, 75, 0x8001, *wide(rate << 20),
            *wide(bandwidth << 20), 0x8001, 0, 0, 0x8001, *wide(rf << 20),
            0x8001, 0, 0, 0, 0, 0, 0, 0xfff80001, *wide(capacity),
            0, 0, *stamp(active_timeout), *stamp(context_timeout))


def query(ic, ids, short=False):
    if not 0x100 <= ic <= 0x104 or len(ids) != 3:
        raise ValueError("Invalid link query")
    return Descriptor(ic, 7, (QUERY, *ids, *(SHORT if short else LONG)))


def respond(request, local_id, issued, received, profile):
    """Answer only addressed requests. Echo the message and both endpoint IDs."""
    body = request.body
    if request.pc != 7 or len(body) < 5 or body[0] != QUERY or body[2] not in (0, local_id):
        return None
    if body[4:] == SHORT:
        fields = (*stamp(issued), *stamp(received))
    elif body[4:] == LONG:
        fields = tuple(profile)
    else:
        raise ValueError("Unsupported query fields")
    return Descriptor(request.ic, 8, (ACK, *body[1:], *fields))


def match_reply(request, reply):
    if (request.pc != 7 or reply.pc != 8 or request.ic != reply.ic or
            reply.body[:len(request.body)] != (ACK, *request.body[1:])):
        raise ValueError("Unmatched capability response")
    fields = reply.body[len(request.body):]
    if request.body[4:] == SHORT and len(fields) != 6:
        raise ValueError("Expected two timestamps")
    if not fields:
        raise ValueError("Missing response fields")
    return fields


@dataclass
class Status:
    """Poll on each state change and at least once per heartbeat interval."""
    ic: int
    ids: tuple[int, int, int]
    period_ns: int
    deadline: int = 0
    previous: tuple = ()

    def poll(self, now_ns, errors, warnings, limits=()):
        if self.ic not in (256, 258, 259, 260) or len(limits) not in (0, 2, 6):
            raise ValueError("Invalid status descriptor")
        if not 10**6 <= self.period_ns <= 10**9:
            raise ValueError("Invalid heartbeat interval")
        state = uint(errors), uint(warnings), *limits
        if state == self.previous and now_ns < self.deadline:
            return None
        self.previous = state
        self.deadline = now_ns + self.period_ns
        message = Descriptor(self.ic, 9, (0xa1000000, *self.ids, 0, 0, *state))
        self.ids = ((self.ids[0]+1) & MASK, *self.ids[1:])
        return message


@dataclass
class SinkLink:
    """Single-stream host policy. Call poll with monotonic nanoseconds.

    The application validates the context against its own RF limits and supplies
    the resulting error mask. Only committed RX frames may refresh the timers.
    """
    status: Status
    timeout_ns: int
    context_timeout_ns: int
    state: str = "idle"
    last_valid: int = 0
    context_since: int = 0
    errors: int = 0

    def answer(self, now, request, issued, received, profile):
        if request.ic != self.status.ic:
            return None
        reply = respond(request, self.status.ids[1], issued, received, profile)
        if reply and request.body[4:] == LONG:
            self.state = "active"
            self.last_valid = now
            self.errors = 0
            self.status.previous = ()
        return reply

    def context(self, now, errors):
        if self.state == "idle":
            return
        if errors and self.state == "active":
            self.context_since = now
        self.errors = uint(errors)
        self.state = "context_error" if errors else "active"
        if not errors:
            self.last_valid = now

    def data(self, now):
        if self.state != "active":
            return False
        self.last_valid = now
        return True

    def poll(self, now, warnings=0, terminate=False):
        if self.state == "idle":
            return []
        context_lost = self.state == "context_error" and now-self.context_since >= self.context_timeout_ns
        expired = self.state == "active" and now-self.last_valid >= self.timeout_ns
        if terminate or expired or context_lost:
            self.state = "idle"
            reports = []
            for mask in (1 << 26 if context_lost else 1 << 25, 1 << 25):
                self.status.previous = ()
                reports.append(self.status.poll(now, self.errors | (16 if expired else 0), warnings | mask))
            return reports
        report = self.status.poll(now, self.errors, warnings)
        return [report] if report else []
