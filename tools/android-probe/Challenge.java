package org.sadaka.probe;

/**
 * The physical challenge (record version 7): which gestures a phone must do, and when a
 * gesture counts as held. Kept in Java, with no Android dependency, so it is checked outside
 * the phone against the donor's verifier (attest-verify/verify-challenge.mjs, same rules).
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
    /**
     * How long a gesture must be held (pose + both thumbs on the circles), in ms, out of the 6 s of
     * its window. More than half the window on purpose: with the 0.7 s of the first versions a
     * person could do the gesture on one phone, put it down and do it on a second phone inside
     * the same window, and collect twice. Two holds of this length do not fit in one window.
     */
    public static final int HOLD_MS = 3500;
    /** A lapse shorter than this (a sensor reading on the edge, a thumb that slips) does not restart the hold. */
    public static final int HOLD_GAP_MS = 200;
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
}
