# DISTRIBUTION.md — Reparto y distribución (v2)

> Vigente. Sustituye al modelo anterior (veda + donantes conceden-y-se-van + ejecutor por snapshot).

## Reparto del dinero
Ver PAYMENT.md: candados por donante, **total ÷ nº de verificados a partes iguales**, oráculos k de n, devolución con plazo. Sin ejecutor, sin pagador con permisos, sin bote. Orden dentro de cada reparto (para el suelo mínimo) sorteado con el hash de un bloque.

## Distribución de la app
Varios canales a la vez, **siempre firmada con la misma clave** (la prueba de "app auténtica" va ligada a la firma, no a la tienda): Zapstore, F-Droid, Obtainium/APK directo, Google Play mientras dure. Aurora Store NO es independiente (descarga de Google Play). Compilaciones reproducibles para que cualquiera verifique el binario. En GrapheneOS, al instalar/reinstalar se apaga el permiso **Network** de la app: la app debe detectarlo y explicar cómo activarlo. Para repartir APK usar la de "Generate APKs"/`assembleDebug`; la del botón de ejecutar está marcada test-only y no se instala.
