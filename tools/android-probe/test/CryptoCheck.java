import org.sadaka.probe.Challenge;
import org.sadaka.probe.Nostr;
import org.sadaka.probe.Payout;
import org.sadaka.probe.Roughtime;
import org.sadaka.probe.SadakaCrypto;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;

/**
 * Checks the app's Java code (signatures, Roughtime, Nostr ids, the time rule) against vectors
 * made by independent implementations (make-vectors.mjs), without a phone:
 *
 *   cd tools/android-probe/test
 *   node make-vectors.mjs [<record folder> ...] > vectors.txt
 *   javac -d out ../SadakaCrypto.java ../Roughtime.java ../Nostr.java ../Challenge.java CryptoCheck.java
 *   java -cp out CryptoCheck vectors.txt [<ws://relay url> <expected events>]
 */
public class CryptoCheck {
    static int failed = 0, passed = 0;
    static void check(boolean ok, String what) { if (ok) passed++; else { failed++; System.err.println("FAIL  " + what); } }
    static byte[] hex(String s) { return s.isEmpty() ? new byte[0] : SadakaCrypto_hex(s); }
    static byte[] SadakaCrypto_hex(String s) {
        byte[] out = new byte[s.length() / 2];
        for (int i = 0; i < out.length; i++) out[i] = (byte) Integer.parseInt(s.substring(2 * i, 2 * i + 2), 16);
        return out;
    }
    static String unb64(String s) { return new String(Base64.getDecoder().decode(s), StandardCharsets.UTF_8); }

    public static void main(String[] a) throws Exception {
        int ed = 0, sch = 0, ev = 0, rt = 0, sg = 0, ge = 0, ho = 0, ln = 0, bi = 0, he = 0, tr = 0;
        String maxTarget = null;
        for (String line : Files.readAllLines(Paths.get(a[0]), StandardCharsets.UTF_8)) {
            if (line.isEmpty()) continue;
            String[] f = line.split("\\|", -1);
            switch (f[0]) {
                case "ED": ed++;
                    check(SadakaCrypto.ed25519Verify(hex(f[1]), hex(f[2]), hex(f[3])) == f[4].equals("1"), "Ed25519 vector " + ed + " expected " + f[4]);
                    break;
                case "SCH": sch++;
                    check(SadakaCrypto.schnorrVerify(hex(f[1]), hex(f[2]), hex(f[3])) == f[4].equals("1"), "Schnorr vector " + sch + " expected " + f[4]);
                    break;
                case "EV": {
                    ev++;
                    List<List<String>> tags = new ArrayList<>();
                    if (!f[5].isEmpty()) for (String t : f[5].split(";", -1)) {
                        List<String> tag = new ArrayList<>();
                        for (String x : t.split(",", -1)) tag.add(unb64(x));
                        tags.add(tag);
                    }
                    boolean ok = Nostr.checkEvent(f[1], f[2], Long.parseLong(f[3]), Integer.parseInt(f[4]), tags, unb64(f[6]), f[7]);
                    check(ok == f[8].equals("1"), "Nostr event vector " + ev + " expected " + f[8]);
                    break;
                }
                case "RT": {
                    rt++;
                    Base64.Decoder d = Base64.getDecoder();
                    Roughtime.Time t = Roughtime.verify(f[1], d.decode(f[2]), d.decode(f[3]), d.decode(f[4]));
                    String got = t == null ? "null" : t.mid + "," + t.radi;
                    check(got.equals(f[5]), "Roughtime vector " + rt + " (" + f[1] + "): got " + got + ", donor verifier says " + f[5]);
                    break;
                }
                case "SIGN": {
                    sg++;
                    byte[] sig = SadakaCrypto.schnorrSign(hex(f[1]), hex(f[2]), hex(f[3]));
                    check(Arrays.equals(sig, hex(f[4])), "Schnorr signing vector " + sg + ": the signature differs from the reference library's");
                    check(Arrays.equals(SadakaCrypto.schnorrPublicKey(hex(f[1])), hex(f[5])), "public key vector " + sg);
                    break;
                }
                case "GEST": {
                    ge++;
                    byte[] seed = java.security.MessageDigest.getInstance("SHA-256").digest(concat(f[1].getBytes(StandardCharsets.UTF_8), hex(f[2])));
                    String g = String.join(",", Challenge.gestures(seed));
                    StringBuilder d = new StringBuilder();
                    for (int x : Challenge.diagonals(seed)) { if (d.length() > 0) d.append(','); d.append(x); }
                    check(g.equals(f[3]) && d.toString().equals(f[4]), "gesture vector " + ge + ": app says " + g + " / " + d + ", donor verifier says " + f[3] + " / " + f[4]);
                    break;
                }
                case "HOLD": {
                    ho++;
                    float x = Float.parseFloat(f[1]), y = Float.parseFloat(f[2]), z = Float.parseFloat(f[3]);
                    StringBuilder b = new StringBuilder();
                    for (String name : new String[] { "IZQUIERDA", "DERECHA", "DE PIE", "TECHO", "SUELO" }) b.append(Challenge.holds(name, x, y, z) ? '1' : '0');
                    check(b.toString().equals(f[4]), "hold vector " + ho + " (" + f[1] + "," + f[2] + "," + f[3] + "): app " + b + ", donor verifier " + f[4]);
                    break;
                }
                case "LNADDR": {
                    ln++;
                    String addr = new String(Base64.getDecoder().decode(f[1]), StandardCharsets.UTF_8);
                    boolean app = Payout.isLightningAddress(Payout.normalize(addr));
                    check(app == f[2].equals("1"), "payout address vector " + ln + ": app says " + app + ", donor says " + f[2] + " for [" + addr.replaceAll("[^\\x20-\\x7e]", "?") + "]");
                    break;
                }
                case "MINOPER": {
                    check(Roughtime.MIN_TIME_OPERATORS == Integer.parseInt(f[1]),
                        "time rule: the app requires " + Roughtime.MIN_TIME_OPERATORS + " operators, the donor " + f[1]);
                    break;
                }
                case "TIMERULE": {
                    tr++;
                    List<Roughtime.Time> ts = new ArrayList<>();
                    for (String parte : f[1].split(",")) {
                        String[] c = parte.split(":", -1);
                        ts.add(newTime(c[0], c[1].isEmpty() ? null : c[1], Long.parseLong(c[2]), Long.parseLong(c[3])));
                    }
                    List<Long> mids = new ArrayList<>();
                    for (Roughtime.Time x : Roughtime.agreeing(ts)) mids.add(x.mid);
                    StringBuilder sb = new StringBuilder();
                    for (int i = 0; i < mids.size(); i++) { if (i > 0) sb.append(','); sb.append(mids.get(i)); }
                    String esperado = f.length > 2 ? f[2] : "";
                    check(sb.toString().equals(esperado),
                        "time rule vector " + tr + " (" + f[1] + "): app [" + sb + "], donor verifier [" + esperado + "]");
                    break;
                }
                case "MAXTARGET": {
                    maxTarget = f[1];
                    break;
                }
                case "BITS": {
                    bi++;
                    long bits = Long.parseLong(f[1], 16);
                    String app = Challenge.targetFromBits(bits);
                    String esperado = f[2].equals("-") ? null : f[2];
                    check(app == null ? esperado == null : app.equals(esperado),
                        "bits vector " + bi + " (0x" + f[1] + "): app " + app + ", donor verifier " + esperado);
                    break;
                }
                case "HEADER": {
                    he++;
                    // Sin suelo de trabajo esta comprobación no vale: el vector MAXTARGET
                    // tiene que haber llegado antes (make-vectors.mjs lo emite antes).
                    check(maxTarget != null, "header vector " + he + ": no work floor was given before the headers");
                    byte[] cab = hex(f[1]);
                    check(f[2].equals(Challenge.blockHashFromHeader(cab)) || !f[3].equals("1"),
                        "header vector " + he + ": the app does not get the hash the donor gets");
                    boolean app = Challenge.headerOk(cab, f[2], maxTarget);
                    check(app == f[3].equals("1"),
                        "header vector " + he + ": app says " + app + ", donor says " + f[3]);
                    break;
                }
                default: check(false, "unknown vector " + f[0]);
            }
        }
        check(ed > 0 && sch > 0 && ev > 0 && sg > 0 && ge > 0 && ho > 0 && ln > 0, "vectors present");

        // Malformed input never throws.
        check(!SadakaCrypto.ed25519Verify(new byte[31], new byte[0], new byte[64]), "Ed25519: short key rejected");
        check(!SadakaCrypto.schnorrVerify(new byte[32], new byte[32], new byte[64]), "Schnorr: key not on the curve rejected");
        check(Roughtime.verify("x", new byte[32], new byte[3], new byte[5]) == null, "Roughtime: junk rejected");
        byte[] junk = new byte[1024]; Arrays.fill(junk, (byte) 0xff);
        check(Roughtime.verify("x", new byte[32], junk, junk) == null, "Roughtime: 0xff junk rejected");
        check(!Nostr.checkEvent("zz", "", 0, 0, new ArrayList<>(), "", ""), "Nostr: junk rejected");

        // The time rule: at least two servers that agree; outliers ignored; two rival groups = nothing.
        check(agree(t(100, 1), t(101, 1), t(500, 1)).equals("100,101"), "time rule: the outlier is ignored");
        check(agree(t(100, 1), t(101, 1), t(102, 1), t(500, 1)).equals("100,101,102"), "time rule: largest group wins");
        check(agree(t(100, 1), t(300, 1)).isEmpty(), "time rule: two that disagree give no time");
        check(agree(t(100, 1)).isEmpty(), "time rule: a single server is not enough");
        check(agree(t(100, 1), t(101, 1), t(300, 1), t(301, 1)).isEmpty(), "time rule: two rival pairs give no time");
        check(agree(t(100, 5), t(108, 5), t(116, 5)).isEmpty(), "time rule: a chain of overlaps is not agreement (1st and 3rd do not overlap)");
        check(agree(t(100, 5), t(108, 5), t(104, 1)).equals("100,104,108"), "time rule: all three share a moment");
        // Each server counts once (second audit, H01).
        check(Roughtime.agreeing(list(newTime("a", 100, 1), newTime("a", 100, 1))).isEmpty(), "time rule: one server answering twice is not two servers");
        check(Roughtime.agreeing(list(newTime("a", 100, 1), newTime("a", 100, 1), newTime("b", 100, 1))).isEmpty(), "time rule: a list with a repeated server gives no time");
        check(Roughtime.agreeing(list(newTime("a", 100, 1), newTime("b", 100, 1))).size() == 2, "time rule: two different servers that agree do give a time");
        // Operadores distintos, no solo nombres distintos (auditoría, B3).
        check(Roughtime.agreeing(list(newTime("a", "mismo.com", 100, 1), newTime("b", "mismo.com", 100, 1))).isEmpty(),
            "time rule: two servers of the SAME operator are one time, not two");
        check(Roughtime.agreeing(list(newTime("a", "mismo.com", 100, 1), newTime("b", "mismo.com", 100, 1), newTime("c", "otro.com", 100, 1))).size() == 3,
            "time rule: with a second operator in the group, the group counts");
        check(Roughtime.agreeing(list(newTime("a", "mismo.com", 100, 1), newTime("b", "mismo.com", 100, 1), newTime("c", "otro.com", 500, 1))).isEmpty(),
            "time rule: a second operator that disagrees does not make the pair independent");
        check(Roughtime.agreeing(list(newTime("a", null, 100, 1), newTime("b", "otro.com", 100, 1))).isEmpty(),
            "time rule: a server with no known operator cannot hold up a time");
        check(Roughtime.MIN_TIME_OPERATORS == 2, "time rule: two operators are required");
        check(Roughtime.medianSeconds(list(t(100, 1), t(101, 1), t(104, 1))) == 101.0, "median of three");

        // Gestures: the three guarantees for EVERY sequence the derivation can produce (second audit, M03).
        // They depend on the seed only through seed[0] mod 5, seed[1..4] mod 4 and the low bit of seed[5].
        int cases = 0, broken = 0;
        for (int g0 = 0; g0 < 5; g0++) for (int b = 0; b < 4; b++) for (int c = 0; c < 4; c++) for (int d = 0; d < 4; d++) for (int e = 0; e < 4; e++) for (int bit = 0; bit < 2; bit++) {
            byte[] seed = new byte[32];
            seed[0] = (byte) g0; seed[1] = (byte) b; seed[2] = (byte) c; seed[3] = (byte) d; seed[4] = (byte) e; seed[5] = (byte) bit;
            String[] g = Challenge.gestures(seed);
            boolean roll = false, pitch = false, repeat = false;
            for (int k = 0; k < g.length; k++) {
                if (g[k].equals("IZQUIERDA") || g[k].equals("DERECHA")) roll = true;
                if (g[k].equals("TECHO") || g[k].equals("SUELO")) pitch = true;
                if (k > 0 && g[k].equals(g[k - 1])) repeat = true;
            }
            cases++;
            if (g.length != 5 || !roll || !pitch || repeat) broken++;
        }
        check(cases == 2560 && broken == 0, "gestures: all " + cases + " possible derivations keep the three guarantees (" + broken + " broken)");
        check(Roughtime.medianSeconds(list(t(100, 1), t(103, 1))) == 101.5, "median of two");

        // Optional: a real WebSocket conversation with a relay (the self-test runs one locally).
        if (a.length >= 3) {
            // The kind comes from the caller (run-check.mjs passes KIND from common.mjs), so this
            // test exercises the kind the app really publishes on instead of a copy that can drift.
            int kind = a.length >= 4 ? Integer.parseInt(a[3]) : 2178;
            String req = "[\"REQ\",\"x\",{\"kinds\":[" + kind + "],\"#t\":[\"sadaka-open\"]}]";
            List<String> msgs = Nostr.query(a[1], req, 5000);
            long events = msgs.stream().filter(m -> m.startsWith("[\"EVENT\"")).count();
            check(events == Long.parseLong(a[2]), "relay: " + events + " events received, expected " + a[2]);
            check(!msgs.isEmpty() && msgs.get(msgs.size() - 1).startsWith("[\"EOSE\""), "relay: the conversation ends with EOSE");
            // The app publishes its own record: built and signed here, checked by the other side (run-check.mjs).
            byte[] sk = new byte[32]; new java.security.SecureRandom().nextBytes(sk);
            List<List<String>> tags = new ArrayList<>();
            tags.add(Arrays.asList("d", "sadaka:java:test")); tags.add(Arrays.asList("t", "java-publish"));
            String content = "{\"v\":1,\"transcript\":\"{\\n \\\"cobro\\\": \\\"a@b.org\\\"\\n}\",\"path\":\"a/b\"} " + new String(Character.toChars(0x4e2d));
            String evJson = Nostr.signedEvent(sk, 1_800_000_500L, kind, tags, content);
            List<String> answer = Nostr.publish(a[1], "[\"EVENT\"," + evJson + "]", 5000);
            check(!answer.isEmpty() && answer.get(answer.size() - 1).startsWith("[\"OK\"") && answer.get(answer.size() - 1).contains(",true"), "relay: accepts the event published from Java (" + answer + ")");
            boolean refused = false;
            try { Nostr.query("ws://127.0.0.1:9", req, 2000); } catch (java.io.IOException e) { refused = true; }
            check(refused, "relay: a relay that is down is an error, not an empty answer");
        }

        System.out.println((failed == 0 ? "JAVA CHECK OK: " : "JAVA CHECK FAILED: ") + passed + " passed, " + failed + " failed"
            + " (Ed25519 " + ed + ", Schnorr " + sch + ", signing " + sg + ", Nostr ids " + ev + ", Roughtime " + rt + ", gestures " + ge + ", holds " + ho + ", payout addresses " + ln + ", block bits " + bi + ", block headers " + he + ", time rule " + tr + ")");
        System.exit(failed == 0 ? 0 : 1);
    }

    static byte[] concat(byte[] a, byte[] b) { byte[] o = new byte[a.length + b.length]; System.arraycopy(a, 0, o, 0, a.length); System.arraycopy(b, 0, o, a.length, b.length); return o; }
    static int n = 0;
    static Roughtime.Time t(long mid, long radi) { return newTime("s" + (n++), mid, radi); }
    /** Cada servidor con su propio operador, como en la lista real. */
    static Roughtime.Time newTime(String s, long mid, long radi) { return newTime(s, s + ".example", mid, radi); }
    static Roughtime.Time newTime(String s, String operador, long mid, long radi) {
        try {
            java.lang.reflect.Constructor<Roughtime.Time> c = Roughtime.Time.class.getDeclaredConstructor(String.class, long.class, long.class, String.class);
            c.setAccessible(true);
            return c.newInstance(s, mid, radi, operador);
        } catch (Exception e) { throw new RuntimeException(e); }
    }
    static List<Roughtime.Time> list(Roughtime.Time... ts) { return new ArrayList<>(Arrays.asList(ts)); }
    static String agree(Roughtime.Time... ts) {
        List<Long> mids = new ArrayList<>();
        for (Roughtime.Time x : Roughtime.agreeing(list(ts))) mids.add(x.mid);
        mids.sort(null);
        StringBuilder sb = new StringBuilder();
        for (Long m : mids) { if (sb.length() > 0) sb.append(','); sb.append(m); }
        return sb.toString();
    }
}
