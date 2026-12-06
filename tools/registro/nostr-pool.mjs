// The one place where the Nostr relay pool is created.
//
// Node's built-in WebSocket and nostr-tools do not get along when a relay REFUSES the
// connection: the process dies with a stack overflow instead of reporting an error (seen
// with Node 22 and nostr-tools 2.26). A relay being down must never take the donor's tool
// with it, so the `ws` implementation is used, where a dead relay is just a failed relay.
import WebSocket from 'ws';
import { SocksProxyAgent } from 'socks-proxy-agent';
import { SimplePool, useWebSocketImplementation } from 'nostr-tools/pool';

// Sadaka's own relay is published as a Tor hidden service, so that it is reachable from
// anywhere without opening a port, without a domain and without a dynamic-DNS provider — and
// so that reaching it does not depend on anybody's permission. A .onion address cannot be
// resolved by DNS: it is routed through the local Tor daemon's SOCKS port, which is what
// socks5h:// means (the h is "let the proxy do the resolving", and without it the lookup
// fails before Tor ever sees it).
//
// Clearnet relays stay direct. Where Tor is not running the .onion simply fails, like any
// relay that is down, and the others cover: it is one relay of several, never a dependency.
const TOR_SOCKS = process.env.SADAKA_TOR_SOCKS || 'socks5h://127.0.0.1:9050';
let torAgent = null;
const agentFor = (address) => {
  if (!String(address).includes('.onion')) return undefined;
  if (!torAgent) torAgent = new SocksProxyAgent(TOR_SOCKS);
  return torAgent;
};

// And with `ws`, giving up on a relay that never finishes connecting emits an 'error' that
// nobody listens to, which also kills the process. A listener that does nothing makes it what
// it should be: one relay that failed (nostr-tools still gets the error through its own handler).
class SafeWebSocket extends WebSocket {
  constructor(address, protocols) {
    const agent = agentFor(address);
    // A Tor circuit takes seconds to build, so the onion gets a long handshake; a clearnet
    // relay keeps the library's own timing.
    super(address, protocols, agent ? { agent, handshakeTimeout: 30000 } : undefined);
    this.on('error', () => {});
  }
}

useWebSocketImplementation(SafeWebSocket);

// A pool that waits long enough for a Tor circuit. Without this the onion is dropped as
// "too slow" on most runs and the relay we own is the one we never hear from.
export const newPool = () => {
  const pool = new SimplePool();
  pool.maxWaitForConnection = 20000;
  return pool;
};
