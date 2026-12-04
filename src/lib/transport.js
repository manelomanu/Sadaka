// ============================================================================
//  TRANSPORT STATE (runtime) — STEP C, stage 2 (CENSORSHIP.md §4).
//
//  Before, the DISCOVERY transport was chosen ONCE at startup
//  (const EVENT_SOURCE read from import.meta.env). The demo's "simulate blocking"
//  toggle needs to switch at RUNTIME → it lives here as reactive stores that the
//  UI and the degradation policy (adjudicator.js) share.
//
//  Honest model (§4): HTTP by default (cheap/fast on low-end devices) and AUTOMATIC
//  FALLBACK to relays when HTTP fails/is blocked. It is not a manual mode
//  switch: the toggle only FORCES the HTTP failure; the app degrades by itself and labels it.
// ============================================================================
import { writable } from 'svelte/store';

// Transport mode. 'http' | 'relays' | 'auto'.
//   'auto'  → §4 policy (HTTP first, falls back to relays). Honest DEFAULT.
//   'http'  → HTTP only (backward compat / tests).
//   'relays'→ relays only (backward compat / tests).
// Initial value from the env (VITE_EVENT_SOURCE) as backward compat; if absent,
// 'auto'. The tests set the store directly (they do not inherit the environment).
const _envSource = (import.meta.env?.VITE_EVENT_SOURCE || 'auto').toLowerCase();
export const transport = writable(['http', 'relays', 'auto'].includes(_envSource) ? _envSource : 'auto');

// Signal from the demo's "simulate blocking" toggle. true → the HTTP branch throws BEFORE
// being attempted (deterministic) and auto-degradation kicks in by itself.
export const httpBlocked = writable(false);

// DEGRADED reactive state: true when an 'auto' operation fell from HTTP to
// relays. It drives the UI's "domain blocked → routing over relays" label.
export const degraded = writable(false);

// Last path that SERVED an operation ('http' | 'relays' | null). Status chip.
export const lastPath = writable(null);
