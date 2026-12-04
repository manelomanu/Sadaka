# FRAUD-METRIC.md — Event and fraud detection (v2)

> Current. The earlier model (a single server-side fraud metric with caps) is superseded. Two distinct things: (1) deciding that there is an event, (2) bounding multi-claiming.

## 1. Deciding that there is a Sadaka event
The most centralized point, which is why it opens in phases (a dial, not a switch; PROTOCOL.md §3):
- **At first, the founder curates every event by hand.** A conscious decision: well-documented but underfunded crises (Sudan, Congo, Yemen). Never "the AI unleashes payments on its own".
- **Hard rule**: ≥2 independent institutional sources (see sadaka-fuentes-eventos in the Project). The press does **not** create events; it corroborates, and only in disputed crises (per-crisis-type parameter).
- Later, several AIs run by distinct operators propose; humans confirm; later still, confirmation by node consensus. Permanent brakes always remain: donors and oracles are in the money loop.

## 2. The detector (corroborator)
An **independent** node that corroborates, not a central brain. Pattern: **"the model extracts, the rules decide"** — an LLM pulls fields from the source, deterministic code decides. Independence by product derivation (two sources from the same bulletin don't count as two). RFC 8785 (JCS) canonicalization with integers, no floats; versioned output (schema_version). Open and deterministic code: anyone reproduces the verdict. See `corroborator/DESIGN.md`.

Declared limit: silenced crises (e.g. Uyghurs) generate less institutional signal. Sadaka doesn't solve it alone; that's why the human curates at first and coverage grows with the phases.

## 3. Bounding multi-claiming
Not a central "fraud metric", but the proofs themselves: one phone one challenge, two hands per phone, only the announced instant (UNIQUENESS.md). The **total ÷ N** split removes the prize for inflating accounts (more accounts = less per account). Accepted residual: a farm with real bodies in the zone; measurable in the pilot.
