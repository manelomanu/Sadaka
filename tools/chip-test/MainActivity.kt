package org.sadaka.chiptest

import android.app.Activity
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.hardware.biometrics.BiometricManager
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONObject
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.SecureRandom
import java.security.spec.ECGenParameterSpec

// Sadaka · prueba del chip. Solo comprueba si el móvil tiene el chip de seguridad con atestación.
// No envía nada por su cuenta: el voluntario decide si comparte el resultado (modelo + certificado del chip).
class MainActivity : Activity() {
    private lateinit var out: TextView
    private var resultJson: String? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(40, 120, 40, 40) }
        val title = TextView(this).apply {
            textSize = 16f
            text = "Sadaka · prueba del chip\n\nComprueba si tu móvil tiene el chip de seguridad que necesita Sadaka. " +
                "No se envía nada solo: tú decides si compartes el resultado. No incluye tu ubicación ni datos personales, " +
                "solo el modelo del móvil y el certificado del chip.\n"
        }
        val run = Button(this).apply { text = "1. Probar mi móvil" }
        val share = Button(this).apply { text = "2. Enviar resultado"; isEnabled = false }
        out = TextView(this).apply { textSize = 14f; setTextIsSelectable(true) }
        root.addView(title); root.addView(run); root.addView(share)
        root.addView(ScrollView(this).apply { addView(out) })
        setContentView(root)
        run.setOnClickListener {
            try { probe() } catch (e: Throwable) { out.append("\nERROR: $e") }
            share.isEnabled = resultJson != null
        }
        share.setOnClickListener {
            try { shareResult() } catch (e: Throwable) { out.append("\nERROR al enviar: $e") }
        }
    }

    private fun pem(der: ByteArray) =
        "-----BEGIN CERTIFICATE-----\n" + Base64.encodeToString(der, Base64.DEFAULT) + "-----END CERTIFICATE-----\n"

    private fun probe() {
        out.text = ""
        val r = JSONObject().put("app", "sadaka-chiptest").put("v", 1)
            .put("fabricante", Build.MANUFACTURER).put("modelo", Build.MODEL).put("dispositivo", Build.DEVICE)
            .put("android", Build.VERSION.RELEASE).put("sdk", Build.VERSION.SDK_INT).put("parche", Build.VERSION.SECURITY_PATCH)
        val sbFeature = packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)
        val bio = getSystemService(BiometricManager::class.java).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG)
        val bioTxt = when (bio) {
            BiometricManager.BIOMETRIC_SUCCESS -> "SI"
            BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> "SIN HUELLA REGISTRADA"
            BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE -> "NO TIENE"
            else -> "NO DISPONIBLE ($bio)"
        }
        r.put("strongbox_anunciado", sbFeature).put("huella_fuerte", bioTxt)
        val withBio = bio == BiometricManager.BIOMETRIC_SUCCESS
        val challenge = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        var where = "ninguno"
        var err = ""
        for (sb in listOf(true, false)) {
            if (sb && !sbFeature) continue
            try {
                ks.deleteEntry("chiptest")
                val bld = KeyGenParameterSpec.Builder("chiptest", KeyProperties.PURPOSE_SIGN)
                    .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                    .setDigests(KeyProperties.DIGEST_SHA256)
                    .setAttestationChallenge(challenge)
                if (withBio) bld.setUserAuthenticationRequired(true)
                    .setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
                if (sb) bld.setIsStrongBoxBacked(true)
                KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
                    .apply { initialize(bld.build()) }.generateKeyPair()
                where = if (sb) "StrongBox" else "TEE"
                break
            } catch (e: Exception) { err += "${if (sb) "StrongBox" else "TEE"}: $e\n" }
        }
        val chain = if (where != "ninguno") ks.getCertificateChain("chiptest") else null
        r.put("clave_en", where).put("clave_con_huella", withBio && where != "ninguno").put("errores", err)
            .put("certificados", chain?.size ?: 0)
            .put("reto_b64", Base64.encodeToString(challenge, Base64.NO_WRAP))
        if (chain != null) r.put("cadena_pem", chain.joinToString("") { pem(it.encoded) })
        resultJson = r.toString(1)
        out.append("Móvil: ${Build.MANUFACTURER} ${Build.MODEL} (Android ${Build.VERSION.RELEASE})\n")
        out.append("Chip de seguridad separado (StrongBox): ${if (sbFeature) "SI" else "NO"}\n")
        out.append("Huella: $bioTxt\n")
        out.append("Clave creada en: $where\n")
        out.append("Certificados del chip: ${chain?.size ?: 0}\n")
        if (err.isNotEmpty()) out.append("\nDetalles técnicos:\n$err")
        out.append("\nAhora pulsa \"2. Enviar resultado\" y mándalo por Telegram. ¡Gracias!")
    }

    private fun shareResult() {
        val txt = resultJson ?: return
        val name = ("sadaka-chip-${Build.MANUFACTURER}-${Build.MODEL}-${System.currentTimeMillis() / 1000}.json")
            .replace(Regex("[^A-Za-z0-9._-]"), "_")
        val cv = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, "application/json")
            put(MediaStore.MediaColumns.RELATIVE_PATH, "Download/")
        }
        val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv)
            ?: throw IllegalStateException("no se pudo guardar el archivo")
        contentResolver.openOutputStream(uri)!!.use { it.write(txt.toByteArray()) }
        val send = Intent(Intent.ACTION_SEND).apply {
            type = "application/json"
            putExtra(Intent.EXTRA_STREAM, uri)
            putExtra(Intent.EXTRA_TEXT, "Prueba del chip de Sadaka: ${Build.MANUFACTURER} ${Build.MODEL}")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        startActivity(Intent.createChooser(send, "Enviar resultado"))
        out.append("\n\nGuardado también en Descargas: $name")
    }
}
