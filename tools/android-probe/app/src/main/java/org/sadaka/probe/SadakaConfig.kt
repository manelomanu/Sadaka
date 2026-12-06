package org.sadaka.probe

// Settings compiled into the app. They must match tools/registro/common.mjs.
object SadakaConfig {
    // Keys allowed to sign event openings (hex, x-only Nostr keys): OPERATOR_PUBKEYS in common.mjs.
    // Empty = the app cannot load any event.
    val OPERATOR_PUBKEYS: List<String> = listOf("ce1b66b74a83590a46f83d5ed8db99c8c75e61845c539d60cf3440bc5c9892b9")

    // Relays where the opening is looked for and the record is published. They only carry them:
    // every signature is checked here.
    //
    // Chosen by measurement, with a probe the size of a real record (`node probar-kind.mjs
    // --kind=2178 --kb=24 --relays=…`), because a relay that takes a 200-byte test can refuse a
    // 24 KB record. Of sixteen public relays tried on 6-dic-2026, these six took it and gave it
    // back both by id and by tag.
    //
    // Two were dropped from the previous list of four, which means HALF of what this app was
    // publishing to was doing nothing:
    //   - relay.damus.io: would not connect, three times out of three that day and repeatedly
    //     the day before. It stays in the donor's list (looking in one more place is free) but
    //     not here, because a phone in a disaster is not going to spend its connection on a
    //     relay that does not answer.
    //   - offchain.pub: "Policy violated and pubkey is not in our web of trust".
    //
    // That refusal is worth understanding rather than working around. A record is signed by a
    // throwaway key with no identity behind it — that is what keeps the person anonymous — and
    // it is exactly what a good part of the network filters out as spam (web of trust,
    // NIP-05 required, owner-only). Four of the sixteen refused us for that reason and always
    // will. The set of relays Sadaka can use is therefore smaller than "the public relays", and
    // that is the argument for running our own, which is where records end up anyway
    // (tools/registro/replicar.mjs: the app cannot reach a hidden service without Tor).
    val RELAYS: List<String> = listOf("wss://nos.lol", "wss://relay.primal.net", "wss://nostr.mom",
        "wss://relay.snort.social", "wss://purplerelay.com", "wss://relay.nostr.wirednet.jp")

    // The Nostr kind of everything this protocol publishes: KIND in common.mjs. It is a REGULAR
    // kind (1000..9999), which means relays keep every event and nobody — not even its author —
    // can replace one. That is the whole point: an opening is a commitment to an instant and a
    // zone, and on the addressable kind this prototype started with (30078) the operator could
    // have quietly published another one and the relays would have dropped the first, leaving no
    // way for a donor to see that the terms had changed.
    const val KIND = 2178

    // El objetivo (target) MÁS FÁCIL que se acepta en la cabecera del bloque del reto:
    // MAX_BLOCK_TARGET_HEX en common.mjs, y el selftest comprueba que son el mismo.
    // Pone un suelo al trabajo: sin él, un explorador que mienta puede dar una cabecera
    // minada en un segundo a dificultad ridícula y la app derivaría sus gestos de ella.
    const val MAX_BLOCK_TARGET = "0000000000000000000f85180000000000000000000000000000000000000000"

    // Where the latest Bitcoin block is asked for, in order (the same web API on all of them).
    // Any real, recent block serves for the challenge and the donor checks it exists, so these are
    // not trusted: more than one only so that a single site being down, at the one moment a person
    // has, does not leave them out.
    val EXPLORERS: List<String> = listOf("https://mempool.space/api", "https://blockstream.info/api")
}
