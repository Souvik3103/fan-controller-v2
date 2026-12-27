# Workshop dashboard roadmap

## Implemented foundation

- [x] Independent print tracking, including while the fan is in manual mode.
- [x] Background Pi camera recording from the existing WHEP feed. Timelapses are
  named after the print and saved to the controller, with gallery playback,
  download and explicit deletion.
- [x] Experimental scene-change detection with saved JPEGs and repeated checks.
  The detector has a replaceable `evaluate(image, settings)` interface.
- [x] Optional pause after repeated detections. Disabled by default.
- [x] Opt-in P110 shutdown after a successful print, a cooldown and fresh
  idle/nozzle checks. New activity cancels the pending shutdown.
- [x] Power-on and connectivity wait.
- [x] Spool inventory, per-job allocations, sliced G-code weight estimates,
  P110 energy integration and monthly costs.
- [x] Telegram alerts for print completion/failure, reported runout, scene
  anomalies and sustained unusual power draw. Configuration is optional.
- [x] Existing camera controls, case LED output, ventilation and power controls.
- [x] AMS Lite slot matching for existing spool inventory.
- [x] Print-hour maintenance reminders with configurable intervals.
- [x] Configurable media retention and storage pruning.
- [x] Daily print usage, failure breakdown, longest prints and energy analytics.
- [x] Persistent browser camera preview presets for brightness, contrast,
  mirroring and vertical flip.

## Planned enhancements

- [ ] Train and validate a spaghetti/first-layer failure model with images from
  this camera. Replace the scene-change detector after measuring false
  positives and missed failures. Training is deferred.
- [ ] Add adjustable detection regions and an alert review/labeling workflow.
- [ ] Add other notification providers and delivery history with durable retries.
- [ ] Add spool weighing and automatic remaining-stock reconciliation.
- [ ] Expand analytics with longer-range comparisons and charts.
- [ ] Expand maintenance reminders with the official
  [A1 maintenance guide](https://wiki.bambulab.com/en/a1/maintenance/basic-maintenance).
- [ ] Show AMS Lite slot colors and materials when reported by the printer.
- [ ] Add ambient temperature/humidity using a BME280 and optional CO₂
  monitoring using an SCD41.
- [ ] Add hardware camera exposure and focus presets if the camera server
  exposes supported controls.
- [ ] Add print-linked LED automation and optional addressable LED status.
- [ ] Add low-stock reminders and configurable electricity tariff profiles.
- [ ] Validate resource usage, video recovery and long prints on the Pi 5.
