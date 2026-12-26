package com.sketchor.app

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.print.PrintAttributes
import android.print.PrintManager
import android.provider.OpenableColumns
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import kotlin.concurrent.thread

/**
 * The Android half of apps/web/src/android/androidBridge.ts, exposed to the page
 * as `window.SketchorAndroid`: files arriving from "Open with" / "Share",
 * saving through the system's "Save to..." dialog, and printing.
 */
class MainActivity : TauriActivity() {
  private var webView: WebView? = null
  private val opened = mutableListOf<JSONObject>()
  private var pendingSave: Pair<String, ByteArray>? = null

  private val createDocument =
    registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
      val (id, bytes) = pendingSave ?: return@registerForActivityResult
      pendingSave = null
      val uri = if (result.resultCode == RESULT_OK) result.data?.data else null
      if (uri == null) {
        reportSaved(id, null)
      } else {
        thread {
          val name = try {
            // "wt": truncate, or overwriting a longer file leaves its tail behind.
            contentResolver.openOutputStream(uri, "wt")!!.use { it.write(bytes) }
            displayName(uri) ?: "file"
          } catch (e: Exception) {
            toast("Could not save: ${e.message}")
            null
          }
          reportSaved(id, name)
        }
      }
    }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // Android 15+ draws apps under the status and navigation bars; keep the page clear of them
    // (and of the keyboard).
    ViewCompat.setOnApplyWindowInsetsListener(findViewById(android.R.id.content)) { view, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or
          WindowInsetsCompat.Type.displayCutout() or
          WindowInsetsCompat.Type.ime()
      )
      view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      WindowInsetsCompat.CONSUMED
    }
    // A recreated activity gets its old intent again; that file was already opened.
    if (savedInstanceState == null) receive(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    receive(intent)
  }

  override fun onWebViewCreate(webView: WebView) {
    this.webView = webView
    webView.addJavascriptInterface(Bridge(), "SketchorAndroid")
    // Back would otherwise finish the activity and drop unsaved drawings.
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        // View mode closes its open panel or measurement first (viewer/viewerBack.ts).
        webView.evaluateJavascript("window.__sketchorBack?.() === true") { handled ->
          if (handled != "true") moveTaskToBack(true)
        }
      }
    })
  }

  inner class Bridge {
    @JavascriptInterface
    fun takeOpenedFiles(): String = synchronized(opened) {
      JSONArray(opened).toString().also { opened.clear() }
    }

    /** `window.print()` does nothing in a WebView; this opens the system print dialog. */
    @JavascriptInterface
    fun print(jobName: String) {
      runOnUiThread {
        val view = webView ?: return@runOnUiThread
        try {
          val manager = getSystemService(Context.PRINT_SERVICE) as PrintManager
          manager.print(jobName, view.createPrintDocumentAdapter(jobName), PrintAttributes.Builder().build())
        } catch (e: Exception) {
          toast("Could not print: ${e.message}")
        }
      }
    }

    @JavascriptInterface
    fun saveFile(id: String, name: String, mime: String, base64: String) {
      val bytes = Base64.decode(base64, Base64.DEFAULT)
      runOnUiThread {
        pendingSave?.let { reportSaved(it.first, null) }
        pendingSave = id to bytes
        val pick = Intent(Intent.ACTION_CREATE_DOCUMENT)
          .addCategory(Intent.CATEGORY_OPENABLE)
          // A specific type makes some pickers append their own extension to "part.dxf".
          .setType("application/octet-stream")
          .putExtra(Intent.EXTRA_TITLE, name)
        try {
          createDocument.launch(pick)
        } catch (e: Exception) {
          pendingSave = null
          toast("No app can save files on this device")
          reportSaved(id, null)
        }
      }
    }
  }

  @Suppress("DEPRECATION")
  private fun receive(intent: Intent?) {
    val uris: List<Uri> = when (intent?.action) {
      Intent.ACTION_VIEW -> listOfNotNull(intent.data)
      Intent.ACTION_SEND -> listOfNotNull(intent.getParcelableExtra(Intent.EXTRA_STREAM) as Uri?)
      Intent.ACTION_SEND_MULTIPLE ->
        intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM).orEmpty()
      else -> emptyList()
    }
    // Only content:// - a file:// path from another app could name our own private files.
    val content = uris.filter { it.scheme == "content" }.take(8)
    if (content.isEmpty()) return
    thread {
      content.forEachIndexed { i, uri ->
        try {
          // The provider chooses the name: keep only its last segment.
          val name = File(displayName(uri) ?: uri.lastPathSegment ?: "drawing").name
          val dir = File(cacheDir, "opened/${System.currentTimeMillis()}-$i")
          dir.mkdirs()
          val file = File(dir, name)
          contentResolver.openInputStream(uri)!!.use { input ->
            file.outputStream().use { input.copyTo(it) }
          }
          synchronized(opened) {
            opened.add(JSONObject().put("name", name).put("path", file.absolutePath))
          }
        } catch (e: Exception) {
          toast("Could not open the file: ${e.message}")
        }
      }
      // If the page is not loaded yet, it asks for the files itself when it is.
      runOnUiThread {
        webView?.evaluateJavascript("window.dispatchEvent(new Event('sketchor-open'))", null)
      }
    }
  }

  private fun displayName(uri: Uri): String? = try {
    contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
      if (it.moveToFirst()) it.getString(0) else null
    }
  } catch (e: Exception) {
    null
  }

  private fun reportSaved(id: String, name: String?) {
    val args = "${JSONObject.quote(id)}, ${name?.let { JSONObject.quote(it) } ?: "null"}"
    runOnUiThread { webView?.evaluateJavascript("window.__sketchorSaved?.($args)", null) }
  }

  private fun toast(message: String) {
    runOnUiThread { Toast.makeText(this, message, Toast.LENGTH_LONG).show() }
  }
}
