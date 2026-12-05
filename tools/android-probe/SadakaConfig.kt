package org.sadaka.probe

// Settings compiled into the app. They must match tools/registro/common.mjs.
object SadakaConfig {
    // Keys allowed to sign event openings (hex, x-only Nostr keys): OPERATOR_PUBKEYS in common.mjs.
    // Empty = the app cannot load any event.
    val OPERATOR_PUBKEYS: List<String> = listOf("ce1b66b74a83590a46f83d5ed8db99c8c75e61845c539d60cf3440bc5c9892b9")

    // Relays where openings are looked for. They only carry them: the signature is checked here.
    val RELAYS: List<String> = listOf("wss://relay.damus.io", "wss://nos.lol", "wss://relay.primal.net", "wss://offchain.pub")

    // Where the latest Bitcoin block is asked for, in order (the same web API on all of them).
    // Any real, recent block serves for the challenge and the donor checks it exists, so these are
    // not trusted: more than one only so that a single site being down, at the one moment a person
    // has, does not leave them out.
    val EXPLORERS: List<String> = listOf("https://mempool.space/api", "https://blockstream.info/api")
}
