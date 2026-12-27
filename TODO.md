# Workshop development checklist

## Current implementation

- [x] Add roadmap and persistent feature settings.
- [x] Track print lifecycle independently of ventilation mode.
- [x] Record server-side timelapses and expose the media gallery.
- [x] Add replaceable scene-change detection, snapshots and optional pause.
- [x] Add guarded P110 power-on/wait and opt-in cooldown shutdown.
- [x] Track spool allocations, G-code estimates and P110-based costs.
- [x] Add optional Telegram notifications and high-power alerts.
- [x] Add dashboard controls and documentation.

## Deployment and validation

- [ ] Install dependencies on the Pi and verify camera decoding performance.
- [ ] Configure Telegram and send a test notification to your own chat.
- [ ] Set electricity price and add actual spool weights and prices.
- [ ] Review false positives before enabling automatic pause.
- [ ] Review nozzle freshness and cooldown behavior before enabling shutdown.
- [ ] Verify a complete print produces a playable saved timelapse on the Pi.
- [ ] Check free disk space and remove old media as needed.
- [ ] Validate multi-material allocations against actual sliced prints.

See [FUTURE_ENHANCEMENTS.md](FUTURE_ENHANCEMENTS.md) for deferred work.
