package org.sadaka.probe

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.telephony.TelephonyManager
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.Bundle
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.view.InputDevice
import android.security.keystore.KeyGenParameterSpec
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.Base64
import android.util.Log
import android.view.HapticFeedbackConstants
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.URL
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.SecureRandom
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

// Sadaka, prototype:
//  1) key in the chip + attestation
//  2) signature with fingerprint
//  3) event: the signed opening (instant + zone) is read from Nostr and its signature checked here
//  4) synchronized challenge: at the event's instant, gestures derived from a Bitcoin block, fingerprint at the
//     start and at the end, time sealed by Roughtime servers (RFC 10049) before the start and after the end.
//     Every time answer is checked on the phone, and a time counts only if two servers agree.
//  5) the record is published to Nostr by the phone itself, under a throwaway key (its authenticity comes
//     from the chip, not from Nostr).
//  Record version 7: gestures on three axes; the two thumbs never leave the screen (Challenge.java).
class MainActivity : Activity(), SensorEventListener {
    private val alias = "sadaka_probe_key"
    private val tag = "SadakaProbe"
    private lateinit var out: TextView
    private lateinit var big: TextView
    private lateinit var sensors: SensorManager
    private val h = Handler(Looper.getMainLooper())

    // ---------- time servers (Roughtime) ----------
    // `operador`: quién publica el servidor, por su dominio de registro. La hora solo cuenta si
    // coinciden operadores DISTINTOS, no solo nombres distintos (auditoría, B3): dos servidores
    // del mismo operador son una sola hora. Tiene que ser lo mismo que RT_SERVER_INFO en
    // attest-verify/verify-challenge.mjs, y el selftest comprueba que lo es.
    private class Rt(val name: String, val operador: String, val host: String, val port: Int, pubB64: String) {
        val pub: ByteArray = Base64.decode(pubB64, Base64.DEFAULT)
    }
    private val servers = listOf(
        Rt("cloudflare", "cloudflare.com", "roughtime.cloudflare.com", 2003, "0GD7c3yP8xEc4Zl2zeuN2SlLvDVVocjsPSL8/Rl/7zg="),
        Rt("int08h", "int08h.com", "roughtime.int08h.com", 2002, "AW5uAoTSTDfG5NfY1bTh08GUnOqlRb+HVhbJ3ODJvsE="),
        Rt("roughtime.se", "roughtime.se", "roughtime.se", 2002, "S3AzfZJ5CjSdkJ21ZJGbxqdYP/SoE8fXKY0+aicsehI="),
        Rt("txryan", "txryan.com", "time.txryan.com", 2002, "iBVjxg/1j7y1+kQUTBYdTabxCppesU/07D4PMDJk2WA="),
    )
    // The checked time is tied to the clock that counts since boot (which nobody can set), not to
    // the wall clock: changing the phone's date and time after the measurement moves nothing.
    private var offsetMs = 0L          // true time minus the wall clock, as measured (goes in the record)
    private var trueMinusMono = 0L     // true time minus SystemClock.elapsedRealtime()
    private var timeChecked = false
    private fun now() = if (timeChecked) SystemClock.elapsedRealtime() + trueMinusMono else System.currentTimeMillis() + offsetMs

    // challenge state
    private val slotBase = 12_000L   // the first gesture starts 12 s after the instant
    private val slotMs = 6_000L      // each gesture has its 6 s window, the same on every phone
    private var diags: List<Int> = emptyList()
    private var shownSlot = -1
    private var lastMsg = ""
    private lateinit var target: TargetView
    private lateinit var top: LinearLayout
    private lateinit var scroll: ScrollView
    private lateinit var payto: EditText
    private lateinit var eventField: EditText
    private var opening: Opening? = null
    private var gestures: List<String> = emptyList()
    private var step = 0
    private var holdSince = 0L
    private var lastHeld = 0L
    private var lastTwoDown = 0L  // last moment both thumbs were on the screen
    private var recording = false
    private var tStartNs = 0L
    private var tStartMs = 0L
    private var instant = 0L
    private var lateMs = 0L
    private var blockHash = ""
    private var blockHeight = ""
    private var blockHeader = ""
    private var startSig = ""
    private var rtPre = JSONArray()
    private var preHash = ByteArray(32)
    private var preStarted = false
    private var locStarted = false
    private var locStart: Pair<JSONObject, JSONObject>? = null
    private var preResult: JSONArray? = null
    private val samples = StringBuilder()
    private var events = JSONArray()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        sensors = getSystemService(SensorManager::class.java)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) // waiting for the instant must not let the screen sleep
        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(32, 96, 32, 32) }
        val b1 = Button(this).apply { text = "1. Generar clave + atestación" }
        val b2 = Button(this).apply { text = "2. Firmar con huella" }
        val b3 = Button(this).apply { text = "3. Cargar evento" }
        val b4 = Button(this).apply { text = "4. Reto sincronizado" }
        val b5 = Button(this).apply { text = "5. Comprobar ubicación" }
        val b6 = Button(this).apply { text = "6. Publicar registro" }
        top = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        payto = EditText(this).apply {
            hint = "Tu Lightning address (nombre@dominio)"
            setSingleLine(true); textSize = 14f
            setText(getSharedPreferences("sadaka", Context.MODE_PRIVATE).getString("payto", ""))
        }
        eventField = EditText(this).apply {
            hint = "Nombre del evento"
            setSingleLine(true); textSize = 14f
            setText(getSharedPreferences("sadaka", Context.MODE_PRIVATE).getString("event", ""))
        }
        opening = getSharedPreferences("sadaka", Context.MODE_PRIVATE).getString("opening", null)
            ?.let { try { Opening.fromJson(JSONObject(it)) } catch (e: Exception) { null } }
        top.addView(payto)
        top.addView(eventField)
        top.addView(b1); top.addView(b2); top.addView(b3); top.addView(b4); top.addView(b5); top.addView(b6)
        // Fixed height, always: this text is right above the circles, and the circles take
        // whatever space is left. If the text grew by a line (an instruction is longer than
        // "aguanta…"), the circles moved under the person's thumbs mid-challenge, and a thumb
        // that had not moved was suddenly outside its circle (first test with a real person,
        // 2026-12-05). Four lines fit the longest message; the text never changes the layout.
        big = TextView(this).apply { textSize = 26f; setPadding(0, 24, 0, 24); minLines = 4; maxLines = 4 }
        out = TextView(this).apply { textSize = 12f; setTextIsSelectable(true) }
        scroll = ScrollView(this).apply { addView(out) }
        target = TargetView(this).apply { visibility = View.GONE }
        val frame = FrameLayout(this)
        frame.addView(scroll); frame.addView(target)
        root.addView(top); root.addView(big)
        root.addView(frame, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        setContentView(root)
        b1.setOnClickListener { safe { generate() } }
        b2.setOnClickListener { safe { testSign() } }
        b3.setOnClickListener { safe { loadEvent() } }
        b4.setOnClickListener { safe { startChallenge() } }
        b5.setOnClickListener { safe { checkLocation() } }
        b6.setOnClickListener { safe { out.text = ""; publishRecord() } }
    }

    override fun onResume() {
        super.onResume()
        sensors.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)?.let {
            sensors.registerListener(this, it, SensorManager.SENSOR_DELAY_GAME)
        }
    }

    override fun onPause() { super.onPause(); sensors.unregisterListener(this) }

    // ---------- utilities ----------
    private fun log(s: String) { Log.i(tag, s); out.append(s + "\n") }
    private fun safe(f: () -> Unit) { try { f() } catch (e: Throwable) { log("ERROR: $e"); Log.e(tag, "fallo", e) } }
    private fun b64(b: ByteArray) = Base64.encodeToString(b, Base64.NO_WRAP)
    private fun unb64(s: String) = Base64.decode(s, Base64.NO_WRAP)
    private fun sha256(b: ByteArray) = MessageDigest.getInstance("SHA-256").digest(b)
    private fun h32(vararg parts: ByteArray): ByteArray {
        val md = MessageDigest.getInstance("SHA-512")
        parts.forEach { md.update(it) }
        return md.digest().copyOf(32)
    }
    private fun rand32() = ByteArray(32).also { SecureRandom().nextBytes(it) }
    private fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }
    private fun pem(der: ByteArray) =
        "-----BEGIN CERTIFICATE-----\n" + Base64.encodeToString(der, Base64.DEFAULT) + "-----END CERTIFICATE-----\n"
    private fun keystore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    private fun dir() = getExternalFilesDir(null)!!   // public parts of the record (copied to the computer)
    private fun privateDir() = filesDir                 // raw location: app-private storage, never copied out

    // The raw location never leaves the phone (only its salted commitment is published). On top of
    // that it is encrypted AT REST with an AES-256-GCM key kept in the Android Keystore
    // (non-exportable, hardware-backed where available): even a physical extraction of the app's
    // files yields ciphertext, not coordinates. File layout: [1-byte version][12-byte IV][GCM].
    private val locKeyAlias = "sadaka_loc_key"
    private fun locKey(): SecretKey {
        val ks = keystore()
        (ks.getEntry(locKeyAlias, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        kg.init(
            KeyGenParameterSpec.Builder(locKeyAlias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return kg.generateKey()
    }

    // Writes `text` encrypted under the Keystore key. The IV is the one the chip chooses (never reused).
    private fun writeEncrypted(file: File, text: String) {
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, locKey())
        val iv = c.iv // 12 bytes for GCM
        val ct = c.doFinal(text.toByteArray(Charsets.UTF_8))
        file.outputStream().use { it.write(byteArrayOf(1)); it.write(iv); it.write(ct) }
    }

    // ---------- Roughtime ----------
    private fun rtRequest(nonce: ByteArray, srvPub: ByteArray): ByteArray {
        val vers = listOf(1L) + (0x8000000bL..0x80000013L) // RFC 10049 and drafts 11-19
        val ver = ByteBuffer.allocate(4 * vers.size).order(ByteOrder.LITTLE_ENDIAN)
            .apply { vers.forEach { putInt(it.toInt()) } }.array()
        val srv = h32(byteArrayOf(0xff.toByte()), srvPub)
        val type = ByteArray(4)
        val tags = listOf("VER", "SRV", "NONC", "TYPE", "ZZZZ") // ascending order
        val head = 4 + 4 * 4 + 4 * 5
        val fixed = ver.size + srv.size + nonce.size + type.size
        val pad = ByteArray(1024 - 12 - head - fixed)
        val vals = listOf(ver, srv, nonce, type, pad)
        val msgLen = head + fixed + pad.size
        val bb = ByteBuffer.allocate(12 + msgLen).order(ByteOrder.LITTLE_ENDIAN)
        bb.put("ROUGHTIM".toByteArray()); bb.putInt(msgLen)
        bb.putInt(5)
        var off = 0
        for (i in 0 until 4) { off += vals[i].size; bb.putInt(off) }
        tags.forEach { t -> val b = ByteArray(4); t.toByteArray().copyInto(b); bb.put(b) }
        vals.forEach { bb.put(it) }
        return bb.array()
    }

    private fun rtSend(s: Rt, req: ByteArray): ByteArray? {
        repeat(2) {
            try {
                DatagramSocket().use { sock ->
                    sock.soTimeout = 800
                    sock.send(DatagramPacket(req, req.size, InetAddress.getByName(s.host), s.port))
                    val buf = ByteArray(2048)
                    val p = DatagramPacket(buf, buf.size)
                    sock.receive(p)
                    return buf.copyOf(p.length)
                }
            } catch (e: Exception) { Log.w(tag, "roughtime ${s.name}: $e") }
        }
        return null
    }

    private fun parseMsg(m: ByteArray): Map<String, ByteArray> {
        val bb = ByteBuffer.wrap(m).order(ByteOrder.LITTLE_ENDIAN)
        val n = bb.getInt(0)
        val offs = IntArray(n) { if (it == 0) 0 else bb.getInt(4 * it) }
        val base = 8 * n
        val res = HashMap<String, ByteArray>()
        for (i in 0 until n) {
            val t = String(m.copyOfRange(4 * n + 4 * i, 4 * n + 4 * i + 4)).trimEnd('\u0000')
            val s = base + offs[i]
            val e = if (i + 1 < n) base + offs[i + 1] else m.size
            res[t] = m.copyOfRange(s, e)
        }
        return res
    }

    // Offset of the phone's clock. Every answer is checked (signatures, Merkle tree) before it is
    // used, and the offset counts only if at least two servers agree (same rule as the donor's verifier).
    // Returns true time minus the time-since-boot clock (ms).
    private fun measureOffset(): Long {
        val got = ArrayList<Pair<Roughtime.Time, Long>>()
        for (s in servers) {
            val req = rtRequest(rand32(), s.pub)
            val t0 = SystemClock.elapsedRealtime()
            val resp = rtSend(s, req) ?: continue
            val t1 = SystemClock.elapsedRealtime()
            val t = Roughtime.verify(s.name, s.operador, s.pub, req, resp) ?: continue
            got.add(Pair(t, (t0 + t1) / 2))
        }
        val group = Roughtime.agreeing(got.map { it.first })
        if (group.isEmpty()) throw IllegalStateException("no hay dos servidores de hora que coincidan (${got.size} respuestas válidas)")
        val offs = got.filter { p -> group.any { it === p.first } }.map { it.first.mid * 1000 + 500 - it.second }.sorted()
        return if (offs.size % 2 == 1) offs[offs.size / 2] else (offs[offs.size / 2 - 1] + offs[offs.size / 2]) / 2
    }

    // The checked times of a chain of queries (answers that do not check out are left out).
    private fun chainTimes(arr: JSONArray): List<Roughtime.Time> = (0 until arr.length()).mapNotNull { i ->
        val o = arr.getJSONObject(i)
        val resp = o.optString("response", "")
        val s = servers.firstOrNull { it.name == o.optString("server") }
        if (resp.isEmpty() || s == null) null
        else Roughtime.verify(s.name, s.operador, s.pub, unb64(o.getString("request")), unb64(resp))
    }

    // Chain of queries: each nonce comes from the previous response (RFC 10049). If bind != null, the
    // first nonce is bound to that data: it proves the data existed before the server's time.
    private fun rtChain(bind: ByteArray?): JSONArray {
        val arr = JSONArray()
        var prev: ByteArray? = null
        for (s in servers) {
            val r = rand32()
            val nonce = when {
                prev != null -> h32(prev, r)
                bind != null -> h32(bind, r)
                else -> r
            }
            val req = rtRequest(nonce, s.pub)
            val resp = rtSend(s, req)
            val o = JSONObject().put("server", s.name).put("pubkey", b64(s.pub)).put("rand", b64(r)).put("request", b64(req))
            if (resp != null) { o.put("response", b64(resp)); prev = resp }
            arr.put(o)
        }
        return arr
    }

    private fun responses(arr: JSONArray): List<ByteArray> = (0 until arr.length()).mapNotNull {
        arr.getJSONObject(it).optString("response", "").takeIf { s -> s.isNotEmpty() }?.let { s -> unb64(s) }
    }

    // ---------- location: verdict computed on the phone, against the zone of the event opening ----------
    private val prefs by lazy { getSharedPreferences("sadaka", Context.MODE_PRIVATE) }

    private fun locPermOk(): Boolean {
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED) return true
        requestPermissions(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION), 7)
        log("Concede el permiso de ubicación (precisa) y vuelve a pulsar")
        return false
    }

    @SuppressLint("MissingPermission")
    private fun fix(provider: String, cb: (Location?) -> Unit) {
        val lm = getSystemService(LocationManager::class.java)
        if (!lm.allProviders.contains(provider) || !lm.isProviderEnabled(provider)) { cb(null); return }
        lm.getCurrentLocation(provider, CancellationSignal(), mainExecutor) { cb(it) }
    }

    private fun isMock(l: Location) =
        if (Build.VERSION.SDK_INT >= 31) l.isMock else @Suppress("DEPRECATION") l.isFromMockProvider

    private fun country(): String = getSystemService(TelephonyManager::class.java).networkCountryIso ?: ""

    private fun checkLocation() {
        out.text = ""
        val o = opening ?: run { log("Primero carga un evento (botón 3)"); return }
        if (!locPermOk()) return
        big.text = "Leyendo GPS y red…"
        fix(LocationManager.GPS_PROVIDER) { g ->
            fix(LocationManager.NETWORK_PROVIDER) { n -> safe { verdict(o, g, n) } }
        }
    }

    // Computes the verdict on the phone. Returns (public verdict, private raw data with its salt).
    private fun computeLoc(o: Opening, g: Location?, n: Location?, show: Boolean): Pair<JSONObject, JSONObject> {
        val c = country()
        val d = FloatArray(1)
        val checks = JSONObject()
        var ok = true
        var doubtful = false
        fun put(k: String, v: String) { checks.put(k, v); if (v == "NO") ok = false; if (v == "SIN DATO") doubtful = true }
        put("gps", if (g != null) "SI" else "NO")
        if (g != null) {
            val inside = o.contains(g.latitude, g.longitude)
            put("gps_en_zona", if (inside) "SI" else "NO")
            if (show) log("GPS ${if (inside) "dentro" else "FUERA"} de la zona del evento (precisión ±${g.accuracy.toInt()} m)")
            put("gps_no_simulado", if (!isMock(g)) "SI" else "NO")
        }
        if (n == null) put("red_coincide", "SIN DATO")
        else {
            put("red_no_simulada", if (!isMock(n)) "SI" else "NO")
            if (g != null) {
                Location.distanceBetween(g.latitude, g.longitude, n.latitude, n.longitude, d)
                val tol = maxOf(1_000f, 3 * (g.accuracy + n.accuracy))
                put("red_coincide", if (d[0] <= tol) "SI" else "NO")
                // Two real sources never coincide to the millimeter with the same accuracy: a spoofing signal.
                put("red_independiente", if (d[0] < 1f && g.accuracy == n.accuracy) "NO" else "SI")
                if (show) log("GPS frente a red: ${d[0].toInt()} m (tolerancia ${tol.toInt()} m, precisión red ±${n.accuracy.toInt()} m)")
            }
        }
        // The country of the mobile network is checked only if the event opening names one.
        if (o.country.isNotEmpty()) put("pais_operador", when { c.isEmpty() -> "SIN DATO"; c.lowercase(Locale.ROOT) == o.country -> "SI"; else -> "NO" })
        val result = if (!ok) "RECHAZADO" else if (doubtful) "DUDOSO" else "DENTRO"
        val raw = JSONObject()
            .put("gps", g?.let { JSONObject().put("lat", it.latitude).put("lon", it.longitude).put("acc", it.accuracy).put("t", it.time) })
            .put("red", n?.let { JSONObject().put("lat", it.latitude).put("lon", it.longitude).put("acc", it.accuracy).put("t", it.time) })
            .put("pais", c)
            .toString()
        val salt = rand32()
        val v = JSONObject()
            .put("comprobaciones", checks)
            .put("resultado", result)
            .put("hora_ms", now())
            .put("compromiso_datos", hex(sha256(salt + raw.toByteArray())))
        if (show) checks.keys().forEach { log("$it: ${checks.getString(it)}") }
        return v to JSONObject().put("salt", b64(salt)).put("raw", raw)
    }

    private fun verdict(o: Opening, g: Location?, n: Location?) {
        val (v0, priv) = computeLoc(o, g, n, true)
        writeEncrypted(File(privateDir(), "loc_raw_PRIVADO.json.enc"), priv.toString(1))
        val v = v0.put("v", 2).put("event", o.event).put("opening_id", o.id).put("zona", o.zoneJson())
            .put("pubkey", b64(keystore().getCertificate(alias).publicKey.encoded)).toString(1)
        big.text = "Ubicación: ${v0.getString("resultado")}"
        withFingerprint("Sadaka: firmar veredicto de ubicación", v.toByteArray()) { sig ->
            File(dir(), "loc_verdict.json").writeText(v)
            File(dir(), "loc_sig.b64").writeText(b64(sig))
            log("Veredicto firmado. Guardado: loc_verdict.json, loc_sig.b64")
            log("Tus coordenadas NO se publican; solo su compromiso.")
        }
    }

    // During the challenge GPS and network stay on: that way there is signal when it is needed.
    private var lastGps: Location? = null
    private var lastNet: Location? = null
    private val locListener = object : android.location.LocationListener {
        override fun onLocationChanged(l: Location) {
            if (l.provider == LocationManager.GPS_PROVIDER) lastGps = l
            else if (l.provider == LocationManager.NETWORK_PROVIDER) lastNet = l
        }
        override fun onProviderEnabled(provider: String) {}
        override fun onProviderDisabled(provider: String) {}
    }

    @SuppressLint("MissingPermission")
    private fun warmLocation(on: Boolean) {
        val lm = getSystemService(LocationManager::class.java)
        lm.removeUpdates(locListener)
        if (!on) return
        lastGps = null; lastNet = null
        for (p in listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER))
            if (lm.allProviders.contains(p) && lm.isProviderEnabled(p))
                lm.requestLocationUpdates(p, 1_000L, 0f, locListener, Looper.getMainLooper())
    }

    private fun fresh(l: Location?) =
        l != null && SystemClock.elapsedRealtimeNanos() - l.elapsedRealtimeNanos < 30_000_000_000L

    // Verdict with the latest available (recent GPS and network). It waits at most 8 s; it never hangs.
    private fun locSnapshot(cb: (Pair<JSONObject, JSONObject>) -> Unit) {
        val o = opening!!
        val t0 = SystemClock.elapsedRealtime()
        fun tick() {
            if ((fresh(lastGps) && fresh(lastNet)) || SystemClock.elapsedRealtime() - t0 > 8_000) {
                safe { cb(computeLoc(o, lastGps.takeIf { fresh(it) }, lastNet.takeIf { fresh(it) }, false)) }
            } else h.postDelayed({ tick() }, 250)
        }
        tick()
    }

    // ---------- 1. key + attestation ----------
    private fun spec(challenge: ByteArray, strongBox: Boolean): KeyGenParameterSpec {
        val b = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256)
            .setAttestationChallenge(challenge)
            .setUserAuthenticationRequired(true)
            .setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG) // fingerprint on EVERY use
            .setInvalidatedByBiometricEnrollment(true)
        if (strongBox) b.setIsStrongBoxBacked(true)
        return b.build()
    }

    private fun generate() {
        out.text = ""
        val ks = keystore()
        ks.deleteEntry(alias)
        val challenge = rand32()
        val kpg = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
        var where = "StrongBox (Titan)"
        try { kpg.initialize(spec(challenge, true)); kpg.generateKeyPair() }
        catch (e: StrongBoxUnavailableException) {
            where = "TEE"; kpg.initialize(spec(challenge, false)); kpg.generateKeyPair()
        }
        val chain = ks.getCertificateChain(alias)
        File(dir(), "chain.pem").writeText(chain.joinToString("") { pem(it.encoded) })
        File(dir(), "challenge.b64").writeText(b64(challenge))
        log("Clave creada en: $where")
        log("Certificados en la cadena: ${chain.size}")
        if (chain.size > 1) log("Huella del móvil (certificado intermedio): ${hex(sha256(chain[1].publicKey.encoded)).take(16)}")
        log("Guardado en: ${dir().absolutePath}")
    }

    // ---------- 2. signature with fingerprint ----------
    private fun withFingerprint(title: String, msg: ByteArray, onOk: (ByteArray) -> Unit) {
        val key = keystore().getKey(alias, null) as? PrivateKey
            ?: throw IllegalStateException("no hay clave: pulsa primero el botón 1")
        val sig = Signature.getInstance("SHA256withECDSA").apply { initSign(key) }
        val prompt = BiometricPrompt.Builder(this)
            .setTitle(title)
            .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
            .setNegativeButton("Cancelar", mainExecutor) { _, _ -> log("cancelado") }
            .build()
        prompt.authenticate(BiometricPrompt.CryptoObject(sig), CancellationSignal(), mainExecutor,
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(r: BiometricPrompt.AuthenticationResult) {
                    safe {
                        val s = r.cryptoObject!!.signature!!
                        s.update(msg)
                        onOk(s.sign())
                    }
                }
                override fun onAuthenticationError(code: Int, m: CharSequence?) { busy = false; warmLocation(false); log("error huella $code: $m") }
            })
    }

    private fun testSign() {
        val msg = "sadaka-prueba".toByteArray()
        withFingerprint("Sadaka", msg) { bytes ->
            val v = Signature.getInstance("SHA256withECDSA")
                .apply { initVerify(keystore().getCertificate(alias).publicKey); update(msg) }
                .verify(bytes)
            log("Firma hecha con la huella: ${bytes.size} bytes, verifica: $v")
        }
    }

    // ---------- 3. event opening ----------
    // The opening (instant + zone) is signed by an operator key compiled into the app. Relays only
    // carry it: the signature is checked here, so a relay can hide an event but not fake one.
    private fun loadEvent() {
        out.text = ""
        val name = eventField.text.toString().trim().lowercase(Locale.ROOT)
        if (!Regex("^[a-z0-9][a-z0-9-]{0,63}$").matches(name)) { log("ERROR: nombre de evento no válido (letras minúsculas, números y guiones)"); return }
        if (SadakaConfig.OPERATOR_PUBKEYS.isEmpty()) { log("ERROR: esta versión de la app no tiene ninguna clave de operador"); return }
        prefs.edit().putString("event", name).apply()
        big.text = "Buscando el evento…"
        Thread {
            val found = HashMap<String, Opening>()
            var reached = 0
            val filter = JSONObject().put("kinds", JSONArray().put(SadakaConfig.KIND))
                .put("authors", JSONArray(SadakaConfig.OPERATOR_PUBKEYS))
                .put("#d", JSONArray().put("sadaka-open:$name"))
            val req = JSONArray().put("REQ").put("open").put(filter).toString()
            for (url in SadakaConfig.RELAYS) {
                try {
                    val msgs = Nostr.query(url, req, 8_000)
                    reached++
                    for (m in msgs) {
                        val a = try { JSONArray(m) } catch (e: Exception) { continue }
                        if (a.optString(0) != "EVENT") continue
                        val ev = a.optJSONObject(2) ?: continue
                        val o = Opening.fromNostr(ev, name) ?: continue
                        found[o.id] = o
                    }
                } catch (e: Exception) { Log.w(tag, "relay $url: $e") }
            }
            h.post {
                big.text = ""
                when {
                    reached == 0 -> log("ERROR: no se pudo conectar con ningún relay. Revisa la conexión.")
                    found.isEmpty() -> log("No hay ningún evento abierto con ese nombre ($reached relays consultados).")
                    found.size > 1 -> log("ERROR: hay ${found.size} aperturas distintas de este evento. No es válido; avisa al operador.")
                    else -> {
                        val o = found.values.first()
                        opening = o
                        prefs.edit().putString("opening", o.toJson().toString()).apply()
                        big.text = "Evento: ${o.event}"
                        showOpening(o)
                    }
                }
            }
        }.start()
    }

    private fun showOpening(o: Opening) {
        val f = SimpleDateFormat("EEEE d MMMM, HH:mm:ss", Locale.forLanguageTag("es-ES"))
        log("Evento: ${o.event}")
        log("Reto: ${f.format(Date(o.instantMs))} (hora de este móvil)")
        log("Zona: ${o.latMin / 1e6}..${o.latMax / 1e6} N, ${o.lonMin / 1e6}..${o.lonMax / 1e6} E")
        if (o.country.isNotEmpty()) log("País de la red móvil: ${o.country}")
        log("Firmado por el operador. Apertura ${o.id.take(12)}")
        log("Aviso: tu dirección de cobro se publica con tu registro. Usa una que no lleve tu nombre.")
    }

    // USB (or wireless) debugging lets a computer inject touches without anyone touching the
    // screen. The challenge is refused while it is on.
    private fun usbDebugging(): Boolean =
        Settings.Global.getInt(contentResolver, Settings.Global.ADB_ENABLED, 0) == 1 ||
            Settings.Global.getInt(contentResolver, "adb_wifi_enabled", 0) == 1

    // An external pointing device (a touchscreen, mouse, pen or touchpad over USB or Bluetooth) is
    // not virtual and reports "finger on a touchscreen": a small board can pose as one and press
    // the circles with nobody there. The challenge is refused while one is connected. Returns its name.
    private fun externalPointer(): String? {
        for (id in InputDevice.getDeviceIds()) {
            val d = InputDevice.getDevice(id) ?: continue
            if (!d.isExternal) continue
            if (d.supportsSource(InputDevice.SOURCE_TOUCHSCREEN) || d.supportsSource(InputDevice.SOURCE_MOUSE) ||
                d.supportsSource(InputDevice.SOURCE_STYLUS) || d.supportsSource(InputDevice.SOURCE_TOUCHPAD)) return d.name ?: "?"
        }
        return null
    }

    // What must hold from the first touch to the last signature. Returns why not, or null.
    private fun unfit(): String? {
        if (usbDebugging()) return "la depuración USB (o la inalámbrica) está activada"
        externalPointer()?.let { return "hay un ratón, pantalla táctil o lápiz externo conectado ($it): desconéctalo" }
        if (isInMultiWindowMode) return "la app está en pantalla dividida o en ventana: ponla a pantalla completa"
        return null
    }

    // ---------- 4. synchronized challenge ----------
    private var busy = false
    // What happened in the gesture in progress, to tell the person WHY it was missed.
    private var sawTilt = false
    private var sawThumbs = false
    private var lastX = 0f; private var lastY = 0f; private var lastZ = 0f

    private fun startChallenge() {
        if (busy) return // prevents two challenges at once if pressed twice
        busy = true
        out.text = ""
        if (keystore().getCertificate(alias) == null) { busy = false; log("ERROR: pulsa primero el botón 1"); return }
        val o = opening
        if (o == null) { busy = false; log("ERROR: carga primero el evento (botón 3)"); return }
        unfit()?.let { busy = false; log("ERROR: $it. Corrígelo y vuelve a pulsar."); return }
        val roughLeft = o.instantMs - System.currentTimeMillis()
        if (roughLeft < 10_000) { busy = false; log("ERROR: el reto de este evento ya ha empezado o ha pasado"); return }
        if (roughLeft > 30 * 60_000) { busy = false; log("Aún es pronto: vuelve cuando falte menos de media hora (faltan ${roughLeft / 60_000} min)"); return }
        // Pilot: only a Lightning address (user@domain), e.g. from Wallet of Satoshi. BOLT12 offers
        // (lno1…) are the end-state but not paid yet (see common.mjs ALLOW_BOLT12 / PAYMENT.md).
        // Checked with the donor's own rule (Payout.java): a typing mistake must show up now, not
        // when the donor refuses to pay after the challenge is done.
        val pt = Payout.normalize(payto.text.toString())
        if (!Payout.isLightningAddress(pt)) { busy = false; log("ERROR: la dirección de cobro no es válida. Pega arriba tu Lightning address tal cual (nombre@dominio, sin espacios). En el piloto no se usan ofertas BOLT12."); return }
        payto.setText(pt)
        prefs.edit().putString("payto", pt).apply()
        if (!locPermOk()) { busy = false; return }
        waiting = true; offsetAsked = false; offsetReady = false; blockAsked = false
        timeChecked = false; offsetMs = 0
        log("Deja la app abierta: el reto empieza solo a su hora.")
        log("Cuando empiece: sujeta el móvil con las dos manos, pon los pulgares en los círculos y NO los despegues hasta el final (deslízalos de unos círculos a otros).")
        waitForBlock(o)
    }

    private fun abort(msg: String) {
        busy = false; waiting = false
        warmLocation(false)
        big.text = ""
        log(msg)
    }

    // One press is enough: the screen counts down by itself until the instant.
    //  - 90 s before: the time is checked (two servers must agree) and GPS is switched on;
    //  - 40 s before: the block is asked for, and with it the gestures, so nobody knows their
    //    gestures long in advance.
    private var waiting = false
    private var offsetAsked = false
    private var offsetReady = false
    private var blockAsked = false
    private fun waitForBlock(o: Opening) {
        if (!busy || !waiting) return
        val left = o.instantMs - now()
        if (left < 13_000) { abort("ERROR: no da tiempo: el reto empieza en ${left / 1000} s"); return }
        if (left <= 90_000 && !offsetAsked) {
            offsetAsked = true
            warmLocation(true)
            Thread {
                try {
                    val off = measureOffset()
                    h.post {
                        trueMinusMono = off; timeChecked = true
                        offsetMs = now() - System.currentTimeMillis()
                        offsetReady = true
                    }
                } catch (e: Throwable) {
                    h.post { abort("ERROR: $e") }
                }
            }.start()
        }
        if (left <= 40_000 && offsetReady && !blockAsked) {
            blockAsked = true
            big.text = "Pidiendo bloque…"
            Thread {
                try {
                    val (hash, height, header) = tipBlock()
                    h.post {
                        safe {
                            if (busy && waiting) {
                                val now2 = o.instantMs - now()
                                if (now2 < 13_000) abort("ERROR: la red tardó demasiado: el reto empieza en ${now2 / 1000} s")
                                else { waiting = false; onBlock(hash, height, header) }
                            }
                        }
                    }
                } catch (e: Throwable) {
                    h.post { abort("ERROR de red: $e") }
                }
            }.start()
        }
        if (!blockAsked) {
            val m = left / 60_000; val sec = (left / 1000) % 60
            big.text = "Evento ${o.event}\nFaltan ${if (m > 0) "$m min " else ""}$sec s\nNo cierres la app"
        }
        h.postDelayed({ safe { waitForBlock(o) } }, 500)
    }

    // One web request with a deadline and a size limit (the plain URL.readText() has neither:
    // a site that accepts the connection and then says nothing would hang until it is too late).
    private fun httpText(url: String, timeoutMs: Int): String {
        val c = URL(url).openConnection() as java.net.HttpURLConnection
        try {
            c.connectTimeout = timeoutMs; c.readTimeout = timeoutMs
            c.instanceFollowRedirects = false
            if (c.responseCode != 200) throw java.io.IOException("HTTP ${c.responseCode}")
            val sb = StringBuilder()
            c.inputStream.bufferedReader().use { r ->
                val buf = CharArray(4096)
                while (true) {
                    val n = r.read(buf)
                    if (n < 0) break
                    sb.append(buf, 0, n)
                    if (sb.length > 65_536) throw java.io.IOException("respuesta demasiado larga")
                }
            }
            return sb.toString()
        } finally { c.disconnect() }
    }

    // The latest Bitcoin block (hash, height, 80-byte header), from the first explorer that
    // answers properly. Worst case, two explorers that both hang: 6 requests of 5 s, inside
    // the 27 s there are.
    //
    // La cabecera no se cree: se comprueba aquí mismo (Challenge.headerOk) que su doble
    // SHA-256 es el hash que el explorador dice, y que cumple su propia dificultad con el
    // suelo de SadakaConfig.MAX_BLOCK_TARGET. Así un explorador que mienta no puede
    // colarle a la app un bloque inventado del que derivar los gestos — antes bastaba con
    // que devolviera un hash cualquiera. La cabecera viaja luego en el registro (v8) para
    // que el donante pueda comprobar lo mismo sin preguntarle a nadie.
    private fun tipBlock(): Triple<String, String, String> {
        var last: Exception? = null
        for (base in SadakaConfig.EXPLORERS) {
            try {
                val hash = httpText("$base/blocks/tip/hash", 5_000).trim()
                if (!Regex("^[0-9a-f]{64}$").matches(hash)) throw java.io.IOException("respuesta inesperada")
                val header = httpText("$base/block/$hash/header", 5_000).trim().lowercase()
                if (!Regex("^[0-9a-f]{160}$").matches(header)) throw java.io.IOException("cabecera inesperada")
                if (!Challenge.headerOk(hexBytes(header), hash, SadakaConfig.MAX_BLOCK_TARGET)) {
                    throw java.io.IOException("la cabecera no es la de ese bloque, o no tiene trabajo suficiente")
                }
                val height = JSONObject(httpText("$base/block/$hash", 5_000)).getLong("height")
                if (height <= 0) throw java.io.IOException("altura inesperada")
                return Triple(hash, height.toString(), header)
            } catch (e: Exception) { last = e; Log.w(tag, "explorador $base: $e") }
        }
        throw java.io.IOException("ningún explorador de bloques responde (${last?.message})")
    }

    private fun hexBytes(s: String): ByteArray =
        ByteArray(s.length / 2) { ((s[it * 2].digitToInt(16) shl 4) or s[it * 2 + 1].digitToInt(16)).toByte() }

    private fun onBlock(hash: String, height: String, header: String) {
        blockHash = hash; blockHeight = height; blockHeader = header
        val pub = keystore().getCertificate(alias).publicKey.encoded
        // Gestures: different for each phone (block + chip key), on three axes, never two identical in a
        // row. The rules are in Challenge.java (the same ones the donor's verifier applies).
        val seed = sha256(hash.toByteArray() + pub)
        gestures = Challenge.gestures(seed).toList()
        diags = Challenge.diagonals(seed).toList() // which diagonal of circles to touch in each gesture
        // Instant: the one fixed by the event opening (the same for everyone), timed with the checked clock.
        instant = opening!!.instantMs
        preStarted = false; preResult = null
        locStarted = false; locStart = null
        log("Bloque $height")
        log("Hash $hash")
        log("Desfase del reloj del móvil: ${-offsetMs / 1000.0} s (comprobado con al menos dos servidores)")
        countdown()
    }

    private fun countdown() {
        val left = instant - now()
        // The start location is requested ahead of time (GPS can take a while).
        if (left <= 25_000 && !locStarted) {
            locStarted = true
            locSnapshot { locStart = it }
        }
        // The time is sealed 3 s before the instant, so the fingerprint lands right on time.
        if (left <= 3_000 && !preStarted) {
            preStarted = true
            Thread {
                val pre = rtChain(null)
                h.post { preResult = pre }
            }.start()
        }
        if (left > 0) {
            big.text = "Empieza en ${(left + 999) / 1000} s\nPrepárate para la huella"
            h.postDelayed({ countdown() }, 100)
            return
        }
        val pre = preResult
        if (locStart == null && left > -3_000) {
            big.text = "Buscando ubicación…"
            h.postDelayed({ countdown() }, 100)
            return
        }
        if (pre == null) {
            big.text = "Sellando hora…"
            h.postDelayed({ countdown() }, 100)
            return
        }
        safe { beginWithPre(pre) }
    }

    private fun beginWithPre(pre: JSONArray) {
        val resps = responses(pre)
        val agreed = Roughtime.agreeing(chainTimes(pre))
        if (agreed.size < 2) { fail("no hay dos servidores de hora que coincidan (${resps.size} respuestas)"); return }
        // The sealed time must be the instant (it was requested 3 s before it): otherwise the record would be rejected.
        val sealed = Roughtime.medianSeconds(agreed) * 1000
        if (Math.abs(sealed - instant) > 15_000) { fail("la hora sellada no cuadra con el instante del evento"); return }
        unfit()?.let { fail(it); return }
        rtPre = pre
        preHash = h32(*resps.toTypedArray())
        big.text = "¡Huella ahora!"
        withFingerprint("Sadaka: inicio del reto", "start|$blockHash|$instant|${hex(preHash)}".toByteArray()) { sig ->
            lateMs = now() - instant
            // VENTANA PARA EMPEZAR: 10 s desde el instante. De este número depende la prueba de
            // singularidad por el lado que la regla de los dos pulgares NO cubre.
            //
            // Esa regla (Challenge.CONTACT_GRACE_MS) impide intercalar dos móviles: soltar este
            // para tocar el otro tira el reto. Lo que no impide es hacerlos EN SERIE — terminar
            // aquí y correr al segundo. Lo único que lo impide es esta ventana, y solo mientras
            //
            //     ventana para empezar  <  tiempo mínimo para completar un reto
            //
            // porque el segundo móvil no puede empezar antes de que este termine: exige los dos
            // pulgares igual que este.
            //
            // MEDIDO, no estimado. Retos completos del autor, que lleva decenas hechos, en
            // eventos y bloques distintos: 34,538 s · 34,382 s · 36,817 s. Tres veces y media la
            // ventana, con 2,4 s de dispersión. 5 × HOLD_MS son solo 6 s de aguante, así que la
            // aritmética sola engaña: lo que llena el resto es leer una secuencia que no te
            // sabes, reorientar el móvil cuatro veces con los dos pulgares sobre dianas que
            // cambian, y reiniciar el aguante cada vez que se pierde la postura. Y la secuencia
            // del SEGUNDO móvil no es la de este: la semilla lleva su clave pública (ver
            // Challenge.gestures), así que haberla practicado aquí no sirve allí.
            //
            // Por qué 10 s y no menos: en esos mismos retos el arranque honesto llegó 2,335 s,
            // 3,908 s y 4,126 s después del instante. Bajarla a 5 s empezaría a dejar fuera a
            // gente que lo está haciendo bien. Lo que hay entre 4 y 10 es el margen del honesto,
            // no un regalo al tramposo: el tramposo necesita 34.
            //
            // Quien toque HOLD_MS, COUNT, las posturas o esta ventana tiene que rehacer la
            // medición y dejar los números aquí. La desigualdad se rompe en silencio al hacer el
            // reto MÁS FÁCIL, que es justo lo que se pide cuando la gente se queja de que falla.
            if (lateMs > 10_000) { busy = false; big.text = "Tarde (${lateMs / 1000} s). Repite."; return@withFingerprint }
            startSig = b64(sig)
            lastTwoDown = 0L
            samples.setLength(0); samples.append("t_ms,x,y,z\n")
            events = JSONArray()
            step = 0; holdSince = 0
            tStartNs = SystemClock.elapsedRealtimeNanos()
            tStartMs = SystemClock.elapsedRealtime()
            shownSlot = -1; lastMsg = ""
            uiChallenge(true)
            recording = true
        }
    }

    private fun say(s: String) { if (s != lastMsg) { lastMsg = s; big.text = s } }

    private fun uiChallenge(on: Boolean) {
        top.visibility = if (on) View.GONE else View.VISIBLE
        scroll.visibility = if (on) View.GONE else View.VISIBLE
        target.visibility = if (on) View.VISIBLE else View.GONE
        target.active = false
        target.clear()
    }

    private fun fail(why: String) {
        recording = false
        busy = false
        warmLocation(false)
        uiChallenge(false)
        big.text = "Fallido: $why"
        log("Reto fallido: $why")
    }

    override fun onSensorChanged(e: SensorEvent) {
        if (!recording) return
        val x = e.values[0]; val y = e.values[1]; val z = e.values[2]
        val tMs = (e.timestamp - tStartNs) / 1_000_000
        samples.append(String.format(Locale.US, "%d,%.3f,%.3f,%.3f\n", tMs, x, y, z))
        val elapsed = SystemClock.elapsedRealtime() - tStartMs
        val tAbs = now() - instant
        // The two thumbs do not leave the screen between the first gesture and the last: that is
        // what stops one person from doing this on a second phone (see Challenge.CONTACT_GRACE_MS).
        // Before the first gesture is done there is nothing to keep: the person is still getting ready.
        if (target.twoDown()) lastTwoDown = elapsed
        if (step in 1 until gestures.size && elapsed - lastTwoDown > Challenge.CONTACT_GRACE_MS) {
            fail("soltaste la pantalla más de ${Challenge.CONTACT_GRACE_MS / 1000.0} s")
            log("Entre un gesto y el siguiente NO hay que despegar los dos pulgares de la pantalla: deslízalos a los otros círculos sin levantarlos.")
            log("Puedes levantar uno un momento para recolocarte; lo que no vale es soltar los dos a la vez más de ${Challenge.CONTACT_GRACE_MS / 1000.0} s (así nadie puede dejar este móvil y hacer lo mismo en otro).")
            return
        }
        if (tAbs < slotBase) { say("Sujeta con las dos manos\nPulgares en la pantalla\nEmpieza en ${(slotBase - tAbs + 999) / 1000} s"); return }
        val idx = ((tAbs - slotBase) / slotMs).toInt()
        if (idx > step || idx >= gestures.size) {
            val name = gestures.getOrNull(step) ?: "?"
            fail("no hiciste el gesto ${step + 1} en su ventana")
            log("Gesto ${step + 1}: ${Challenge.instruction(name)}")
            log("  Inclinación conseguida: ${if (sawTilt) "sí" else "NO"}")
            log("  Dos pulgares en los círculos: ${if (sawThumbs) "sí" else "NO"}")
            log("  (deslizándolos entre círculos, sin soltar los dos a la vez)")
            if (sawTilt && sawThumbs) log("  Las dos cosas se cumplieron, pero no a la vez durante ${Challenge.HOLD_MS / 1000.0} s seguidos (hay que mantener la postura hasta que vibre)")
            log(String.format(Locale.US, "  Última lectura del sensor: x=%.1f y=%.1f z=%.1f · dedos en pantalla: %d", lastX, lastY, lastZ, target.count()))
            return
        }
        // Between gestures the thumbs stay down: the message must not invite letting go.
        if (idx < step) { say("✓ Hecho\nNo sueltes"); return }
        if (shownSlot != idx) {
            shownSlot = idx; holdSince = 0; lastHeld = 0
            sawTilt = false; sawThumbs = false
            unfit()?.let { fail(it); return }
            target.diag = diags[idx]; target.active = true; target.invalidate()
        }
        val tilt = Challenge.holds(gestures[idx], x, y, z)
        // Only in the first gesture must the thumbs be placed AFTER the circles appear (that is what
        // stops two conductors taped to the corners). From then on they are the same two thumbs,
        // because they never come off.
        val thumbs = target.held(idx == 0)
        lastX = x; lastY = y; lastZ = z
        if (tilt) sawTilt = true
        if (thumbs) sawThumbs = true
        // The gesture must be HELD (pose and both thumbs) for most of its window, not just reached:
        // otherwise there is time to put this phone down and do the same on another one.
        // A lapse of a fraction of a second does not restart the count.
        if (!(tilt && thumbs)) {
            if (holdSince != 0L && elapsed - lastHeld > Challenge.HOLD_GAP_MS) holdSince = 0
            if (holdSince == 0L) {
                val reponer = idx == 0 && target.twoDown() && !target.held(true)
                say("${idx + 1}/${gestures.size}  " + (if (reponer) "Levanta y vuelve a poner los pulgares" else "Pulgares en los círculos") + "\n${Challenge.instruction(gestures[idx])}")
            }
            return
        }
        lastHeld = elapsed
        if (holdSince == 0L) holdSince = elapsed
        val heldMs = elapsed - holdSince
        if (heldMs < Challenge.HOLD_MS) { say("${idx + 1}/${gestures.size}  Así, aguanta…"); return }
        events.put(JSONObject().put("slot", idx).put("gesture", gestures[idx]).put("t_ms", elapsed)
            .put("abs_ms", tAbs).put("touches", target.touches()))
        big.performHapticFeedback(HapticFeedbackConstants.CONFIRM)
        step++; holdSince = 0; lastHeld = 0; lastTwoDown = elapsed
        target.active = false; target.invalidate()
        if (step == gestures.size) finishChallenge(elapsed)
    }

    override fun onAccuracyChanged(s: Sensor?, a: Int) {}

    private fun finishChallenge(durMs: Long) {
        recording = false
        uiChallenge(false)
        big.text = "Comprobando ubicación final…"
        locSnapshot { end -> safe { finishWithLoc(durMs, end) } }
    }

    private fun finishWithLoc(durMs: Long, locEnd: Pair<JSONObject, JSONObject>) {
        val o = opening!!
        unfit()?.let { fail(it); return }
        val ls = locStart ?: computeLoc(o, null, null, false)
        writeEncrypted(File(privateDir(), "loc_raw_PRIVADO_inicio.json.enc"), ls.second.toString(1))
        writeEncrypted(File(privateDir(), "loc_raw_PRIVADO_final.json.enc"), locEnd.second.toString(1))
        big.text = "¡Hecho! Huella final (rápido)"
        val csv = samples.toString()
        val t = JSONObject()
            .put("v", 8)
            .put("event", o.event)
            .put("opening_id", o.id)
            .put("cobro", prefs.getString("payto", "") ?: "")
            .put("zona", o.zoneJson())
            .put("usb_debugging_off", true)
            .put("external_pointer_off", true)
            .put("multi_window_off", true)
            .put("hold_ms", Challenge.HOLD_MS)
            .put("thumbs_continuous", true)
            .put("touches_ignored", target.ignored)
            .put("loc_inicio", ls.first)
            .put("loc_final", locEnd.first)
            .put("slot_base_ms", slotBase)
            .put("slot_ms", slotMs)
            .put("diags", JSONArray(diags))
            .put("block_height", blockHeight)
            .put("block_hash", blockHash)
            .put("block_header", blockHeader)
            .put("instant_ms", instant)
            .put("late_ms", lateMs)
            .put("clock_offset_ms", offsetMs)
            .put("gestures", JSONArray(gestures))
            .put("events", events)
            .put("duration_ms", durMs)
            .put("samples_sha256", hex(sha256(csv.toByteArray())))
            .put("start_sig", startSig)
            .put("rt_pre_hash", hex(preHash))
            .put("rt_pre", rtPre)
            .put("pubkey", b64(keystore().getCertificate(alias).publicKey.encoded))
        val txt = t.toString(1)
        withFingerprint("Sadaka: fin del reto", txt.toByteArray()) { sig ->
            big.text = "Sellando hora final…"
            val bind = h32(sig, txt.toByteArray())
            Thread {
                val post = rtChain(bind)
                h.post {
                    safe {
                        File(dir(), "transcript.json").writeText(txt)
                        File(dir(), "end_sig.b64").writeText(b64(sig))
                        File(dir(), "samples.csv").writeText(csv)
                        File(dir(), "rt_post.json").writeText(post.toString(1))
                        val n = responses(post).size
                        val postOk = Roughtime.agreeing(chainTimes(post)).size
                        busy = false
                        warmLocation(false)
                        big.text = "Reto completado en ${durMs / 1000.0} s"
                        log("Llegaste ${lateMs / 1000.0} s después del instante")
                        log("Gestos completados: ${events.length()}")
                        log("Servidores de hora: ${responses(rtPre).size} antes, $n después ($postOk coinciden)")
                        if (postOk < 2) log("AVISO: menos de dos servidores de hora coinciden al final: este registro será rechazado")
                        log("Ubicación: ${ls.first.getString("resultado")} al inicio, ${locEnd.first.getString("resultado")} al final")
                        log("Guardado: transcript.json, end_sig.b64, samples.csv, rt_post.json")
                        publishRecord()
                    }
                }
            }.start()
        }
    }

    // ---------- 6. publishing the record ----------
    // The phone publishes its own record to the relays: the affected person has no computer.
    // The Nostr key is throwaway; what makes the record authentic is the chip's attestation and
    // the fingerprint signatures inside it. The same record is always sent as the same Nostr
    // event (kept in nostr-event.json), so repeating the button does not create copies.
    private fun publishRecord() {
        val d = dir()
        val files = listOf("chain.pem", "transcript.json", "end_sig.b64", "rt_post.json").map { File(d, it) }
        if (files.any { !it.exists() }) { log("No hay ningún reto completado que publicar"); return }
        val txt = files[1].readText()
        val t = JSONObject(txt)
        val event = t.optString("event", "")
        if (event.isEmpty()) { log("ERROR: el registro guardado no es de un evento"); return }
        val saved = File(d, "nostr-event.json")
        val previous = if (saved.exists()) saved.readText() else null
        val sameRecord = previous != null &&
            try { JSONObject(JSONObject(previous).getString("content")).getString("transcript") == txt } catch (e: Exception) { false }
        val evJson: String = if (sameRecord && previous != null) previous else {
            val content = JSONObject().put("v", 1).put("chain_pem", files[0].readText()).put("transcript", txt)
                .put("end_sig", files[2].readText().trim()).put("rt_post", JSONArray(files[3].readText())).toString()
            val who = hex(sha256(t.getString("pubkey").toByteArray())).take(16)
            val tags = listOf(listOf("d", "sadaka:$event:$who"), listOf("t", "sadaka-claim"), listOf("t", "sadaka-event-$event"))
            val made = Nostr.signedEvent(rand32(), System.currentTimeMillis() / 1000, SadakaConfig.KIND, tags, content)
            saved.writeText(made)
            made
        }
        log("Publicando el registro (${evJson.length / 1024} KB)…")
        Thread {
            val lines = ArrayList<String>()
            var okN = 0
            for (url in SadakaConfig.RELAYS) {
                val r = try {
                    val msgs = Nostr.publish(url, "[\"EVENT\",$evJson]", 8_000)
                    val last = if (msgs.isEmpty()) null else try { JSONArray(msgs[msgs.size - 1]) } catch (e: Exception) { null }
                    if (last != null && last.optString(0) == "OK" && last.optBoolean(2, false)) { okN++; "publicado" }
                    else "no aceptado" + (if (last != null && last.optString(3).isNotEmpty()) " (${last.optString(3).take(80)})" else "")
                } catch (e: Exception) { "sin conexión" }
                lines.add("  $url: $r")
            }
            val published = okN
            h.post {
                lines.forEach { log(it) }
                if (published > 0) log("Registro publicado en $published relays. El donante ya puede verificarlo.")
                else log("No se pudo publicar. Pulsa «6. Publicar registro» cuando tengas conexión.")
            }
        }.start()
    }
}

// Two circles in opposite corners: they must be touched at the same time (the other hand is needed).
class TargetView(ctx: Context) : View(ctx) {
    var diag = 0
    var active = false
        set(v) { field = v; if (v) shownAt = SystemClock.uptimeMillis() }
    private var shownAt = 0L
    private val pts = HashMap<Int, FloatArray>()
    var ignored = 0 // touches that did not come from a finger on the real touchscreen
    private val downAt = HashMap<Int, Long>()
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)

    private fun centers(): Array<FloatArray> {
        val w = width.toFloat(); val hh = height.toFloat()
        return if (diag == 0) arrayOf(floatArrayOf(w * 0.18f, hh * 0.12f), floatArrayOf(w * 0.82f, hh * 0.88f))
        else arrayOf(floatArrayOf(w * 0.82f, hh * 0.12f), floatArrayOf(w * 0.18f, hh * 0.88f))
    }
    private fun radius() = width * 0.16f
    private fun on(c: FloatArray) = pts.values.any {
        Math.hypot((it[0] - c[0]).toDouble(), (it[1] - c[1]).toDouble()) <= radius()
    }
    /**
     * Exactly two fingers, each in its circle. `fresh` also demands that they were placed AFTER the
     * circles appeared (asked only in the first gesture: it closes the trick of leaving two
     * conductors stuck in the corners; from then on the same two thumbs stay on the screen).
     */
    fun held(fresh: Boolean = false) = active && width > 0 && pts.size == 2 &&
        centers().all { on(it) } && (!fresh || downAt.values.all { it >= shownAt })

    /** Both thumbs on the screen, wherever they are (used to check they are never lifted). */
    fun twoDown() = pts.size == 2
    fun clear() { pts.clear(); downAt.clear(); invalidate() }
    fun count() = pts.size
    fun touches(): org.json.JSONArray {
        val a = org.json.JSONArray()
        pts.values.forEach { a.put(org.json.JSONArray().put((it[0] / width * 1000).toInt()).put((it[1] / height * 1000).toInt())) }
        return a
    }

    // A touch counts only if it is a finger on the phone's own touchscreen: not a mouse or stylus,
    // and not an injected or virtual input device.
    private fun genuine(e: MotionEvent, i: Int): Boolean {
        if (e.getToolType(i) != MotionEvent.TOOL_TYPE_FINGER) return false
        if (!e.isFromSource(InputDevice.SOURCE_TOUCHSCREEN)) return false
        val dev = e.device ?: return false
        return !dev.isVirtual && !dev.isExternal // the phone's own screen, nothing plugged in or paired
    }

    override fun onTouchEvent(e: MotionEvent): Boolean {
        when (e.actionMasked) {
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> { pts.clear(); downAt.clear() }
            else -> {
                if (e.actionMasked == MotionEvent.ACTION_DOWN || e.actionMasked == MotionEvent.ACTION_POINTER_DOWN) {
                    val i = e.actionIndex
                    if (genuine(e, i)) downAt[e.getPointerId(i)] = SystemClock.uptimeMillis() else ignored++
                }
                // Only pointers that went down as genuine touches are followed.
                for (i in 0 until e.pointerCount) { val id = e.getPointerId(i); if (downAt.containsKey(id)) pts[id] = floatArrayOf(e.getX(i), e.getY(i)) }
                if (e.actionMasked == MotionEvent.ACTION_POINTER_UP) {
                    pts.remove(e.getPointerId(e.actionIndex)); downAt.remove(e.getPointerId(e.actionIndex))
                }
            }
        }
        invalidate()
        return true
    }

    override fun onDraw(c: Canvas) {
        if (!active) return
        for (t in centers()) {
            paint.color = if (on(t)) Color.rgb(46, 160, 67) else Color.rgb(240, 140, 0)
            c.drawCircle(t[0], t[1], radius(), paint)
        }
    }
}

// The event opening, as checked by the app: who signed it is checked in fromNostr().
data class Opening(
    val id: String, val event: String, val instantMs: Long,
    val latMin: Long, val latMax: Long, val lonMin: Long, val lonMax: Long, val country: String,
) {
    fun contains(lat: Double, lon: Double): Boolean {
        val la = Math.round(lat * 1e6); val lo = Math.round(lon * 1e6)
        return la in latMin..latMax && lo in lonMin..lonMax
    }

    // The zone exactly as the record carries it (the donor compares it with the opening).
    fun zoneJson(): JSONObject = JSONObject()
        .put("lat_min_udeg", latMin).put("lat_max_udeg", latMax)
        .put("lon_min_udeg", lonMin).put("lon_max_udeg", lonMax)
        .put("pais", country)

    fun toJson(): JSONObject = JSONObject().put("id", id).put("event", event).put("instant_ms", instantMs)
        .put("zone", zoneJson()).put("country", country)

    companion object {
        private val NAME = Regex("^[a-z0-9][a-z0-9-]{0,63}$")
        private val COUNTRY = Regex("^([a-z]{2})?$")

        fun fromJson(j: JSONObject): Opening {
            val z = j.getJSONObject("zone")
            return Opening(j.getString("id"), j.getString("event"), j.getLong("instant_ms"),
                z.getLong("lat_min_udeg"), z.getLong("lat_max_udeg"), z.getLong("lon_min_udeg"), z.getLong("lon_max_udeg"),
                j.optString("country", ""))
        }

        // A Nostr event as received from a relay. Returns null unless it is a well-formed opening
        // of event `name`, with a valid signature by one of the operator keys compiled into the app.
        fun fromNostr(ev: JSONObject, name: String): Opening? = try {
            val pubkey = ev.getString("pubkey")
            val kind = ev.getInt("kind")
            val tj = ev.getJSONArray("tags")
            val tags = ArrayList<List<String>>()
            for (i in 0 until tj.length()) { val t = tj.getJSONArray(i); tags.add((0 until t.length()).map { k -> t.getString(k) }) }
            val content = ev.getString("content")
            val signed = pubkey in SadakaConfig.OPERATOR_PUBKEYS && kind == SadakaConfig.KIND &&
                tags.any { it.size >= 2 && it[0] == "d" && it[1] == "sadaka-open:$name" } &&
                Nostr.checkEvent(ev.getString("id"), pubkey, ev.getLong("created_at"), kind, tags, content, ev.getString("sig"))
            if (!signed) null
            else {
                val c = JSONObject(content)
                val z = c.getJSONObject("zone")
                val o = Opening(ev.getString("id"), c.getString("event"), c.getLong("instant_ms"),
                    z.getLong("lat_min_udeg"), z.getLong("lat_max_udeg"), z.getLong("lon_min_udeg"), z.getLong("lon_max_udeg"),
                    c.optString("country", ""))
                val ok = c.getInt("v") == 1 && c.getString("type") == "sadaka-open" && o.event == name && NAME.matches(o.event) &&
                    o.instantMs > 0 && o.instantMs % 15_000 == 0L &&
                    o.latMin < o.latMax && o.lonMin < o.lonMax && o.latMin >= -90_000_000 && o.latMax <= 90_000_000 &&
                    o.lonMin >= -180_000_000 && o.lonMax <= 180_000_000 && COUNTRY.matches(o.country)
                if (ok) o else null
            }
        } catch (e: Exception) { null }
    }
}
