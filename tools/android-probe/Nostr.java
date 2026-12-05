package org.sadaka.probe;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import javax.net.ssl.SNIHostName;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/**
 * The little of Nostr the app needs to read an event opening: ask one relay with a single
 * subscription and collect what it sends until it says it has finished (EOSE), and compute
 * an event's id exactly as NIP-01 defines it, so its signature can be checked here.
 *
 * Relays are untrusted carriers: they can hide an opening, never forge one, because the app
 * checks the operator's signature itself (SadakaCrypto.schnorrVerify).
 *
 * A minimal WebSocket client (RFC 6455) instead of a library: one less dependency in the app.
 */
public final class Nostr {
    private Nostr() {}

    private static final int MAX_FRAME = 512 * 1024;      // an opening is a few hundred bytes
    private static final int MAX_MESSAGES = 200;

    /**
     * Sends `req` (a complete ["REQ", ...] message) to the relay at `url` (wss:// or ws://) and
     * returns the text messages received until EOSE/CLOSED, a limit, or `timeoutMs`.
     * Throws IOException if the relay cannot be reached.
     */
    public static List<String> query(String url, String req, int timeoutMs) throws IOException {
        return converse(url, req, timeoutMs, new String[] { "[\"EOSE\"", "[\"CLOSED\"" });
    }

    /**
     * Sends `event` (a complete ["EVENT", {...}] message) to the relay and returns what it answers
     * until its ["OK", ...] verdict, or `timeoutMs`. The caller reads the verdict.
     */
    public static List<String> publish(String url, String event, int timeoutMs) throws IOException {
        return converse(url, event, timeoutMs, new String[] { "[\"OK\"" });
    }

    private static List<String> converse(String url, String req, int timeoutMs, String[] stopAt) throws IOException {
        URI u = URI.create(url);
        boolean tls = "wss".equalsIgnoreCase(u.getScheme());
        if (!tls && !"ws".equalsIgnoreCase(u.getScheme())) throw new IOException("not a relay address: " + url);
        String host = u.getHost();
        if (host == null) throw new IOException("not a relay address: " + url);
        int port = u.getPort() > 0 ? u.getPort() : (tls ? 443 : 80);
        String path = (u.getRawPath() == null || u.getRawPath().isEmpty()) ? "/" : u.getRawPath();
        if (u.getRawQuery() != null) path += "?" + u.getRawQuery();
        long deadline = System.currentTimeMillis() + timeoutMs;

        Socket s;
        if (tls) {
            Socket raw = new Socket();
            raw.connect(new InetSocketAddress(host, port), timeoutMs);
            SSLSocket ssl = (SSLSocket) ((SSLSocketFactory) SSLSocketFactory.getDefault()).createSocket(raw, host, port, true);
            SSLParameters p = ssl.getSSLParameters();
            p.setEndpointIdentificationAlgorithm("HTTPS"); // check the certificate is for this host
            List<javax.net.ssl.SNIServerName> sni = new ArrayList<>();
            sni.add(new SNIHostName(host));
            p.setServerNames(sni);
            ssl.setSSLParameters(p);
            ssl.startHandshake();
            s = ssl;
        } else {
            s = new Socket();
            s.connect(new InetSocketAddress(host, port), timeoutMs);
        }
        List<String> out = new ArrayList<>();
        try {
            s.setSoTimeout(Math.max(1, timeoutMs));
            InputStream in = s.getInputStream();
            OutputStream os = s.getOutputStream();
            byte[] keyRaw = new byte[16];
            new SecureRandom().nextBytes(keyRaw);
            String key = Base64.getEncoder().encodeToString(keyRaw);
            String hostHeader = host + ((tls && port == 443) || (!tls && port == 80) ? "" : ":" + port);
            String hs = "GET " + path + " HTTP/1.1\r\nHost: " + hostHeader + "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                + "Sec-WebSocket-Key: " + key + "\r\nSec-WebSocket-Version: 13\r\nUser-Agent: sadaka-app\r\n\r\n";
            os.write(hs.getBytes(StandardCharsets.ISO_8859_1));
            os.flush();
            String status = readHeaders(in);
            if (!status.startsWith("HTTP/1.1 101")) throw new IOException("the relay refused the connection: " + status.split("\r\n")[0]);
            String accept = Base64.getEncoder().encodeToString(sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").getBytes(StandardCharsets.ISO_8859_1)));
            boolean accepted = false;
            for (String line : status.split("\r\n")) {
                int colon = line.indexOf(':');
                if (colon > 0 && line.substring(0, colon).trim().equalsIgnoreCase("Sec-WebSocket-Accept") && line.substring(colon + 1).trim().equals(accept)) accepted = true;
            }
            if (!accepted) throw new IOException("bad WebSocket handshake");

            writeFrame(os, 0x1, req.getBytes(StandardCharsets.UTF_8));
            ByteArrayOutputStream partial = new ByteArrayOutputStream();
            try {
            while (out.size() < MAX_MESSAGES) {
                long left = deadline - System.currentTimeMillis();
                if (left <= 0) break;
                s.setSoTimeout((int) Math.max(1, left));
                int b0 = in.read(), b1;
                if (b0 < 0) break;
                b1 = readByte(in);
                boolean fin = (b0 & 0x80) != 0;
                int op = b0 & 0x0f;
                long len = b1 & 0x7f;
                if (len == 126) len = (readByte(in) << 8) | readByte(in);
                else if (len == 127) { len = 0; for (int i = 0; i < 8; i++) len = (len << 8) | readByte(in); }
                if (len < 0 || len > MAX_FRAME) throw new IOException("frame too large");
                byte[] mask = null;
                if ((b1 & 0x80) != 0) { mask = new byte[4]; readFully(in, mask); }
                byte[] payload = new byte[(int) len];
                readFully(in, payload);
                if (mask != null) for (int i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
                if (op == 0x8) break;                                   // close
                if (op == 0x9) { writeFrame(os, 0xA, payload); continue; } // ping -> pong
                if (op == 0xA) continue;                                // pong
                if (op == 0x1 || op == 0x0) {
                    partial.write(payload);
                    if (partial.size() > MAX_FRAME) throw new IOException("message too large");
                    if (!fin) continue;
                    String msg = new String(partial.toByteArray(), StandardCharsets.UTF_8);
                    partial.reset();
                    out.add(msg);
                    boolean stop = false;
                    for (String prefix : stopAt) if (msg.startsWith(prefix)) stop = true;
                    if (stop) break;
                }
            }
            } catch (java.net.SocketTimeoutException e) { /* deadline reached: keep what arrived */ }
            try { writeFrame(os, 0x8, new byte[0]); } catch (IOException ignored) {}
        } finally {
            try { s.close(); } catch (IOException ignored) {}
        }
        return out;
    }

    private static String readHeaders(InputStream in) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        int state = 0;
        while (state < 4) {
            int c = in.read();
            if (c < 0) throw new IOException("connection closed during the handshake");
            b.write(c);
            if (b.size() > 16 * 1024) throw new IOException("handshake too long");
            state = (c == '\r' && (state == 0 || state == 2)) || (c == '\n' && (state == 1 || state == 3)) ? state + 1 : (c == '\r' ? 1 : 0);
        }
        return b.toString("ISO-8859-1");
    }
    private static int readByte(InputStream in) throws IOException { int c = in.read(); if (c < 0) throw new IOException("connection closed"); return c; }
    private static void readFully(InputStream in, byte[] b) throws IOException {
        int o = 0;
        while (o < b.length) { int n = in.read(b, o, b.length - o); if (n < 0) throw new IOException("connection closed"); o += n; }
    }
    private static void writeFrame(OutputStream os, int op, byte[] payload) throws IOException {
        ByteArrayOutputStream f = new ByteArrayOutputStream();
        f.write(0x80 | op);
        int n = payload.length;
        if (n < 126) f.write(0x80 | n);
        else if (n < 65536) { f.write(0x80 | 126); f.write(n >> 8); f.write(n & 0xff); }
        else { f.write(0x80 | 127); for (int i = 7; i >= 0; i--) f.write((int) (((long) n >> (8 * i)) & 0xff)); }
        byte[] mask = new byte[4];
        new SecureRandom().nextBytes(mask);
        f.write(mask);
        for (int i = 0; i < n; i++) f.write(payload[i] ^ mask[i & 3]);
        os.write(f.toByteArray());
        os.flush();
    }
    private static byte[] sha1(byte[] b) {
        try { return java.security.MessageDigest.getInstance("SHA-1").digest(b); }
        catch (java.security.NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
    }

    // ---------- event id (NIP-01) ----------

    /** JSON string exactly as NIP-01 serializes it for the id. */
    static void jsonString(StringBuilder sb, String s) {
        sb.append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"': sb.append("\\\""); break;
                case '\\': sb.append("\\\\"); break;
                case '\n': sb.append("\\n"); break;
                case '\r': sb.append("\\r"); break;
                case '\t': sb.append("\\t"); break;
                case '\b': sb.append("\\b"); break;
                case '\f': sb.append("\\f"); break;
                default:
                    if (c < 0x20) sb.append(String.format("\\u%04x", (int) c));
                    else sb.append(c);
            }
        }
        sb.append('"');
    }

    /** The serialized form [0,pubkey,created_at,kind,tags,content] whose SHA-256 is the event id. */
    public static String serializeForId(String pubkey, long createdAt, int kind, List<List<String>> tags, String content) {
        StringBuilder sb = new StringBuilder();
        sb.append("[0,");
        jsonString(sb, pubkey);
        sb.append(',').append(createdAt).append(',').append(kind).append(",[");
        for (int i = 0; i < tags.size(); i++) {
            if (i > 0) sb.append(',');
            sb.append('[');
            List<String> t = tags.get(i);
            for (int j = 0; j < t.size(); j++) { if (j > 0) sb.append(','); jsonString(sb, t.get(j)); }
            sb.append(']');
        }
        sb.append("],");
        jsonString(sb, content);
        sb.append(']');
        return sb.toString();
    }

    /** The event as the JSON object relays expect (inside ["EVENT", ...]). */
    public static String eventJson(String id, String pubkey, long createdAt, int kind, List<List<String>> tags, String content, String sig) {
        StringBuilder sb = new StringBuilder();
        sb.append("{\"id\":"); jsonString(sb, id);
        sb.append(",\"pubkey\":"); jsonString(sb, pubkey);
        sb.append(",\"created_at\":").append(createdAt).append(",\"kind\":").append(kind).append(",\"tags\":[");
        for (int i = 0; i < tags.size(); i++) {
            if (i > 0) sb.append(',');
            sb.append('[');
            List<String> t = tags.get(i);
            for (int j = 0; j < t.size(); j++) { if (j > 0) sb.append(','); jsonString(sb, t.get(j)); }
            sb.append(']');
        }
        sb.append("],\"content\":"); jsonString(sb, content);
        sb.append(",\"sig\":"); jsonString(sb, sig);
        sb.append('}');
        return sb.toString();
    }

    /**
     * Builds and signs a complete event with the secret key `sk` (32 bytes) and returns it as JSON.
     * The app publishes its record under a throwaway key: the record's authenticity comes from the
     * phone's chip, not from Nostr.
     */
    public static String signedEvent(byte[] sk, long createdAt, int kind, List<List<String>> tags, String content) {
        String pubkey = SadakaCrypto.toHex(SadakaCrypto.schnorrPublicKey(sk));
        String id = eventId(pubkey, createdAt, kind, tags, content);
        return eventJson(id, pubkey, createdAt, kind, tags, content, signId(id, sk));
    }

    /** The id (hex) of an event with these fields. */
    public static String eventId(String pubkey, long createdAt, int kind, List<List<String>> tags, String content) {
        return SadakaCrypto.toHex(SadakaCrypto.sha256(serializeForId(pubkey, createdAt, kind, tags, content).getBytes(StandardCharsets.UTF_8)));
    }

    /** Signs an event id (hex) with a secret key (32 bytes); returns the signature in hex. */
    public static String signId(String idHex, byte[] sk) {
        byte[] aux = new byte[32];
        new SecureRandom().nextBytes(aux);
        return SadakaCrypto.toHex(SadakaCrypto.schnorrSign(sk, SadakaCrypto.hex(idHex), aux));
    }

    /**
     * True if `id` is the hash of the event's fields and `sig` is a valid signature of it by `pubkey`.
     * All hex strings in lower case, as Nostr defines them.
     */
    public static boolean checkEvent(String id, String pubkey, long createdAt, int kind, List<List<String>> tags, String content, String sig) {
        try {
            if (!id.matches("[0-9a-f]{64}") || !pubkey.matches("[0-9a-f]{64}") || !sig.matches("[0-9a-f]{128}")) return false;
            byte[] h = SadakaCrypto.sha256(serializeForId(pubkey, createdAt, kind, tags, content).getBytes(StandardCharsets.UTF_8));
            if (!SadakaCrypto.toHex(h).equals(id)) return false;
            return SadakaCrypto.schnorrVerify(SadakaCrypto.hex(pubkey), h, SadakaCrypto.hex(sig));
        } catch (RuntimeException e) { return false; }
    }
}
