# PAYMENT.md — Pagos (v2)

> Vigente. Sustituye al modelo anterior (orquestación multi-donante por NWC + ejecutor + Cashu del desplegador). Ver PROTOCOL.md §6.

**No custodial, sin bote, reparto igualitario.** Nadie guarda el dinero: un multifirma donde "las IA custodian las donaciones" sería custodia (recrearía el bote y el intermediario, y haría a Sadaka custodio legal).

- Cada donante **bloquea** sats en un **candado individual** (LNURLcash/DLC) con dos salidas únicas: **pagar** según la regla pública del evento, o **devolución** automática al donante pasado un plazo. "Todas las donaciones" = suma de candados, no un bote.
- **Regla de reparto: total recaudado ÷ nº de verificados, a partes iguales.** Elimina el "verificado que no cobra": todos reciben algo.
- **Oráculos k de n**: ejecutan el verificador abierto y determinista; solo pueden firmar pagos que cumplan la fórmula, no redirigir nada. Si no firman, el dinero vuelve al donante (peor caso aceptable: nunca "alguien se lo queda").
- **Suelo mínimo** (parámetro): si total/N < mínimo útil, se paga el mínimo por orden sorteado con el hash de un bloque y el resto espera más donaciones.
- Dirección de cobro del afectado firmada en el registro: Lightning address u oferta **BOLT12**, cartera de **autocustodia** (decisión #36). Primer pago real: 27-11-2026.

**LNURLcash** (capa de compromiso del donante, en estudio): su autor lo ve viable ("como un DLC; el verificador es el oráculo"). k de n vía **MuSig2** (una hoja Taproot por subconjunto de k oráculos) o **FROST** (umbral nativo). Pendiente: confirmar que el contrato puede expresar "total ÷ N", no solo "paga a quien firme el oráculo". (Corrección respecto al doc viejo: LNURLcash **no** está rechazado; en v2 es la vía preferida de compromiso del donante.)

Carteras con BOLT12 (nov 2026): Phoenix sí (primer cobro abre canal, ~1 % + minería). Breez SDK recibe en su versión Liquid. Spark/WoS sin confirmar.
