package org.sadaka.probe;

import java.util.Locale;
import java.util.regex.Pattern;

/**
 * What the app accepts as payout address: a Lightning address, user@domain and nothing else.
 * It is the same rule the donor's tool applies (tools/registro/pagos.mjs, LN_ADDRESS); checked
 * against it outside the phone (test/CryptoCheck.java).
 *
 * Why here and not only at the donor: the address is signed inside the record. If the app took
 * anything with an "@" in it, a typing mistake would only show up when the donor refuses to pay,
 * after the person has already done their one challenge.
 */
public final class Payout {
    private Payout() {}

    private static final Pattern LN_ADDRESS = Pattern.compile(
        "^[a-z0-9._+-]{1,64}@(?=[a-z0-9.-]{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}$");

    /** The address as it goes into the record: trimmed, lower case. */
    public static String normalize(String s) {
        return s == null ? "" : s.trim().toLowerCase(Locale.ROOT);
    }

    /** True if `s` (already normalized) is a well-formed Lightning address. */
    public static boolean isLightningAddress(String s) {
        return s != null && LN_ADDRESS.matcher(s).matches();
    }
}
