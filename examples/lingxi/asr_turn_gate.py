"""Track physical speech segments before publishing a complete STT turn.

No timer guesses transcript readiness. Only an explicit completion (including an
empty result) discharges a segment. A failed segment invalidates the whole turn.
"""
from dataclasses import dataclass, field


@dataclass
class TurnGate:
    active: set[str] = field(default_factory=set)
    order: list[str] = field(default_factory=list)
    finals: dict[str, str] = field(default_factory=dict)
    failed: bool = False
    end_time: float | None = None

    def start(self, segment_id: str) -> bool:
        if segment_id in self.order:
            raise ValueError('duplicate speech segment')
        first = not self.order
        self.order.append(segment_id)
        self.active.add(segment_id)
        return first

    def stop(self, segment_id: str, end_time: float):
        self.active.remove(segment_id)
        self.end_time = end_time

    def complete(self, segment_id: str, text: str, *, failed=False):
        if segment_id not in self.order or segment_id in self.finals:
            raise ValueError('unexpected or duplicate ASR final')
        self.finals[segment_id] = text
        self.failed |= failed

    def take_ready(self):
        if not self.order or self.active or len(self.finals) != len(self.order):
            return None
        result = {
            'ids': list(self.order),
            'text': '' if self.failed else ' '.join(self.finals[x].strip() for x in self.order if self.finals[x].strip()),
            'failed': self.failed,
            'end_time': self.end_time,
        }
        self.order.clear()
        self.finals.clear()
        self.failed = False
        self.end_time = None
        return result
