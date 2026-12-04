package com.tms.watch

import android.os.SystemClock
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import org.json.JSONObject

data class Term(val id: String, val title: String, val cli: String?, val state: String?, val task: String)

data class PromptOpt(val n: Int?, val text: String, val selected: Boolean)
data class Prompt(val fp: String, val kind: String, val question: String, val options: List<PromptOpt>)
data class Screen(val id: String, val rows: List<String>, val lines: List<String>, val prompt: Prompt?)

data class FileItem(val name: String, val dir: Boolean, val size: Long, val mod: Long)
data class Folder(val path: String, val items: List<FileItem>, val error: String?)
data class FileText(val path: String, val text: String, val cut: Boolean, val error: String?)

data class Answer(val prompt: String, val md: String, val at: Long)
data class Reading(val id: String, val answers: List<Answer>, val open: Boolean, val reason: String?)

enum class Status { OFFLINE, CONNECTING, ONLINE }

/**
 * The one connection to the TMS server's watch channel (?role=watch).
 * The server only reads its screen mirror for us and writes our keys — it never
 * attaches the watch to a PTY, so the watch can't disturb the phone's terminal.
 */
object Conn {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val _status = MutableStateFlow(Status.OFFLINE)
    val status: StateFlow<Status> = _status
    private val _host = MutableStateFlow("")
    val host: StateFlow<String> = _host
    /** "darwin" / "win32" / "linux" of the server. */
    private val _platform = MutableStateFlow("")
    val platform: StateFlow<String> = _platform
    private val _reading = MutableStateFlow<Reading?>(null)
    val reading: StateFlow<Reading?> = _reading
    private val _terms = MutableStateFlow<List<Term>>(emptyList())
    val terms: StateFlow<List<Term>> = _terms
    private val _screen = MutableStateFlow<Screen?>(null)
    val screen: StateFlow<Screen?> = _screen
    /** Short messages for a toast ("Schon am Mac beantwortet" …). */
    private val _toasts = MutableSharedFlow<String>(extraBufferCapacity = 8)
    val toasts: SharedFlow<String> = _toasts
    /** Round-trip of the last ping in ms, -1 unknown. */
    private val _rtt = MutableStateFlow(-1L)
    val rtt: StateFlow<Long> = _rtt

    /** How we reach the server right now (null = not at all). */
    private val _route = MutableStateFlow<Route?>(null)
    val route: StateFlow<Route?> = _route
    private val _folder = MutableStateFlow<Folder?>(null)
    val folder: StateFlow<Folder?> = _folder
    private val _file = MutableStateFlow<FileText?>(null)
    val file: StateFlow<FileText?> = _file
    @Volatile var pushToken: String? = null
    /** A terminal to show as soon as the list knows it (notification / tile tap). */
    private val _jump = MutableStateFlow<String?>(null)
    val jump: StateFlow<String?> = _jump
    fun requestOpen(id: String) { _jump.value = id }
    fun jumped() { _jump.value = null }

    @Volatile private var ws: Link? = null
    private var loop: Job? = null
    private var wanted = false
    private var openId: String? = null
    private var url = ""
    private var token = ""
    /** Answer waiting for the server's verdict, then text to send (mic while a prompt is open). */
    private var afterAnswer: Pair<String, String>? = null

    fun configure(url: String, token: String) {
        this.url = url; this.token = token
        Links.url = url; Links.token = token
    }

    val configured get() = url.isNotBlank() && token.isNotBlank()

    fun start() {
        if (wanted) return
        wanted = true
        loop = scope.launch {
            var backoff = 1000L
            while (wanted) {
                if (ws == null && configured) {
                    _status.value = Status.CONNECTING
                    connect()
                }
                delay(if (_status.value == Status.ONLINE) 1000 else backoff)
                backoff = if (_status.value == Status.ONLINE) 1000 else minOf(backoff * 2, 8000)
            }
        }
    }

    /** Close while the app is not on screen — the watch battery is small. */
    fun stop() {
        wanted = false
        loop?.cancel(); loop = null
        ws?.close(); ws = null
        _status.value = Status.OFFLINE
        _route.value = null
    }

    private fun connect() {
        val t0 = SystemClock.elapsedRealtime()
        val route = Links.preferred
        ws = Links.open("watch", route, object : LinkListener {
            override fun onOpen(link: Link) {
                if (link !== ws) return
                _status.value = Status.ONLINE
                _route.value = if (link.viaPhone) Route.PHONE else Route.DIRECT
                _rtt.value = SystemClock.elapsedRealtime() - t0
                openId?.let { sendJson(JSONObject().put("t", "open").put("id", it)) }
                pushToken?.let { sendJson(JSONObject().put("t", "push").put("token", it)) }
            }

            override fun onMessage(link: Link, text: String) { if (link === ws) handle(text) }

            override fun onDown(link: Link, everOpen: Boolean) {
                if (link !== ws) return
                ws = null
                _route.value = null
                // This way did not come up at all: try the other one next.
                if (!everOpen) Links.preferred = if (link.viaPhone) Route.DIRECT else Route.PHONE
                if (wanted) _status.value = Status.CONNECTING
            }
        })
    }

    private fun handle(text: String) {
        val m = runCatching { JSONObject(text) }.getOrNull() ?: return
        when (m.optString("t")) {
            "list" -> {
                runCatching { Links.app.getSharedPreferences("tms", android.content.Context.MODE_PRIVATE).edit().putString("tile_list", text).apply() }
                _host.value = m.optString("host")
                _platform.value = m.optString("platform")
                val arr = m.optJSONArray("terms") ?: return
                _terms.value = (0 until arr.length()).map { i ->
                    val o = arr.getJSONObject(i)
                    Term(
                        id = o.getString("id"),
                        title = o.optString("title"),
                        cli = o.optString("cli").takeIf { it.isNotBlank() && it != "null" },
                        state = o.optString("state").takeIf { it.isNotBlank() && it != "null" },
                        task = o.optString("task"),
                    )
                }
            }
            "screen" -> {
                val rows = m.optJSONArray("rows")
                val lines = m.optJSONArray("lines")
                val p = m.optJSONObject("prompt")
                _screen.value = Screen(
                    id = m.getString("id"),
                    rows = if (rows == null) emptyList() else (0 until rows.length()).map { rows.getString(it) },
                    lines = if (lines == null) emptyList() else (0 until lines.length()).map { lines.getString(it) },
                    prompt = p?.let { po ->
                        val opts = po.optJSONArray("options")
                        Prompt(
                            fp = po.getString("fp"),
                            kind = po.optString("kind"),
                            question = po.optString("question"),
                            options = if (opts == null) emptyList() else (0 until opts.length()).map { i ->
                                val o = opts.getJSONObject(i)
                                PromptOpt(if (o.isNull("n")) null else o.getInt("n"), o.optString("text"), o.optBoolean("selected"))
                            },
                        )
                    },
                )
            }
            "read" -> {
                val arr = m.optJSONArray("answers")
                _reading.value = Reading(
                    id = m.optString("id"),
                    answers = if (arr == null) emptyList() else (0 until arr.length()).map { i ->
                        val o = arr.getJSONObject(i)
                        Answer(o.optString("prompt"), o.optString("md"), o.optLong("at"))
                    },
                    open = m.optBoolean("open"),
                    reason = m.optString("reason").takeIf { it.isNotBlank() && it != "null" },
                )
            }
            "files" -> {
                val arr = m.optJSONArray("items")
                _folder.value = Folder(
                    path = m.optString("path"),
                    items = if (arr == null) emptyList() else (0 until arr.length()).map { i ->
                        val o = arr.getJSONObject(i)
                        FileItem(o.optString("name"), o.optBoolean("dir"), o.optLong("size"), o.optLong("mod"))
                    },
                    error = m.optString("error").takeIf { it.isNotBlank() },
                )
            }
            "file" -> _file.value = FileText(
                m.optString("path"), m.optString("text"), m.optBoolean("cut"),
                m.optString("error").takeIf { it.isNotBlank() },
            )
            "new" -> {
                val id = m.optString("id")
                if (id.isNotBlank()) _jump.value = id else _toasts.tryEmit("Terminal ging nicht auf")
            }
            "answer" -> {
                val ok = m.optBoolean("ok")
                val follow = afterAnswer
                afterAnswer = null
                if (ok) {
                    if (follow != null) send(follow.first, follow.second)
                } else {
                    _toasts.tryEmit(
                        when (m.optString("reason")) {
                            "changed" -> "Andere Frage offen · nichts getippt"
                            else -> "Schon beantwortet · nichts getippt"
                        },
                    )
                }
            }
        }
    }

    fun toastLater(msg: String) { _toasts.tryEmit(msg) }

    private fun sendJson(o: JSONObject): Boolean = ws?.send(o.toString()) ?: false

    fun listFiles(path: String) {
        _folder.value = null
        if (!sendJson(JSONObject().put("t", "files").put("path", path))) _toasts.tryEmit("Nicht verbunden")
    }

    fun readFile(path: String) {
        _file.value = null
        if (!sendJson(JSONObject().put("t", "file").put("path", path))) _toasts.tryEmit("Nicht verbunden")
    }

    fun rename(id: String, title: String) {
        if (!sendJson(JSONObject().put("t", "rename").put("id", id).put("title", title))) _toasts.tryEmit("Nicht verbunden")
    }

    /** Start a terminal on the computer; [cmd] runs in it right away (e.g. "claude"). */
    fun newTerminal(cmd: String?) {
        val o = JSONObject().put("t", "new")
        if (cmd != null) o.put("cmd", cmd)
        if (!sendJson(o)) _toasts.tryEmit("Nicht verbunden")
    }

    fun close(id: String) {
        if (!sendJson(JSONObject().put("t", "close").put("id", id))) _toasts.tryEmit("Nicht verbunden")
    }

    fun registerPush(token: String) {
        pushToken = token
        sendJson(JSONObject().put("t", "push").put("token", token))
    }

    fun open(id: String?) {
        openId = id
        if (_screen.value?.id != id) _screen.value = null
        sendJson(JSONObject().put("t", "open").put("id", id ?: JSONObject.NULL))
    }

    fun read(id: String) {
        if (_reading.value?.id != id) _reading.value = null
        sendJson(JSONObject().put("t", "read").put("id", id))
    }

    fun keys(id: String, data: String) {
        if (!sendJson(JSONObject().put("t", "keys").put("id", id).put("data", data))) _toasts.tryEmit("Nicht verbunden")
    }

    fun send(id: String, text: String) {
        if (!sendJson(JSONObject().put("t", "send").put("id", id).put("text", text))) _toasts.tryEmit("Nicht verbunden")
    }

    /** Choose option [i] of the prompt [fp]. The server types only if exactly this prompt is still open. */
    fun answer(id: String, fp: String, i: Int, thenSend: String? = null) {
        afterAnswer = thenSend?.let { id to it }
        if (!sendJson(JSONObject().put("t", "answer").put("id", id).put("fp", fp).put("i", i))) {
            afterAnswer = null
            _toasts.tryEmit("Nicht verbunden")
        }
    }
}
