// The one place where the Nostr relay pool is created.
//
// Node's built-in WebSocket and nostr-tools do not get along when a relay REFUSES the
// connection: the process dies with a stack overflow instead of reporting an error (seen
// with Node 22 and nostr-tools 2.26). A relay being down must never take the donor's tool
// with it, so the `ws` implementation is used, where a dead relay is just a failed relay.
import WebSocket from 'ws';
import { SimplePool, useWebSocketImplementation } from 'nostr-tools/pool';

useWebSocketImplementation(WebSocket);

export const newPool = () => new SimplePool();
