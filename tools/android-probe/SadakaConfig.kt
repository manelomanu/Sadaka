package org.sadaka.probe

// Settings compiled into the app. They must match tools/registro/common.mjs.
object SadakaConfig {
    // Keys allowed to sign event openings (hex, x-only Nostr keys): OPERATOR_PUBKEYS in common.mjs.
    // Empty = the app cannot load any event.
    val OPERATOR_PUBKEYS: List<String> = listOf("ce1b66b74a83590a46f83d5ed8db99c8c75e61845c539d60cf3440bc5c9892b9")

    // Relays where openings are looked for. They only carry them: the signature is checked here.
    val RELAYS: List<String> = listOf("wss://relay.damus.io", "wss://nos.lol", "wss://relay.primal.net", "wss://offchain.pub")
}
