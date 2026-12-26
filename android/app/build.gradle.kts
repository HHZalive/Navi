import org.gradle.api.tasks.Sync

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
}

// 单一源码真相：构建时把仓库根 src/renderer 同步进生成的 assets/web，不在仓库里保留第二份渲染层副本。
val syncRendererAssets by tasks.registering(Sync::class) {
    from(rootProject.file("../src/renderer"))
    into(layout.buildDirectory.dir("generated/naviWebAssets/web"))
}

val keystorePath: String? = System.getenv("NAVI_KEYSTORE_PATH")?.takeIf { it.isNotBlank() }

android {
    namespace = "com.navi.assistant"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.navi.assistant"
        minSdk = 26
        targetSdk = 35
        // 与根 package.json 的 1.3.15 同步：major*10000 + minor*100 + patch。
        versionCode = 10315
        versionName = "1.3.15"
    }

    signingConfigs {
        if (keystorePath != null) {
            create("release") {
                storeFile = file(keystorePath)
                storePassword = System.getenv("NAVI_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("NAVI_KEY_ALIAS") ?: "navi"
                keyPassword = System.getenv("NAVI_KEY_PASSWORD") ?: System.getenv("NAVI_KEYSTORE_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            if (keystorePath != null) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
        debug {
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        buildConfig = true
    }
    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
    testOptions {
        unitTests.isReturnDefaultValues = true
    }
    sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("generated/naviWebAssets"))
}

tasks.named("preBuild") {
    dependsOn(syncRendererAssets)
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.webkit)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.okhttp)
    implementation(libs.okhttp.sse)
    implementation(libs.mlkit.text.recognition)
    implementation(libs.mlkit.text.recognition.chinese)
    implementation(libs.mlkit.text.recognition.japanese)

    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
    // JVM 单元测试使用真实的 org.json 实现（Android 单元测试里的 org.json 只是抛异常的桩）。
    testImplementation("org.json:json:20231013")
}