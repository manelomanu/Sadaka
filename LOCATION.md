# LOCATION.md — Proof of location (v2)

> Vigente. El modelo anterior (3 capas con retardo de red + OSNMA + caps, verificación server-side) queda superado por el **veredicto calculado en el móvil**. Ver PROTOCOL.md §5.

El **móvil es el verificador**. Los datos crudos (coordenadas) **no salen del teléfono**: la app auténtica calcula en local y publica solo el veredicto firmado con la clave del chip, más un hash con sal de los datos crudos (por si el afectado quiere enseñarlos en una auditoría).

Comprobaciones, al inicio y al final del reto (GPS encendido durante todo el reto, espera máx. 8 s):
- **GPS dentro de la zona** del evento.
- **GPS no simulado** (Android lo marca; quitar la marca exige root, y un móvil con root no pasa la atestación del chip).
- **GPS coincide con la ubicación por red** (celdas/wifi), pero no al milímetro con la misma precisión (coincidencia exacta = suplantación).
- **Operador móvil del país** de la zona.

Probado (nov 2026): caso honesto DENTRO; app de GPS falso RECHAZADA dentro y fuera de la zona (la marca de simulado la caza). Límite: bajo techo el GPS no coge señal → hay que salir a cielo abierto unos minutos (decisión de producto). Un emisor de radio que falsee el GPS no engaña a la ubicación por red (sale de las wifi reales). Bluetooth entre móviles cercanos = extra opcional (prueba cercanía, no lugar).
