import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.ksp)
    alias(libs.plugins.roborazzi)
}

// Release signing comes from keystore.properties next to settings.gradle.kts (local, never
// committed) or from environment variables (CI secrets). Every version must be signed with the
// same key, or Android refuses to install it as an update. Without a key, release builds fall
// back to the debug key so the APK still installs.
val keystoreProps = Properties().apply {
    val f = rootProject.file("keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}
fun signingValue(key: String, env: String): String? = keystoreProps.getProperty(key) ?: System.getenv(env)
val releaseStore = signingValue("storeFile", "WMEG_STORE_FILE")

// The version: set by the release workflow (-PappVersion=1.2.0), else this default. The version code
// Android compares is worked out from it (1.2.3 → 10203), so a higher version always installs over
// a lower one. Raise the default when you change the app, and add a line to CHANGELOG.md.
val appVersion = (findProperty("appVersion") as String?)?.removePrefix("v") ?: "1.1.0"
val appVersionCode = appVersion.split('.').let { p ->
    require(p.size == 3 && p.all { it.toIntOrNull() in 0..99 }) { "appVersion must look like 1.2.3, each part 0-99: $appVersion" }
    p[0].toInt() * 10000 + p[1].toInt() * 100 + p[2].toInt()
}

android {
    namespace = "app.wheremyeurosgo"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }

    defaultConfig {
        applicationId = "app.wheremyeurosgo"
        minSdk = 26
        targetSdk = 36
        versionCode = appVersionCode
        versionName = appVersion
        // Where the app looks for new versions: the GitHub releases of this repository.
        buildConfigField("String", "UPDATE_REPO", "\"AniBrez/Desaf-oDiarioEstad-sticas\"")
        buildConfigField("String", "UPDATE_TAG_PREFIX", "\"money-tracker-v\"")
    }

    signingConfigs {
        create("release") {
            if (releaseStore != null) {
                storeFile = rootProject.file(releaseStore)
                storePassword = signingValue("storePassword", "WMEG_STORE_PASSWORD")
                keyAlias = signingValue("keyAlias", "WMEG_KEY_ALIAS")
                keyPassword = signingValue("keyPassword", "WMEG_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = if (releaseStore != null) signingConfigs.getByName("release") else signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    testOptions {
        unitTests.isIncludeAndroidResources = true
    }
}

ksp {
    arg("room.schemaLocation", "$projectDir/schemas")
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.navigation.compose)
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.ui.tooling.preview)
    implementation(libs.compose.material3)
    implementation(libs.compose.material.icons)
    implementation(libs.room.runtime)
    implementation(libs.room.ktx)
    ksp(libs.room.compiler)

    debugImplementation(libs.compose.ui.tooling)
    debugImplementation(libs.compose.ui.test.manifest)

    testImplementation(libs.junit)
    testImplementation(libs.robolectric)
    testImplementation(platform(libs.compose.bom))
    testImplementation(libs.compose.ui.test.junit4)
    testImplementation(libs.roborazzi)
    testImplementation(libs.roborazzi.compose)
    testImplementation(libs.roborazzi.junit.rule)
}
