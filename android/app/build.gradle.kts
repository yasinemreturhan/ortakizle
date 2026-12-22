import java.util.Properties

plugins { id("com.android.application") }

abstract class CopyWeb : DefaultTask() {
    @get:InputDirectory @get:PathSensitive(PathSensitivity.RELATIVE) abstract val web: DirectoryProperty
    @get:InputDirectory @get:PathSensitive(PathSensitivity.RELATIVE) abstract val home: DirectoryProperty
    @get:OutputDirectory abstract val out: DirectoryProperty
    @TaskAction fun run() {
        val target = out.get().asFile
        target.deleteRecursively()
        web.get().asFile.copyRecursively(target.resolve("web"))
        home.get().asFile.copyRecursively(target.resolve("home"))
    }
}

val keys: File? = listOf(rootProject.file("key.properties"), File(System.getProperty("user.home"), ".android-keys/ortakizle/key.properties")).firstOrNull { it.exists() }

android {
    namespace = "com.yasinemreturhan.ortakizle"
    compileSdk = 36
    defaultConfig {
        applicationId = "com.yasinemreturhan.ortakizle"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "2.0.0"
    }
    signingConfigs {
        if (keys != null) create("release") {
            val p = Properties().also { props -> keys.reader().use { r -> props.load(r) } }
            storeFile = keys.parentFile.resolve(p.getProperty("storeFile"))
            storePassword = p.getProperty("storePassword")
            keyAlias = p.getProperty("keyAlias")
            keyPassword = p.getProperty("keyPassword")
        }
    }
    buildTypes {
        release {
            signingConfig = signingConfigs.findByName("release")
            isMinifyEnabled = false
            ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a") }
        }
        debug { ndk { abiFilters += "x86_64" } }
    }
    buildFeatures { buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    // cloudflared ve ffmpeg ayrı süreç olarak çalıştırılır; bunun için diske açılmaları gerekir.
    packaging {
        jniLibs { useLegacyPackaging = true; keepDebugSymbols += "**/*.so" }
        resources { excludes += listOf("META-INF/INDEX.LIST", "META-INF/io.netty.versions.properties", "META-INF/{AL2.0,LGPL2.1}") }
    }
    lint { checkReleaseBuilds = false }
}

val copyWeb = tasks.register<CopyWeb>("copyWeb") {
    web.set(rootProject.layout.projectDirectory.dir("../web"))
    home.set(rootProject.layout.projectDirectory.dir("../home"))
}
androidComponents.onVariants { it.sources.assets?.addGeneratedSourceDirectory(copyWeb, CopyWeb::out) }

dependencies {
    implementation("androidx.activity:activity-ktx:1.13.0")
    implementation("androidx.webkit:webkit:1.15.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    implementation("io.ktor:ktor-server-cio:3.4.0")
    implementation("io.ktor:ktor-server-websockets:3.4.0")
    implementation("org.slf4j:slf4j-nop:2.0.17")
}
