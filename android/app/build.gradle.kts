plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.android")
}

android {
  namespace = "home.familytv.tv"
  compileSdk = 36

  defaultConfig {
    applicationId = "home.familytv.tv"
    minSdk = 23          // Sony's 2020 Android TVs run Android 9 (API 28); this leaves room for older ones
    targetSdk = 36
    versionCode = 3
    versionName = "1.1.1"
  }
  buildTypes {
    release {
      isMinifyEnabled = false
      // Signed with the debug key so it installs over adb. A household app, not a store release.
      signingConfig = signingConfigs.getByName("debug")
    }
  }
  buildFeatures { buildConfig = true }
  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }
}

kotlin { compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) } }
