# Autoría

**Sadaka** (proyecto "Ong Killer") — protocolo de ayuda directa en crisis con Bitcoin Lightning, sin intermediarios.

Idea, diseño y dirección del proyecto: **Manel Ruiz Planas ("Bilal")**, Cataluña / Formentera, España.

© 2026 Manel Ruiz Planas. Todos los derechos reservados, hasta que se publique con una licencia explícita.

## Prueba de autoría y fecha

Cada hito importante del repositorio se sella en la blockchain de Bitcoin con OpenTimestamps
(carpeta `autoria/`): un manifiesto con el identificador del commit y el hash SHA-256 de todo el
código en ese commit, más su archivo `.ots`. Cualquiera puede comprobar con `ots verify` que ese
código existía en esa fecha.

## Hitos

- 2026-11-27 — Primer prototipo de extremo a extremo en móviles reales: atestación del chip
  (Pixel 10a y 8a con GrapheneOS), reto sincronizado a compás con dos manos, hora probada por
  servidores Roughtime, veredicto de ubicación calculado en el móvil, publicación en Nostr con
  anclaje en Bitcoin, y verificación independiente del donante.
