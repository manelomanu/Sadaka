// The one place where the Nostr relay pool is created.
//
// Node's built-in WebSocket and nostr-tools do not get along when a relay REFUSES the
// connection: the process dies with a stack overflow instead of reporting an error (seen
// with Node 22 and nostr-tools 2.26). A relay being down must never take the donor's tool
// with it, so the `ws` implementation is used, where a dead relay is just a failed relay.
import WebSocket from 'ws';
import { SimplePool, useWebSocketImplementation } from 'nostr-tools/pool';

// And with `ws`, giving up on a relay that never finishes connecting emits an 'error' that
// nobody listens to, which also kills the process. A listener that does nothing makes it what
// it should be: one relay that failed (nostr-tools still gets the error through its own handler).
class SafeWebSocket extends WebSocket {
  constructor(...args) { super(...args); this.on('error', () => {}); }
}

useWebSocketImplementation(SafeWebSocket);

export const newPool = () => new SimplePool();
