# Timestamping / anclaje en Bitcoin — Sadaka

> **v2:** capa de auditoría vigente. Los firmantes k-de-n que antes se llamaban "guardianes" son ahora los **oráculos** del reparto (PAYMENT.md). "MIT" → ahora AGPL-3.0 prevista. El resto del diseño de anclaje se mantiene.

Documento de diseño. Capa de **AUDITORÍA**, no del camino de pago. Compañero de DISTRIBUTION.md, UNIQUENESS.md, LOCATION.md. Basado en la evaluación de Timestamp Bot (OpenTimestamps) y su análisis.

## 1. Qué resuelve y qué no

Resuelve: prueba de **existencia-por-fecha** independiente y permanente de cada ronda de reparto, verificable contra Bitcoin aunque Sadaka, los oráculos y los calendarios desaparezcan. Es el artefacto de auditoría trustless del relato "reparto verificable / fraude = fuga" (REVIEW F2 / decisión #40, DISTRIBUTION §8).

NO resuelve: no hace verdad lo que sella (*garbage in, garbage anchored* → cero ayuda a los pilares de humanidad / unicidad / ubicación), no es tiempo real (confirma en horas → async, nunca gate del pago), y por sí solo no prueba orden ni no-equivocación (eso es lógica propia, §3).

## 2. Decisión dura: sal + encadenado desde el PRIMER dato (decisión #42)

Son propiedades **retroactivas**: no se pueden añadir después sin perderlas. Por tanto, desde el primer dato real del piloto:

- Cada ítem auditable se compromete como hoja `= H(sal ‖ tipo ‖ dato)`, con **sal aleatoria ≥128 bits** guardada fuera de cadena. Sin sal, los datos de baja entropía (nullifier, liveness sí/no, ubicación aproximada) son fuerza-bruteables y las ramas de Merkle filtran hermanos.
- Las rondas se **encadenan**: `R_n = H(R_{n-1} ‖ raíz_ronda ‖ n_hojas ‖ blockhash_reciente)`. El hash de bloque reciente da la cota inferior ("no antes del bloque Y").

El anclaje OTS en sí puede enchufarse más tarde; la sal y el encadenado **no**.

## 3. El grueso de la garantía ya lo tenemos (Nostr + oráculos)

Orden, no-equivocación y compromiso inmediato NO los da Bitcoin: los dan los **oráculos firmando `R_n` k-de-n** y publicándola en **Nostr**. Bitcoin solo añade el sello "existía antes de la fecha X, comprobable sin nosotros, para siempre".

- Inmediato / gratis / ya existe: oráculos k-de-n firman `R_n` → compromiso inmediato (funciona offline / malla local); publicación Nostr → anti-equivocación pública.
- Diferido / barato / único: anclaje OTS de `R_n` → prueba de existencia permanente e independiente.

## 4. Flujo (por ronda)

1. Por ítem: `hoja = H(sal ‖ tipo ‖ dato)`. Tipos: liveness, nullifier, ubicación, firma de oráculo, payment_proof, snapshot de la ronda.
2. Cierre de ronda: Merkle de hojas + `n_hojas`; `R_n = H(R_{n-1} ‖ raíz_ronda ‖ n_hojas ‖ blockhash_reciente)`.
3. Los oráculos firman `R_n` k-de-n.
4. Publicar `R_n` + firmas como evento Nostr.
5. Anclar `R_n` con **transacción propia** desde el nodo/cartera de Sadaka (anclaje soberano, Fase 2 del Timestamp Bot — §6); los calendarios públicos quedan como respaldo opcional. Guardar el `.ots`; upgrade al confirmar; archivar con la cabecera de bloque; verificar con nodo propio. Por economía se **ancla por lotes en cadencia** (una tx por tanda de rondas): el encadenado (§2) mantiene cada ronda intermedia ordenada y probable sin tx propia.
6. Completitud: comprometer `n_hojas` + snapshot completo para poder probar "estos fueron TODOS los pagos de la ronda".

## 5. Verificación

Un verificador externo necesita solo: el dato, su sal, la rama de Merkle hasta `R_n`, la cadena de raíces y el `.ots`. Nada depende de Sadaka ni de un tercero para seguir siendo válido. Estados: válido / inválido / pendiente / **NO verificable** (un fallo de red nunca se presenta como prueba falsa).

## 6. Sobre el producto Timestamp Bot

Alpha, un mantenedor, sin auditoría externa → **NO dependencia crítica**. Primitiva de anclaje = **OpenTimestamps maduro** (clientes Python / JS / Rust). De Timestamp Bot se adopta como referencia: el **bundle autocontenido** (manifiesto + JWS + `.ots` + cabecera de bloque), la distinción **válido / no-verificable**, y el **verificador estático** en navegador. El árbol por ronda + encadenado + firmas de oráculos es lógica propia de Sadaka (ellos no la ofrecen).

**Fase 2 hecha y probada (30-11-2026):** el Timestamp Bot ya ancla con **transacción propia**, sin depender de calendarios de terceros, y las pruebas las valida el **cliente oficial de OpenTimestamps sin modificar**. Probado de punta a punta en **signet**: ronda real con ítems públicos y privados, anclaje confirmado en bloque y prueba de un ítem concreto validada hasta Bitcoin. Repo: https://github.com/manelomanu/timestamp-bot . Esto es el anclaje soberano que la capa de auditoría necesitaba: nadie puede negarse a sellar ni desaparecer con tu calendario, y sigue siendo trustless e interoperable. **El nodo bitcoind/signet que Bilal levantó es el nodo de anclaje de esta capa** — ahí queda asignado su propósito.

**Fase 4 hecha y probada (30-11-2026):** calendario propio compatible con OpenTimestamps, **servible por Tor (.onion)**; el cliente oficial sin modificar sella, actualiza y verifica a través de una .onion real, anclando con transacción propia. Esto da a la capa de auditoría de Sadaka anclaje **soberano y por Tor**, sin depender de calendarios de terceros. **Aviso de integración:** `javascript-opentimestamps` NO soporta proxy SOCKS; para consumir por .onion hay que envolver el cliente con `torsocks` (nuestra `tools/registro/sellar.mjs` es Node → le aplica). Ver `docs/CALENDARIO.md §9` del Timestamp Bot. Sigue en **signet**; la cartera necesita **auditoría** antes de mainnet con dinero real.

## 7. Residual honesto

- OTS no es sello cualificado eIDAS: sin presunción de exactitud; no venderlo como prueba legal.
- Latencia de confirmación en horas; el anclaje prueba la fecha de **anclaje**, no la de creación (la cota inferior del blockhash reciente acota la ventana real).
- Dependencia de calendarios públicos: **resuelta (Fase 2)** con anclaje de transacción propia; los calendarios quedan como respaldo opcional. Coste: una comisión de tx por tanda de anclaje (despreciable por ítem al anclar por lotes); en mainnet, cartera caliente con fondos mínimos y control de comisión (RBF/CPFP). Plan B si algún nodo filtra OP_RETURN: compromiso dentro de una tx normal.

## Fuentes

- Evaluación técnica de Timestamp Bot (OpenTimestamps) y su análisis para Sadaka (proyecto).
- OpenTimestamps — clientes oficiales y servidores de calendario.
