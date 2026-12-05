plugins {
    alias(libs.plugins.android.application)
}

android {
    namespace = "org.sadaka.probe"
    compileSdk {
        version = release(37)
    }

    defaultConfig {
        applicationId = "org.sadaka.probe"
        minSdk = 30
        targetSdk = 37
        // The chip attests this number; donors require at least APP_MIN_VERSION (tools/registro/common.mjs).
        versionCode = 3
        versionName = "3.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    buildTypes {
        release {
            optimization {
                enable = true
                packageScope = setOf("androidx.**", "kotlin.**", "kotlinx.**")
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
