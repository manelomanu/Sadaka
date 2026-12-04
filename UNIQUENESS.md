# UNIQUENESS.md — Proof of uniqueness / anti-sybil (v2)

> Vigente. Sustituye al modelo anterior (nullifier por dispositivo en backend propio + caps económicos). Ver PROTOCOL.md §5.

No se busca unicidad criptográfica global (eso arrastra registro biométrico, KYC o un oráculo con token: rechazados). Lo escaso y no biométrico es **el cuerpo en el espacio-tiempo**: una persona solo puede atender una cosa a la vez.

- **Un móvil hace un reto a la vez** (sensor y pantalla únicos).
- **Una persona maneja un móvil** (el reto exige las dos manos por móvil: inclinar + dos dedos en esquinas opuestas, a compás). Probado: con dos móviles una persona NO puede.
- **Solo cuentan los retos del instante anunciado del evento.** Reinstalar la app da otra clave y otra huella de móvil, pero no sirve: no hay un segundo instante que aprovechar. Probado.
- La **huella del móvil** (certificado intermedio del chip) se mantiene al generar claves nuevas y cambia al reinstalar; caduca en ~2 semanas. Ayuda a quitar repetidos, no es la base.
- Dos personas reales en el mismo instante = dos cobros legítimos. El objetivo es "una persona, un cobro", no impedir cobrar.

Límite honesto: una **granja con cuerpos reales** en la zona (gente contratada, presente, en el instante) sí puede multi-cobrar; cuesta del orden del propio pago, y el reparto igualitario (total ÷ N) acota el incentivo. Es el residual aceptado, medible en el piloto.
