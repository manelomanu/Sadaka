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
import android.security.keystore.KeyGenParameterSpec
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
import java.util.Locale

// Sadaka, prototipo:
//  1) clave en el chip + atestación
//  2) firma con huella
//  3) reto sincronizado v2: instante y gestos derivados de un bloque de Bitcoin, huella al inicio y al final,
//     hora sellada por servidores Roughtime (RFC 10049) antes del inicio y después del final.
class MainActivity : Activity(), SensorEventListener {
    private val alias = "sadaka_probe_key"
    private val tag = "SadakaProbe"
    private lateinit var out: TextView
    private lateinit var big: TextView
    private lateinit var sensors: SensorManager
    private val h = Handler(Looper.getMainLooper())

    // ---------- servidores de hora (Roughtime) ----------
    private class Rt(val name: String, val host: String, val port: Int, pubB64: String) {
        val pub: ByteArray = Base64.decode(pubB64, Base64.DEFAULT)
    }
    private val servers = listOf(
        Rt("cloudflare", "roughtime.cloudflare.com", 2003, "0GD7c3yP8xEc4Zl2zeuN2SlLvDVVocjsPSL8/Rl/7zg="),
        Rt("int08h", "roughtime.int08h.com", 2002, "AW5uAoTSTDfG5NfY1bTh08GUnOqlRb+HVhbJ3ODJvsE="),
        Rt("roughtime.se", "roughtime.se", 2002, "S3AzfZJ5CjSdkJ21ZJGbxqdYP/SoE8fXKY0+aicsehI="),
        Rt("txryan", "time.txryan.com", 2002, "iBVjxg/1j7y1+kQUTBYdTabxCppesU/07D4PMDJk2WA="),
    )
    private var offsetMs = 0L
    private fun now() = System.currentTimeMillis() + offsetMs

    // estado del reto
    private val names = listOf("IZQUIERDA", "DERECHA", "DE PIE")
    private val slotBase = 12_000L   // el primer gesto empieza 12 s después del instante
    private val slotMs = 6_000L      // cada gesto tiene su ventana de 6 s, igual en todos los móviles
    private var diags: List<Int> = emptyList()
    private var shownSlot = -1
    private var lastMsg = ""
    private lateinit var target: TargetView
    private lateinit var top: LinearLayout
    private lateinit var scroll: ScrollView
    private lateinit var payto: EditText
    private var gestures: List<String> = emptyList()
    private var step = 0
    private var holdSince = 0L
    private var recording = false
    private var tStartNs = 0L
    private var tStartMs = 0L
    private var instant = 0L
    private var lateMs = 0L
    private var blockHash = ""
    private var blockHeight = ""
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
        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(32, 96, 32, 32) }
        val b1 = Button(this).apply { text = "1. Generar clave + atestación" }
        val b2 = Button(this).apply { text = "2. Firmar con huella" }
        val b3 = Button(this).apply { text = "3. Reto sincronizado" }
        val b4 = Button(this).apply { text = "4. Fijar zona de prueba aquí" }
        val b5 = Button(this).apply { text = "5. Comprobar ubicación" }
        top = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        payto = EditText(this).apply {
            hint = "Tu Lightning address u oferta BOLT12"
            setSingleLine(true); textSize = 14f
            setText(getSharedPreferences("sadaka", Context.MODE_PRIVATE).getString("payto", ""))
        }
        top.addView(payto)
        top.addView(b1); top.addView(b2); top.addView(b3); top.addView(b4); top.addView(b5)
        big = TextView(this).apply { textSize = 26f; setPadding(0, 24, 0, 24) }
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
        b3.setOnClickListener { safe { startChallenge() } }
        b4.setOnClickListener { safe { setZone() } }
        b5.setOnClickListener { safe { checkLocation() } }
    }

    override fun onResume() {
        super.onResume()
        sensors.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)?.let {
            sensors.registerListener(this, it, SensorManager.SENSOR_DELAY_GAME)
        }
    }

    override fun onPause() { super.onPause(); sensors.unregisterListener(this) }

    // ---------- utilidades ----------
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
    private fun dir() = getExternalFilesDir(null)!!

    // ---------- Roughtime ----------
    private fun rtRequest(nonce: ByteArray, srvPub: ByteArray): ByteArray {
        val vers = listOf(1L) + (0x8000000bL..0x80000013L) // RFC 10049 y borradores 11-19
        val ver = ByteBuffer.allocate(4 * vers.size).order(ByteOrder.LITTLE_ENDIAN)
            .apply { vers.forEach { putInt(it.toInt()) } }.array()
        val srv = h32(byteArrayOf(0xff.toByte()), srvPub)
        val type = ByteArray(4)
        val tags = listOf("VER", "SRV", "NONC", "TYPE", "ZZZZ") // orden ascendente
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

    // Hora (segundos) y radio (segundos) de una respuesta. Sin verificar firmas: eso lo hace el verificador.
    private fun rtTime(resp: ByteArray): Pair<Long, Long> {
        val msg = if (String(resp.copyOf(8)) == "ROUGHTIM") resp.copyOfRange(12, resp.size) else resp
        val srep = parseMsg(parseMsg(msg)["SREP"]!!)
        var mid = ByteBuffer.wrap(srep["MIDP"]!!).order(ByteOrder.LITTLE_ENDIAN).getLong(0)
        var radi = ByteBuffer.wrap(srep["RADI"]!!).order(ByteOrder.LITTLE_ENDIAN).getInt(0).toLong() and 0xffffffffL
        if (mid > 10_000_000_000L) { mid /= 1_000_000; radi = (radi + 999_999) / 1_000_000 } // borradores en microsegundos
        return mid to radi
    }

    private fun measureOffset(): Long {
        for (s in servers) {
            val req = rtRequest(rand32(), s.pub)
            val t0 = System.currentTimeMillis()
            val resp = rtSend(s, req) ?: continue
            val t1 = System.currentTimeMillis()
            val (mid, _) = rtTime(resp)
            return mid * 1000 + 500 - (t0 + t1) / 2
        }
        throw IllegalStateException("ningún servidor de hora responde")
    }

    // Cadena de consultas: cada nonce sale de la respuesta anterior (RFC 10049). Si bind != null, el
    // primer nonce queda atado a esos datos: prueba que existían antes de la hora del servidor.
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

    // ---------- ubicación: veredicto calculado en el móvil ----------
    private val prefs by lazy { getSharedPreferences("sadaka", Context.MODE_PRIVATE) }
    private val zoneRadiusM = 8_000.0 // prueba: centro redondeado a ~5 km, radio 8 km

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

    private fun setZone() {
        out.text = ""
        if (!locPermOk()) return
        big.text = "Buscando GPS…"
        fix(LocationManager.GPS_PROVIDER) { g ->
            if (g == null) { big.text = ""; log("Sin señal GPS. Prueba junto a una ventana."); return@fix }
            // El centro se redondea a una cuadrícula de 0,05° (~5 km): el registro público no revela tu casa.
            val rlat = Math.round(g.latitude / 0.05) * 0.05
            val rlon = Math.round(g.longitude / 0.05) * 0.05
            prefs.edit().putString("zlat", "%.2f".format(Locale.US, rlat)).putString("zlon", "%.2f".format(Locale.US, rlon))
                .putString("zcountry", country()).apply()
            big.text = "Zona fijada"
            log("Zona de prueba: círculo de ${zoneRadiusM.toInt() / 1000} km (centro redondeado, no revela tu casa)")
            log("País del operador: ${country().ifEmpty { "(sin SIM)" }}")
        }
    }

    private fun checkLocation() {
        out.text = ""
        if (!locPermOk()) return
        val zlat = prefs.getString("zlat", null)?.toDouble()
        val zlon = prefs.getString("zlon", null)?.toDouble()
        if (zlat == null || zlon == null) { log("Primero fija una zona con el botón 4"); return }
        big.text = "Leyendo GPS y red…"
        fix(LocationManager.GPS_PROVIDER) { g ->
            fix(LocationManager.NETWORK_PROVIDER) { n -> safe { verdict(zlat, zlon, g, n) } }
        }
    }

    // Calcula el veredicto en el móvil. Devuelve (veredicto público, datos crudos privados con su sal).
    private fun computeLoc(zlat: Double, zlon: Double, g: Location?, n: Location?, show: Boolean): Pair<JSONObject, JSONObject> {
        val zc = prefs.getString("zcountry", "") ?: ""
        val c = country()
        val d = FloatArray(1)
        val checks = JSONObject()
        var ok = true
        var doubtful = false
        fun put(k: String, v: String) { checks.put(k, v); if (v == "NO") ok = false; if (v == "SIN DATO") doubtful = true }
        put("gps", if (g != null) "SI" else "NO")
        if (g != null) {
            Location.distanceBetween(zlat, zlon, g.latitude, g.longitude, d)
            put("gps_en_zona", if (d[0] <= zoneRadiusM) "SI" else "NO")
            if (show) log("Distancia al centro de la zona: ${d[0].toInt()} m (precisión GPS ±${g.accuracy.toInt()} m)")
            put("gps_no_simulado", if (!isMock(g)) "SI" else "NO")
        }
        if (n == null) put("red_coincide", "SIN DATO")
        else {
            put("red_no_simulada", if (!isMock(n)) "SI" else "NO")
            if (g != null) {
                Location.distanceBetween(g.latitude, g.longitude, n.latitude, n.longitude, d)
                val tol = maxOf(1_000f, 3 * (g.accuracy + n.accuracy))
                put("red_coincide", if (d[0] <= tol) "SI" else "NO")
                // Dos fuentes reales nunca coinciden al milímetro con la misma precisión: señal de suplantación.
                put("red_independiente", if (d[0] < 1f && g.accuracy == n.accuracy) "NO" else "SI")
                if (show) log("GPS frente a red: ${d[0].toInt()} m (tolerancia ${tol.toInt()} m, precisión red ±${n.accuracy.toInt()} m)")
            }
        }
        put("pais_operador", when { c.isEmpty() || zc.isEmpty() -> "SIN DATO"; c == zc -> "SI"; else -> "NO" })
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

    private fun zoneJson(zlat: Double, zlon: Double) =
        JSONObject().put("lat", zlat).put("lon", zlon).put("radio_m", zoneRadiusM).put("pais", prefs.getString("zcountry", "") ?: "")

    private fun verdict(zlat: Double, zlon: Double, g: Location?, n: Location?) {
        val (v0, priv) = computeLoc(zlat, zlon, g, n, true)
        File(dir(), "loc_raw_PRIVADO.json").writeText(priv.toString(1))
        val v = v0.put("v", 1).put("zona", zoneJson(zlat, zlon))
            .put("pubkey", b64(keystore().getCertificate(alias).publicKey.encoded)).toString(1)
        big.text = "Ubicación: ${v0.getString("resultado")}"
        withFingerprint("Sadaka: firmar veredicto de ubicación", v.toByteArray()) { sig ->
            File(dir(), "loc_verdict.json").writeText(v)
            File(dir(), "loc_sig.b64").writeText(b64(sig))
            log("Veredicto firmado. Guardado: loc_verdict.json, loc_sig.b64")
            log("Tus coordenadas NO se publican; solo su compromiso.")
        }
    }

    // Durante el reto el GPS y la red se mantienen encendidos: así hay señal cuando hace falta.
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

    // Veredicto con lo último que haya (GPS y red recientes). Espera como mucho 8 s; nunca se queda colgado.
    private fun locSnapshot(cb: (Pair<JSONObject, JSONObject>) -> Unit) {
        val zlat = prefs.getString("zlat", null)!!.toDouble()
        val zlon = prefs.getString("zlon", null)!!.toDouble()
        val t0 = SystemClock.elapsedRealtime()
        fun tick() {
            if ((fresh(lastGps) && fresh(lastNet)) || SystemClock.elapsedRealtime() - t0 > 8_000) {
                safe { cb(computeLoc(zlat, zlon, lastGps.takeIf { fresh(it) }, lastNet.takeIf { fresh(it) }, false)) }
            } else h.postDelayed({ tick() }, 250)
        }
        tick()
    }

    // ---------- 1. clave + atestación ----------
    private fun spec(challenge: ByteArray, strongBox: Boolean): KeyGenParameterSpec {
        val b = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256)
            .setAttestationChallenge(challenge)
            .setUserAuthenticationRequired(true)
            .setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG) // huella en CADA uso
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

    // ---------- 2. firma con huella ----------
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

    // ---------- 3. reto sincronizado ----------
    private var busy = false

    private fun startChallenge() {
        if (busy) return // evita dos retos a la vez si se pulsa dos veces
        busy = true
        out.text = ""
        if (keystore().getCertificate(alias) == null) { busy = false; log("ERROR: pulsa primero el botón 1"); return }
        if (prefs.getString("zlat", null) == null) { busy = false; log("ERROR: fija primero la zona con el botón 4"); return }
        val pt = payto.text.toString().trim()
        if (!(pt.contains("@") || pt.lowercase().startsWith("lno1"))) { busy = false; log("ERROR: escribe arriba tu Lightning address (nombre@dominio) u oferta BOLT12 (lno1…)"); return }
        prefs.edit().putString("payto", pt).apply()
        if (!locPermOk()) { busy = false; return }
        warmLocation(true)
        big.text = "Pidiendo bloque y hora…"
        Thread {
            try {
                val hash = URL("https://mempool.space/api/blocks/tip/hash").readText().trim()
                val height = URL("https://mempool.space/api/block/$hash").readText()
                    .let { JSONObject(it).getLong("height").toString() }
                val off = measureOffset()
                h.post { safe { offsetMs = off; onBlock(hash, height) } }
            } catch (e: Throwable) {
                h.post { busy = false; big.text = ""; log("ERROR de red: $e") }
            }
        }.start()
    }

    private fun onBlock(hash: String, height: String) {
        blockHash = hash; blockHeight = height
        val pub = keystore().getCertificate(alias).publicKey.encoded
        // Gestos: distintos para cada móvil (bloque + clave del chip), nunca dos iguales seguidos.
        val seed = sha256(hash.toByteArray() + pub)
        val g = mutableListOf<String>()
        var prev = (seed[0].toInt() and 0xff) % 3
        g.add(names[prev])
        for (k in 1 until 5) { prev = (prev + 1 + (seed[k].toInt() and 0xff) % 2) % 3; g.add(names[prev]) }
        gestures = g
        diags = List(5) { seed[8 + it].toInt() and 1 } // qué diagonal de círculos toca en cada gesto
        // Instante: siguiente minuto en punto según la hora de Roughtime, no la del móvil.
        instant = ((now() + 10_000) / 15_000 + 1) * 15_000 // siguiente cuarto de minuto, con 10 s de margen
        preStarted = false; preResult = null
        locStarted = false; locStart = null
        log("Bloque $height")
        log("Hash $hash")
        log("Desfase del reloj del móvil: ${-offsetMs / 1000.0} s")
        countdown()
    }

    private fun countdown() {
        val left = instant - now()
        // La ubicación de inicio se pide con tiempo (el GPS puede tardar).
        if (left <= 25_000 && !locStarted) {
            locStarted = true
            locSnapshot { locStart = it }
        }
        // La hora se sella 3 s antes del instante, para que la huella salga justo a tiempo.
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
        if (resps.size < 2) { fail("solo ${resps.size} servidores de hora respondieron"); return }
        rtPre = pre
        preHash = h32(*resps.toTypedArray())
        big.text = "¡Huella ahora!"
        withFingerprint("Sadaka: inicio del reto", "start|$blockHash|$instant|${hex(preHash)}".toByteArray()) { sig ->
            lateMs = now() - instant
            if (lateMs > 10_000) { busy = false; big.text = "Tarde (${lateMs / 1000} s). Repite."; return@withFingerprint }
            startSig = b64(sig)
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
        if (tAbs < slotBase) { say("Coge el móvil con las dos manos\nEmpieza en ${(slotBase - tAbs + 999) / 1000} s"); return }
        val idx = ((tAbs - slotBase) / slotMs).toInt()
        if (idx > step || idx >= gestures.size) { fail("no hiciste el gesto ${step + 1} en su ventana"); return }
        if (idx < step) { say("✓ Espera el siguiente"); return }
        if (shownSlot != idx) {
            shownSlot = idx; holdSince = 0
            target.diag = diags[idx]; target.active = true; target.invalidate()
        }
        say("${idx + 1}/${gestures.size}  Pulgares en los círculos\ne inclina: ${gestures[idx]}")
        val tilt = when (gestures[idx]) {
            "IZQUIERDA" -> x > 4.5f
            "DERECHA" -> x < -4.5f
            else -> y > 6f // DE PIE
        }
        if (!(tilt && target.held())) { holdSince = 0; return }
        if (holdSince == 0L) { holdSince = elapsed; return }
        if (elapsed - holdSince < 700) return
        events.put(JSONObject().put("slot", idx).put("gesture", gestures[idx]).put("t_ms", elapsed)
            .put("abs_ms", tAbs).put("touches", target.touches()))
        big.performHapticFeedback(HapticFeedbackConstants.CONFIRM)
        step++; holdSince = 0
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
        val zlat = prefs.getString("zlat", null)!!.toDouble()
        val zlon = prefs.getString("zlon", null)!!.toDouble()
        val ls = locStart ?: computeLoc(zlat, zlon, null, null, false)
        File(dir(), "loc_raw_PRIVADO_inicio.json").writeText(ls.second.toString(1))
        File(dir(), "loc_raw_PRIVADO_final.json").writeText(locEnd.second.toString(1))
        big.text = "¡Hecho! Huella final"
        val csv = samples.toString()
        val t = JSONObject()
            .put("v", 4)
            .put("cobro", prefs.getString("payto", "") ?: "")
            .put("zona", zoneJson(zlat, zlon))
            .put("loc_inicio", ls.first)
            .put("loc_final", locEnd.first)
            .put("slot_base_ms", slotBase)
            .put("slot_ms", slotMs)
            .put("diags", JSONArray(diags))
            .put("block_height", blockHeight)
            .put("block_hash", blockHash)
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
                        busy = false
                        warmLocation(false)
                        big.text = "Reto completado en ${durMs / 1000.0} s"
                        log("Llegaste ${lateMs / 1000.0} s después del instante")
                        log("Gestos completados: ${events.length()}")
                        log("Servidores de hora: ${responses(rtPre).size} antes, $n después")
                        log("Ubicación: ${ls.first.getString("resultado")} al inicio, ${locEnd.first.getString("resultado")} al final")
                        log("Guardado: transcript.json, end_sig.b64, samples.csv, rt_post.json")
                    }
                }
            }.start()
        }
    }
}

// Dos círculos en esquinas opuestas: hay que tocarlos a la vez (hace falta la otra mano).
class TargetView(ctx: Context) : View(ctx) {
    var diag = 0
    var active = false
        set(v) { field = v; if (v) shownAt = SystemClock.uptimeMillis() }
    private var shownAt = 0L
    private val pts = HashMap<Int, FloatArray>()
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
    // Exactamente dos dedos, cada uno en su círculo, y posados DESPUÉS de que aparecieran los círculos
    // (cierra la trampa de dejar conductores pegados en las esquinas).
    fun held() = active && width > 0 && pts.size == 2 &&
        centers().all { on(it) } && downAt.values.all { it >= shownAt }
    fun clear() { pts.clear(); downAt.clear(); invalidate() }
    fun touches(): org.json.JSONArray {
        val a = org.json.JSONArray()
        pts.values.forEach { a.put(org.json.JSONArray().put((it[0] / width * 1000).toInt()).put((it[1] / height * 1000).toInt())) }
        return a
    }

    override fun onTouchEvent(e: MotionEvent): Boolean {
        when (e.actionMasked) {
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> { pts.clear(); downAt.clear() }
            else -> {
                if (e.actionMasked == MotionEvent.ACTION_DOWN || e.actionMasked == MotionEvent.ACTION_POINTER_DOWN)
                    downAt[e.getPointerId(e.actionIndex)] = SystemClock.uptimeMillis()
                for (i in 0 until e.pointerCount) pts[e.getPointerId(i)] = floatArrayOf(e.getX(i), e.getY(i))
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
