package home.familytv.tv

import android.annotation.SuppressLint
import android.app.Activity
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Typeface
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.window.OnBackInvokedDispatcher
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

/**
 * Family TV for Android: the family page from the Mac, full screen.
 *
 * On a TV (no touch screen) the page runs its TV mode (public/tv.js) and this app hands it the remote's Back and
 * media keys. On a phone or tablet it is the ordinary touch page, in its own window instead of a browser tab.
 *
 * Phones and TVs can't look up "home.local", and the Mac's address can change, so the app finds Family TV itself,
 * over the home Wi-Fi or Ethernet only: the address that worked last time first, then every address on that
 * network (Family TV answers on port 15230 through Home Toolbox).
 */
class MainActivity : Activity() {

  private val port = 15230
  private val main = Handler(Looper.getMainLooper())
  private val prefs by lazy { getSharedPreferences("familytv", MODE_PRIVATE) }
  private val connectivity by lazy { getSystemService(ConnectivityManager::class.java) }
  private val isTv by lazy {
    packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK) ||
      !packageManager.hasSystemFeature(PackageManager.FEATURE_TOUCHSCREEN)
  }

  private lateinit var root: FrameLayout       // everything, edge to edge (a full-screen video goes here)
  private lateinit var page: FrameLayout       // the page and the cover
  private lateinit var web: WebView
  private lateinit var cover: LinearLayout
  private lateinit var message: TextView
  private lateinit var retry: Button
  private lateinit var typeIt: Button
  private lateinit var address: EditText

  private var base: String? = null             // e.g. http://10.0.0.90:15230
  private var searching = false
  private var fullView: View? = null
  private var fullDone: WebChromeClient.CustomViewCallback? = null
  private val autoRetry = Runnable { if (cover.visibility == View.VISIBLE && !searching) find() }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    // Only test builds can be inspected from the Mac (chrome://inspect); the installed one can't.
    WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
    root = FrameLayout(this).apply { setBackgroundColor(Color.BLACK) }
    page = FrameLayout(this)
    web = makeWeb()
    page.addView(web, FrameLayout.LayoutParams(MATCH, MATCH))
    cover = makeCover()
    page.addView(cover, FrameLayout.LayoutParams(MATCH, MATCH))
    root.addView(page, FrameLayout.LayoutParams(MATCH, MATCH))
    setContentView(root)
    keepClearOfSystemBars()
    // Android 13+ hands Back to the app this way (and, from Android 16, only this way).
    if (Build.VERSION.SDK_INT >= 33) {
      onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) { back() }
    }
    find()
  }

  // The page keeps itself clear of the bars (its CSS reads env(safe-area-inset-*), which the WebView fills in);
  // padding it here as well left a double gap above the top bar. Only the app's own cover screen is padded.
  private fun keepClearOfSystemBars() {
    if (Build.VERSION.SDK_INT < 30) return
    cover.setOnApplyWindowInsetsListener { v, insets ->
      val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
      val ime = insets.getInsets(WindowInsets.Type.ime())
      v.setPadding(dp(32) + bars.left, dp(32) + bars.top, dp(32) + bars.right, dp(32) + maxOf(bars.bottom, ime.bottom))
      insets
    }
  }

  // ---------- finding Family TV on the home network ----------

  /** The home networks this device is on: Wi-Fi and Ethernet, with the first three parts of each IPv4 address. */
  private fun homeNetworks(): List<Pair<Network, String>> = connectivity.allNetworks.mapNotNull { net ->
    val caps = connectivity.getNetworkCapabilities(net) ?: return@mapNotNull null
    if (!caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) && !caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) return@mapNotNull null
    val v4 = connectivity.getLinkProperties(net)?.linkAddresses?.map { it.address }
      ?.filterIsInstance<Inet4Address>()?.firstOrNull { it.isSiteLocalAddress } ?: return@mapNotNull null
    net to v4.hostAddress!!.substringBeforeLast('.')
  }

  private fun find() {
    if (searching) return
    searching = true
    main.removeCallbacks(autoRetry)
    showCover("Looking for Family TV on the home network…", buttons = false)
    val saved = prefs.getString("base", null)
    thread(name = "find") {
      val nets = homeNetworks()
      val found: Pair<Network, String>? =
        if (nets.isEmpty()) null
        else nets.firstNotNullOfOrNull { (net, _) -> saved?.takeIf { answers(it, net) }?.let { net to it } } ?: scan(nets)
      main.post {
        searching = false
        when {
          found != null -> open(found.second, found.first)
          nets.isEmpty() -> showCover("This ${if (isTv) "TV" else "device"} isn't on the home Wi-Fi.\nConnect it, then try again.", buttons = true)
          else -> showCover("Family TV isn't answering.\nCheck that the Mac is awake and this ${if (isTv) "TV" else "device"} is on the home Wi-Fi.", buttons = true)
        }
        if (found == null) main.postDelayed(autoRetry, 20_000)
      }
    }
  }

  /** Does Family TV answer at this address? Its library is a small JSON object with "shelves". */
  private fun answers(base: String, net: Network?, connectMs: Int = 1500): Boolean = try {
    val url = URL("$base/api/library")
    val c = (net?.openConnection(url) ?: url.openConnection()) as HttpURLConnection
    c.connectTimeout = connectMs
    c.readTimeout = 4000
    c.setRequestProperty("Accept", "application/json")
    try {
      c.responseCode == 200 && c.inputStream.bufferedReader().use { r ->
        val head = CharArray(4096)
        val n = r.read(head)
        n > 0 && String(head, 0, n).let { it.trimStart().startsWith("{") && it.contains("\"shelves\"") }
      }
    } finally { c.disconnect() }
  } catch (e: Exception) { false }

  /** Every address on each home network (a /24), all at once; the first that answers wins. */
  private fun scan(nets: List<Pair<Network, String>>): Pair<Network, String>? {
    val pool = Executors.newFixedThreadPool(64)
    val winner = AtomicReference<Pair<Network, String>?>(null)
    try {
      val jobs = nets.flatMap { (net, prefix) -> (1..254).map { net to "http://$prefix.$it:$port" } }.map { (net, candidate) ->
        pool.submit { if (winner.get() == null && answers(candidate, net, connectMs = 700)) winner.compareAndSet(null, net to candidate) }
      }
      for (job in jobs) {
        if (winner.get() != null) break
        try { job.get() } catch (_: Exception) { }
      }
    } finally { pool.shutdownNow() }
    return winner.get()
  }

  private fun open(found: String, net: Network?) {
    base = found
    prefs.edit().putString("base", found).apply()
    // The page (and YouTube's player inside it) then goes over the network Family TV answered on, even when the
    // device would rather use mobile data.
    if (net != null) connectivity.bindProcessToNetwork(net)
    showCover("Opening Family TV…", buttons = false)
    web.loadUrl("$found/")
  }

  // ---------- the page ----------

  @SuppressLint("SetJavaScriptEnabled")
  private fun makeWeb(): WebView = WebView(this).apply {
    setBackgroundColor(Color.BLACK)
    isFocusable = true
    isFocusableInTouchMode = true
    settings.javaScriptEnabled = true
    settings.domStorageEnabled = true
    settings.mediaPlaybackRequiresUserGesture = false
    settings.setSupportZoom(false)
    // "FamilyTV-AndroidTV" switches the page to its TV mode (public/tv.js); a phone gets the touch page.
    settings.userAgentString = settings.userAgentString + " FamilyTV-Android/1.1" + (if (isTv) " FamilyTV-AndroidTV/1.1" else "")
    addJavascriptInterface(Bridge(), "FamilyTVApp")
    webViewClient = object : WebViewClient() {
      // Stay inside Family TV: the family page never leads anywhere else, and a stray link must not either.
      override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        if (!request.isForMainFrame) return false
        val here = base ?: return true
        return !request.url.toString().startsWith(here)
      }
      override fun onPageFinished(view: WebView, url: String) {
        if (base != null && url.startsWith(base!!)) { hideCover(); view.requestFocus() }
      }
      override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
        if (!request.isForMainFrame) return
        view.loadUrl("about:blank")
        find()                                   // the Mac may have a new address
      }
    }
    webChromeClient = object : WebChromeClient() {
      // The page's own full-screen button: the video over everything, the system bars hidden.
      override fun onShowCustomView(view: View, callback: CustomViewCallback) {
        fullView?.let { root.removeView(it) }
        fullView = view
        fullDone = callback
        root.addView(view, FrameLayout.LayoutParams(MATCH, MATCH))
        systemBars(show = false)
      }
      override fun onHideCustomView() {
        fullView?.let { root.removeView(it) }
        fullView = null
        fullDone = null
        systemBars(show = true)
        web.requestFocus()
      }
      // Without this, Android draws a grey "play" picture over every video before it starts.
      override fun getDefaultVideoPoster(): Bitmap = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888)
    }
  }

  private fun systemBars(show: Boolean) {
    if (Build.VERSION.SDK_INT < 30 || isTv) return
    val c = window.insetsController ?: return
    if (show) c.show(WindowInsets.Type.systemBars())
    else {
      c.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      c.hide(WindowInsets.Type.systemBars())
    }
  }

  /** What the page tells the app. */
  private inner class Bridge {
    /** While a video plays, the screen must not dim or start its screensaver. */
    @JavascriptInterface
    fun setPlaying(playing: Boolean) {
      main.post {
        if (playing) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      }
    }
  }

  private fun js(code: String, then: ((String?) -> Unit)? = null) = web.evaluateJavascript(code) { then?.invoke(it) }

  // ---------- the remote and Back ----------

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (event.keyCode == KeyEvent.KEYCODE_BACK && Build.VERSION.SDK_INT < 33) {
      if (event.action == KeyEvent.ACTION_UP) back()
      return true
    }
    if (cover.visibility == View.VISIBLE) return super.dispatchKeyEvent(event)
    val command = when (event.keyCode) {
      KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_HEADSETHOOK -> "playpause"
      KeyEvent.KEYCODE_MEDIA_PLAY -> "play"
      KeyEvent.KEYCODE_MEDIA_PAUSE -> "pause"
      KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> "ff"
      KeyEvent.KEYCODE_MEDIA_REWIND -> "rw"
      KeyEvent.KEYCODE_MEDIA_NEXT -> "next"
      KeyEvent.KEYCODE_MEDIA_PREVIOUS -> "prev"
      else -> null
    }
    if (command != null) {
      if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) js("window.ftvRemote && ftvRemote('$command')")
      return true
    }
    return super.dispatchKeyEvent(event)
  }

  /** One step out at a time, the page deciding first; out of the app only from the home grid. */
  private fun back() {
    if (cover.visibility == View.VISIBLE) {
      if (address.visibility == View.VISIBLE) { address.visibility = View.GONE; retry.requestFocus() } else finish()
      return
    }
    fullDone?.let { it.onCustomViewHidden(); return }
    js("(window.ftvBack ? ftvBack() : false)") { handled ->
      if (handled == "true") return@js
      if (web.canGoBack()) web.goBack() else finish()
    }
  }

  override fun onPause() {
    js("window.ftvRemote && ftvRemote('pause')")
    web.onPause()
    super.onPause()
  }

  override fun onResume() {
    super.onResume()
    web.onResume()
  }

  override fun onDestroy() {
    main.removeCallbacksAndMessages(null)
    web.destroy()
    super.onDestroy()
  }

  // ---------- the "looking for it" screen ----------

  private fun makeCover(): LinearLayout {
    val box = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      setBackgroundColor(Color.parseColor("#0F0F0F"))
      setPadding(dp(32), dp(32), dp(32), dp(32))
    }
    box.addView(TextView(this).apply {
      text = "Family TV"
      setTextColor(Color.WHITE)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 36f)
      typeface = Typeface.DEFAULT_BOLD
      gravity = Gravity.CENTER
    })
    message = TextView(this).apply {
      setTextColor(Color.parseColor("#BBBBBB"))
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f)
      gravity = Gravity.CENTER
      setPadding(0, dp(16), 0, dp(24))
    }
    box.addView(message)
    val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER }
    retry = button("Try again") { find() }
    typeIt = button("Type the Mac's address") {
      address.visibility = View.VISIBLE
      address.setText(base?.removePrefix("http://")?.removeSuffix(":$port") ?: "")
      address.requestFocus()
    }
    row.addView(retry)
    row.addView(typeIt)
    box.addView(row)
    address = EditText(this).apply {
      visibility = View.GONE
      hint = "for example 10.0.0.90"
      setTextColor(Color.WHITE)
      setHintTextColor(Color.GRAY)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 20f)
      inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
      imeOptions = EditorInfo.IME_ACTION_GO
      setSingleLine()
      setOnEditorActionListener { v, _, _ -> tryAddress(v.text.toString()); true }
    }
    box.addView(address, LinearLayout.LayoutParams(dp(320), ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(16) })
    return box
  }

  private fun tryAddress(typed: String) {
    val t = typed.trim().removePrefix("http://").trimEnd('/')
    if (t.isEmpty()) return
    val candidate = "http://" + (if (':' in t) t else "$t:$port")
    showCover("Trying $candidate …", buttons = false)
    thread(name = "typed") {
      val net = homeNetworks().firstOrNull { answers(candidate, it.first) }?.first
      main.post {
        if (net != null) { address.visibility = View.GONE; open(candidate, net) }
        else showCover("Nothing answered at $candidate.", buttons = true)
      }
    }
  }

  private fun button(label: String, onClick: () -> Unit) = Button(this).apply {
    text = label
    isAllCaps = false
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f)
    setOnClickListener { onClick() }
    layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginStart = dp(8); marginEnd = dp(8) }
  }

  private fun showCover(text: String, buttons: Boolean) {
    message.text = text
    retry.visibility = if (buttons) View.VISIBLE else View.GONE
    typeIt.visibility = if (buttons) View.VISIBLE else View.GONE
    if (!buttons) address.visibility = View.GONE
    cover.visibility = View.VISIBLE
    if (buttons && address.visibility != View.VISIBLE) retry.requestFocus()
  }

  private fun hideCover() {
    cover.visibility = View.GONE
    main.removeCallbacks(autoRetry)
  }

  private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

  private companion object {
    const val MATCH = ViewGroup.LayoutParams.MATCH_PARENT
  }
}
