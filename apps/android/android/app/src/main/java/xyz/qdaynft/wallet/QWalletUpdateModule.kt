package xyz.qdaynft.wallet

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import androidx.core.content.pm.PackageInfoCompat
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.uimanager.ViewManager
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * App updates without a store. JavaScript checks the signed update manifest; this module then
 *  - downloads the APK into the app's cache, hashing it while it streams, and deletes it on a SHA-256 mismatch;
 *  - before offering it, checks that it is this app, the promised version, and signed with this app's own key;
 *  - installs it through PackageInstaller (no system question on Android 12+), Android checking the signature again.
 */
class QWalletUpdateModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
  override fun getName() = "QWalletUpdate"

  private fun info(): PackageInfo =
    if (Build.VERSION.SDK_INT >= 33) ctx.packageManager.getPackageInfo(ctx.packageName, PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES.toLong()))
    else @Suppress("DEPRECATION") ctx.packageManager.getPackageInfo(ctx.packageName, PackageManager.GET_SIGNING_CERTIFICATES)

  private fun archive(path: String): PackageInfo? =
    if (Build.VERSION.SDK_INT >= 33) ctx.packageManager.getPackageArchiveInfo(path, PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES.toLong()))
    else @Suppress("DEPRECATION") ctx.packageManager.getPackageArchiveInfo(path, PackageManager.GET_SIGNING_CERTIFICATES)

  private fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }
  private fun certs(p: PackageInfo?): Set<String>? {
    val s = p?.signingInfo ?: return null
    val list = if (s.hasMultipleSigners()) s.apkContentsSigners else s.signingCertificateHistory
    return list?.map { hex(MessageDigest.getInstance("SHA-256").digest(it.toByteArray())) }?.toSet()
  }
  private val dir get() = File(ctx.cacheDir, "updates")

  @ReactMethod
  fun appVersion(promise: Promise) {
    try {
      val p = info()
      val m = Arguments.createMap()
      m.putString("name", p.versionName ?: "")
      m.putDouble("code", PackageInfoCompat.getLongVersionCode(p).toDouble())
      promise.resolve(m)
    } catch (e: Exception) {
      promise.reject("E_VERSION", e.message, e)
    }
  }

  /** Downloads `url` into the cache and returns the file path once it matches `sha256`, this app's package,
   *  `versionCode` and this app's signing key. Anything else deletes the file and fails. */
  @ReactMethod
  fun download(url: String, sha256: String, versionCode: Double, promise: Promise) {
    Thread {
      val out = File(dir, "update.apk")
      try {
        require(url.startsWith("https://") || url.startsWith("http://localhost:") || url.startsWith("http://127.0.0.1:")) { "Only https links" }
        dir.mkdirs()
        dir.listFiles()?.forEach { it.delete() }
        val conn = URL(url).openConnection() as HttpURLConnection
        conn.connectTimeout = 15_000
        conn.readTimeout = 30_000
        if (conn.responseCode !in 200..299) throw IllegalStateException("HTTP ${conn.responseCode}")
        val md = MessageDigest.getInstance("SHA-256")
        conn.inputStream.use { input ->
          FileOutputStream(out).use { o ->
            val buf = ByteArray(64 * 1024)
            while (true) {
              val n = input.read(buf)
              if (n < 0) break
              md.update(buf, 0, n)
              o.write(buf, 0, n)
            }
          }
        }
        if (!hex(md.digest()).equals(sha256, ignoreCase = true)) throw IllegalStateException("E_HASH")
        val a = archive(out.absolutePath) ?: throw IllegalStateException("E_APK")
        if (a.packageName != ctx.packageName) throw IllegalStateException("E_PACKAGE")
        if (PackageInfoCompat.getLongVersionCode(a) != versionCode.toLong()) throw IllegalStateException("E_VERSION")
        val mine = certs(info())
        val theirs = certs(a)
        // Android's installer refuses a different key anyway; this says so before the user is asked
        if (mine != null && theirs != null && mine.intersect(theirs).isEmpty()) throw IllegalStateException("E_SIGNER")
        promise.resolve(out.absolutePath)
      } catch (e: Exception) {
        out.delete()
        promise.reject("E_DOWNLOAD", e.message ?: e.toString(), e)
      }
    }.start()
  }

  /** Android 8+: the user allows "install from this source" once per app. */
  @ReactMethod
  fun canInstall(promise: Promise) {
    promise.resolve(if (Build.VERSION.SDK_INT >= 26) ctx.packageManager.canRequestPackageInstalls() else true)
  }

  @ReactMethod
  fun openInstallSettings(promise: Promise) {
    try {
      val i = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + ctx.packageName)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      ctx.startActivity(i)
      promise.resolve(null)
    } catch (e: Exception) {
      promise.reject("E_SETTINGS", e.message, e)
    }
  }

  /**
   * Installs a file `download` produced. Through PackageInstaller with "no user action" (Android 12+), so the
   * wallet updates itself without Android's "Update this app?" question once installs from it are allowed.
   * Where Android still wants a confirmation it shows its own screen (UpdateStatusReceiver). When the update
   * goes in, Android closes the running app; it opens as the new version next time.
   */
  @ReactMethod
  fun install(path: String, promise: Promise) {
    val f = File(path)
    try {
      require(f.exists() && f.parentFile?.canonicalPath == dir.canonicalPath) { "Not a downloaded update" }
      val installer = ctx.packageManager.packageInstaller
      val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
      params.setAppPackageName(ctx.packageName)
      if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
      val id = installer.createSession(params)
      installer.openSession(id).use { s ->
        s.openWrite("base.apk", 0, f.length()).use { out ->
          f.inputStream().use { it.copyTo(out, 64 * 1024) }
          s.fsync(out)
        }
        val intent = Intent(ctx, UpdateStatusReceiver::class.java).setPackage(ctx.packageName)
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
        UpdateStatusReceiver.last = "installing"
        s.commit(PendingIntent.getBroadcast(ctx, id, intent, flags).intentSender)
      }
      promise.resolve("session")
    } catch (e: Exception) {
      // a phone without sessions for us: Android's installer screen as before
      try {
        openInstaller(f)
        promise.resolve("screen")
      } catch (e2: Exception) {
        promise.reject("E_INSTALL", e2.message, e2)
      }
    }
  }

  /** What the last install reported: installing, confirm, done or failed:<reason>. */
  @ReactMethod
  fun installStatus(promise: Promise) {
    promise.resolve(UpdateStatusReceiver.last)
  }

  private fun openInstaller(f: File) {
    require(f.exists() && f.parentFile?.canonicalPath == dir.canonicalPath) { "Not a downloaded update" }
    val uri = FileProvider.getUriForFile(ctx, ctx.packageName + ".updates", f)
    val i = Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
    ctx.startActivity(i)
  }
}

/** PackageInstaller's answer for an update session. If Android wants the user to confirm, its screen opens
 *  (the wallet is in the foreground: the user just pressed "Update"). Not exported: only the system calls it
 *  through the session's own PendingIntent. */
class UpdateStatusReceiver : BroadcastReceiver() {
  companion object {
    @Volatile var last: String = ""
  }

  override fun onReceive(context: Context, intent: Intent) {
    when (val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
      PackageInstaller.STATUS_PENDING_USER_ACTION -> {
        last = "confirm"
        val confirm: Intent? =
          if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
          else @Suppress("DEPRECATION") intent.getParcelableExtra(Intent.EXTRA_INTENT)
        confirm?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)?.let { context.startActivity(it) }
      }
      PackageInstaller.STATUS_SUCCESS -> last = "done"
      else -> last = "failed:" + (intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: status.toString())
    }
  }
}

class QWalletUpdatePackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> = listOf(QWalletUpdateModule(reactContext))
  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}

/** Shares only the cache's updates/ folder with Android's installer. Own class: Expo has a FileProvider too. */
class UpdateFileProvider : FileProvider()
