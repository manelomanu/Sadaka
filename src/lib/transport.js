// ============================================================================
//  ESTADO DE TRANSPORTE (runtime) — PASO C, etapa 2 (CENSORSHIP.md §4).
//
//  Antes, el transporte del DESCUBRIMIENTO se elegía UNA vez al arrancar
//  (const EVENT_SOURCE leído de import.meta.env). El toggle "simular bloqueo" del
//  vídeo HRF necesita conmutar en RUNTIME → vive aquí como stores reactivos que la
//  UI y la política de degradación (adjudicator.js) comparten.
//
//  Modelo honesto (§4): HTTP por defecto (barato/rápido en gama baja) y CAÍDA
//  AUTOMÁTICA a relays cuando HTTP falla/está bloqueado. No es un switch manual de
//  modo: el toggle solo FUERZA el fallo de HTTP; la app degrada sola y lo rotula.
// ============================================================================
import { writable } from 'svelte/store';

// Modo de transporte. 'http' | 'relays' | 'auto'.
//   'auto'  → política §4 (HTTP primero, cae a relays). DEFAULT honesto.
//   'http'  → solo HTTP (retro-compat / tests).
//   'relays'→ solo relays (retro-compat / tests).
// Valor inicial desde el env (VITE_EVENT_SOURCE) como retro-compat; si no está,
// 'auto'. Los tests fijan el store directamente (no heredan el ambiente).
const _envSource = (import.meta.env?.VITE_EVENT_SOURCE || 'auto').toLowerCase();
export const transport = writable(['http', 'relays', 'auto'].includes(_envSource) ? _envSource : 'auto');

// Señal del toggle de demo "simular bloqueo". true → la rama HTTP lanza ANTES de
// intentarse (determinista) y la auto-degradación arranca sola.
export const httpBlocked = writable(false);

// Estado reactivo DEGRADADO: true cuando una operación 'auto' cayó de HTTP a
// relays. Lo pinta el rótulo "dominio bloqueado → enrutando por relays" de la UI.
export const degraded = writable(false);

// Último camino que SIRVIÓ una operación ('http' | 'relays' | null). Chip de estado.
export const lastPath = writable(null);
