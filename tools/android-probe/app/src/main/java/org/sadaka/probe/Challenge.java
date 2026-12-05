package org.sadaka.probe;

/**
 * The physical challenge (record version 7): which gestures a phone must do, and when a
 * gesture counts as held. Kept in Java, with no Android dependency, so it is checked outside
 * the phone against the donor's verifier (attest-verify/verify-challenge.mjs, same rules).
 *
 * The two thumbs stay on the screen from the first gesture to the last, give or take a moment
 * to reposition (CONTACT_GRACE_MS).
 *
 * Five orientations, on three axes:
 *   IZQUIERDA / DERECHA  roll to the left / right            (x axis)
 *   DE PIE               upright                             (y axis)
 *   TECHO / SUELO        screen facing the ceiling / floor   (z axis)
 *
 * A gesture counts only while ITS axis carries most of gravity (dominant) and more than
 * 6 m/s^2 of it. The exception is SUELO: turning the screen far towards the floor with both
 * thumbs on it strains the wrists (first test on a real phone, 2026-12-05), so it asks for a
 * forward lean of about 20 degrees past upright (z below -3.5) without rolling (|x| below 4),
 * and DE PIE in turn must not lean forward (z above -2).
 * The five poses stay mutually exclusive: no fixed position of the phone satisfies two
 * different gestures, so a phone propped on a stand, or a rig that only rocks from side to
 * side, cannot follow the sequence. Every sequence includes at least one roll and at least
 * one screen-up/screen-down.
 */
public final class Challenge {
    private Challenge() {}

    public static final int COUNT = 5;
    /** How long a gesture must be held (pose + both thumbs on the circles), in ms. */
    public static final int HOLD_MS = 1200;
    /** A lapse shorter than this (a sensor reading on the edge, a thumb that slips) does not restart the hold. */
    public static final int HOLD_GAP_MS = 200;
    /**
     * What stops ONE person from collecting on two phones: from the first gesture to the last, the
     * two thumbs do not leave the screen for longer than this.
     *
     * Why it works: a gesture on a second phone means turning that phone to its pose and holding
     * it with two thumbs for HOLD_MS. That does not fit in a second and a half. And the second
     * phone demands the same contact, so one pair of hands can only ever finish one challenge.
     *
     * Why a second and a half and not less: the honest person lifts a thumb to reposition between
     * gestures, and nobody should lose their one attempt for that (first test with a real person,
     * 2026-12-05: half a second failed on the first gesture). A long hold per gesture was tried
     * first (3.5 s of each 6 s window) and only made the honest case harder.
     */
    public static final int CONTACT_GRACE_MS = 1500;
    public static final float MIN_G = 6.0f;
    public static final float FLOOR_Z = -3.5f, FLOOR_MAX_ROLL = 4.0f, UPRIGHT_MIN_Z = -2.0f;
    static final String[] NAMES = { "IZQUIERDA", "DERECHA", "DE PIE", "TECHO", "SUELO" };

    /** seed = SHA-256(block hash as text || the key's public part, DER). */
    public static String[] gestures(byte[] seed) {
        int[] g = new int[COUNT];
        g[0] = (seed[0] & 0xff) % 5;
        for (int k = 1; k < COUNT; k++) g[k] = (g[k - 1] + 1 + (seed[k] & 0xff) % 4) % 5; // never the same twice in a row
        boolean roll = false, pitch = false;
        for (int x : g) { if (x <= 1) roll = true; if (x >= 3) pitch = true; }
        // Both kinds of movement in every challenge. (They cannot both be missing: that would
        // leave only "DE PIE", which cannot repeat.) The middle gesture is replaced; its
        // neighbours are of another kind, so nothing ends up repeated.
        if (!pitch) g[2] = 3 + (seed[5] & 1);
        if (!roll) g[2] = seed[5] & 1;
        String[] out = new String[COUNT];
        for (int k = 0; k < COUNT; k++) out[k] = NAMES[g[k]];
        return out;
    }

    /** Which diagonal of circles the two thumbs must touch in each gesture. */
    public static int[] diagonals(byte[] seed) {
        int[] d = new int[COUNT];
        for (int k = 0; k < COUNT; k++) d[k] = seed[8 + k] & 1;
        return d;
    }

    /** True while the accelerometer (m/s^2) shows the gesture: its axis dominant and above MIN_G. */
    public static boolean holds(String gesture, float x, float y, float z) {
        float ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
        switch (gesture) {
            case "IZQUIERDA": return x > MIN_G && ax > ay && ax > az;
            case "DERECHA":   return x < -MIN_G && ax > ay && ax > az;
            case "DE PIE":    return y > MIN_G && ay > ax && ay > az && z > UPRIGHT_MIN_Z;
            case "TECHO":     return z > MIN_G && az > ax && az > ay;
            case "SUELO":     return z < FLOOR_Z && ax < FLOOR_MAX_ROLL;
            default:          return false;
        }
    }

    /** What the screen tells the person to do. */
    public static String instruction(String gesture) {
        switch (gesture) {
            case "IZQUIERDA": return "inclina a la IZQUIERDA";
            case "DERECHA":   return "inclina a la DERECHA";
            case "DE PIE":    return "ponlo DE PIE";
            case "TECHO":     return "pantalla al TECHO (túmbalo)";
            case "SUELO":     return "inclínalo hacia delante: pantalla hacia el SUELO";
            default:          return gesture;
        }
    }

    // ─────────────── La cabecera del bloque (registro v8, auditoría M5) ───────────────
    //
    // El reto deriva sus gestos del hash de un bloque reciente, y ese hash se lo pide la
    // app a un explorador. Llevando los 80 bytes de la cabecera, ni la app ni el donante
    // tienen que creerse al explorador: la cabecera dice su propio hash (doble SHA-256) y
    // demuestra su propio trabajo. Falsificarla no es mentir, es minar.

    public static final int HEADER_BYTES = 80;

    /** El hash de un bloque a partir de su cabecera: doble SHA-256, en orden inverso. */
    public static String blockHashFromHeader(byte[] header) {
        if (header == null || header.length != HEADER_BYTES) return null;
        byte[] h = SadakaCrypto.sha256(SadakaCrypto.sha256(header));
        byte[] r = new byte[h.length];
        for (int i = 0; i < h.length; i++) r[i] = h[h.length - 1 - i];
        return SadakaCrypto.toHex(r);
    }

    /** Los 4 bytes `bits` de la cabecera (little endian, posición 72). */
    public static long bitsFromHeader(byte[] header) {
        if (header == null || header.length != HEADER_BYTES) return -1;
        long v = 0;
        for (int i = 3; i >= 0; i--) v = (v << 8) | (header[72 + i] & 0xffL);
        return v;
    }

    /**
     * El objetivo que codifica `bits`, como 64 caracteres hex. `null` si ese `bits` no
     * puede ser de un bloque real (mantisa cero o negativa, exponente imposible).
     */
    public static String targetFromBits(long bits) {
        int exponente = (int) ((bits >>> 24) & 0xff);
        int mantisa = (int) (bits & 0x00ffffff);
        if (mantisa == 0 || (mantisa & 0x00800000) != 0) return null;
        if (exponente > 32) return null;
        byte[] t = new byte[32];
        if (exponente <= 3) {
            // Objetivo diminuto: la mantisa desplazada a la derecha, al final de los 32 bytes.
            long v = (mantisa & 0xffffffffL) >>> (8 * (3 - exponente));
            t[31] = (byte) (v & 0xff);
            t[30] = (byte) ((v >>> 8) & 0xff);
            t[29] = (byte) ((v >>> 16) & 0xff);
        } else {
            // target = mantisa * 256^(exponente-3): el byte ALTO de la mantisa va en la
            // posición 32-exponente, y los otros dos detrás, en orden big endian.
            int p = 32 - exponente;
            if (p < 0 || p + 2 > 31) return null;
            t[p] = (byte) ((mantisa >>> 16) & 0xff);
            t[p + 1] = (byte) ((mantisa >>> 8) & 0xff);
            t[p + 2] = (byte) (mantisa & 0xff);
        }
        return SadakaCrypto.toHex(t);
    }

    /**
     * ¿Es esta cabecera la del bloque `hashHex`, y demuestra trabajo de verdad?
     * `maxTargetHex` es el objetivo más fácil que se acepta (el suelo de trabajo:
     * MAX_BLOCK_TARGET_HEX en common.mjs). Los tres hex son de 64 caracteres y se
     * comparan como texto, que con ancho fijo es comparar números.
     */
    public static boolean headerOk(byte[] header, String hashHex, String maxTargetHex) {
        String hash = blockHashFromHeader(header);
        if (hash == null || hashHex == null || !hash.equals(hashHex.toLowerCase())) return false;
        String target = targetFromBits(bitsFromHeader(header));
        if (target == null) return false;
        if (hash.compareTo(target) > 0) return false;                       // sin trabajo
        if (maxTargetHex != null && target.compareTo(maxTargetHex.toLowerCase()) > 0) return false; // trabajo de juguete
        return true;
    }
}
