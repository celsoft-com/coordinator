"""The server's settings, read from and saved to the bus; a Sandbox pins some, such as its development folder, so they never change."""

from coordinator import settings
from coordinator.bus import Bus
from coordinator.settings import Settings


class Config:
    def __init__(self, bus: Bus, pinned: dict | None = None):
        self.bus, self.pinned = bus, pinned or {}

    def current(self) -> Settings:
        return settings.load(self.bus.stored_settings() | self.pinned)

    def change(self, changes: dict) -> Settings:
        fixed = sorted(n for n in changes if n in self.pinned and changes[n] != self.pinned[n])
        if fixed:
            raise settings.Invalid(f"{', '.join(settings.label((n,)) for n in fixed)}: fixed for this Sandbox")
        updated = settings.changed(self.current(), changes)
        self.bus.set_settings({name: getattr(updated, name) for name in changes})
        return updated
