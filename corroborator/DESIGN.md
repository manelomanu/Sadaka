# Corroborator — event detector node (Sadaka)

> New Python subsystem. It is the **detector node** for Phases 2–3 of Sadaka's
> governance (see `../sadaka-v2-diseno.md` §1b and §3b): parallel R&D,
> **not** the launch mechanism (at launch, events are curated by Bilal by hand).
> It reads bounded public sources, applies **public criteria in code** and emits
> a **signed event proposal published to Nostr**.
>
> **There are no guardians.** The guardian model in `CENSORSHIP.md` and the
> TS `adjudicator/` belongs to the earlier design, now retired. The corroborator's
> output is a proposal (§3b) that feeds event creation: at launch Bilal curates it;
> later, several federated detector AIs confirm (k-of-n).

## Charter (what v0 validates and what it doesn't)

**v0 validates the full MACHINERY, not the mission.** The earthquake is just the first
instance of the engine. The deep value —resisting the **suppression** of a fact a
regime wants to deny— arrives with the **conflict / hunger verticals in v1**.

The node flow, by build phase:

```
fetch (allowlist sources)  → rules (2+2, §2, pure)  → dossier (canonical)
   → Nostr signing → publish to relays → re-evaluation → cross-node determinism
   [Phase B]          [Phase A — NOW]        [Phase A/B]      [Phase B/C]
```

Principle inherited from Vokter: **the model narrates, the rules decide.** `rules.py`
is inspectable, pure code; in v0 there is **no LLM** at all.

Cross-node interop = **the Nostr event format specification**, not a shared package.
From the Vokter project only the key-derivation primitive and the Nostr signing
pattern will be copied later (not a dependency).

## v0 scope (decided)

- **Vertical:** earthquakes. **No LLM.**
- **Primaries:** **USGS** + **GEOFON**.
- **Rejected as a seismic primary:**
  - **JMA** — Japan only, no mission alignment.
  - **GDACS** — aggregator: **it recomputes its seismic alert from USGS** → by §2
    it is an edge toward USGS, not an independent source.
- **Documented caveat (accepted):** USGS and GEOFON share part of the FDSN waveform
  *pool*. They are independent **at the solution level** (algorithms, analysts, their
  own scales), which is the level that counts. Sharing the raw observation of the same
  fact is a **caveat, not an edge** (§2).

## The rule to open an event — press PER crisis TYPE (decision 2026-11-29)

§3b defines the "2 + 2" rule (institutional **and** press). Resolution: **the press
requirement is per crisis type, not global.**

- **Earthquake (v0): institutional only** — ≥2 independent primaries (§2) of the same
  fact. An earthquake is not a disputed fact: USGS + GEOFON in agreement is ALREADY the
  event; requiring press adds nothing. (And requiring it would leave Phase B dead: with
  no press fetcher, `evaluate()` would never emit.)
- **Conflict / hunger (v1): institutional + press** — the full 2+2 of §3b. Press
  corroboration exists for the crises where the fact is **denied or silenced**, which
  is exactly where the system's deep value lies.

It fits the pluggable predicates: `requires_press` is another attribute of the crisis
type (`zone.CrisisSpec`). The thresholds are the maximum levels the institutions already
declare (Sadaka does not decide what is serious). Source responses are sealed (hashed)
because websites change.

## §2 — Independence criterion (by product derivation)

- **Edge** (breaks independence) ⟺ **B republishes or recomputes A's *published
  product*.**
- Sharing the **raw observation** of the same fact (e.g. FDSN waveforms) is a
  **caveat**, not an edge.
- v0 corollary: USGS ⟂ GEOFON. GDACS → USGS (edge).

## Crisis-type-agnostic core (hard design condition)

`rules.py`, `zone.py`, `dossier.py` are built **crisis-type-agnostic**. The
**zone-match** and the **time-window** are **pluggable predicates** per type. Adding a
new vertical must NOT require rewriting the core.

**Event model = ZONE + WINDOW (Option A).** A single unified predicate
(`zone.boxes_within` + `zone.intervals_within`): **zone = box** `(min_lat,min_lon,
max_lat,max_lon)` in µ°, **window = interval** `[start,end]` epoch; they match if they
overlap after **inflating the gap ONCE** by the per-type tolerances. The **earthquake is
the degenerate case** (point-box, point-interval → `|Δ|≤tol`); a region is a large box.
All integer and deterministic: no floats, no polygons, no geocoding.

| Type       | Zone (µ° box)                       | Per-type tolerances (criteria)       | Phase |
|------------|-------------------------------------|--------------------------------------|-------|
| Earthquake | tiny bbox of epicenters             | `spatial_tol_km=100` · `temporal_tol_s=60` | v0 |
| Conflict   | bbox of in-window UCDP incidents, **split by adm_1** | `spatial_tol_km=50` · `temporal_tol_s~7d` | **done** |
| Hunger     | region bbox (versioned table)       | large spatial · temporal ~days       | v1   |

> Region→box (v1): **static versioned `code→bbox(µ°)` table**, shipped with the node,
> precomputed offline from authoritative borders. Its **version enters the contract**
> (gates ONLY region events; the earthquake takes its box from coordinates and is NOT
> coupled to the table). Minimal, auditable v1: only target countries (Sudan, Congo,
> Yemen), not a global dump. (NOT in this commit — it arrives with the region sources.)

### v0 values (in `config.py`, tunable)

- `spatial_tol_km` = **100** · `temporal_tol_s` = **60** · `window_days` = **30**.
- Threshold: **M ≥ 6.5** (`min_severity = 65`, magnitude ×10) — the floor both primaries
  report. PAGER does NOT trigger (a USGS-only product, single source); impact-based
  triggering is v1.

## Invariants (tests from the FIRST commit) — literal list from the brief

1. **Purity of `rules.py`.** It imports neither network nor LLM client; it computes only
   from typed `InstitutionalSignal`s. — **Phase A**
2. **Dossier determinism.** Same signal fixtures → **byte-identical pre-signature**
   dossier. **RFC 8785 (JCS)** canonicalization, **no floats** in the dossier
   (coordinates and magnitudes **quantized to integers**). Byte-identical **across
   distinct environments** (PYTHONHASHSEED / locale / subprocess), not just on the same
   machine. — **Phase A**
3. **Hard allowlist.** URL off the list **and** redirect-off-list → clean rejection
   (test with a malicious redirect). — **DONE (Phase B)**. Match by parsed `hostname`
   (not substrings), lowercased, exact equality against a `frozenset`, requires `https`;
   an off-list redirect raises `AllowlistViolation` and is NOT followed.
4. **No obedience to poisoned proposals.** An incoming poisoned proposal → **zero
   fetches** outside the node's own allowlist, **no embedded instruction obeyed.**
   — **DONE (Phase C)**. By construction: the proposal only reaches `parse` and `confirm`
   (no network); the fetch ALWAYS goes to the allowlist (Phase B), never to the proposal.
   Tests: network spy (USGS/GEOFON only), differential (poisoned ≡ clean) and mendacity
   guard (fake coordinates → rejection).
5. **Press does not trigger alone.** `PressReports` with no institutional signals → **no
   proposal.** — **a real placeholder for v1** (in v0 the press isn't even consumed, so
   it holds trivially; it becomes meaningful when v1 registers a type with
   `requires_press=True`).

> There is no invariant 6. (The earlier reconstruction was discarded.)

## Proposal format — interop contract (`schema_version`)

The dossier carries a `schema_version` (v0 = **1**). v0 fields = exactly §3b without
press: `schema_version`, `crisis_type`, `zone` (polygon), `threshold_severity` (threshold
met), `sources_cited` (with `content_hash`), `criteria_version`.

v1 adds `press_cited` **additively** (a new field, bumps `schema_version`) for the
verticals with press, without breaking v0 verifiers. It is fixed now while there are
still no other nodes: it is the contract between nodes, not an internal detail.

## Fetcher and network edge (Phase B — done)

The impure edge lives in `corroborator/sources/` (may import `urllib`/`datetime`); the
core imports nothing from there. **Direction: edge → core, never the reverse.**

- **Single FDSNWS-event adapter, two endpoints, `format=text`.** USGS serves `geojson`
  but **GEOFON does NOT** (returns 400); the standard `text` is served by both with the
  same schema (GEOFON adds an `EventType` column), so it is parsed **by column name**.
  Integer quantization at the edge (micro-degrees, mag×10) with deterministic `round`;
  UTC times via `fromisoformat(...).replace(tzinfo=utc)`.
- **`content_hash`** = sha256 of the raw body per fetch (the "hash of the content that
  day" from §3b). Two nodes seal their own fetch → distinct hashes by design (§3b:
  per-node proposals + confirmation layer), not a violation of invariant 2.
- **Real-data test (2026-11-29):** USGS and GEOFON independently report the same 4 recent
  quakes (Kamchatka, Vanuatu, Timor, Peru); the machinery corroborates them → 4
  proposals, each with the two primaries.

## Proposal→Confirmation confirmation (Phase C — done)

An incoming proposal is **UNtrusted data, never instructions.** The node does no fetch of
anything it carries, obeys nothing embedded, and uses it only to compute (purely) its
**box + window**. It then **checks on its own** against ITS allowlist sources (Phase B)
and confirms or rejects with its own evidence.

**Matching by OVERLAP (inflate-and-overlap), NOT by key/bucket equality.** Grid rounding
has an edge cliff (silent failure ~5–11%). The unified predicate `boxes_within` (zone) +
`intervals_within` (window) with the per-type tolerances (`spatial_tol_km`,
`temporal_tol_s`) is used: tolerance centered on each event, no edges, and the same for
earthquake (degenerate) and region. The **contract between nodes** is `criteria_version`:
only those sharing the same version match.

Contract decisions (named, not invented lightly):
- **Representative zone = bbox of the `zone`; window = `[min,max]` of the cited
  `event_time`s** — FORCED: a serialized dossier carries only zone and times (the
  `SourceCitation`s have no coordinates). Earthquake → near-point box/interval.
- **Ambiguity:** if it matches >1 own event, it confirms against the closest in (space,
  then time; box center) and flags `ambiguous`; it does not crash.
- **Price of the single model (accepted drift):** confirmation of real quakes ends up ~km
  looser than the previous center-to-center (box-to-box gap = `|Δc| ≤ tol + half-widths`),
  well below 100 km. Bit-exact in clustering (Phase B) and in point-zone matches. It is
  unavoidable with a single predicate subsuming point and region.

**Zone predicate = integer box, NOT a literal great-circle** (decision forced by
evidence): Phase B uses a box in µ° so the decision is identical across nodes; the
great-circle (haversine) needs float trig, which is not bit-identical across platforms →
it would reintroduce the cross-node non-determinism we are hardening. For "same event"
pairs (~km) both give the same verdict.

**Edge vs core:** the listener/parsing (`sources/proposals.py`) and the orchestration
(`sources/node.py`, which does the fetch) are EDGE; the confirmation rule and the identity
predicate (`confirmation.py`) are pure CORE. The Confirmation is produced as a typed
object; publishing to Nostr is deferred (there is no transport to reuse within
`corroborator/`). The "now"/query window are injected inputs (ops), not a daemon.

## Nostr transport (done)

EDGE layer (`sources/`) that publishes and reads SIGNED Proposals/Confirmations on relays.
The core does not change except to extend the canonicalizer to `Confirmation` (the SINGLE
source of JCS in the core; two canonicalizers would diverge and break cross-node
verification). Invariant 1 intact (the core scan stays green).

- **Identity:** `HMAC_SHA256(master_key, "sadaka:corroborator:nostr:identity:v1")` →
  secp256k1 secret (retry if out of range). `master_key` INJECTED. x-only pubkey (BIP340)
  = node identity. Distinct from the Vokter assistant.
- **Signing:** BIP340 schnorr **copied from the reference** (`sources/_bip340.py`, public
  domain) behind a **thin interface** (`signing.Signer`) swappable for `coincurve` without
  touching callers. Validated against the **19 official vectors** (exact signature + verify
  in both directions, including the malformed ones).
- **NIP-01 event:** `content` = the core's canonical bytes (JCS). The **id** uses NIP-01's
  own serialization (`[0,pubkey,created_at,kind,tags,content]`, no spaces, own escapes) —
  distinct from JCS; implemented separately and tested by rule.
- **Reading = NO trust (invariant 4 live over the relay):** verifying the ENVELOPE's
  signature authenticates the author (needed for the k-of-n), but the content remains
  UNtrusted and goes through the SAME Phase C path (`parse → fetch allowlist ONLY →
  evaluate → confirm`). Tested with a VALIDLY SIGNED and poisoned event: zero fetches off
  the allowlist, verdict identical to the clean version, and mendacity → rejection.
- **Relays:** configurable list, several (replication, none trusted). Transport INJECTABLE
  (`relay.Transport`); `WebsocketTransport` with lazy import of `websocket-client` → the
  suite runs without the dep. k-of-n = a consumer gathers Confirmations from k independent
  node pubkeys (consumer layer, not this module).

**Kinds + tags (provisional, regular/append-only):** Proposal `kind 1314`, Confirmation
`kind 1315` (distinct kinds → subscription by type). Tags = ONLY index/filter hints:
`["t", crisis_type]`, `["v", criteria_version]`; the Confirmation adds `["e", <proposal
id>]` and `["p", <proposer pubkey>]` as a NON-authoritative pointer. A reader matches by
the Phase C proximity predicate, **NEVER** by tag equality.

**NIP-01 id interop — CLOSED (cross-test against nostr-tools v2).** 7 varied events were
generated (unicode, quotes, slash, backslash, escapable controls, empty, multiple tags,
unicode in a tag, and a real dossier) and OUR code's id matches `nostr-tools`'s in all 7.
In addition, schnorr crosses in both directions (nostr-tools verifies our event; we verify
theirs). Fixed as a hermetic fixture (`tests/fixtures_nostr_interop/`, no node at
test-time); `test_nostr_interop`. The crypto is also anchored to the 19 official BIP340
vectors.

## Conflict vertical — UCDP (done; ratified 2026-11-30)

The first NON-seismic type on the same zone+window model. Pure core intact (invariant 1):
the **aggregation is a pure rule**; the edge only downloads/parses/quantizes.

- **Access (D1).** Source = **UCDP Candidate** (monthly GED, near-real-time), **CC BY 4.0**
  (redistributable). **ACLED EXCLUDED by license** (NC-ND) — not used, not cited. Option A:
  **direct download**, no credential (UCDP doesn't know who queries). Verified at build that
  `ucdp.uu.se` serves the CSV bytes **directly** (200, `text/csv`, no redirect to a CDN) →
  allowlist (invariant 3) `+ ucdp.uu.se`, https, following no off-list redirects.
- **Aggregation = the crux (D2).** A conflict event is NOT an incident: it is **folded** by
  `(source, conflict_new_id, adm_1)` — UCDP itself decides what "a conflict" is (no arbitrary
  radius), **split by its own `adm_1`** so the zone is **fine** (whoever is "in the zone"
  gets paid; a country-box would let anyone in the country claim). Zone = **bbox of the
  IN-WINDOW incidents** (the *recent* footprint, not all history); window = `[min date_start,
  max date_end]`; severity = **sum of `best` deaths**; threshold = absolute floor of
  in-window deaths (`min_severity`, tunable; v0=25, to calibrate in the pilot). Grouped by
  source so as NOT to sum across sources (cross-corroboration is another step). All integer
  and deterministic. **Does not need the region→bbox table** (that's only for OCHA, which
  gives a region without coords). The window `[min date_start, max date_end]` is
  **definitional** (the real period of combat), NOT a filter: "recent" is bounded by the edge
  filtering `date_start` to the query window; the candidate is **not discarded by span**
  (that dropped exactly the most SUSTAINED conflicts whose `date_end` overruns the window by
  a few days — 3 in October 2026).
- **PRECISION filter at the edge (founder's decision, 2026-11-30; core intact).** The UCDP
  parser keeps only incidents located to **province (ADM1) or finer**: `where_prec ∈
  {1,2,3,4}` (GED 25.1 codebook: 1 exact · 2 ~25 km · 3 ADM2 centroid · 4 ADM1 centroid)
  **AND** `adm_1` non-empty. Discards 5 (linear feature/fuzzy polygon), 6 (country only), 7
  (international) and empty `adm_1`: **don't pay as a giant box something located only at
  country/region level**. **DECLARED LIMIT (not a bug):** conflicts located only at country
  level are OUT for now. Live (October 2026) this removes the Ukraine/Russia ~559 km box
  (empty adm_1) but **Donetsk oblast ~185 km still surfaces**; cost: 59→55 candidates (only
  4 fewer).
- **Residual that REMAINS (deferred, correct):** genuinely huge provinces —`adm_1` present
  but the centroid/box is large (Balochistan ~887 km; **9 candidates >300 km**). `adm_1`
  doesn't fix it: it needs the **deferred region/sub-adm table** (OCHA increment). UCDP gives
  nothing finer on its own.
- **Fit without breaking the quake (D3).** `InstitutionalSignal` gains **additive fields
  with defaults** (box `*_min/max_udeg`, `time_end`, `group_id`, `subregion`, `country`) +
  methods `box()`/`interval()` (point = degenerate case). Predicates
  `conflict_same_zone/_window` over box+interval reuse `boxes_within`/`intervals_within`;
  `aggregate` pluggable in `CrisisSpec` (identity = quake). The quake's point and `evaluate`
  are NOT touched → its tests and invariants 1–5 stay green.
- **Independence = ONE graph, ONE rule (D4).** No per-type rule and no exception for the
  quake. A single union-find with **two edge classes**: (1) **product derivation**
  (GDACS→USGS, already there) and (2) **shared process** (NEW: IPC/PMA/FEWS = one component).
  Uniform rule **≥2 independent components**: the quake passes with no exception (USGS⟂GEOFON
  = 2); conflict v0 with UCDP only = **1 component → proposes but does not self-corroborate**
  (OCHA will be the 2nd, next increment). "Channel" is just the human label of an entangled
  group; it is **encoded as edges**, not as a separate axis. The edge set is **versioned**
  (`INDEPENDENCE_GRAPH_VERSION`) and enters the contract, like `criteria_version`. **Still 5
  invariants, not a 6th.**
- **"Proposes but does not self-corroborate" (a).** Output = an **`EventCandidate`** for
  human review (Phase 2: the detector suggests, the human approves): **not signed, not
  published** (no kind-1314, **no bump of `PROPOSAL_SCHEMA_VERSION`** — that bump comes with
  OCHA). It declares `auto_corroborable` and why (components, press).
- **`requires_press` ⟂ independence (b).** **Orthogonal** axes: `requires_press` (disputed
  fact, invariant 5) and ≥2 components are **distinct** requirements. *(SUPERSEDED in the OCHA
  increment: conflict moves to `requires_press=False` — OCHA is the 2nd institutional
  component that acts as the reality check, the role the press was going to play. See the
  OCHA section.)*
- **Threshold to calibrate (not fixed as truth).** `min_severity=25` (deaths/adm_1/window) is
  the **dial that decides what gets SURFACED for human review**; in Phase 1 it does NOT gate
  money (the human approves), so better to surface too much than too little. A reasoned
  placeholder, to calibrate in the pilot.
- **Real-data test (2026-11-30).** The October 2026 Candidate (2224 incidents after the
  precision filter) → **55 candidates** ≥25 deaths/adm_1, **all `auto_corroborable=False`**
  (1 component): Yemen/Sudan/Ethiopia/Nigeria/Pakistan/Ukraine (Donetsk). Each candidate is
  **traceable** (`conflict_id` + `conflict_name` from UCDP). Hermetic fixture = conflict 309
  (Sudan) in `tests/fixtures_ucdp/`.
- **Deferred (NOT in this increment):** OCHA (2nd component) + `code→bbox` table (region
  without coords) + `schema_version` bump; press (invariant 5, v1); LLM (never in v0).

## Conflict vertical — second component OCHA (done; ratified 2026-11-30)

OCHA unlocks conflict AUTO-CORROBORATION: UCDP (events with coordinates) + OCHA (active
humanitarian plan) = **2 independent components** → from "proposes" to `EventProposal`.

- **Key finding (verified live):** OCHA's plans (HPC) are **country-level** (`adminLevel 0`),
  not province. Ratified reframe: OCHA **does not pinpoint**, it is the **INDEPENDENT REALITY
  CHECK** (the humanitarian system recognizes a crisis in that country); the precision of who
  gets paid is provided by UCDP. And it **filters**: a UCDP conflict in a country **with no
  active plan does not self-corroborate** (it stays a candidate) → discards flares in stable
  countries.
- **Access (D1).** OCHA's OWN API `api.hpc.tools` (not ReliefWeb, an aggregator). Verified at
  build: **open, no auth**, HTTP 200 JSON. HPC Tools data = **Public domain / CC0**
  (redistributable). Allowlist `+ api.hpc.tools`.
- **`ISO3 → country bbox` table (D2a), BY HAND, versioned.** Since OCHA is country-level, the
  table is country→box (not province P-code). Minimal (6 target countries with a plan),
  `REGION_TABLE_VERSION` in the contract, **lookup at the EDGE** (the adapter builds the box;
  the core receives it ready). Refining UCDP's huge provinces (D2b) is **out of scope** here
  (it is UCDP-side work via `adm_2`, not this table).
- **Zone-at-corroboration rule (D3).** The payout zone = the box **NOT derived from the
  table** (the coordinate one, UCDP), never OCHA's coarse box: OCHA only corroborates, it does
  not inflate the precise zone. OCHA-only (no UCDP) → zone = country box = **coarse precision,
  declared limit.**
- **OCHA matching = country IDENTITY, not geometry (correction found at build).** The overlap
  of rectangular boxes **leaks at borders**: an incident from Wadi Fira (CHAD, of Sudan's
  conflict 309) falls inside Sudan's bbox, and Balochistan (Pakistan) inside Afghanistan's → a
  false cross-corroboration that **would break the "no plan → no self-corroboration" filter**.
  It is matched by `country_iso` (a minimal UCDP-name→ISO3 map, at the edge) + overlapping
  window. It is the literal reading of the ratified "same country, overlapping window"; the
  geometric overlap was a proxy that breaks. OCHA corroborates **per-event** (not per
  cluster): its country box would touch every province, so it is joined to each UCDP event
  separately and **never merges provinces** (it preserves precision).
- **`schema_version` bump (D4), additive and wire-safe.** A SEPARATE type
  `RegionEventProposal` (`schema_version=2`, fields `region_code` + `region_table_version`);
  non-region events (quake, UCDP-point) stay **v1 byte-identical**. The parser **discriminates
  by version** and accepts {1,2}; `PROPOSAL_SCHEMA_VERSION` does NOT change (changing it would
  reject the v1s). Anchored interop immune (verified: pure BIP340 vectors; cross-val with
  nostr-tools on frozen bytes; digest compares across environments with no golden hash). The
  first conflict `EventProposal`s (UCDP+OCHA) are v2.
- **OCHA proposes (D5).** OCHA alone = 1 component → `EventCandidate` (country, coarse box),
  like UCDP alone. UCDP+OCHA (same country, window) = 2 components → `RegionEventProposal` v2.
- **OCHA threshold/window (decision 2).** Window = the plan's active year. Threshold =
  **existence** of a published active plan (binary, `severity=1`); OCHA does not rank severity
  (that is given by UCDP via deaths). Tunable.
- **Real-data test (2026-11-30).** UCDP October 2026 + OCHA 2026 plans → **19
  `RegionEventProposal` v2 auto-corroborated**, each citing exactly {UCDP, OCHA}, with a
  province zone (not a country one): Yemen/Sudan/Congo/Ethiopia/Somalia. The country identity
  removed 3 border false positives (Balochistan tagged AFG) and OCHA double-counting. Hermetic
  fixtures in `tests/fixtures_ocha/` (plans) and `tests/fixtures_ucdp/`.
- **Deferred:** refine UCDP's huge provinces (`adm_2` side); press (invariant 5, v1); LLM. **5
  invariants, not 6** (the table version is contract/data, like `criteria_version`).

## Cross-node conflict confirmation — v2 (done; ratified 2026-11-30)

The Phase-C analog for conflict: a node that receives another node's v2 `RegionEventProposal`
over Nostr confirms it by **re-deriving it from ITS own sources** (UCDP+OCHA), never trusting
the proposal. The quake's path is **byte-identical** (its `evaluate`/`confirm`/digest intact).

- **Dispatch by type at the EDGE (`node.py`), not in `evaluate()` (D1).** `evaluate()` (quake)
  and `evaluate_conflict()` stay separate pure functions; `node.py` dispatches by
  `incoming.crisis_type` validating the class: only `(EARTHQUAKE, EventProposal)` and
  `(CONFLICT, RegionEventProposal)` are valid pairs (a v1 claiming to be "conflict" is
  rejected). The entry point's signature gains conflict parameters (`ucdp_dataset_file`, epoch
  window, `current_year`, injectable UCDP/OCHA fetchers); the quake keeps `start`/`end`/`fetch`
  → its callers don't change. "Gathering my signals" is per type (edge). Invariant 1: dispatch
  and identity pure, fetch at the edge.
- **`confirm_conflict()` identity (D2), pure and SEPARATE from `confirm()`.** It matches by
  corroboration identity (not bytes): **`region_code` (country) FIRST** — the discriminator
  that avoids the border leak (two province boxes on either side fall within `spatial_tol_km`
  after inflation); then overlap of the coordinate box (UCDP); then window overlap (loose
  representative — country + province-box already identify). Mendacity: a fake zone/country
  finds NO own proposal that matches → rejection (the node only trusts its re-derivation).
- **STRICT rejection with <2 components (D3), by construction.** `own_events` = only the
  proposals (>=2 components) from `evaluate_conflict`; a node that saw UCDP but NOT the OCHA
  plan has a *candidate*, not a proposal → no match → reject. A `CONFIRMED` means "I
  independently reproduced a >=2-component event" (what the k-of-n counts). The dominant
  divergence = **crossing UCDP's death threshold** (monthly dataset + window); nodes at the
  threshold edge abstain (healthy). **Only `CONFIRMED` are published**; a `REJECTED` = absence
  of confirmation (publishing them would be noise; a dispute/reputation signal is Phase 2-3,
  not v0).
- **k-of-n with no new consumer (D4).** `Confirmation` stays the same (`matched_point` = box
  center, `matched_origin_time` = window start, `crisis_type`, `criteria_version`); the
  grouping by `["e", proposal_event_id]` is type-agnostic. The actual count stays deferred
  (consumer layer).
- **Invariant 4 live over conflict.** Order `verify_event → parse → dispatch-by-type →
  fetch(own allowlist)`: an invalid signature **cuts before touching the network** (0 fetches).
  Adversarial test over a v2: a spy covering BOTH fetchers (UCDP+OCHA) → zero fetches with
  anything from the proposal and window/year INJECTED; differential poisoned ≡ clean; mendacity
  (fake country/zone) → rejection.
- **Sanity with real data (2026-11-30) + a LIMITATION that weakens D3 — [RESOLVED in the
  "Per-conflict identity" increment, see next section: 13/19 → 0/19 ambiguous].** The **19** v2
  proposals self-confirm all 19 on a 2nd node with the same fetch (0 rejections), and **13/19
  come out `ambiguous`**. That is NOT just noise: it proves the **confirmation identity is
  NON-UNIQUE at the province level**. The identity = `region_code` + box within 50 km + loose
  window, so `CONFIRMED` actually means "I reproduced **some** >=2-component event in this
  country and province-area", **not "I reproduced THIS conflict"**. Demonstrated: a node that
  derived a **sibling** conflict in the same province (another `conflict_new_id`, e.g. in
  Ituri/COD) **confirms a proposal for a conflict it NEVER derived** (candidates=1, not even
  `ambiguous`). Security consequence: a **plausible** zone next to a real conflict is confirmed
  (the mendacity guard only rejects zones **far from everything**, not per-conflict); an
  attacker could support a fabricated proposal in the zone of a nearby real conflict. It is
  looser than the quake (near-point), amplified by the huge-province residual. It **empirically
  contradicts** the ratified premise "country + province-box already identify".
  - **Refining is NOT narrowing the window** (siblings share the window): the only
    discriminator is the **per-conflict identity (`conflict_new_id`)**, which **is not on the
    wire** (`SourceCitation` carries source/severity/event_time/hash, not `group_id`) →
    refining it requires a **schema change** (add `conflict_id` to proposal/citation).
    Founder's decision for the next increment.
- **Deferred:** [per-conflict identity → DONE below]; k-of-n count (consumer); partial
  confirmation (saw-UCDP-not-OCHA) as a new state; press (invariant 5, v1); LLM. **5
  invariants, not 6.**

## Per-conflict identity — closes the cross-event hole (done; ratified 2026-11-30)

Closes the previous limitation: `CONFIRMED` again means "I reproduced **THIS** conflict", not
"some event in this zone/country". The change is to carry the specific conflict's identity onto
the wire.

- **Identity = `(conflict_id, subregion)` EXACT (D1).** `conflict_id` = UCDP's `conflict_new_id`
  (the same on all nodes, deterministic from the public dataset); `subregion` = `adm_1`.
  `conflict_id` alone is NOT enough — a conflict is split by province into distinct payouts
  (West Kordofan vs Blue Nile of 309), so the identity is the **full aggregation key**. `adm_1`
  is a NAME (string, no P-code): exact match, and fail-safe — a spelling drift causes **false
  rejections (abstention), never false confirmations**. Extra benefit: anchoring on the stable
  `conflict_id` makes confirmation **robust to monthly release drift**.
- **Box and window = CONSISTENCY, not identity.** After matching `(conflict_id, subregion)`
  exactly, overlap of the coordinate box (UCDP) and of the window is required, plus consistency
  of `region_code` (country). So a real `conflict_id` hung on a fabricated zone does not match
  (the box re-derived from the real conflict does not overlap).
- **Where it goes (D2).** Fields `conflict_id` + `subregion` in `RegionEventProposal`, **NEVER
  in `SourceCitation`** (shared with the quake → it would move it). The **quake stays
  byte-identical** (`EventProposal` v1 with no `conflict_id`, `confirm()` by box+window intact).
  Every `RegionEventProposal` is UCDP+OCHA → **always has a `conflict_id`**; there is no
  OCHA-only proposal (OCHA-only = a 1-component candidate, not cross-node confirmed). It
  composes with the precision filter (`adm_1` never empty) and the country fix (309's
  cross-border in Chad = a candidate).
- **MANDATORY is the security contract (D3).** `conflict_id` + `subregion` **required and
  non-empty**; the parser rejects if they are missing (optional-with-default would reopen the
  match-by-box-only). **Additive within v2** (not a bump to v3): v2 had a one-commit life and
  **no v2 was published/anchored on any relay**, so redefining its fields is safe; had it been
  published, it would have been a bump to v3. Anchored interop immune; the quake digest intact.
- **"Wobble" of ±tolerance = BOUNDED residual, declared (not closed).** The identity is
  unforgeable, but the box is by tolerance (`spatial_tol_km`=50): an attacker can still push the
  payout zone ~50 km and confirm. Deferred mitigation (consumer layer): `matched_point` anchors
  to the **real** center of the confirming node, so a consumer bounds the push by cross-checking
  the proposal zone vs the confirmation centers.
- **Invariant 4 — extended adversarial test.** Over a conflict v2: (1) real zone + another/
  missing `conflict_id` → rejection (missing is cut by the parser); (2) real `conflict_id` +
  fabricated zone FAR → rejection (box does not overlap). Plus: zero fetches off the allowlist,
  an invalid signature cuts before the network, and the pin of **non-ASCII** `adm_1`
  ("Maï-Ndombe") byte-stable in the JCS digest across environments.
- **Result with real data (2026-11-30).** The 19 v2 proposals self-confirm all 19 on a 2nd
  node, now with **0/19 `ambiguous`** (previously 13/19): each matches EXACTLY the own events of
  its `(conflict_id, subregion)`, not siblings. The cross-event hole (a node that only saw a
  sibling confirmed) is **closed** (regression in tests).
- **Deferred:** k-of-n count (consumer) + wobble cross-check; partial confirmation; press; LLM.

## Dependencies

- Core + fetchers + confirmation + signing: **stdlib** (schnorr copied, not imported).
- Transport: **`websocket-client==1.8.0`**, an OPTIONAL pinned dep (extra `nostr`), lazy
  import. (Pin to verify/adjust at install.)

## Language and coexistence

Pure Python in the core (the names `rules.py`/`zone.py`/`dossier.py` are deliberate). Runtime
with no external dependencies (only stdlib: `urllib` at the edge); pytest only for tests.
Subsystem independent of the TS `adjudicator/`.

## Noted tasks (not now)

- **Split to its own repo** — small, headless and auditable — before distributing it as a node.
  It currently lives in `sadaka/corroborator/` inside the monorepo: fine for development, but
  the node is distributed separately. (Maintainer's note.)

## Pending / open

- **Fetch query window** (`starttime`/`endtime`): today it is an explicit caller input (no clock
  in the adapter). The recurring scheduler ("every 6h") and where "now" comes from is Phase C /
  ops.
- **EventType in USGS `text`:** it doesn't carry that column (earthquake assumed); if types are
  mixed one would pass `eventtype` in the query or filter by catalog.
- The full list of 20–30 allowlist sites (`sadaka-fuentes-eventos.md`) = v1.
- Caveat to validate live with more volume: overlap/drift between USGS/GEOFON catalogs over long
  windows (in the recent sample the top 4 events matched).
