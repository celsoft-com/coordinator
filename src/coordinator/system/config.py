"""The server's settings, read from and saved to the bus."""

from coordinator import settings
from coordinator.bus import Bus
from coordinator.settings import Settings


class Config:
    def __init__(self, bus: Bus):
        self.bus = bus

    def current(self) -> Settings:
        return settings.load(self.bus.stored_settings())

    def change(self, changes: dict) -> Settings:
        updated = settings.changed(self.current(), changes)
        self.bus.set_settings({name: getattr(updated, name) for name in changes})
        return updated
