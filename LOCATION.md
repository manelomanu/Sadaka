# LOCATION.md — Proof of location (v2)

> Current. The earlier model (3 layers with network latency + OSNMA + caps, server-side verification) is superseded by the **verdict computed on the phone**. See PROTOCOL.md §5.

The **phone is the verifier**. The raw data (coordinates) **never leaves the device**: the authentic app computes locally and publishes only the verdict signed with the chip key, plus a salted hash of the raw data (in case the affected person wants to show it in an audit).

Checks, at the start and end of the challenge (GPS on throughout the challenge, max 8s wait):
- **GPS inside the event zone.**
- **GPS not mocked** (Android flags it; removing the flag requires root, and a rooted phone fails chip attestation).
- **GPS agrees with network location** (cells/wifi), but not to the millimeter with identical precision (an exact match = spoofing).
- **Mobile operator of the zone's country.**

Tested (Nov 2026): honest case INSIDE; fake-GPS app REJECTED inside and outside the zone (the mock flag catches it). Limit: indoors GPS gets no signal → you must go outdoors for a few minutes (product decision). **Declared limit (third audit, 2026-12-05): a radio attack is not caught.** The mock flag only sees software simulation. A GPS signal sent by radio (a software radio and public tools, a few hundred euros) is "real" to the phone, and the network location comes mostly from the wifi networks in range, whose identifiers for any place are public and can be broadcast by a cheap board. Both together put every phone in one room "inside" a zone it is not in, and the tolerance between the two sources (1 km or more) does not help. An earlier version of this file said the network location could not be fooled this way; that was wrong. What raises the cost, not yet built: checking the serving mobile cell against the cells known for the zone (faking it takes an illegal base station), and the raw satellite measurements (a spoofed sky looks uniform). Bluetooth between nearby phones = optional extra (proves proximity, not place).
