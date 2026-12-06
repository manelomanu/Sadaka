// Shared settings of the public record (prototype).
// Relays are untrusted carriers: they can hide records, never forge them. To use others (for
// instance an own relay), set SADAKA_RELAYS to a comma-separated list of wss:// addresses.
// Measured, not chosen by reputation, and measured AT THE SIZE OF A REAL RECORD: `node
// probar-kind.mjs --kind=2178 --kb=24 --relays=<list>` publishes a 24 KB throwaway event and
// asks for it back by id AND by tag. The size is the point — offchain.pub takes a 200-byte probe
// and refuses a record, so an earlier measurement with a small one was simply optimistic.
//
// Of sixteen public relays tried on 6-dic-2026, seven worked. Four refused by policy and always
// will: offchain.pub and nostr.bitcoiner.social want a web of trust, nostr.einundzwanzig.space
// wants NIP-05, relay.utxo.one takes only its owner's notes. A Sadaka record is signed by a
// throwaway key with nothing behind it — which is what keeps the person anonymous — and that is
// precisely what those relays filter as spam. The usable set is therefore smaller than "the
// public relays" and will stay that way, which is the argument for running our own.
//
// relay.damus.io is kept here although it would not connect that day: for a donor, looking in
// one more place costs nothing. It is NOT in the app's list, where a phone on a bad connection
// would waste its one chance on a relay that does not answer.
//
// This list is longer than the app's (SadakaConfig.RELAYS, still four), and that asymmetry is on
// purpose while the app waits for its next release: a donor LOOKING in more places than the phone
// PUBLISHED to costs nothing and can only find more — a relay can hide a record, never forge one.
//
// Taking a relay's "accepted" for durability is the mistake to avoid. Records from the evening of
// 5-dic were served by only two of these the next morning. Which relays actually KEEP an event is
// a different measurement, made by re-running the probe days later with --id, and the honest
// answer today is that nobody should rely on any of them for it.
// The first one is Sadaka's own, as a Tor hidden service. It is here for DURABILITY, not for
// trust: the public relays are a transport and drop what they carry (see below), and a record
// that is nowhere is unpayable however valid it is. Ours keeps everything.
//
// It is not a weak point. A record is signed and checked by content, so our relay cannot forge
// one; if it HID one, the public relays still have it and the donor merges what all of them
// give. Availability and truth are different things, and only the first one rests here.
// Reaching it needs Tor running locally (nostr-pool.mjs routes .onion through SOCKS); where
// there is none it fails like any relay that is down, and the rest cover.
const DEFAULT_RELAYS = ['ws://hqdb4znf4ybbiejakelhmto4rh5ebznxh3ogpscqauaypr3rweeekwid.onion', 'wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net', 'wss://offchain.pub', 'wss://nostr.mom', 'wss://relay.snort.social', 'wss://purplerelay.com', 'wss://relay.nostr.wirednet.jp'];
const envRelays = (process.env.SADAKA_RELAYS || '').split(',').map((r) => r.trim()).filter((r) => /^wss?:\/\/[^\s]+$/.test(r));
export const RELAYS = envRelays.length ? [...new Set(envRelays)] : DEFAULT_RELAYS;
// The Nostr kind of everything this protocol publishes: openings, closings and records, told
// apart by their tags. It is a REGULAR kind (1000..9999 in NIP-01), so relays keep every event and
// nobody can replace one.
//
// It used to be 30078 (NIP-78, application data), which is ADDRESSABLE: an author can publish
// another event with the same kind and `d` tag, and relays drop the first one. For an opening —
// a commitment to an instant and a zone that donors check records against — that is a hole: the
// operator could change the terms after the fact and a donor would see one valid opening, the new
// one, with nothing public to contradict it. The OTS seal does not help, because that file is the
// operator's. On a regular kind both openings stay on the relays and pickOpening() refuses to
// accept either, which turns an invisible swap into a loud failure. The same goes for records:
// nobody can make one vanish after a closing has listed it.
//
// The number is not load-bearing (filters also match our tags, and everything is signature- and
// content-checked), but a quiet one keeps queries small. Relay support was measured, not assumed:
// `node probar-kind.mjs --kind=2178`.
export const KIND = 2178;
export const eventTag = (ev) => `sadaka-event-${ev}`;
// The biggest a record may be. Anything larger is not read as one, which is what keeps a flood of
// junk carrying an event's tag from asking for gigabytes of memory. A real record measured 23,891
// bytes on 5-dic-2026 (certificate chain 4,511, transcript 10,766, Roughtime answers 7,749,
// signature 96), so this is almost three times one. If the app ever writes bigger records, this
// number goes up WITH the app: an honest record over the cap is an honest person silently left
// out, and the tools say out loud when they drop something for size (selftest keeps the margin).
export const MAX_RECORD_BYTES = 64 * 1024;
// Boot keys accepted in addition to factory boot: GrapheneOS (grapheneos.org/install/cli).
export const GRAPHENEOS_BOOT_KEYS_HEX = [
  'd8f879d10419eddc9fcda6280718be763f6bf12299e1f72df3ea8ad8a8eb7f80', // Pixel 10a
  '55a2d44103e56d5ec65496399c417987ba77730e6488fc60ba058d09fc3caee3', // Pixel 10 Pro Fold
  '141d7fc32af7958a416f2661b37cf6f27bfb376fb5ce616aeaa27a82c7a04f74', // Pixel 10 Pro XL
  '4e8ee8f717754052198ca6d2d3aaa232e2461b4293c0d6f297e519cc778de093', // Pixel 10 Pro
  '3f7415ea26f5df5b14ea6d153256071a7a1af9ce7b0970b7311cc463c7ea02c7', // Pixel 10
  '0508de44ee00bfb49ece32c418af1896391abde0f05b64f41bc9a2dfb589445b', // Pixel 9a
  'af4d2c6e62be0fec54f0271b9776ff061dd8392d9f51cf6ab1551d346679e24c', // Pixel 9 Pro Fold
  '55d3c2323db91bb91f20d38d015e85112d038f6b6b5738fe352c1a80dba57023', // Pixel 9 Pro XL
  'f729cab861da1b83fdfab402fc9480758f2ae78ee0b61c1f2137dd1ab7076e86', // Pixel 9 Pro
  '9e6a8f3e0d761a780179f93acd5721ba1ab7c8c537c7761073c0a754b0e932de', // Pixel 9
  '096b8bd6d44527a24ac1564b308839f67e78202185cbff9cfdcb10e63250bc5e', // Pixel 8a
  '896db2d09d84e1d6bb747002b8a114950b946e5825772a9d48ba7eb01d118c1c', // Pixel 8 Pro
  'cd7479653aa88208f9f03034810ef9b7b0af8a9d41e2000e458ac403a2acb233', // Pixel 8
  '508d75dea10c5cbc3e7632260fc0b59f6055a8a49dd84e693b6d8899edbb01e4', // Pixel 7a
  'bc1c0dd95664604382bb888412026422742eb333071ea0b2d19036217d49182f', // Pixel 7 Pro
  '3efe5392be3ac38afb894d13de639e521675e62571a8a9b3ef9fc8c44fd17fa1', // Pixel 7
];
export const BOOT_KEYS_B64 = GRAPHENEOS_BOOT_KEYS_HEX.map((h) => Buffer.from(h, 'hex').toString('base64'));

// --- What counts as "our app" and "a current record" -------------------------------
// Android package names are not reserved: anyone can build an app called like ours and a
// genuine phone will attest it. What identifies the app is the SHA-256 digest of its
// signing certificate (base64, exactly as the chip reports it). Without this check the
// whole proof (person, two hands, location) can be fabricated by a home-made app.
//
// SHA-256 (base64) of the RELEASE signing certificate. Only an APK signed with that key is
// accepted: a home-made or debug-signed build is rejected. What the key does NOT prove is what
// is inside the APK; for that, the published fingerprints in tools/android-probe/reproducible/
// HUELLAS.md let anyone rebuild this source and check it entry by entry.
export const APP_PACKAGE = 'org.sadaka.probe';
export const APP_SIGNATURE_DIGESTS_B64 = ['VHQzcGfux1mDU50DDDKQeQ6zMwA+yvv1wopyyaA4HqA='];
// versionCode attested by the chip. It is what really tells builds apart (the record version is
// only what the app says of itself), so EVERY security change in the app raises versionCode in
// app.build.gradle.kts and this number with it (selftest.mjs checks they match): otherwise an
// older APK, signed with the same key, would still be accepted and would skip the fix.
//   3: event opening, checked time, three-axis gestures
//   4: both thumbs never leaving the screen, no external pointing devices, no split screen,
//      time on the monotonic clock. First versionCode with a reproducible build (HUELLAS.md).
//   5: openings, closings and records on a regular Nostr kind, which nobody can rewrite (see KIND)
//   6: the block header travels inside the record, and the app checks it itself (M5)
//   7: a time counts only if servers of DIFFERENT OPERATORS agree, not just different names (B3)
//   9: the app publishes to relays chosen by measuring them with a record-sized probe. Half of
//      the previous four were doing nothing: damus would not connect at all, and offchain.pub
//      refuses a record from a throwaway key ("not in our web of trust"). A record that reaches
//      fewer relays is a record more easily lost, and a lost record cannot be paid.
//   8: what is counted are the operators that agree, not the answers. In 7 the largest group of
//      overlapping answers was chosen first and only then checked for operators, so three servers
//      of one owner (ONE opinion) hid two independent operators that did agree, and an honest
//      person was left with no time. It cannot happen with today's four servers, each of a
//      different owner, so no record made by 7 is weaker than one made by 8 — the number goes up
//      because the app's code changed and HUELLAS.md ties each versionCode to one fingerprint.
export const APP_MIN_VERSION = 9;
// Older record versions prove much less (v1: no independent time, no two-finger check, no
// location), so they are not accepted for payment.
export const MIN_RECORD_VERSION = 8; // v5: signed event opening; v6: gestures on three axes; v7: gestures held for most of their window; v8: the block header travels in the record

// El objetivo (target) MÁS FÁCIL que se acepta en la cabecera de bloque que lleva
// un registro. Pone un suelo al trabajo exigido: sin él, un atacante mina en un
// segundo una cabecera de dificultad ridícula, deriva los gestos de su hash y la
// prueba de trabajo no prueba nada.
//
// Medido el 5-dic-2026 con el bloque 978922: bits 0x1701f0a3, dificultad
// 1,451e14, objetivo 00000000000000000001f0a3…. Este suelo es OCHO VECES más
// fácil que eso. La dificultad puede caer como máximo 4× por reajuste, así que
// aguanta una caída completa con margen; si alguna vez la red cayese más que
// eso, habría que subir este número (y un bloque honesto empezaría a rechazarse
// con el mensaje de «dificultad muy por debajo de la de Bitcoin», que es la
// señal de que toca revisarlo).
export const MAX_BLOCK_TARGET_HEX = '0000000000000000000f85180000000000000000000000000000000000000000';
// Phones launched with Android 13 or later get an individual, short-lived attestation key
// from Google (Remote Key Provisioning); since April 2026 those chains end in this newer
// Google root (ECDSA P-384). Phones launched with Android 12 or earlier carry a factory key
// SHARED by a whole production batch and chain to the older root. See payout-rules.mjs.
export const INDIVIDUAL_KEY_ROOT_SPKI_SHA256 = ['3ee44512a1af2beb39c889490c60ea3f82e43f5d5a5532f5ab9419f676cd07ec'];
// Payouts allowed per shared factory key and per event. High on purpose: with a low cap,
// neighbours with the same phone model would be left out; the cap only bounds what a single
// leaked factory key can fabricate. To be tuned with pilot data.
export const MAX_PAYOUTS_PER_SHARED_KEY = 200;
// Payout kinds accepted in the pilot. A Lightning address (user@domain) is what an affected
// person gets by installing a self-custodial wallet (e.g. Wallet of Satoshi) and copying their
// address. A BOLT12 offer removes the trust in the address's provider, but almost no wallet
// supports it over NWC yet and the tool cannot inspect the invoice a wallet builds from an offer,
// so it stays off in the pilot (end-state, see PAYMENT.md). false = only Lightning addresses pay.
export const ALLOW_BOLT12 = false;
// Keys allowed to sign event openings (opening.mjs, abrir-evento.mjs), hex x-only Nostr keys.
// Pilot: the operator's key. The same list is compiled into the app (SadakaConfig.kt).
// Empty = no opening can be trusted, so nothing is paid.
export const OPERATOR_PUBKEYS = ['ce1b66b74a83590a46f83d5ed8db99c8c75e61845c539d60cf3440bc5c9892b9'];
// Oldest Android security patch a phone may run to be paid, as the chip reports it (YYYYMM, e.g.
// 202501), or null for no limit. A chip that attests correctly can still sit on a system with
// known holes; but a limit shuts out exactly the old phones people in a crisis are most likely to
// have. No limit in the prototype: to be decided with pilot data (the donor tool prints the oldest
// and newest patch among the verified phones).
export const MIN_OS_PATCH_LEVEL = null;
// Relays that must have answered before anything is paid. The share of each person is total ÷ N,
// and N is whatever the relays returned: a single relay could hide records and so change who is
// paid and how much. Records are merged across all the relays that answer; with fewer than this
// many, paying is refused. (A donor who configures one relay of their own in SADAKA_RELAYS has
// chosen to trust it.)
export const MIN_RELAYS_TO_PAY = 2;
// Google's list of revoked attestation certificates (leaked or compromised keys).
export const REVOCATION_URL = 'https://android.googleapis.com/attestation/status';

export const arg = (k, d) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
