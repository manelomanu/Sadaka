package org.sadaka.probe;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Checks Roughtime answers ON THE PHONE before their time is used (the instant, the countdown,
 * the start of the challenge). Same rules as the donor's verifier (attest-verify/verify-challenge.mjs):
 * delegation signature with the server's long-term key, response signature with the delegated
 * key, our request inside the signed Merkle tree, and the time inside the delegation's validity.
 *
 * Without this, whoever controls the phone's network (the wifi, the operator) can hand it a false
 * time: the phone would do the challenge at the wrong moment and its record would be rejected.
 */
public final class Roughtime {
    private Roughtime() {}

    /** A checked answer: time in seconds and its radius in seconds. */
    public static final class Time {
        public final String server; public final long mid; public final long radi;
        /**
         * Quién publica este servidor (su dominio de registro). La regla de la hora exige
         * operadores DISTINTOS, no solo nombres distintos: dos servidores del mismo operador son
         * una sola hora, y contarlos como dos deja la regla valiendo la mitad (auditoría, B3).
         * `null` cuando no se sabe, y entonces no puede sostener ninguna hora.
         */
        public final String operador;
        Time(String server, long mid, long radi) { this(server, mid, radi, null); }
        Time(String server, long mid, long radi, String operador) {
            this.server = server; this.mid = mid; this.radi = radi; this.operador = operador;
        }
        public long lo() { return mid - radi; }
        public long hi() { return mid + radi; }
        @Override public String toString() { return server + "@" + mid + "±" + radi; }
    }

    private static final int MAX_MERKLE_DEPTH = 32;

    static Map<String, byte[]> parseMsg(byte[] m) {
        ByteBuffer bb = ByteBuffer.wrap(m).order(ByteOrder.LITTLE_ENDIAN);
        long nl = bb.getInt(0) & 0xffffffffL;
        if (nl == 0 || nl > 64 || 8 * nl > m.length) throw new IllegalArgumentException("bad tag count");
        int n = (int) nl;
        int base = 8 * n;
        int[] offs = new int[n];
        for (int i = 1; i < n; i++) {
            long o = bb.getInt(4 * i) & 0xffffffffL;
            if (o % 4 != 0 || o < offs[i - 1] || base + o > m.length) throw new IllegalArgumentException("bad offset");
            offs[i] = (int) o;
        }
        Map<String, byte[]> out = new HashMap<>();
        for (int i = 0; i < n; i++) {
            String tag = new String(m, 4 * n + 4 * i, 4, StandardCharsets.ISO_8859_1).replaceAll("\u0000+$", "");
            int s = base + offs[i], e = i + 1 < n ? base + offs[i + 1] : m.length;
            out.put(tag, Arrays.copyOfRange(m, s, e));
        }
        return out;
    }

    private static byte[] body(byte[] pkt) {
        if (pkt.length >= 12 && new String(pkt, 0, 8, StandardCharsets.ISO_8859_1).equals("ROUGHTIM")) {
            long len = ByteBuffer.wrap(pkt).order(ByteOrder.LITTLE_ENDIAN).getInt(8) & 0xffffffffL;
            if (12 + len > pkt.length) throw new IllegalArgumentException("truncated packet");
            return Arrays.copyOfRange(pkt, 12, 12 + (int) len);
        }
        return pkt;
    }

    private static byte[] need(Map<String, byte[]> m, String tag, int len) {
        byte[] v = m.get(tag);
        if (v == null || v.length != len) throw new IllegalArgumentException(tag + ": bad length");
        return v;
    }

    private static byte[] cat(byte[]... parts) {
        int n = 0;
        for (byte[] p : parts) n += p.length;
        byte[] out = new byte[n];
        int o = 0;
        for (byte[] p : parts) { System.arraycopy(p, 0, out, o, p.length); o += p.length; }
        return out;
    }
    private static byte[] ctx(String s) { return (s + "\u0000").getBytes(StandardCharsets.ISO_8859_1); }
    private static byte[] h(int hl, byte[]... parts) {
        byte[] d = SadakaCrypto.sha512(parts);
        return hl == 64 ? d : Arrays.copyOf(d, 32);
    }
    private static long u64(byte[] b) { return ByteBuffer.wrap(b).order(ByteOrder.LITTLE_ENDIAN).getLong(0); }

    /**
     * Checks one answer to `request` from the server whose long-term key is `serverPub`.
     * Returns the time, or null if anything is wrong (a bad answer is treated as no answer).
     */
    /**
     * Sin operador: la hora que devuelve no puede sostener nada por sí sola (agreeing() la
     * descarta). Se mantiene para quien solo quiera comprobar una respuesta suelta.
     */
    public static Time verify(String server, byte[] serverPub, byte[] request, byte[] response) {
        return verify(server, null, serverPub, request, response);
    }

    /** `operador`: quién publica el servidor (su dominio de registro). Ver Time.operador. */
    public static Time verify(String server, String operador, byte[] serverPub, byte[] request, byte[] response) {
        try { return verifyUnsafe(server, operador, serverPub, request, response); }
        catch (RuntimeException e) { return null; }
    }

    private static Time verifyUnsafe(String server, String operador, byte[] serverPub, byte[] request, byte[] response) {
        if (serverPub == null || serverPub.length != 32 || request == null || response == null || response.length > 8192) return null;
        Map<String, byte[]> reqMsg = parseMsg(body(request));
        Map<String, byte[]> top = parseMsg(body(response));
        Map<String, byte[]> srep = parseMsg(top.get("SREP"));
        Map<String, byte[]> cert = parseMsg(top.get("CERT"));
        byte[] deleRaw = cert.get("DELE");
        Map<String, byte[]> dele = parseMsg(deleRaw);
        byte[] certSig = need(cert, "SIG", 64), sig = need(top, "SIG", 64), pubk = need(dele, "PUBK", 32);
        byte[] mint = need(dele, "MINT", 8), maxt = need(dele, "MAXT", 8), midp = need(srep, "MIDP", 8), radi = need(srep, "RADI", 4);
        byte[] nonc = reqMsg.get("NONC");
        if (nonc == null || (nonc.length != 32 && nonc.length != 64)) return null;
        byte[] root = srep.get("ROOT");
        if (root == null || (root.length != 32 && root.length != 64)) return null;
        int hl = root.length;
        byte[] path = top.containsKey("PATH") ? top.get("PATH") : new byte[0];
        if (path.length % hl != 0 || path.length / hl > MAX_MERKLE_DEPTH) return null;
        long idx0 = 0;
        if (top.containsKey("INDX")) idx0 = ByteBuffer.wrap(need(top, "INDX", 4)).order(ByteOrder.LITTLE_ENDIAN).getInt(0) & 0xffffffffL;

        boolean deleOk = false;
        for (String c : new String[] { "Roughtime v1 delegation signature", "RoughTime v1 delegation signature", "RoughTime v1 delegation signature--" })
            if (SadakaCrypto.ed25519Verify(serverPub, cat(ctx(c), deleRaw), certSig)) { deleOk = true; break; }
        if (!deleOk) return null;
        boolean srepOk = false;
        for (String c : new String[] { "Roughtime v1 response signature", "RoughTime v1 response signature" })
            if (SadakaCrypto.ed25519Verify(pubk, cat(ctx(c), top.get("SREP")), sig)) { srepOk = true; break; }
        if (!srepOk) return null;
        if (top.containsKey("NONC") && !Arrays.equals(top.get("NONC"), nonc)) return null;

        // Merkle: the leaf may be the whole request (RFC), the message or the nonce (older drafts).
        boolean inTree = false;
        for (byte[] leaf : new byte[][] { request, body(request), nonc }) {
            byte[] x = h(hl, new byte[] { 0 }, leaf);
            long idx = idx0;
            for (int i = 0; i < path.length; i += hl) {
                byte[] node = Arrays.copyOfRange(path, i, i + hl);
                x = (idx & 1) == 1 ? h(hl, new byte[] { 1 }, node, x) : h(hl, new byte[] { 1 }, x, node);
                idx >>>= 1;
            }
            if (idx == 0 && Arrays.equals(x, root)) { inTree = true; break; }
        }
        if (!inTree) return null;

        long mid = u64(midp), lo = u64(mint), hi = u64(maxt);
        if (Long.compareUnsigned(mid, lo) < 0 || Long.compareUnsigned(mid, hi) > 0) return null;
        long r = ByteBuffer.wrap(radi).order(ByteOrder.LITTLE_ENDIAN).getInt(0) & 0xffffffffL;
        if (Long.compareUnsigned(mid, 10_000_000_000L) > 0) { mid = Long.divideUnsigned(mid, 1_000_000L); r = (r + 999_999) / 1_000_000; } // drafts: microseconds
        return new Time(server, mid, r, operador);
    }

    /**
     * The rule for trusting a time (decided 2026-12-05): it counts only if at least two different
     * servers agree, i.e. their intervals [mid-radi, mid+radi] overlap. A server that disagrees with
     * the rest is ignored. If the answers split into two different groups of the same size, nobody
     * can tell which one is right and the result is empty. Each server counts once: a list where
     * the same server appears twice gives no time at all (one server is never "two that agree").
     *
     * Returns the largest group of servers that agree (at least 2), or an empty list.
     */
    /** Operadores distintos que tienen que coincidir: MIN_TIME_OPERATORS en verify-challenge.mjs. */
    public static final int MIN_TIME_OPERATORS = 2;

    public static List<Time> agreeing(List<Time> times) {
        java.util.Set<String> names = new java.util.HashSet<>();
        for (Time t : times) if (!names.add(t.server)) return new ArrayList<>();
        // Sin operador conocido no se sabe si un servidor es independiente de otro: no cuenta.
        for (Time t : times) if (t.operador == null || t.operador.isEmpty()) return new ArrayList<>();
        // Lo que cuenta es cuántos OPERADORES coinciden, no cuántos servidores: tres respuestas
        // del mismo dueño son una sola opinión. Un grupo que no llega al mínimo de operadores no
        // es candidato, y entre los que sí llegan gana el de más operadores. Antes se elegía el
        // grupo más numeroso y después se miraba el operador, con lo que tres servidores de un
        // mismo dueño tapaban a dos operadores independientes que sí coincidían y la persona se
        // quedaba sin hora. Misma regla que el donante (verify-challenge.mjs, agreeingTimes).
        List<Time> best = new ArrayList<>();
        int bestOper = 0;
        boolean tie = false;
        // Intervals that pairwise overlap share a point, and the left end of one of them is such a
        // point: trying every left end finds every maximal group.
        for (Time c : times) {
            List<Time> g = new ArrayList<>();
            for (Time t : times) if (t.lo() <= c.lo() && c.lo() <= t.hi()) g.add(t);
            java.util.Set<String> ops = new java.util.HashSet<>();
            for (Time t : g) ops.add(t.operador);
            if (ops.size() < MIN_TIME_OPERATORS) continue;
            if (ops.size() > bestOper || (ops.size() == bestOper && g.size() > best.size())) {
                best = g; bestOper = ops.size(); tie = false;
            } else if (ops.size() == bestOper && g.size() == best.size() && !sameMembers(g, best)) tie = true;
        }
        if (tie) return new ArrayList<>();
        return best;
    }

    private static boolean sameMembers(List<Time> a, List<Time> b) {
        if (a.size() != b.size()) return false;
        for (Time t : a) if (!b.contains(t)) return false;
        return true;
    }

    /** Median of the agreeing servers' times, in seconds (the group must not be empty). */
    public static double medianSeconds(List<Time> group) {
        long[] v = new long[group.size()];
        for (int i = 0; i < v.length; i++) v[i] = group.get(i).mid;
        Arrays.sort(v);
        return v.length % 2 == 1 ? v[v.length / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2.0;
    }
}
