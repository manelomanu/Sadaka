import java.util.Properties

// Release signing. The keystore and its passwords live in keystore.properties (git-ignored,
// never committed); the signing key itself is kept outside the project. Without that file the
// project still builds (debug), it just cannot produce a release APK that donors accept.
val keystorePropsFile = rootProject.file("keystore.properties")
val keystoreProps = Properties().apply { if (keystorePropsFile.exists()) keystorePropsFile.inputStream().use { load(it) } }

plugins {
    alias(libs.plugins.android.application)
}

android {
    namespace = "org.sadaka.probe"
    compileSdk {
        version = release(37)
    }

    // --- What makes the build reproducible (see reproducible/README.md) ---------------------
    // Two things AGP puts in the APK change with WHO builds it, not with the code:
    //  - the dependency blob, which also tells Google what libraries the app uses;
    //  - the version-control stamp (the commit the build came from).
    // Both are off, so that the same source gives the same APK on anybody's machine.
    dependenciesInfo {
        includeInApk = false
        includeInBundle = false
    }

    defaultConfig {
        applicationId = "org.sadaka.probe"
        minSdk = 30
        targetSdk = 37
        // The chip attests this number; donors require at least APP_MIN_VERSION (tools/registro/common.mjs).
        versionCode = 6
        versionName = "6.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    signingConfigs {
        if (keystorePropsFile.exists()) {
            create("release") {
                storeFile = file(keystoreProps.getProperty("storeFile"))
                storePassword = keystoreProps.getProperty("storePassword")
                keyAlias = keystoreProps.getProperty("keyAlias")
                keyPassword = keystoreProps.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            if (keystorePropsFile.exists()) signingConfig = signingConfigs.getByName("release")
            vcsInfo { include = false } // no commit stamped into the APK: see dependenciesInfo above
            // R8 optimization is OFF: the experimental AGP 9 "optimization" mode produced invalid
            // bytecode (IllegalAccessError in androidx startup) on the pilot device. The prototype
            // does not need shrinking. If it is turned on later, use proper keep rules and test on
            // a device, not this mode.
            optimization {
                enable = false
            }
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
}

dependencies {
    implementation(libs.androidx.activity.ktx)
    implementation(libs.androidx.appcompat)
    implementation(libs.androidx.constraintlayout)
    implementation(libs.androidx.core.ktx)
    implementation(libs.material)
    testImplementation(libs.junit)
    androidTestImplementation(libs.androidx.espresso.core)
    androidTestImplementation(libs.androidx.junit)
}
