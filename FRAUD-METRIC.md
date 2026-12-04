# FRAUD-METRIC.md — Detección de eventos y fraude (v2)

> Vigente. El modelo anterior (una métrica de fraude server-side con caps) queda superado. Dos cosas distintas: (1) decidir que hay un evento, (2) acotar el multi-cobro.

## 1. Decidir que hay un evento Sadaka
El punto más centralizado, por eso se abre por fases (dial, no interruptor; PROTOCOL.md §3):
- **Al principio, el fundador cura a mano todos los eventos.** Decisión consciente: crisis bien documentadas pero desfinanciadas (Sudán, Congo, Yemen). Nunca "la IA desata pagos sola".
- **Regla dura**: ≥2 fuentes institucionales independientes (ver sadaka-fuentes-eventos en el Proyecto). La prensa **no** crea eventos; corrobora, y solo en crisis disputadas (parámetro por tipo de crisis).
- Más adelante, varias IA ejecutadas por operadores distintos proponen; humanos confirman; más tarde, confirmación por consenso de nodos. Siempre quedan frenos permanentes: donantes y oráculos están en el bucle del dinero.

## 2. El detector (corroborador)
Nodo **independiente** que corrobora, no un cerebro central. Patrón: **"el modelo extrae, las reglas deciden"** — un LLM saca campos de la fuente, código determinista decide. Independencia por derivación de producto (dos fuentes del mismo boletín no cuentan como dos). Canonicalización RFC 8785 (JCS) con enteros, sin floats; salida versionada (schema_version). Código abierto y determinista: cualquiera reproduce el veredicto. Ver `corroborator/DESIGN.md`.

Límite declarado: crisis silenciadas (p. ej. uigures) generan menos señal institucional. Sadaka no lo resuelve solo; por eso el humano cura al principio y la cobertura crece con las fases.

## 3. Acotar el multi-cobro
No una "métrica de fraude" central, sino las propias pruebas: un móvil un reto, dos manos por móvil, solo el instante anunciado (UNIQUENESS.md). El reparto **total ÷ N** quita el premio a inflar cuentas (más cuentas = menos por cuenta). Residual aceptado: granja con cuerpos reales en la zona; medible en el piloto.
