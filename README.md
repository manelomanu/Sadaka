# Sadaka

**Direct crisis aid over Bitcoin Lightning, as a protocol** — satoshis travel from donors to affected people with no intermediary, no custody, no pooled funds. Non-custodial, censorship-resistant, publicly verifiable. Spanish docs below. ("Ong Killer" is only the internal codename.)

Ayuda directa en crisis con Bitcoin Lightning, como **protocolo**: los satoshis viajan de donantes a afectados **sin intermediarios, sin custodia, sin bote**. Nadie de Sadaka opera nada ni toca dinero. Complementario a las ONG (más rápido y directo), no "NGO killer".

## Las tres pruebas (probadas en móviles reales, nov 2026)
1. **Móvil auténtico** — atestación del chip (StrongBox/TEE, huella en cada uso), GrapheneOS admitido, lista de revocación de Google.
2. **Persona** — reto físico sincronizado (dos manos por móvil), con hora probada por Roughtime (RFC 10049) y gestos derivados de un bloque de Bitcoin.
3. **Ubicación** — veredicto calculado en el propio móvil; los datos crudos no salen del teléfono.

El registro se publica en Nostr, se ancla en Bitcoin (OpenTimestamps) y cualquier donante lo verifica sin fiarse de nadie. Pago no custodial, reparto igualitario (total ÷ nº de verificados).

## Estado
Prototipo probado en móviles reales (Pixel + GrapheneOS). **Pre-mainnet**: en signet / pruebas pequeñas, pendiente de auditoría de seguridad antes de mainnet. Investigación en curso, no un producto terminado.

## Dónde está qué
- **PROTOCOL.md** — diseño canónico. Empieza aquí.
- **LOCATION / UNIQUENESS / PAYMENT / DISTRIBUTION / CENSORSHIP / FRAUD-METRIC / TIMESTAMP** — detalle por tema.
- **tools/** — prototipo probado (app del reto, prueba del chip, verificadores, publicación / herramienta del donante).
- **corroborator/** — detector de eventos (I+D en paralelo; ver `corroborator/DESIGN.md`).
- **adjudicator/** — adjudicador del flujo de resistencia a censura (demo).
- **src/**, **public/** — PWA de demostración.
- **AUTORIA.md** + **autoria/** — autoría del prototipo, sellada con OpenTimestamps.

## Licencia
AGPL-3.0-or-later. Ver LICENSE.
