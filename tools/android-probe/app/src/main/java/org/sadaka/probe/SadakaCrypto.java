package org.sadaka.probe;

import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;

/**
 * Signature checks the app needs and Android does not offer on every version it supports
 * (minSdk 30): Ed25519 (Roughtime servers) and BIP340 Schnorr (Nostr, for the event opening).
 *
 * Verification only: no secret ever goes through this code, so plain BigInteger arithmetic
 * (not constant time) is fine. Written in Java, with no Android dependency, so it can be
 * compiled and checked against independent implementations outside the phone
 * (see test/CryptoCheck.java).
 */
public final class SadakaCrypto {
    private SadakaCrypto() {}

    // ---------- hashes ----------
    static byte[] sha256(byte[]... parts) { return digest("SHA-256", parts); }
    static byte[] sha512(byte[]... parts) { return digest("SHA-512", parts); }
    private static byte[] digest(String alg, byte[]... parts) {
        try {
            MessageDigest md = MessageDigest.getInstance(alg);
            for (byte[] p : parts) md.update(p);
            return md.digest();
        } catch (NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
    }

    static byte[] hex(String s) {
        if (s == null || s.length() % 2 != 0) throw new IllegalArgumentException("bad hex");
        byte[] out = new byte[s.length() / 2];
        for (int i = 0; i < out.length; i++) {
            int hi = Character.digit(s.charAt(2 * i), 16), lo = Character.digit(s.charAt(2 * i + 1), 16);
            if (hi < 0 || lo < 0) throw new IllegalArgumentException("bad hex");
            out[i] = (byte) ((hi << 4) | lo);
        }
        return out;
    }
    static String toHex(byte[] b) {
        StringBuilder sb = new StringBuilder(b.length * 2);
        for (byte x : b) sb.append(Character.forDigit((x >> 4) & 15, 16)).append(Character.forDigit(x & 15, 16));
        return sb.toString();
    }

    private static BigInteger le(byte[] b, int off, int len) { // little-endian, unsigned
        byte[] be = new byte[len];
        for (int i = 0; i < len; i++) be[i] = b[off + len - 1 - i];
        return new BigInteger(1, be);
    }
    private static BigInteger be(byte[] b, int off, int len) { return new BigInteger(1, Arrays.copyOfRange(b, off, off + len)); }

    // ======================================================================
    // Ed25519 (RFC 8032), verification only. Extended coordinates (X:Y:Z:T).
    // ======================================================================
    private static final BigInteger P25519 = BigInteger.ONE.shiftLeft(255).subtract(BigInteger.valueOf(19));
    private static final BigInteger L25519 = BigInteger.ONE.shiftLeft(252).add(new BigInteger("27742317777372353535851937790883648493"));
    private static final BigInteger D25519 = BigInteger.valueOf(-121665).multiply(BigInteger.valueOf(121666).modInverse(P25519)).mod(P25519);
    private static final BigInteger D2_25519 = D25519.shiftLeft(1).mod(P25519);
    private static final BigInteger SQRT_M1 = BigInteger.valueOf(2).modPow(P25519.subtract(BigInteger.ONE).shiftRight(2), P25519);
    private static final BigInteger[] B25519 = {
        new BigInteger("15112221349535400772501151409588531511454012693041857206046113283949847762202"),
        new BigInteger("46316835694926478169428394003475163141307993866256225615783033603165251855960"),
        BigInteger.ONE, null };
    static { B25519[3] = B25519[0].multiply(B25519[1]).mod(P25519); }

    private static BigInteger[] edAdd(BigInteger[] p, BigInteger[] q) {
        BigInteger m = P25519;
        BigInteger a = p[1].subtract(p[0]).multiply(q[1].subtract(q[0])).mod(m);
        BigInteger b = p[1].add(p[0]).multiply(q[1].add(q[0])).mod(m);
        BigInteger c = p[3].multiply(D2_25519).multiply(q[3]).mod(m);
        BigInteger d = p[2].shiftLeft(1).multiply(q[2]).mod(m);
        BigInteger e = b.subtract(a), f = d.subtract(c), g = d.add(c), h = b.add(a);
        return new BigInteger[] { e.multiply(f).mod(m), g.multiply(h).mod(m), f.multiply(g).mod(m), e.multiply(h).mod(m) };
    }
    private static BigInteger[] edMul(BigInteger k, BigInteger[] p) {
        BigInteger[] r = { BigInteger.ZERO, BigInteger.ONE, BigInteger.ONE, BigInteger.ZERO }; // neutral element
        for (int i = k.bitLength() - 1; i >= 0; i--) {
            r = edAdd(r, r);
            if (k.testBit(i)) r = edAdd(r, p);
        }
        return r;
    }
    private static BigInteger[] edDecode(byte[] s, int off) {
        byte[] b = Arrays.copyOfRange(s, off, off + 32);
        int sign = (b[31] >> 7) & 1;
        b[31] &= 0x7f;
        BigInteger y = le(b, 0, 32);
        if (y.compareTo(P25519) >= 0) return null;
        BigInteger y2 = y.multiply(y).mod(P25519);
        BigInteger u = y2.subtract(BigInteger.ONE).mod(P25519);
        BigInteger v = D25519.multiply(y2).add(BigInteger.ONE).mod(P25519);
        BigInteger x2 = u.multiply(v.modInverse(P25519)).mod(P25519);
        BigInteger x = x2.modPow(P25519.add(BigInteger.valueOf(3)).shiftRight(3), P25519);
        if (!x.multiply(x).subtract(x2).mod(P25519).equals(BigInteger.ZERO)) x = x.multiply(SQRT_M1).mod(P25519);
        if (!x.multiply(x).subtract(x2).mod(P25519).equals(BigInteger.ZERO)) return null;
        if (x.signum() == 0 && sign == 1) return null;
        if ((x.testBit(0) ? 1 : 0) != sign) x = P25519.subtract(x);
        return new BigInteger[] { x, y, BigInteger.ONE, x.multiply(y).mod(P25519) };
    }
    private static boolean edEqual(BigInteger[] p, BigInteger[] q) {
        return p[0].multiply(q[2]).subtract(q[0].multiply(p[2])).mod(P25519).signum() == 0
            && p[1].multiply(q[2]).subtract(q[1].multiply(p[2])).mod(P25519).signum() == 0;
    }

    /** Ed25519 signature check (cofactorless, as OpenSSL and the verifier on the donor's side). */
    public static boolean ed25519Verify(byte[] pub, byte[] msg, byte[] sig) {
        if (pub == null || sig == null || msg == null || pub.length != 32 || sig.length != 64) return false;
        BigInteger[] a = edDecode(pub, 0), r = edDecode(sig, 0);
        if (a == null || r == null) return false;
        BigInteger s = le(sig, 32, 32);
        if (s.compareTo(L25519) >= 0) return false;
        BigInteger k = le(sha512(Arrays.copyOfRange(sig, 0, 32), pub, msg), 0, 64).mod(L25519);
        return edEqual(edMul(s, B25519), edAdd(r, edMul(k, a)));
    }

    // ======================================================================
    // BIP340 Schnorr over secp256k1, verification only. Affine coordinates.
    // ======================================================================
    private static final BigInteger PK1 = new BigInteger("FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2F", 16);
    private static final BigInteger NK1 = new BigInteger("FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141", 16);
    private static final BigInteger[] GK1 = {
        new BigInteger("79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798", 16),
        new BigInteger("483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8", 16) };

    private static BigInteger[] kAdd(BigInteger[] p, BigInteger[] q) {
        if (p == null) return q;
        if (q == null) return p;
        BigInteger m = PK1, lam;
        if (p[0].equals(q[0])) {
            if (!p[1].equals(q[1]) || p[1].signum() == 0) return null; // P + (-P) = infinity
            lam = p[0].multiply(p[0]).multiply(BigInteger.valueOf(3)).multiply(p[1].shiftLeft(1).modInverse(m)).mod(m);
        } else {
            lam = q[1].subtract(p[1]).multiply(q[0].subtract(p[0]).modInverse(m)).mod(m);
        }
        BigInteger x = lam.multiply(lam).subtract(p[0]).subtract(q[0]).mod(m);
        BigInteger y = lam.multiply(p[0].subtract(x)).subtract(p[1]).mod(m);
        return new BigInteger[] { x, y };
    }
    private static BigInteger[] kMul(BigInteger k, BigInteger[] p) {
        BigInteger[] r = null;
        for (int i = k.bitLength() - 1; i >= 0; i--) {
            r = kAdd(r, r);
            if (k.testBit(i)) r = kAdd(r, p);
        }
        return r;
    }
    private static BigInteger[] liftX(BigInteger x) {
        if (x.compareTo(PK1) >= 0) return null;
        BigInteger c = x.modPow(BigInteger.valueOf(3), PK1).add(BigInteger.valueOf(7)).mod(PK1);
        BigInteger y = c.modPow(PK1.add(BigInteger.ONE).shiftRight(2), PK1);
        if (!y.multiply(y).mod(PK1).equals(c)) return null;
        return new BigInteger[] { x, y.testBit(0) ? PK1.subtract(y) : y };
    }
    private static byte[] taggedHash(String tag, byte[]... parts) {
        byte[] t = sha256(tag.getBytes(StandardCharsets.UTF_8));
        byte[][] all = new byte[parts.length + 2][];
        all[0] = t; all[1] = t;
        System.arraycopy(parts, 0, all, 2, parts.length);
        return sha256(all);
    }

    private static byte[] be32(BigInteger v) {
        byte[] raw = v.toByteArray(), out = new byte[32];
        int n = Math.min(raw.length, 32);
        System.arraycopy(raw, raw.length - n, out, 32 - n, n);
        return out;
    }

    /** The x-only public key (32 bytes) of a secret key (32 bytes), or null if the key is not valid. */
    public static byte[] schnorrPublicKey(byte[] sk) {
        if (sk == null || sk.length != 32) return null;
        BigInteger d = be(sk, 0, 32);
        if (d.signum() == 0 || d.compareTo(NK1) >= 0) return null;
        return be32(kMul(d, GK1)[0]);
    }

    /**
     * BIP340 signature (64 bytes) of a 32-byte message. `aux` is 32 fresh random bytes.
     * Used only with the throwaway key under which the app publishes its record: that key
     * protects nothing (the record's authenticity comes from the phone's chip), which is why
     * arithmetic that is not constant-time is acceptable here.
     */
    public static byte[] schnorrSign(byte[] sk, byte[] msg32, byte[] aux) {
        if (sk == null || msg32 == null || aux == null || sk.length != 32 || msg32.length != 32 || aux.length != 32) throw new IllegalArgumentException("bad sizes");
        BigInteger d0 = be(sk, 0, 32);
        if (d0.signum() == 0 || d0.compareTo(NK1) >= 0) throw new IllegalArgumentException("bad key");
        BigInteger[] p = kMul(d0, GK1);
        BigInteger d = p[1].testBit(0) ? NK1.subtract(d0) : d0;
        byte[] px = be32(p[0]);
        byte[] t = be32(d), mask = taggedHash("BIP0340/aux", aux);
        for (int i = 0; i < 32; i++) t[i] ^= mask[i];
        BigInteger k0 = be(taggedHash("BIP0340/nonce", t, px, msg32), 0, 32).mod(NK1);
        if (k0.signum() == 0) throw new IllegalStateException("nonce");
        BigInteger[] r = kMul(k0, GK1);
        BigInteger k = r[1].testBit(0) ? NK1.subtract(k0) : k0;
        byte[] rx = be32(r[0]);
        BigInteger e = be(taggedHash("BIP0340/challenge", rx, px, msg32), 0, 32).mod(NK1);
        byte[] sig = new byte[64];
        System.arraycopy(rx, 0, sig, 0, 32);
        System.arraycopy(be32(k.add(e.multiply(d)).mod(NK1)), 0, sig, 32, 32);
        if (!schnorrVerify(px, msg32, sig)) throw new IllegalStateException("signature does not verify");
        return sig;
    }

    /** BIP340 check of a 64-byte signature over a 32-byte message with a 32-byte x-only key. */
    public static boolean schnorrVerify(byte[] pub, byte[] msg32, byte[] sig) {
        if (pub == null || msg32 == null || sig == null || pub.length != 32 || msg32.length != 32 || sig.length != 64) return false;
        BigInteger[] p = liftX(be(pub, 0, 32));
        if (p == null) return false;
        BigInteger r = be(sig, 0, 32), s = be(sig, 32, 32);
        if (r.compareTo(PK1) >= 0 || s.compareTo(NK1) >= 0) return false;
        BigInteger e = be(taggedHash("BIP0340/challenge", Arrays.copyOfRange(sig, 0, 32), pub, msg32), 0, 32).mod(NK1);
        BigInteger[] ep = kMul(e, p);
        BigInteger[] negEp = ep == null ? null : new BigInteger[] { ep[0], PK1.subtract(ep[1]).mod(PK1) };
        BigInteger[] rr = kAdd(kMul(s, GK1), negEp);
        return rr != null && !rr[1].testBit(0) && rr[0].equals(r);
    }
}
