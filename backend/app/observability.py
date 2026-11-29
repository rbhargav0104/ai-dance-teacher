"""In-process metrics (spec 29): counters and duration summaries, labelled, never personal data.

Each process (API, worker) keeps its own registry; `GET /api/ops/metrics` returns the API's plus
queue/worker facts read from the shared database, so job metrics cover every worker process.
Structured log events (JSON, with request_id / job_id correlation) carry the per-event detail.
"""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass, field

Labels = tuple[tuple[str, str], ...]


@dataclass
class Summary:
    count: int = 0
    total: float = 0.0
    max: float = 0.0

    def add(self, value: float) -> None:
        self.count += 1
        self.total += value
        self.max = max(self.max, value)


@dataclass
class Registry:
    started: float = field(default_factory=time.time)
    _counters: dict[tuple[str, Labels], int] = field(default_factory=dict)
    _summaries: dict[tuple[str, Labels], Summary] = field(default_factory=dict)
    _lock: threading.Lock = field(default_factory=threading.Lock)

    @staticmethod
    def _key(name: str, labels: dict[str, object]) -> tuple[str, Labels]:
        return name, tuple(sorted((k, str(v)) for k, v in labels.items()))

    def inc(self, name: str, n: int = 1, **labels: object) -> None:
        key = self._key(name, labels)
        with self._lock:
            self._counters[key] = self._counters.get(key, 0) + n

    def observe(self, name: str, value: float, **labels: object) -> None:
        key = self._key(name, labels)
        with self._lock:
            self._summaries.setdefault(key, Summary()).add(value)

    def snapshot(self) -> dict[str, object]:
        with self._lock:
            counters = [
                {"name": n, "labels": dict(lbl), "value": v}
                for (n, lbl), v in sorted(self._counters.items())
            ]
            summaries = [
                {
                    "name": n,
                    "labels": dict(lbl),
                    "count": s.count,
                    "avg": round(s.total / s.count, 2) if s.count else 0.0,
                    "max": round(s.max, 2),
                }
                for (n, lbl), s in sorted(self._summaries.items())
            ]
        return {
            "uptime_seconds": round(time.time() - self.started, 1),
            "counters": counters,
            "summaries": summaries,
        }

    def reset(self) -> None:
        with self._lock:
            self._counters.clear()
            self._summaries.clear()


metrics = Registry()
