plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.orbeai.android"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.orbeai.android"
        minSdk = 26
        targetSdk = 35
        versionCode = 250
        versionName = "2.5.0"
    }

    signingConfigs {
        create("release") {
            val ksPath = System.getenv("ORBE_KEYSTORE_PATH")
            if (!ksPath.isNullOrBlank() && file(ksPath).exists()) {
                storeFile = file(ksPath)
                storePassword = System.getenv("ORBE_KEYSTORE_PASSWORD") ?: ""
                keyAlias = System.getenv("ORBE_KEY_ALIAS") ?: "orbeai"
                keyPassword = System.getenv("ORBE_KEY_PASSWORD") ?: storePassword
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            val ksPath = System.getenv("ORBE_KEYSTORE_PATH")
            signingConfig = if (!ksPath.isNullOrBlank() && file(ksPath).exists()) {
                signingConfigs.getByName("release")
            } else {
                signingConfigs.getByName("debug")
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
}
