# PROTOCOL.md — Sadaka v2 (diseño canónico)

> Documento vigente del protocolo. Sustituye al modelo anterior (guardianes / desplegador / grant / PWA), que queda como histórico en el resto de `.md` de la raíz. Lo marcado **(probado)** funciona en el prototipo de `tools/` (nov 2026); lo demás es diseño razonado.

## 1. Qué es

Un **protocolo**: satoshis que viajan de donantes a afectados por una crisis, **sin guardianes, sin desplegador, sin pagador intermedio y sin bote**. Nadie de Sadaka opera nada ni toca dinero. Posicionamiento complementario a las ONG (más rápido y directo), no "NGO killer".

## 2. Supuestos y límites declarados

- Internet y torres de telefonía en pie; sin conectividad, Sadaka espera.
- **No es primera respuesta, es reconstrucción.** El momento de entrada se decide por condiciones de preparación (desastre agudo: semanas, pasado el rescate y recuperada la infraestructura; crisis lenta: cualquier ventana durante la fase), nunca a las 48 h. Y no es un evento sino **varios recurrentes** a lo largo de la recuperación (coordinación humana + crecimiento orgánico por boca a boca). Lo fija el fundador.
- El afectado tiene un Android decente (Android 11+): chip con atestación, huella, bootloader bloqueado.
- Sin base de datos biométrica, sin humano por persona.
- Para cobrar hay que salir a cielo abierto unos minutos (GPS obligatorio; la red solo confirma).
- **Fuera, como límites, no como fallos:** pantallas rotas en esquinas, no poder usar las dos manos, coacción, y la persecución por regímenes o grupos armados (supresión total). Sadaka es software, no un servicio de protección.

## 3. Gobernanza: dial, no interruptor

Resistente a la censura, **no** máquina autónoma imparable: los humanos nunca salen del bucle del dinero. **Frenos permanentes:** los donantes son la válvula final (nada se mueve sin que financien); los oráculos k de n (sin su firma no hay pago, el dinero vuelve al donante); criterios y fuentes versionados y públicos. **Fases:** (1) Curada — Bilal decide los eventos a mano, con criterios públicos y expediente; (2) Asistida — el detector sugiere, humanos aprueban; (3) Federada — operadores independientes, k de n. Alcance realista: el medio enorme de crisis documentadas pero desfinanciadas; la supresión total queda fuera.

## 4. El flujo

1. **Evento.** En el lanzamiento lo cura Bilal; en la fase madura lo propone el detector y lo confirman varios (§7). Se publica en Nostr: zona, instante del reto (igual para todos), parámetros de reparto y expediente de fuentes.
2. **Compromiso del donante.** Bloquea sats en un candado individual (§6): pagar según la regla, o devolución con plazo.
3. **Inscripción.** Cada móvil crea una clave en su chip ligada a la huella y fija su dirección de cobro.
4. **Reto sincronizado** en el instante anunciado (§5). Estándar: un único instante por evento.
5. **Registro público.** Registros firmados a Nostr (todos a la vez al cerrar) y anclados en Bitcoin (OpenTimestamps).
6. **Pago.** La herramienta del donante / los oráculos verifican sin fiarse de nadie, aplican "un móvil, un cobro" y pagan según la regla.
7. **Comprobantes.** Cada pago publica el suyo; cualquiera suma el total.

Primero se verifica, después se paga.

## 5. Las tres pruebas (probadas)

### Móvil auténtico
Clave en StrongBox/TEE, huella en cada uso. El certificado encadena hasta una raíz de Google y declara hardware seguro, arranque verificado, bootloader bloqueado, app (paquete + firma). GrapheneOS admitido por lista de claves de arranque (Pixel 10a y 8a). Lista de revocación de Google comprobada en vivo (un chip revocado se rechaza). Los certificados caducan en ~2 semanas → se validan en la fecha del reto (anclada en Bitcoin).

### Persona — reto sincronizado (v3)
Huella al inicio y al final. 5 gestos a compás (ventana de 6 s cada uno, misma hora en todos los móviles). Cada gesto = inclinar (izquierda/derecha/de pie) + dos dedos en dos círculos en esquinas opuestas → dos manos por móvil → **una persona no puede con dos móviles**. Exactamente dos dedos, posados tras aparecer los círculos. Gestos derivados del hash de un bloque de Bitcoin + la clave del móvil. Se guardan los datos del acelerómetro (el registro firma su hash) y se mide el temblor.

### Hora — sin fiarse del reloj del móvil
Servidores **Roughtime** (RFC 10049): hora firmada por terceros. Se consulta antes (la huella de inicio firma las respuestas) y después (con un número sacado de la firma final). 2 válidos antes y 2 después. Servidores: Cloudflare, int08h, roughtime.se, time.txryan.com.

### Ubicación — veredicto calculado en el móvil
Los datos crudos no salen del teléfono. Se comprueba al inicio y al final: GPS dentro de la zona, GPS y red no simulados, GPS y ubicación por red coincidentes (pero no al milímetro), operador del país. Se publica el veredicto + hash con sal.

### Unicidad — un cuerpo, un instante
Un móvil hace un reto a la vez; una persona maneja un móvil. Solo cuentan los retos del instante anunciado → reinstalar la app (otra clave, otra huella de móvil) no da doble cobro. La huella del móvil (certificado intermedio) ayuda a quitar repetidos, no es la base. Alternativa lista si el piloto lo pide: varios instantes con mayoría de la misma clave (2 de 3).

## 6. Pagos

No custodial, reparto igualitario con candados. Cada donante **bloquea** sats en un candado (LNURLcash/DLC) con dos salidas: pagar según la regla, o devolución con plazo. **Regla: total ÷ nº de verificados, a partes iguales** (elimina el "verificado que no cobra"). Los **oráculos k de n**, que ejecutan el verificador abierto y determinista, solo firman pagos que cumplan la fórmula; si no firman, vuelve al donante. Dirección de cobro anónima firmada en el registro (Lightning address u oferta BOLT12; autocustodia). Suelo mínimo por persona = parámetro. Primer pago real: 27-11-2026. Pendiente con el autor de LNURLcash: que el contrato exprese "total ÷ N"; k de n vía MuSig2 (hojas Taproot por subconjunto) o FROST.

## 7. Cómo nace un evento (detector)

Es la automatización (Fases 2–3) de lo que al principio cura Bilal. Problema del oráculo: no se elimina, se reparte. **Tres capas:** proponer (IA detective que lee una lista cerrada de fuentes institucionales, criterios públicos, "el modelo extrae, las reglas deciden"), confirmar (varias IA independientes), activar (los donantes). **Regla:** ≥2 fuentes institucionales **independientes** sobre el umbral (independencia por derivación de producto: un agregador que recomputa a otra no cuenta; GDACS recomputa de USGS → agregador para sismos). La prensa corrobora **solo en crisis disputadas** (conflicto, hambre), como parámetro por tipo. Zona = la más pequeña que señalan las fuentes, con tope de población. Implementación: `corroborator/` (ver `corroborator/DESIGN.md`); v0 = terremotos USGS+GEOFON, sin LLM; expediente determinista versionado. Idioma Vokter↔Sadaka: tres eventos Nostr firmados (propuesta, confirmación, apertura).

## 8. Privacidad

Prioridad: ladrones y exposición innecesaria; la persecución estatal queda como límite. Medidas: dirección de cobro anónima (mejor BOLT12 de un solo uso con rutas ciegas); **Tor** en la app (pendiente: Roughtime va por UDP y Tor no lo transporta); no guardar coordenadas crudas y borrar el registro al cobrar; publicar todos los registros a la vez (anonimato de multitud). Certificado del chip: riesgo a corto plazo acotado; a largo plazo, prueba de conocimiento cero (Longfellow ZK). Ver CENSORSHIP.md.

## 9. En qué descansa todo

1. Los certificados de los chips (claves filtradas de fabricantes → tapado con la lista de revocación de Google).
2. La clave de firma de la app (compilaciones reproducibles).
3. Granja con cuerpos reales en la zona (cuesta del orden del propio pago).
4. Quien crea los eventos: en el lanzamiento Bilal, de forma transparente; luego el detector federado.

## 10. Prototipo (probado el 27-11-2026, en `tools/`)

`android-probe` (app de reto, Kotlin), `chip-test` (APK de prueba del chip), `attest-verify` (verificadores), `registro` (Nostr + OpenTimestamps + herramienta del donante). Móviles: Pixel 10a y 8a con GrapheneOS.

Ataques probados y bloqueados: móvil en la mesa; reloj atrasado 5 min (Roughtime); dos móviles una persona (gestos v3); app de GPS falso dentro y fuera; generar otra clave en el mismo móvil; reinstalar para otra huella; cambiar un byte del registro. (El ataque de dos móviles con gestos v2 **se consiguió** → se rediseñó a v3.)

## 11. Abierto

Móviles baratos (probar con voluntarios); prueba con dos personas reales en el mismo instante; Tor + Roughtime sin UDP; borrado de datos en el móvil; BOLT12 de un solo uso; ZK a largo plazo; legal (sanciones, marca); confirmar "total ÷ N" con LNURLcash; parámetros de evento (suelo mínimo, tope de población, periodo de comprobación); detector (Fase B en marcha).

## Referencias

Atestación Android: https://developer.android.com/privacy-and-security/security-key-attestation · android/keyattestation · GrapheneOS claves de arranque: https://grapheneos.org/install/cli · RFC 10049 Roughtime · Idena (proof-of-person) · ReliefWeb (OCHA).
