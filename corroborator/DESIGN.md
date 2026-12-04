# Corroborador — nodo detector de eventos (Sadaka)

> Subsistema nuevo en Python. Es el **nodo detector** de las Fases 2–3 de la
> gobernanza de Sadaka (ver `../sadaka-v2-diseno.md` §1b y §3b): I+D en paralelo,
> **no** el mecanismo de lanzamiento (en el lanzamiento los eventos los cura Bilal
> a mano). Lee fuentes públicas acotadas, aplica **criterios públicos en código**
> y emite una **propuesta de evento firmada y publicada en Nostr**.
>
> **No hay guardianes.** El modelo de guardianes de `CENSORSHIP.md` y del
> `adjudicator/` TS es del diseño anterior, ya retirado. La salida del corroborador
> es una propuesta (§3b), que alimenta la creación de eventos: al lanzamiento la
> cura Bilal; más adelante, varias IA detectoras federadas confirman (k de n).

## Charter (qué valida v0 y qué no)

**v0 valida la MAQUINARIA completa, no la misión.** El terremoto es solo la primera
instancia del motor. El valor profundo —resistir la **supresión** de un hecho que
un régimen quiere negar— llega con las verticales de **conflicto / hambre en v1**.

El flujo del nodo, por fases de construcción:

```
fetch (fuentes allowlist)  → reglas (2+2, §2, puro)  → dossier (canónico)
   → firma Nostr → publicación en relays → re-evaluación → determinismo entre nodos
   [Fase B]          [Fase A — AHORA]        [Fase A/B]      [Fase B/C]
```

Principio heredado de Vokter: **el modelo narra, las reglas deciden.** `rules.py`
es código inspeccionable y puro; en v0 **no hay LLM** en absoluto.

Interop entre nodos = **especificación del formato de eventos Nostr**, no un paquete
compartido. Del proyecto Vokter se copiará más adelante solo la primitiva de
derivación de clave y el patrón de firma Nostr (no una dependencia).

## Alcance v0 (decidido)

- **Vertical:** terremotos. **Sin LLM.**
- **Primarias:** **USGS** + **GEOFON**.
- **Descartadas como primaria sísmica:**
  - **JMA** — solo Japón, sin alineación con la misión.
  - **GDACS** — agregador: **recomputa su alerta sísmica a partir de USGS** → por §2
    es una arista hacia USGS, no una fuente independiente.
- **Caveat documentado (aceptado):** USGS y GEOFON comparten parte del *pool* de
  formas de onda FDSN. Son independientes **a nivel de solución** (algoritmos,
  analistas, escalas propias), que es el nivel que cuenta. Compartir observación
  cruda del mismo hecho es **caveat, no arista** (§2).

## La regla para abrir un evento — prensa POR TIPO de crisis (decisión 29-11-2026)

El §3b define la regla "2 + 2" (institucional **y** prensa). Resolución: **el
requisito de prensa es por tipo de crisis, no global.**

- **Terremoto (v0): solo institucional** — ≥2 primarias independientes (§2) del mismo
  hecho. Un terremoto no es un hecho en disputa: USGS + GEOFON de acuerdo YA es el
  evento; exigir prensa no añade nada. (Y exigirla dejaría la Fase B muerta: sin
  fetcher de prensa, `evaluate()` nunca emitiría.)
- **Conflicto / hambre (v1): institucional + prensa** — el 2+2 completo del §3b. La
  corroboración por prensa existe para las crisis donde el hecho se **niega o se
  silencia**, que es justo donde está el valor profundo del sistema.

Encaja con los predicados enchufables: `requires_press` es otro atributo del tipo de
crisis (`zone.CrisisSpec`). Los umbrales son los niveles máximos que ya declaran las
instituciones (Sadaka no decide qué es grave). Las respuestas de las fuentes se
sellan (hash) porque las webs cambian.

## §2 — Criterio de independencia (por derivación de producto)

- **Arista** (rompe independencia) ⟺ **B republica o recomputa el *producto
  publicado* de A**.
- Compartir la **observación cruda** del mismo hecho (p. ej. formas de onda FDSN)
  es un **caveat**, no una arista.
- Corolario v0: USGS ⟂ GEOFON. GDACS → USGS (arista).

## Núcleo agnóstico al tipo de crisis (condición de diseño dura)

`rules.py`, `zone.py`, `dossier.py` se construyen **agnósticos al tipo de crisis**.
El **match-de-zona** y la **ventana-de-tiempo** son **predicados enchufables** por
tipo. Añadir una vertical nueva NO debe requerir reescribir el núcleo.

**Modelo de evento = ZONA + VENTANA (Opción A).** Un solo predicado unificado
(`zone.boxes_within` + `zone.intervals_within`): **zona = caja** `(min_lat,min_lon,
max_lat,max_lon)` en µ°, **ventana = intervalo** `[inicio,fin]` epoch; casan si solapan
**inflando el hueco UNA vez** por las tolerancias por-tipo. El **terremoto es el caso
degenerado** (caja-punto, intervalo-punto → `|Δ|≤tol`); una región es una caja grande.
Todo entero y determinista: sin floats, sin polígonos, sin geocoding.

| Tipo       | Zona (caja µ°)                      | Tolerancias por-tipo (criterios)     | Fase |
|------------|-------------------------------------|--------------------------------------|------|
| Terremoto  | bbox diminuta de epicentros         | `spatial_tol_km=100` · `temporal_tol_s=60` | v0 |
| Conflicto  | bbox de incidentes UCDP en-ventana, **partida por adm_1** | `spatial_tol_km=50` · `temporal_tol_s~7d` | **hecho** |
| Hambre     | bbox de región (tabla versionada)   | espacial grande · temporal ~días     | v1   |

> Región→caja (v1): **tabla estática `código→bbox(µ°)` versionada**, enviada con el
> nodo, precomputada offline desde fronteras autoritativas. Su **versión entra en el
> contrato** (gatea SOLO eventos de región; el terremoto saca su caja de coordenadas y
> NO se acopla a la tabla). v1 mínima y auditable: solo países objetivo (Sudán, Congo,
> Yemen), no un volcado global. (NO en este commit — llega con las fuentes de región.)

### Valores v0 (en `config.py`, tunables)

- `spatial_tol_km` = **100** · `temporal_tol_s` = **60** · `window_days` = **30**.
- Umbral: **M ≥ 6.5** (`min_severity = 65`, magnitud ×10) — piso que reportan ambas
  primarias. PAGER NO dispara (producto solo de USGS, fuente única); el disparo por
  impacto es v1.

## Invariantes (tests desde el PRIMER commit) — lista literal del brief

1. **Pureza de `rules.py`.** No importa red ni cliente LLM; computa solo desde
   `InstitutionalSignal` tipados. — **Fase A**
2. **Determinismo del expediente.** Mismos fixtures de señales → expediente
   **byte-idéntico pre-firma**. Canonicalización **RFC 8785 (JCS)**, **sin floats**
   en el expediente (coordenadas y magnitudes **cuantizadas a entero**). Byte-
   idéntico **entre entornos distintos** (PYTHONHASHSEED / locale / subproceso),
   no solo en la misma máquina. — **Fase A**
3. **Allowlist dura.** URL fuera de la lista **y** redirect-hacia-fuera → rechazo
   limpio (test con redirect malicioso). — **HECHO (Fase B)**. Match por `hostname`
   parseado (no subcadenas), minúsculas, igualdad exacta contra `frozenset`, exige
   `https`; el redirect fuera de lista lanza `AllowlistViolation` y NO se sigue.
4. **No-obediencia a propuestas envenenadas.** Una propuesta entrante envenenada →
   **cero fetches** fuera del allowlist propio, **ninguna instrucción obedecida**.
   — **HECHO (Fase C)**. Por construcción: la propuesta solo llega a `parse` y a
   `confirm` (sin red); el fetch SIEMPRE va al allowlist (Fase B), nunca a la
   propuesta. Tests: spy de red (solo USGS/GEOFON), diferencial (envenenada ≡ limpia)
   y guard de mendacidad (coordenadas falsas → rechazo).
5. **Prensa no dispara sola.** `PressReports` sin señales institucionales → **NO
   hay propuesta**. — **placeholder real para v1** (en v0 la prensa ni se consume,
   así que se cumple trivialmente; cobra sentido cuando v1 registre un tipo con
   `requires_press=True`).

> No existe invariante 6. (Reconstrucción previa descartada.)

## Formato de la propuesta — contrato de interop (`schema_version`)

El expediente lleva un `schema_version` (v0 = **1**). Campos v0 = exactamente el
§3b sin prensa: `schema_version`, `crisis_type`, `zone` (polígono), `threshold_
severity` (umbral cumplido), `sources_cited` (con `content_hash`), `criteria_version`.

v1 añade `press_cited` de forma **aditiva** (campo nuevo, sube `schema_version`) para
las verticales con prensa, sin romper a los verificadores v0. Se fija ahora que aún
no hay otros nodos: es el contrato entre nodos, no un detalle interno.

## Fetcher y borde de red (Fase B — hecho)

El borde impuro vive en `corroborator/sources/` (puede importar `urllib`/`datetime`);
el núcleo no importa nada de ahí. **Dirección: borde → núcleo, nunca al revés.**

- **Adaptador FDSNWS-event único, dos endpoints, `format=text`.** USGS sirve
  `geojson` pero **GEOFON NO** (devuelve 400); el estándar `text` lo sirven ambos con
  el mismo esquema (GEOFON añade una columna `EventType`), así que se parsea **por
  nombre de columna**. Cuantización entera en el borde (micro-grados, mag×10) con
  `round` determinista; tiempos UTC vía `fromisoformat(...).replace(tzinfo=utc)`.
- **`content_hash`** = sha256 del cuerpo crudo por fetch (el "hash del contenido ese
  día" del §3b). Dos nodos sellan su propio fetch → hashes distintos por diseño (§3b:
  propuestas por nodo + capa de confirmación), no es una violación del invariante 2.
- **Prueba con datos reales (29-11-2026):** USGS y GEOFON reportan de forma
  independiente los mismos 4 seísmos recientes (Kamchatka, Vanuatu, Timor, Perú);
  la maquinaria los corrobora → 4 propuestas, cada una con las dos primarias.

## Confirmación Propuesta→Confirmación (Fase C — hecho)

Una propuesta entrante es **dato NO confiable, nunca instrucciones.** El nodo no
hace ningún fetch de nada que venga en ella, no obedece nada incrustado, y solo la
usa para computar (puro) su **caja + ventana**. Luego **comprueba por su cuenta**
contra SUS fuentes del allowlist (Fase B) y confirma o rechaza con su propia evidencia.

**Casamiento por SOLAPE (inflar-y-solapar), NO por igualdad de clave/bucket.** El
redondeo a rejilla tiene acantilado de borde (fallo silencioso ~5–11 %). Se usa el
predicado unificado `boxes_within` (zona) + `intervals_within` (ventana) con las
tolerancias por-tipo (`spatial_tol_km`, `temporal_tol_s`): tolerancia centrada en cada
evento, sin bordes, y el mismo para terremoto (degenerado) y región. El **contrato
entre nodos** es `criteria_version`: solo casan los que comparten la misma versión.

Decisiones del contrato (nombradas, no inventadas a la ligera):
- **Zona representativa = bbox del `zone`; ventana = `[min,max]` de los `event_time`
  citados** — FORZADO: un expediente serializado solo lleva zona y tiempos (las
  `SourceCitation` no tienen coordenadas). Terremoto → caja/intervalo casi-punto.
- **Ambigüedad:** si casa con >1 evento propio, confirma contra el más cercano en
  (espacio, luego tiempo; centro de caja) y marca `ambiguous`; no peta.
- **Precio del modelo único (drift aceptado):** la confirmación de sismos reales queda
  ~km más holgada que el centro-a-centro anterior (gap-entre-cajas = `|Δc| ≤ tol +
  semianchos`), muy por debajo de 100 km. Bit-exacto en clustering (Fase B) y en
  emparejamientos de zona-punto. Es inevitable con un único predicado que subsuma
  punto y región.

**Predicado de zona = caja entera, NO círculo-máximo literal** (decisión forzada por
evidencia): Fase B usa una caja en µ° para que la decisión sea idéntica entre nodos; el
círculo-máximo (haversine) necesita trigonométricas en float, que no son bit-idénticas
entre plataformas → reintroduciría no-determinismo entre nodos justo lo que endurecemos.
Para pares "mismo evento" (~km) ambos dan el mismo veredicto.

**Borde vs núcleo:** el listener/parseo (`sources/proposals.py`) y la orquestación
(`sources/node.py`, que hace el fetch) son BORDE; la regla de confirmación y el
predicado de identidad (`confirmation.py`) son NÚCLEO puro. La Confirmación se produce
como objeto tipado; publicar en Nostr queda diferido (no hay transporte que reutilizar
dentro de `corroborator/`). El "ahora"/ventana de consulta son entradas inyectadas (ops),
no un daemon.

## Transporte Nostr (hecho)

Capa de BORDE (`sources/`) que publica y lee Propuestas/Confirmaciones FIRMADAS en
relays. El núcleo no cambia salvo ampliar el canonicalizador a `Confirmation` (fuente
ÚNICA de JCS en el núcleo; dos canonicalizadores divergirían y romperían la verificación
entre nodos). Invariante 1 intacto (el escaneo del núcleo sigue verde).

- **Identidad:** `HMAC_SHA256(master_key, "sadaka:corroborator:nostr:identity:v1")` →
  secreto secp256k1 (reintento si cae fuera de rango). `master_key` INYECTADA. Pubkey
  x-only (BIP340) = identidad del nodo. Distinta del asistente Vokter.
- **Firma:** schnorr BIP340 **copiado de la referencia** (`sources/_bip340.py`, dominio
  público) tras una **interfaz fina** (`signing.Signer`) sustituible por `coincurve` sin
  tocar llamadores. Validado contra los **19 vectores oficiales** (firma exacta + verify
  en ambas direcciones, incl. las malformadas).
- **Evento NIP-01:** `content` = bytes canónicos del núcleo (JCS). El **id** usa la
  serialización propia de NIP-01 (`[0,pubkey,created_at,kind,tags,content]`, sin espacios,
  escapes propios) — distinta del JCS; implementada aparte y testeada por regla.
- **Lectura = NO confianza (invariante 4 vivo sobre el relay):** verificar la firma del
  SOBRE autentica al autor (necesario para el k-de-n), pero el contenido sigue NO fiable
  y pasa por el MISMO camino de Fase C (`parse → fetch SOLO allowlist → evaluate →
  confirm`). Testeado con un evento VÁLIDAMENTE FIRMADO y envenenado: cero fetches fuera
  del allowlist, verdicto idéntico a la versión limpia, y mendacidad → rechazo.
- **Relays:** lista configurable, varios (replicación, ninguno de confianza). Transporte
  INYECTABLE (`relay.Transport`); `WebsocketTransport` con import perezoso de
  `websocket-client` → la suite corre sin la dep. k-de-n = un consumidor junta
  Confirmaciones de k pubkeys de nodo independientes (capa consumidor, no este módulo).

**Kinds + tags (provisionales, regulares/append-only):** Propuesta `kind 1314`,
Confirmación `kind 1315` (kinds distintos → suscripción por tipo). Tags = SOLO pistas de
índice/filtrado: `["t", crisis_type]`, `["v", criteria_version]`; la Confirmación añade
`["e", <id propuesta>]` y `["p", <pubkey proponente>]` como puntero NO-autoritativo. Un
lector casa por el predicado de proximidad de Fase C, **NUNCA** por igualdad de tag.

**Interop del id NIP-01 — CERRADO (prueba cruzada contra nostr-tools v2).** Se generaron
7 eventos variados (unicode, comillas, barra, backslash, controles escapables, vacío,
tags múltiples, unicode en tag, y un expediente real) y el id de NUESTRO código coincide
con el de `nostr-tools` en los 7. Además, schnorr cruza en ambas direcciones (nuestro
evento lo verifica nostr-tools; su evento lo verificamos nosotros). Fijado como fixture
hermético (`tests/fixtures_nostr_interop/`, sin node en test-time); `test_nostr_interop`.
La cripto además está anclada a los 19 vectores oficiales BIP340.

## Vertical de conflicto — UCDP (hecho; ratificado 30-11-2026)

Primer tipo NO sísmico sobre el mismo modelo zona+ventana. Núcleo puro intacto (invariante
1): la **agregación es regla pura**; el borde solo baja/parsea/cuantiza.

- **Acceso (D1).** Fuente = **UCDP Candidate** (GED mensual, near-real-time), **CC BY 4.0**
  (redistribuible). **ACLED EXCLUIDA por licencia** (NC-ND) — ni se usa ni se cita. Opción A:
  **descarga directa**, sin credencial (UCDP no sabe quién consulta). Verificado en build que
  `ucdp.uu.se` sirve los bytes del CSV **directamente** (200, `text/csv`, sin redirect a CDN)
  → allowlist (invariante 3) `+ ucdp.uu.se`, https, sin seguir redirects fuera.
- **Agregación = el meollo (D2).** Un evento de conflicto NO es un incidente: se **plega**
  por `(source, conflict_new_id, adm_1)` — la propia UCDP decide qué es "un conflicto" (sin
  radio arbitrario), **partido por su propio `adm_1`** para que la zona sea **fina** (quien
  está "en la zona" cobra; una caja-país dejaría cobrar a cualquiera del país). Zona = **bbox
  de los incidentes EN-VENTANA** (huella *reciente*, no toda la historia); ventana = `[min
  date_start, max date_end]`; severidad = **suma de muertos `best`**; umbral = piso absoluto
  de muertos-en-ventana (`min_severity`, tunable; v0=25, a calibrar en piloto). Se agrupa por
  fuente para NO sumar entre fuentes (la corroboración cruzada es otro paso). Todo entero y
  determinista. **No necesita la tabla región→bbox** (esa es solo para OCHA, que da región sin
  coords). La ventana `[min date_start, max date_end]` es **definitoria** (periodo real del
  combate), NO un filtro: el "reciente" lo acota el borde al filtrar `date_start` a la ventana
  de consulta; el candidato **no se descarta por span** (eso dejaba caer justo los conflictos
  más SOSTENIDOS cuyo `date_end` rebasa unos días la ventana — 3 en octubre 2026).
- **Filtro de PRECISIÓN en el borde (decisión del fundador, 30-11-2026; núcleo intacto).** El
  parser UCDP conserva solo incidentes localizados a **provincia (ADM1) o más fino**:
  `where_prec ∈ {1,2,3,4}` (codebook GED 25.1: 1 exacto · 2 ~25 km · 3 centroide ADM2 · 4
  centroide ADM1) **Y** `adm_1` no vacío. Descarta 5 (feature lineal/polígono difuso), 6 (solo
  país), 7 (internacional) y `adm_1` vacío: **NO pagar como una caja gigante algo que solo se
  ubica a nivel país/región**. **LÍMITE DECLARADO (no fallo):** los conflictos que solo se
  localizan a nivel país quedan FUERA por ahora. En vivo (octubre 2026) esto elimina la caja
  Ucrania/Rusia ~559 km (adm_1 vacío) pero **Donetsk oblast ~185 km sigue aflorando**; coste:
  59→55 candidatos (solo 4 menos).
- **Residual que SIGUE (diferido, correcto):** provincias genuinamente enormes —`adm_1` presente
  pero el centroide/caja es grande (Balochistan ~887 km; **9 candidatos >300 km**). `adm_1` no lo
  arregla: necesita la **tabla región/sub-adm diferida** (incremento OCHA). UCDP no da nada más
  fino de forma propia.
- **Encaje sin romper el sismo (D3).** `InstitutionalSignal` gana campos **aditivos con
  default** (caja `*_min/max_udeg`, `time_end`, `group_id`, `subregion`, `country`) + métodos
  `box()`/`interval()` (punto = caso degenerado). Predicados `conflict_same_zone/_window` sobre
  caja+intervalo reutilizan `boxes_within`/`intervals_within`; `aggregate` enchufable en
  `CrisisSpec` (identidad = sismo). El punto del sismo y `evaluate` NO se tocan → sus tests y
  los invariantes 1–5 siguen verdes.
- **Independencia = UN grafo, UNA regla (D4).** Sin regla por-tipo ni excepción para el sismo.
  Un solo union-find con **dos clases de arista**: (1) **derivación de producto** (GDACS→USGS,
  ya estaba) y (2) **proceso compartido** (NUEVA: IPC/PMA/FEWS = un componente). Regla uniforme
  **≥2 componentes independientes**: el sismo pasa sin excepción (USGS⟂GEOFON = 2); conflicto
  v0 con UCDP solo = **1 componente → propone pero no auto-corrobora** (OCHA será el 2º, incremento
  siguiente). "Canal" es solo la etiqueta humana de un grupo entrelazado; se **codifica como
  aristas**, no como un eje aparte. El conjunto de aristas va **versionado**
  (`INDEPENDENCE_GRAPH_VERSION`) y entra en el contrato, como `criteria_version`. **Sigue siendo
  5 invariantes, no un 6.**
- **"Propone pero no auto-corrobora" (a).** Salida = **`EventCandidate`** para revisión humana
  (Fase 2: el detector sugiere, el humano aprueba): **no se firma ni se publica** (sin kind-1314,
  **sin subir `PROPOSAL_SCHEMA_VERSION`** — ese bump va con OCHA). Declara `auto_corroborable` y
  por qué (componentes, prensa).
- **`requires_press` ⟂ independencia (b).** Ejes **ortogonales**: `requires_press` (hecho
  disputado, invariante 5) y ≥2 componentes son requisitos **distintos**. *(SUPERSEDIDO en el
  incremento OCHA: el conflicto pasa a `requires_press=False` — OCHA es el 2º componente
  institucional que hace de chequeo de realidad, el papel que iba a hacer la prensa. Ver sección
  OCHA.)*
- **Umbral a calibrar (no fijado como verdad).** `min_severity=25` (muertos/adm_1/ventana) es
  el **dial que decide qué se SURFACEA para revisión humana**; en Fase 1 NO gatea dinero (el
  humano aprueba), así que mejor surfacer de más que de menos. Placeholder razonado, a calibrar
  en el piloto.
- **Prueba con datos reales (30-11-2026).** El Candidate de octubre 2026 (2224 incidentes tras
  el filtro de precisión) → **55 candidatos** ≥25 muertos/adm_1, **todos `auto_corroborable=
  False`** (1 componente): Yemen/Sudán/Etiopía/Nigeria/Pakistán/Ucrania (Donetsk). Cada candidato
  es **trazable** (`conflict_id` + `conflict_name` de UCDP). Fixture hermético = conflicto 309
  (Sudán) en `tests/fixtures_ucdp/`.
- **Diferido (NO en este incremento):** OCHA (2º componente) + tabla `código→bbox` (región sin
  coords) + bump de `schema_version`; prensa (invariante 5, v1); LLM (nunca en v0).

## Vertical de conflicto — segundo componente OCHA (hecho; ratificado 30-11-2026)

OCHA desbloquea la AUTO-CORROBORACIÓN del conflicto: UCDP (eventos con coordenadas) + OCHA
(plan humanitario activo) = **2 componentes independientes** → de "propone" a `EventProposal`.

- **Hallazgo clave (verificado en vivo):** los planes de OCHA (HPC) son de **nivel PAÍS**
  (`adminLevel 0`), no provincia. Reencuadre ratificado: OCHA **no pinpointea**, es el
  **CHEQUEO INDEPENDIENTE DE REALIDAD** (el sistema humanitario reconoce una crisis en ese país);
  la precisión de quién cobra la pone UCDP. Y **filtra**: un conflicto UCDP en un país **sin plan
  activo no auto-corrobora** (queda candidato) → descarta flares en países estables.
- **Acceso (D1).** API PROPIA de OCHA `api.hpc.tools` (no ReliefWeb, agregador). Verificado en
  build: **abierta, sin auth**, HTTP 200 JSON. Datos HPC Tools = **Dominio público / CC0**
  (redistribuible). Allowlist `+ api.hpc.tools`.
- **Tabla `ISO3 → bbox de país` (D2a), A MANO, versionada.** Como OCHA es nivel país, la tabla
  es país→caja (no P-code de provincia). Mínima (6 países objetivo con plan), `REGION_TABLE_
  VERSION` en el contrato, **lookup en el BORDE** (el adaptador construye la caja; el núcleo la
  recibe hecha). Afinar las provincias enormes de UCDP (D2b) queda **fuera** (es trabajo del lado
  UCDP por `adm_2`, no esta tabla).
- **Regla de zona-al-corroborar (D3).** La zona de pago = la **caja NO derivada de tabla** (la de
  coordenadas, UCDP), nunca la caja gruesa de OCHA: OCHA solo corrobora, no infla la zona precisa.
  Solo-OCHA (sin UCDP) → zona = caja de país = **precisión gruesa, límite declarado**.
- **Emparejamiento OCHA = IDENTIDAD de país, no geometría (corrección hallada en build).** El
  solape de cajas rectangulares **leakea en fronteras**: un incidente de Wadi Fira (CHAD, del
  conflicto 309 de Sudán) cae dentro del bbox de Sudán, y Balochistan (Pakistán) dentro del de
  Afganistán → corroboración cruzada falsa que **rompería el filtro "sin plan → no
  auto-corrobora"**. Se empareja por `country_iso` (mapa UCDP-nombre→ISO3 mínimo, en el borde) +
  ventana solapada. Es la lectura literal del "mismo país, ventana solapada" ratificado; el
  solape geométrico era un proxy que se rompe. OCHA corrobora **per-evento** (no cluster): su caja
  de país tocaría toda provincia, así que se une a cada evento de UCDP por separado y **nunca
  fusiona provincias** (preserva la precisión).
- **Bump `schema_version` (D4), aditivo y wire-safe.** Tipo **APARTE `RegionEventProposal`**
  (`schema_version=2`, campos `region_code` + `region_table_version`); los eventos no-región
  (sismo, UCDP-punto) siguen **v1 byte-idénticos**. El parser **discrimina por versión** y acepta
  {1,2}; `PROPOSAL_SCHEMA_VERSION` NO cambia (cambiarlo rechazaría los v1). Interop anclada inmune
  (verificado: vectores BIP340 puros; cross-val nostr-tools con bytes congelados; digest compara
  entre entornos sin hash dorado). Las primeras `EventProposal` de conflicto (UCDP+OCHA) son v2.
- **OCHA propone (D5).** OCHA solo = 1 componente → `EventCandidate` (país, caja gruesa), como
  UCDP solo. UCDP+OCHA (mismo país, ventana) = 2 componentes → `RegionEventProposal` v2.
- **Umbral/ventana de OCHA (decisión 2).** Ventana = año activo del plan. Umbral = **existencia**
  de un plan publicado activo (binario, `severity=1`); OCHA no rankea gravedad (esa la da UCDP por
  muertos). Tunable.
- **Prueba con datos reales (30-11-2026).** UCDP octubre 2026 + planes OCHA 2026 → **19
  `RegionEventProposal` v2 auto-corroboradas**, cada una citando exactamente {UCDP, OCHA}, con
  zona de provincia (no de país): Yemen/Sudán/Congo/Etiopía/Somalia. La identidad de país quitó 3
  falsos de frontera (Balochistan etiquetado AFG) y el doble-conteo de OCHA. Fixtures herméticos
  en `tests/fixtures_ocha/` (planes) y `tests/fixtures_ucdp/`.
- **Diferido:** afinar provincias enormes de UCDP (lado `adm_2`); prensa (invariante 5, v1); LLM.
  **5 invariantes, no 6** (la versión de tabla es contrato/dato, como `criteria_version`).

## Confirmación cross-node de conflicto — v2 (hecho; ratificado 30-11-2026)

Análogo de Fase C para conflicto: un nodo que recibe por Nostr la `RegionEventProposal` v2 de
OTRO nodo la confirma **re-derivándola de SUS propias fuentes** (UCDP+OCHA), nunca fiándose de
la propuesta. Camino del sismo **byte-idéntico** (su `evaluate`/`confirm`/digest intactos).

- **Despacho por tipo en el BORDE (`node.py`), no en `evaluate()` (D1).** `evaluate()` (sismo) y
  `evaluate_conflict()` siguen funciones puras separadas; `node.py` despacha por
  `incoming.crisis_type` validando la clase: solo `(EARTHQUAKE, EventProposal)` y
  `(CONFLICT, RegionEventProposal)` son pares válidos (una v1 que se diga "conflict" se rechaza).
  La firma del punto de entrada gana parámetros de conflicto (`ucdp_dataset_file`, ventana epoch,
  `current_year`, fetchers UCDP/OCHA inyectables); el sismo conserva `start`/`end`/`fetch` → sus
  llamadores no cambian. El "reunir mis señales" es por tipo (borde). Invariante 1: despacho e
  identidad puros, fetch en borde.
- **Identidad `confirm_conflict()` (D2), pura y SEPARADA de `confirm()`.** Casa por identidad de
  corroboración (no bytes): **`region_code` (país) PRIMERO** — el discriminador que evita el leak
  de frontera (dos cajas de provincia a ambos lados caen dentro de `spatial_tol_km` por inflado);
  luego solape de la caja de coordenadas (UCDP); luego solape de ventana (representativa laxa —
  país + caja-de-provincia ya identifican). Mendacidad: una zona/país falsos no encuentran NINGUNA
  propuesta propia que case → rechazo (el nodo solo confía en su re-derivación).
- **Rechazo ESTRICTO con <2 componentes (D3), por construcción.** `own_events` = solo las
  propuestas (>=2 componentes) de `evaluate_conflict`; un nodo que vio UCDP pero NO el plan OCHA
  tiene un *candidato*, no una propuesta → no casa → rechaza. Un `CONFIRMED` significa "reproduje
  independientemente un evento de >=2 componentes" (lo que cuenta el k-de-n). Divergencia dominante
  = **cruce del umbral de muertes de UCDP** (dataset mensual + ventana); los nodos en el borde del
  umbral se abstienen (sano). **Solo se publican `CONFIRMED`**; un `REJECTED` = ausencia de
  confirmación (publicarlos sería ruido; señal de disputa/reputación es Fase 2-3, no v0).
- **k-de-n sin consumidor nuevo (D4).** `Confirmation` queda igual (`matched_point` = centro de
  caja, `matched_origin_time` = inicio de ventana, `crisis_type`, `criteria_version`); el agrupado
  por `["e", proposal_event_id]` es agnóstico al tipo. El conteo real sigue diferido (capa de
  consumidor).
- **Invariante 4 vivo sobre conflicto.** Orden `verify_event → parse → despacho-por-tipo →
  fetch(allowlist propio)`: firma inválida **corta antes de tocar la red** (0 fetches). Test
  adversarial sobre una v2: spy que cubre AMBOS fetchers (UCDP+OCHA) → cero fetches con nada de la
  propuesta y ventana/año INYECTADOS; diferencial envenenada ≡ limpia; mendacidad (país/zona
  falsos) → rechazo.
- **Sanity con datos reales (30-11-2026) + LIMITACIÓN que debilita D3 — [RESUELTA en el incremento
  "Identidad por-conflicto", ver sección siguiente: 13/19 → 0/19 ambiguas].** Las **19** propuestas
  v2 se auto-confirman las 19 en un 2º nodo con el mismo fetch (0 rechazos), y **13/19 salen
  `ambiguous`**. Eso NO es solo ruido: prueba que la **identidad de confirmación es NO ÚNICA a
  nivel de provincia**. La identidad = `region_code` + caja dentro de 50 km + ventana laxa, así que
  `CONFIRMED` significa en realidad "reproduje **algún** evento de >=2 componentes en este país y
  área-de-provincia", **no "reproduje ESTE conflicto"**. Demostrado: un nodo que derivó un conflicto
  **hermano** en la misma provincia (otro `conflict_new_id`, p. ej. en Ituri/COD) **confirma una
  propuesta de un conflicto que NUNCA derivó** (candidatos=1, ni siquiera `ambiguous`). Consecuencia
  de seguridad: una zona **plausible** junto a un conflicto real se confirma (la guardia de
  mendacidad solo rechaza zonas **lejos de todo**, no por-conflicto); un atacante podría apoyar una
  propuesta fabricada en la zona de un conflicto real cercano. Es más laxo que el sismo
  (casi-punto), amplificado por el residual de provincias enormes. **Contradice empíricamente** la
  premisa ratificada "país + caja-de-provincia ya identifican".
  - **Afinar NO es estrechar la ventana** (los hermanos comparten ventana): el único discriminador
    es la **identidad por-conflicto (`conflict_new_id`)**, que **no está en el wire** (`SourceCitation`
    lleva source/severity/event_time/hash, no `group_id`) → afinarlo exige **cambio de esquema**
    (añadir `conflict_id` a propuesta/cita). Decisión del fundador para el siguiente incremento.
- **Diferido:** [per-conflict identity → HECHO abajo]; conteo k-de-n (consumidor); confirmación
  parcial (vio-UCDP-no-OCHA) como estado nuevo; prensa (invariante 5, v1); LLM. **5 invariantes, no 6.**

## Identidad por-conflicto — cierra el agujero cross-event (hecho; ratificado 30-11-2026)

Cierra la limitación anterior: `CONFIRMED` vuelve a significar "reproduje **ESTE** conflicto", no
"algún evento en esta zona/país". El cambio es llevar al wire la identidad del conflicto específico.

- **Identidad = `(conflict_id, subregion)` EXACTA (D1).** `conflict_id` = `conflict_new_id` de UCDP
  (mismo en todos los nodos, determinista del dataset público); `subregion` = `adm_1`. `conflict_id`
  solo NO basta — un conflicto se parte por provincia en pagos distintos (West Kordofan vs Blue Nile
  del 309), así que la identidad es la **clave de agregación completa**. `adm_1` es un NOMBRE
  (string, sin P-code): match exacto, y a prueba de fallos — una deriva de ortografía causa
  **rechazos falsos (abstención), nunca confirmaciones falsas**. Beneficio extra: anclar en el
  `conflict_id` estable hace la confirmación **robusta a la deriva de releases** mensuales.
- **Caja y ventana = CONSISTENCIA, no identidad.** Tras casar `(conflict_id, subregion)` exacto, se
  exige solape de la caja de coordenadas (UCDP) y de la ventana, más consistencia de `region_code`
  (país). Así un `conflict_id` real colgado de una zona fabricada no casa (la caja re-derivada del
  conflicto real no solapa).
- **Dónde va (D2).** Campos `conflict_id` + `subregion` en `RegionEventProposal`, **NUNCA en
  `SourceCitation`** (compartida con el sismo → lo movería). El **sismo queda byte-idéntico**
  (`EventProposal` v1 sin `conflict_id`, `confirm()` por caja+ventana intacto). Toda
  `RegionEventProposal` es UCDP+OCHA → **siempre tiene `conflict_id`**; no hay propuesta solo-OCHA
  (solo-OCHA = candidato de 1 componente, no se confirma cross-node). Compone con el filtro de
  precisión (`adm_1` nunca vacío) y el fix de país (el cross-border del 309 en Chad = candidato).
- **OBLIGATORIO es el contrato de seguridad (D3).** `conflict_id` + `subregion` **requeridos y no
  vacíos**; el parser rechaza si faltan (opcional-con-default reabriría el match-solo-por-caja).
  **Aditivo dentro de v2** (no bump a v3): v2 tenía un commit de vida y **ninguna v2 se publicó/ancló
  en relay alguno**, así que redefinir sus campos es seguro; si se hubiera publicado, habría sido
  bump a v3. Interop anclada inmune; digest del sismo intacto.
- **"Wobble" de ±tolerancia = residual ACOTADO, declarado (no cerrado).** La identidad es
  infalsificable, pero la caja es por tolerancia (`spatial_tol_km`=50): un atacante aún puede empujar
  la zona de pago ~50 km y confirmar. Mitigante diferido (capa consumidor): `matched_point` ancla al
  centro **real** del nodo que confirma, así un consumidor acota el empujón cruzando zona-de-propuesta
  vs centros-de-confirmación.
- **Invariante 4 — test adversarial extendido.** Sobre una v2 de conflicto: (1) zona real + otro/ausente
  `conflict_id` → rechazo (ausente lo corta el parser); (2) `conflict_id` real + zona fabricada LEJOS
  → rechazo (caja no solapa). Más: cero fetches fuera del allowlist, firma inválida corta antes de la
  red, y el pin de `adm_1` **no-ASCII** ("Maï-Ndombe") byte-estable en el digest JCS entre entornos.
- **Resultado con datos reales (30-11-2026).** Las 19 propuestas v2 se auto-confirman las 19 en un 2º
  nodo, ahora con **0/19 `ambiguous`** (antes 13/19): cada una casa EXACTAMENTE con los eventos propios
  de su `(conflict_id, subregion)`, no con hermanos. El agujero cross-event (nodo que solo vio un
  hermano confirmaba) queda **cerrado** (regresión en tests).
- **Diferido:** conteo k-de-n (consumidor) + cross-check del wobble; confirmación parcial; prensa; LLM.

## Dependencias

- Núcleo + fetchers + confirmación + firma: **stdlib** (schnorr copiado, no importado).
- Transporte: **`websocket-client==1.8.0`**, dep OPCIONAL pineada (extra `nostr`), import
  perezoso. (Pin a verificar/ajustar al instalar.)

## Lenguaje y coexistencia

Python puro en el núcleo (los nombres `rules.py`/`zone.py`/`dossier.py` son
deliberados). Runtime sin dependencias externas (solo stdlib: `urllib` en el borde);
pytest solo para tests. Subsistema independiente del `adjudicator/` TS.

## Tareas anotadas (no hacer ahora)

- **Separar a su propio repo** pequeño, headless y auditable antes de distribuirlo
  como nodo. Ahora vive en `sadaka/corroborator/` dentro del monorepo: está bien
  para desarrollar, pero el nodo se distribuye aparte. (Nota del responsable.)

## Pendiente / abierto

- **Ventana de consulta del fetch** (`starttime`/`endtime`): hoy es entrada explícita
  del llamador (sin reloj en el adaptador). El scheduler recurrente ("cada 6 h") y de
  dónde sale "ahora" es Fase C / ops.
- **EventType en USGS `text`:** no trae esa columna (se asume terremoto); si se
  mezclan tipos habría que pasar `eventtype` en la query o filtrar por catálogo.
- Lista completa de 20–30 webs allowlist (`sadaka-fuentes-eventos.md`) = v1.
- Caveat a validar en vivo con más volumen: solape/deriva entre catálogos USGS/GEOFON
  en ventanas largas (en la muestra reciente coincidían los 4 eventos top).
