# EVENT-LOG.md — What was looked at, and what was decided

> A running record of real disasters as they happened, what the sources said about each, and
> whether it became a Sadaka event. Kept from 6-dic-2026.

## Why this file exists

Sadaka is at **D0** on the governance dial: discovery is curated and the founder decides. The
detector (`tools/deteccion/`) does not open anything. It asks the institutional sources, keeps
their verbatim answers, seals them into Bitcoin, and counts how many independent observations are
behind a finding. Whether that finding is a disaster that calls for an event is a judgement, and
today it is one person's judgement.

That judgement has to be written down for two reasons.

**It is the only part no machine records.** The manifests already hold what the sources said, with
their hashes and their OpenTimestamps seal, which is more than most organisations can show. What
they cannot hold is why a human looked at a confirmed magnitude 6 and decided it did not call for
an event. Without that, the record is a pile of API responses.

**D1 and D2 cannot be reached without it.** The plan is that sources eventually propose candidates
and a human approves them, and later that more of it runs without a human in the loop. You cannot
hand a decision to anything — a committee, a model, a federation — until you can say what the
decision was. This file is where the criterion stops being somebody's instinct and becomes
something others can read, argue with and audit.

## The rejections are the point

Anyone can list the disasters they responded to. A log of nothing but yeses is marketing.

What shows there is a method rather than a feeling is the **noes**: what was looked at, what the
sources confirmed, and why it did not become an event — written at the time, dated, and left in
place afterwards even when it later looks wrong. Especially then. A decision that turned out badly
and is still in the file is worth more than ten that went well, because it is the only kind that
proves the file is not curated after the fact.

So: every candidate that gets as far as a detector run gets an entry, whatever is decided. An
entry is never deleted or rewritten. A later change of mind is a new entry that points back.

## How to add an entry

Run the detector, keep the folder, seal it, then write what you decided and why.

```
node tools/deteccion/detectar.mjs --zona=<lat_min>,<lat_max>,<lon_min>,<lon_max> \
  --horas=96 --mag=5.5 --guardar=<folder> --sellar
```

Each entry records what the sources said (copied from the run, not from memory), the manifest's
sha256 so the entry is tied to bytes that cannot be edited afterwards, the decision, and the
reasoning. When an event is opened, its opening id goes in too, so the chain from evidence to
payment is walkable by a stranger.

---

## Entries

### 2026-12-06 · Tosya, Turkey · M5.3 · **NOT an event (test)**

**What the sources said** (run of 6-dic-2026 11:39 Madrid, 96 h window, floor M4.5, zone
35..42 N, 25..45 E):

```
3/12/2026 13:01:41  40.91, 34.26  21 km ESE of Tosya, Turkey
  reported by: USGS 5.4, GEOFON 5.33, INGV 5.5
  2 independent observation(s): red-sismica-global (USGS, GEOFON) · red-sismica-ingv (INGV)
    GEOFON does not raise the count: observes the same thing as USGS
    caveat: USGS and GEOFON locate earthquakes independently, but part of the raw data comes
            from the same global station networks
```

Manifest `efe0d6909fcc67a838b8464d53abb018558c80c2cf581bbec48ca57705fcf530`, folder
`tools/deteccion/tosya2/`, sealed with OpenTimestamps by 4 calendars.

**Decision: no event.** Sadaka is not operating. This earthquake was used as the test case for
building the evidence chain — it is in this log because it is the first finding the tooling ever
confirmed, not because it was weighed as a real candidate. No judgement is recorded here about
whether people near Tosya needed anything, because none was made, and inventing one afterwards is
exactly what this file exists to prevent.

**What it taught us**, which is the part worth keeping:

- Three sources turned out to be **two observations**. USGS and GEOFON draw on the same global
  station networks; INGV, with its own instruments over its own ground, is what actually carried
  this over the floor. We had been counting three since the day before.
- Three different magnitudes for one earthquake: 5.4, 5.33, 5.5. The smallest is the one used, so
  that disagreement between sources is not worth kilometres of zone to whoever picks which to
  quote.
- The test opening we published earlier the same day (`tosya1`, opening
  `db229a4c543baf968b43b3cca54a1fa40b0da4e261990ca89ec9e277c66fe503`) reached **1147 km** from the
  epicentre at its furthest corner, against the 100 km a magnitude 5.33 supports. Somebody in
  Izmir, entirely unaffected, would have been paid. That is what led to the reach limit, and the
  tooling now flags that opening retroactively. It is left published and unretracted, because an
  opening cannot be taken back and pretending otherwise would be the lie.
