# Fingerprints of each release

For every APK that is distributed: its `versionCode`, the fingerprint of its content
(`node reproducible/comparar-apk.mjs --huella <apk>`), the commit it was built from, and the
pinned toolchain. Anyone can recompute the fingerprint and compare.

The toolchain is the same for every row below, and it is the one `construir.sh` pins: image
`sha256:d8f38a1b…` (JDK 21), Gradle 9.6.0 (`bbaeb2fe…`), cmdline-tools `c71a5ad0…`, platform 37.0,
build-tools 36.0.0, AGP 9.5.3, and every library artifact by SHA-256
(`gradle/verification-metadata.xml`).

| versionCode | Fingerprint | What it is | Reproduced |
|---|---|---|---|
| **9** (current) | `8eda07d1c91b8a0095ce5616ad6336f26be6b2039ecd209a1c288a85eb2b740b` (859 entries) | The app publishes to relays picked by measuring them with a record-sized probe. Half of the previous four were doing nothing: one would not connect at all, the other refuses a 24 KB record from a throwaway key. A record on fewer relays is a record more easily lost, and a lost record cannot be paid. The record format is unchanged (v8) | **Built once** (6-dic-2026) |
| 8 | `548c4e8f406b8e338e39a2ca64fc5bd6890979f750cf7300ac9b4301f9b3cfff` (859 entries) | What the time rule counts are the OPERATORS that agree, not the answers: three servers of one owner no longer hide two independent operators that do agree, which used to leave an honest person with no time. The record format is unchanged (v8) | **Built once** (5-dic-2026), signed and compared against the unsigned APK: identical. Its behaviour cannot differ from 7's with today's four servers, each of a different owner; the two implementations of the rule, the app's Java and the donor's JavaScript, are compared over 14 cases, this one among them |
| 7 | `9a5b7bb11f38c88ff7b81e2ddc96f56fcf0ab10d392256bf30e69ad025a61ed0` (859 entries) | Superseded by 8. A time counts only if servers of different OPERATORS agree, not just different names (B3) | **Yes, on a second machine** (5-dic-2026): another distribution, another container engine, another path — same fingerprint. See "Reproduced on a second machine" below. This is the build the recipe was proven on |
| 6 | `a211caec05ccaefc45c6d73b556a34d38878ab6c39ea00c44fbb44244e65b076` (859 entries) | The block header travels inside the record (v8) and the app checks it itself, so no explorer has to be believed about the block the gestures come from. Superseded by 7 | **Built once** (5-dic-2026), signed and compared against the unsigned APK: identical. Run end to end on the real network: see below |
| 5 | `a886c1b84cca98ebe42d14aec4183c98bf5c24460c5ecf486ab4cbd98f3f6e3e` (859 entries) | Superseded by 6. Openings, closings and records on a regular Nostr kind, which nobody can rewrite. Its records (v7) carry no block header, so they are no longer accepted | **Built once** (5-dic-2026), signed, and run end to end on the real network (event `prueba14`) |
| 4 | `080ccd43b90029ffd6a8f2d6284b6bdac2265d158ebfb0ce01aab1cc410e1646` (859 entries) | Superseded by 5. Published on an addressable kind, where the operator could have replaced an opening after the fact | **Three times on one machine, with different inputs** (5-dic-2026): see below |
| 4 (never distributed) | `417cb4b626fd5ca439c273f1b008d8aabe5f241e45a2d8dfa59ef596d4a47aa4` | Built by hand in Android Studio, with `dependenciesInfo` and `vcsInfo` still in. It only ever ran on the author's own phone, during the pilot test of 5-dic-2026 | **No.** It is written down so that an APK with versionCode 4 and this fingerprint is recognizable as what it is: not a release |

The release certificate is
`5474337067eec75983539d030c3290790eb333003ecafbf5c28a72c9a0381ea0`
(`VHQzcGfux1mDU50DDDKQeQ6zMwA+yvv1wopyyaA4HqA=`, which is what `APP_SIGNATURE_DIGESTS_B64` holds
and what the chip attests inside every record).

**There is no commit column on purpose**: the fingerprint of an APK does not depend on the commit
it was built from (`vcsInfo` is off, so that two checkouts of the same code give the same APK).
What it depends on is the content of `tools/android-probe/`, which is published in full. To find
the commit for a fingerprint, look for the one that added its row here.

**versionCode 6, tested end to end on the real network** (event `prueba15`, 5-dic-2026): opening
`dc2664d129c9` published and signed for 20:59:00 Madrid; challenge done on the phone at that
instant with the app fetching the block header and checking it itself before deriving the
gestures; the record (v8, with the header inside) published by the phone and **verified in full by
the operator before closing** — chip, Roughtime, gestures, location and the header, that last one
without asking any explorer; closing `7c5a1525af84` naming block 978925 as the one that decides
the order of the cap, published on all four relays and sealed by four OpenTimestamps calendars;
and the donor, run with `--online`, fetching the record by id, verifying the chain, checking that
order block against an explorer, and reaching `Verified, to be paid: 1`.

The payment itself was not repeated for this event (it was settled on versionCode 5, and the
payment path does not depend on the record format).

What follows is the earlier run of versionCode 5, kept because it is the one that ends in a
settled Lightning payment.

**versionCode 5, end to end** (event `prueba14`, 5-dic-2026): opening signed by the
operator key and published at 19:26:00 Madrid; challenge completed on the phone at that instant;
the phone published its own record; the closing
`fe44d3a9197506230b6294e025c2675baa67ec523ce14c2f2eae47f0843bf278` listed it, sealed by three
OpenTimestamps calendars; and the donor tool fetched that record by id, verified the attestation
chain, the Roughtime answers, the gestures and the location against the opening, and resolved the
payout address. Running the closing a second time was refused, as it must be.

What was NOT settled in this test: the payment itself. The wallet behind the NWC connection had
insufficient funds, so Sadaka got as far as the invoice and the wallet declined; a second attempt
for a smaller amount was then refused by Sadaka itself, because the split of that event was already
frozen at the first amount (which is what stops two donors paying different shares for the same
event). A settled payment over NWC was tested the same day on versionCode 4, and the payment path
does not depend on the kind: it runs on the rows the donor has already verified.

## What was actually checked, and what it leaves open

`080ccd43…` came out of three builds whose inputs differed on purpose:

1. From a separate Android Studio project directory, with the JDK that Gradle downloaded from
   foojay at build time (`OpenJDK25U-jdk_x64_linux_hotspot_25-any-vendor-25.0.3_9`) and the Gradle
   that the project's wrapper downloaded.
2. The same again, to see whether anything in the build was recording a time, a path or an order.
3. From the project as published in this repository, with the JDK 21 of the container and the
   Gradle installed in the container by checksum — the two downloads of (1) removed, which is what
   `construir.sh` now does.

So: nothing in the APK depends on the time of the build, on the JDK version, on where the project
sits, or on how Gradle got there. And the project published here builds the APK that is
distributed, which before (3) nobody outside could have checked, because the project was not
published — only the sources and four templates were.

Then the APK of (3) was signed with the release key and compared against the unsigned one,
entry by entry: identical. Signing adds its own block and changes no file inside.

A fourth build, with the libraries pinned by SHA-256, gave the same fingerprint again — and
altering one of those checksums on purpose stopped the build ("Dependency verification failed for
configuration ':app:releaseRuntimeClasspath'"), which is how we know the pinning is enforced and
not just a file sitting there.

## Reproduced on a second machine

What was reproduced is the **recipe**, on versionCode 7. Each row above says how many times its own
APK was built; "Built once" means exactly that, and does not borrow this section's word. A release
built once on a recipe proven on two machines is not the same claim as a release built on two
machines, and the table keeps them apart on purpose.

On 5 December 2026 `construir.sh` was run on two machines that share as little as two machines
reasonably can, and both produced
`9a5b7bb11f38c88ff7b81e2ddc96f56fcf0ab10d392256bf30e69ad025a61ed0`, 859 entries:

| | Machine A | Machine B |
|---|---|---|
| Laptop | ThinkPad E15 Gen 2 | ThinkPad L490 |
| System | Ubuntu | Fedora 45 |
| Containers | Docker | podman 6.2.1, rootless |
| SELinux | absent | **enforcing** |
| User | `harry` | `bilal` |
| Project at | `~/Documents/SADAKA APP/sadaka-public/tools/android-probe` | `~/sadaka-verificar/tools/android-probe` |
| Source | the working tree it was written in | `git clone https://github.com/manelomanu/Sadaka.git` |

Machine B is the interesting one. It took the code the way a stranger would — cloned from the
public repository, nothing else — and it had never built this project, so every piece of the
toolchain was fetched fresh and checked against the checksums in `Dockerfile` and
`gradle/verification-metadata.xml`. The two home directories and the two project paths are
different, and the APK is the same, which is what shows that no path of the host reaches inside
it: the build happens at a fixed path, as a fixed user, in the container.

Machine B also asked which registry to pull the base image from — podman does not assume
`docker.io` the way Docker does — and offered three, all for the same `sha256:d8f38a1b…`. That is
the pin doing its job: whichever registry serves that digest serves the same bytes. The `FROM`
line now names the registry anyway, so nobody else is asked the question.

## What this still does not rule out

Both machines belong to the same person and were sitting on the same network. What two machines
rule out is anything local to one of them — a stale layer, a mirror, a half-installed SDK, a path
or a user leaking into the output. What they do **not** rule out is the supply chain above them:
if an artifact served by `docker.io`, `services.gradle.org`, `dl.google.com` or Maven Central was
already something other than what its publisher released, both machines would have fetched the
same wrong thing and agreed about it. The checksums in this repository pin those bytes, but they
were measured here, on 5 December 2026, on that network. Closing that gap needs somebody else,
somewhere else, checking them against what the vendors publish — which anyone can now do, because
the recipe runs on their machine too.

Also still untested: anything that is not x86-64 Linux.
