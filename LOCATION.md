# LOCATION.md — Proof of location (v2)

> Current. The earlier model (3 layers with network latency + OSNMA + caps, server-side verification) is superseded by the **verdict computed on the phone**. See PROTOCOL.md §5.

The **phone is the verifier**. The raw data (coordinates) **never leaves the device**: the authentic app computes locally and publishes only the verdict signed with the chip key, plus a salted hash of the raw data (in case the affected person wants to show it in an audit).

Checks, at the start and end of the challenge (GPS on throughout the challenge, max 8s wait):
- **GPS inside the event zone.**
- **GPS not mocked** (Android flags it; removing the flag requires root, and a rooted phone fails chip attestation).
- **GPS agrees with network location** (cells/wifi), but not to the millimeter with identical precision (an exact match = spoofing).
- **Mobile operator of the zone's country.**

Tested (Nov 2026): honest case INSIDE; fake-GPS app REJECTED inside and outside the zone (the mock flag catches it). Limit: indoors GPS gets no signal → you must go outdoors for a few minutes (product decision). A radio transmitter that spoofs GPS does not fool the network location (it comes from real wifi). Bluetooth between nearby phones = optional extra (proves proximity, not place).
