package com.tms.watch

import android.Manifest
import android.content.pm.PackageManager
import android.speech.tts.TextToSpeech
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.wear.compose.foundation.SwipeToDismissBoxState
import androidx.wear.compose.foundation.edgeSwipeToDismiss
import androidx.wear.compose.foundation.lazy.ScalingLazyColumn
import androidx.wear.compose.foundation.lazy.rememberScalingLazyListState
import androidx.wear.compose.foundation.rememberSwipeToDismissBoxState
import androidx.wear.compose.foundation.rotary.RotaryScrollableDefaults
import androidx.wear.compose.foundation.rotary.rotaryScrollable
import androidx.wear.compose.material.Icon
import androidx.wear.compose.material.MaterialTheme
import androidx.wear.compose.material.Text
import androidx.wear.compose.material.TimeText
import androidx.wear.compose.navigation.SwipeDismissableNavHost
import androidx.wear.compose.navigation.composable
import androidx.wear.compose.navigation.rememberSwipeDismissableNavController
import androidx.wear.compose.navigation.rememberSwipeDismissableNavHostState
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import java.util.Locale

// Colours of the v4 mockup (mockups/watch/watch.css :root).
object C {
    val text = Color(0xFFF0F2F6)
    val dim = Color(0xA3F0F2F6)
    val faint = Color(0x61F0F2F6)
    val accent = Color(0xFF8AB8FF)
    val onAccent = Color(0xFF071021)
    val warm = Color(0xFFFF9F6A)
    val ok = Color(0xFF4ADE80)
    val onOk = Color(0xFF05210F)
    val warn = Color(0xFFFBBF24)
    val err = Color(0xFFFFA0A0)
    val card = Color(0xFF1D1F24)
    val card2 = Color(0xFF272A31)
    val arrowKey = Color(0xFF22252B)
    val line = Color(0x17FFFFFF)
}

/** Per-terminal colour bar, like the mockup's t.color. */
private val TERM_COLORS = listOf(
    Color(0xFF8AB8FF), Color(0xFFFF9F6A), Color(0xFF4ADE80), Color(0xFFFBBF24),
    Color(0xFFC084FC), Color(0xFFF472B6), Color(0xFF5EEAD4), Color(0xFF9AA3B2),
)

/** The mockup is drawn on a 225 dp circle; the Watch 4 has 211 dp. Everything scales with it. */
class Scale(val k: Float) {
    fun d(v: Float): Dp = (v * k).dp
    fun s(v: Float): TextUnit = (v * k).sp
}
val LocalScale = staticCompositionLocalOf { Scale(1f) }

@Composable
internal fun d(v: Float) = LocalScale.current.d(v)
@Composable
internal fun s(v: Float) = LocalScale.current.s(v)

fun stateColor(state: String?): Color = when (state) {
    "working" -> C.accent
    "waiting" -> C.warn
    "done" -> C.ok
    else -> C.faint
}

object K {
    const val ESC = "\u001b"
    const val UP = "\u001b[A"
    const val DOWN = "\u001b[B"
    const val RIGHT = "\u001b[C"
    const val LEFT = "\u001b[D"
    const val ENTER = "\r"
    const val TAB = "\t"
    const val STAB = "\u001b[Z"
    const val CTRL_C = "\u0003"
    const val CTRL_D = "\u0004"
    const val CTRL_L = "\u000c"
    const val CTRL_R = "\u0012"
    const val BKSP = "\u007f"
}

/* ───────────────────────── stream lines ───────────────────────── */

enum class LK { SAY, CMD, TOOL, USER, DIM, TEXT, GAP }
data class SLine(val kind: LK, val text: String, val head: String = "")

private val TOOL_RE = Regex("^([A-Z][A-Za-z]+)\\((.*)\\)?$")
private val SPIN = setOf('✳', '✶', '✻', '✽', '✢', '·', '*')

/** The flowed screen lines turned into the mockup's stream rows (say / cmd / tool / user / dim). */
fun streamLines(lines: List<String>): List<SLine> {
    val out = ArrayList<SLine>(lines.size)
    for (raw in lines) {
        val t = raw.trim()
        if (t.isEmpty() || (t.length >= 3 && t.all { it == '─' || it == '━' || it == '═' || it == '╌' })) {
            if (out.isNotEmpty() && out.last().kind != LK.GAP) out.add(SLine(LK.GAP, ""))
            continue
        }
        // Input box and status bar of the CLI are chrome — the watch has its own bar.
        if (t == "❯" || t == ">" || t.startsWith("⏵") || t.startsWith("▸▸")) continue
        val c = t.first()
        val rest = t.drop(1).trim()
        when {
            c == '⏺' || c == '●' -> {
                val m = TOOL_RE.find(rest)
                if (m != null && rest.length < 160) out.add(SLine(LK.CMD, m.groupValues[2].removeSuffix(")"), head = m.groupValues[1]))
                else out.add(SLine(LK.SAY, rest))
            }
            c == '⎿' -> out.add(SLine(LK.TOOL, rest))
            c == '❯' || c == '>' -> out.add(SLine(LK.USER, rest))
            c in SPIN && rest.isNotEmpty() -> out.add(SLine(LK.DIM, t))
            else -> out.add(SLine(LK.TEXT, raw.trimEnd().let { if (it.startsWith("  ")) it.substring(2) else it }))
        }
    }
    while (out.isNotEmpty() && out.last().kind == LK.GAP) out.removeAt(out.size - 1)
    while (out.isNotEmpty() && out.first().kind == LK.GAP) out.removeAt(0)
    return out
}

@Composable
fun StreamRow(l: SLine, fs: Float) {
    val base = s(11.5f * fs)
    val lh = s(11.5f * fs * 1.38f)
    when (l.kind) {
        LK.GAP -> Spacer(Modifier.height(d(5f)))
        LK.SAY -> Row(Modifier.padding(bottom = d(4f))) {
            Box(Modifier.padding(top = d(6f), start = d(1f), end = d(5f)).size(d(5f)).clip(CircleShape).background(C.text))
            Text(l.text, color = C.text, fontSize = base, lineHeight = lh)
        }
        LK.CMD -> Text(
            buildAnnotatedString {
                withStyle(SpanStyle(color = C.accent)) { append(l.head) }
                append(" ")
                append(l.text)
            },
            color = C.dim, fontSize = s(11.5f * fs * .82f), lineHeight = s(11.5f * fs * .82f * 1.38f),
            fontFamily = FontFamily.Monospace, modifier = Modifier.padding(bottom = d(4f)),
        )
        LK.TOOL -> Row(Modifier.padding(bottom = d(4f))) {
            Text("⎿", color = C.faint, fontSize = s(11.5f * fs * .8f), fontFamily = FontFamily.Monospace, modifier = Modifier.width(d(11f)))
            Text(l.text, color = C.dim, fontSize = s(11.5f * fs * .8f), lineHeight = s(11.5f * fs * .8f * 1.38f), fontFamily = FontFamily.Monospace)
        }
        LK.USER -> Text(
            buildAnnotatedString {
                withStyle(SpanStyle(color = C.warm, fontWeight = FontWeight.Bold)) { append("› ") }
                append(l.text)
            },
            color = C.text, fontSize = base, lineHeight = lh,
            modifier = Modifier.padding(vertical = d(6f)).fillMaxWidth().clip(RoundedCornerShape(d(10f))).background(C.card).padding(horizontal = d(8f), vertical = d(5f)),
        )
        LK.DIM -> Text(l.text, color = C.faint, fontSize = s(11.5f * fs * .9f), lineHeight = lh, modifier = Modifier.padding(bottom = d(4f)))
        LK.TEXT -> Text(l.text, color = C.text, fontSize = base, lineHeight = lh, modifier = Modifier.padding(bottom = d(4f)))
    }
}

/* ───────────────────────── app ───────────────────────── */

@Composable
fun TmsApp() {
    val k = LocalConfiguration.current.screenWidthDp / 225f
    CompositionLocalProvider(LocalScale provides Scale(k)) {
        MaterialTheme {
            val nav = rememberSwipeDismissableNavController()
            val swipe = rememberSwipeToDismissBoxState()
            var fontScale by remember { mutableStateOf(1f) }
            var original by remember { mutableStateOf(false) }
            Box(Modifier.fillMaxSize().background(Color.Black)) {
                SwipeDismissableNavHost(
                    navController = nav,
                    startDestination = "list",
                    state = rememberSwipeDismissableNavHostState(swipe),
                ) {
                    composable("list") {
                        ListScreen(
                            onOpen = { i -> nav.navigate("term/$i") },
                            onNew = { nav.navigate("new") },
                            onFiles = { nav.navigate("files/" + Uri.encode("~") + "?t=") },
                        )
                    }
                    composable("term/{i}") { e ->
                        val i = e.arguments?.getString("i")?.toIntOrNull() ?: 0
                        TermScreen(
                            i, swipe, fontScale, original,
                            onKeys = { id -> nav.navigate("keys/$id") },
                            onRead = { id -> nav.navigate("read/$id") },
                            onMenu = { id -> nav.navigate("tmenu/$id") },
                        )
                    }
                    composable("keys/{id}") { e -> KeysScreen(e.arguments?.getString("id") ?: "") }
                    composable("read/{id}") { e -> ReadScreen(e.arguments?.getString("id") ?: "") }
                    composable("tmenu/{id}") { e ->
                        val id = e.arguments?.getString("id") ?: ""
                        TermMenu(
                            id = id, original = original, fontScale = fontScale,
                            onView = { original = !original },
                            onFont = { fontScale = it },
                            onFiles = { nav.navigate("files/" + Uri.encode("~") + "?t=$id") },
                            onRename = { nav.navigate("rename/$id") },
                            onNew = { nav.navigate("new") },
                            onClose = { Conn.close(id); nav.popBackStack("list", inclusive = false) },
                        )
                    }
                    composable("new") { NewScreen { cmd -> Conn.newTerminal(cmd); nav.popBackStack() } }
                    composable("rename/{id}") { e -> RenameScreen(e.arguments?.getString("id") ?: "") { nav.popBackStack() } }
                    composable("files/{p}?t={t}") { e ->
                        val p = e.arguments?.getString("p") ?: "~"
                        val t = e.arguments?.getString("t").orEmpty()
                        FilesScreen(p, onDir = { sub -> nav.navigate("files/" + Uri.encode(sub) + "?t=$t") },
                            onFile = { f -> nav.navigate("fmenu/" + Uri.encode(f) + "?t=$t") })
                    }
                    composable("fmenu/{p}?t={t}") { e ->
                        val p = e.arguments?.getString("p") ?: ""
                        val t = e.arguments?.getString("t").orEmpty()
                        FileMenu(p, t, onPreview = { nav.navigate("preview/" + Uri.encode(p)) }, onDone = { nav.popBackStack() })
                    }
                    composable("preview/{p}") { e -> PreviewScreen(e.arguments?.getString("p") ?: "") }
                }
                // Notification / tile / new terminal: jump straight to that terminal.
                val jump by Conn.jump.collectAsState()
                val termsNow by Conn.terms.collectAsState()
                LaunchedEffect(jump, termsNow) {
                    val id = jump ?: return@LaunchedEffect
                    val i = termsNow.indexOfFirst { it.id == id }
                    if (i >= 0) {
                        Conn.jumped()
                        nav.navigate("term/$i") { popUpTo("list") }
                    }
                }
                ToastHost()
            }
        }
    }
}

@Composable
fun ToastHost() {
    var msg by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) { Conn.toasts.collect { m -> msg = m } }
    LaunchedEffect(msg) { if (msg != null) { delay(2200); msg = null } }
    val m = msg ?: return
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        Text(
            m, color = C.text, fontSize = s(12f), fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center,
            modifier = Modifier.padding(horizontal = d(30f)).clip(RoundedCornerShape(d(14f))).background(Color(0xF2272A31))
                .padding(horizontal = d(12f), vertical = d(8f)),
        )
    }
}

/** Fade the scroll area out at the top and bottom edge (the mockup's mask-image). */
internal fun Modifier.edgeFade(top: Dp, bottom: Dp) = this
    .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
    .drawWithContent {
        drawContent()
        val h = size.height
        val t = (top.toPx() / h).coerceIn(0f, .5f)
        val b = 1f - (bottom.toPx() / h).coerceIn(0f, .5f)
        drawRect(
            Brush.verticalGradient(0f to Color.Transparent, t to Color.Black, b to Color.Black, 1f to Color.Transparent),
            blendMode = BlendMode.DstIn,
        )
    }

/* ───────────────────────── list ───────────────────────── */

private fun devTag(platform: String) = when (platform) { "win32" -> "WIN"; "linux" -> "PC"; else -> "MAC" }
private fun devTitle(platform: String) = when (platform) { "win32" -> "WINDOWS PC"; "linux" -> "LINUX"; else -> "MACBOOK" }

@Composable
fun ListScreen(onOpen: (Int) -> Unit, onNew: () -> Unit, onFiles: () -> Unit) {
    val terms by Conn.terms.collectAsState()
    val platform by Conn.platform.collectAsState()
    val status by Conn.status.collectAsState()
    val rtt by Conn.rtt.collectAsState()
    val route by Conn.route.collectAsState()
    val state = rememberScalingLazyListState()
    LaunchedEffect(Unit) { Conn.open(null) }
    Box(Modifier.fillMaxSize()) {
        ScalingLazyColumn(
            state = state,
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(top = d(48f), bottom = d(60f), start = d(18f), end = d(18f)),
            verticalArrangement = Arrangement.spacedBy(d(5f)),
            autoCentering = null,
        ) {
            item { Text("TMS", color = C.accent, fontSize = s(13f), fontWeight = FontWeight.Bold) }
            if (!Conn.configured || status != Status.ONLINE) {
                item {
                    Text(
                        if (!Conn.configured) "Nicht eingerichtet" else "Verbinde mit dem Rechner …",
                        color = C.err, fontSize = s(11f), textAlign = TextAlign.Center,
                        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(d(14f))).background(C.err.copy(alpha = .13f)).padding(d(8f)),
                    )
                }
            }
            val waiting = terms.count { it.state == "waiting" }
            val working = terms.count { it.state == "working" }
            val done = terms.count { it.state == "done" }
            if (waiting + working + done > 0) {
                item {
                    Row(horizontalArrangement = Arrangement.spacedBy(d(6f))) {
                        if (waiting > 0) Pill("$waiting wartet", C.warn)
                        if (working > 0) Pill("$working ${if (working > 1) "arbeiten" else "arbeitet"}", C.accent)
                        if (done > 0) Pill("$done fertig", null)
                    }
                }
            }
            if (terms.isNotEmpty()) {
                item {
                    Row(Modifier.padding(top = d(4f)), verticalAlignment = Alignment.CenterVertically) {
                        Text(devTitle(platform), color = C.faint, fontSize = s(10f), fontWeight = FontWeight.ExtraBold, letterSpacing = s(1f))
                        if (status == Status.ONLINE && rtt >= 0) Text("  $rtt ms", color = C.ok.copy(alpha = .8f), fontSize = s(10f), fontWeight = FontWeight.SemiBold)
                    }
                }
            }
            items(terms.size) { i -> TermRow(terms[i], i) { onOpen(i) } }
            item { Spacer(Modifier.height(d(1f))) }
            item { ActRow(WIcons.plus, "Neues Terminal", onNew) }
            item { ActRow(WIcons.folder, "Dateien", onFiles) }
            item {
                Text(
                    buildAnnotatedString {
                        when {
                            status != Status.ONLINE -> append("keine Verbindung")
                            route == Route.PHONE -> { append("über "); withStyle(SpanStyle(color = C.ok, fontWeight = FontWeight.SemiBold)) { append("Galaxy Z Fold7") }; append(" verbunden") }
                            else -> { append("direkt im "); withStyle(SpanStyle(color = C.ok, fontWeight = FontWeight.SemiBold)) { append("WLAN") }; append(" verbunden") }
                        }
                    },
                    color = C.faint, fontSize = s(10f), textAlign = TextAlign.Center, modifier = Modifier.padding(top = d(3f)),
                )
            }
        }
        TimeText()
    }
}

@Composable
fun Pill(text: String, color: Color?) {
    Text(
        text, color = color ?: C.dim, fontSize = s(10.5f), fontWeight = FontWeight.Bold,
        modifier = Modifier.clip(RoundedCornerShape(99.dp)).background(color?.copy(alpha = .14f) ?: C.card).padding(horizontal = d(8f), vertical = d(3f)),
    )
}

@Composable
fun TermRow(t: Term, i: Int, onClick: () -> Unit) {
    val bg = if (t.state == "waiting") Brush.horizontalGradient(0f to C.warn.copy(alpha = .16f), .7f to C.card) else Brush.horizontalGradient(listOf(C.card, C.card))
    Box(
        Modifier.fillMaxWidth().defaultMinSize(minHeight = d(46f)).clip(RoundedCornerShape(d(26f))).background(bg).clickable(onClick = onClick),
    ) {
        Box(Modifier.align(Alignment.CenterStart).padding(start = d(5f)).width(d(3f)).height(d(18f)).clip(RoundedCornerShape(d(3f))).background(TERM_COLORS[i % TERM_COLORS.size]))
        Row(
            Modifier.align(Alignment.CenterStart).padding(start = d(14f), end = d(10f), top = d(8f), bottom = d(8f)),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.size(d(7f)).clip(CircleShape).background(stateColor(t.state)))
            Spacer(Modifier.width(d(8f)))
            Column {
                Text(t.title, color = C.text, fontSize = s(13.5f), fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                val (sub, warn) = when {
                    t.state == "waiting" -> "wartet auf dich" to true
                    t.task.isNotBlank() -> t.task to false
                    t.cli != null -> cliName(t.cli) to false
                    else -> "Shell" to false
                }
                Text(sub, color = if (warn) C.warn else C.dim, fontWeight = if (warn) FontWeight.Bold else FontWeight.Normal, fontSize = s(11f), maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

fun cliName(cli: String?) = when (cli) {
    "claude" -> "Claude"
    "codex" -> "Codex"
    "gemini" -> "Gemini"
    "opencode" -> "OpenCode"
    else -> "Shell"
}

/* ───────────────────────── terminal ───────────────────────── */

@Composable
fun TermScreen(
    start: Int, swipe: SwipeToDismissBoxState, fontScale: Float, original: Boolean,
    onKeys: (String) -> Unit, onRead: (String) -> Unit, onMenu: (String) -> Unit,
) {
    val terms by Conn.terms.collectAsState()
    if (terms.isEmpty()) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { Text("Verbinde …", color = C.dim, fontSize = s(12f)) }
        return
    }
    val pager = rememberPagerState(initialPage = start.coerceIn(0, terms.size - 1)) { terms.size }
    LaunchedEffect(pager) {
        snapshotFlow { pager.currentPage }.collect { p -> terms.getOrNull(p)?.let { Conn.open(it.id) } }
    }
    Box(Modifier.fillMaxSize()) {
        HorizontalPager(state = pager, modifier = Modifier.fillMaxSize().edgeSwipeToDismiss(swipe), beyondViewportPageCount = 0) { page ->
            val t = terms.getOrNull(page) ?: return@HorizontalPager
            TermPage(t, active = page == pager.currentPage, fontScale, original, onKeys, onRead, onMenu)
        }
        // Where am I among the terminals (yellow = waits).
        Row(Modifier.align(Alignment.TopCenter).padding(top = d(42f)), horizontalArrangement = Arrangement.spacedBy(d(4f))) {
            terms.take(10).forEachIndexed { i, o ->
                val on = i == pager.currentPage
                Box(
                    Modifier.size(width = if (on) d(9f) else d(4f), height = d(4f)).clip(RoundedCornerShape(d(3f)))
                        .background(if (o.state == "waiting") C.warn else if (on) C.text else Color(0x40FFFFFF)),
                )
            }
        }
    }
}

@Composable
fun TermPage(
    t: Term, active: Boolean, fontScale: Float, original: Boolean,
    onKeys: (String) -> Unit, onRead: (String) -> Unit, onMenu: (String) -> Unit,
) {
    val screen by Conn.screen.collectAsState()
    val platform by Conn.platform.collectAsState()
    val sc = screen?.takeIf { it.id == t.id }
    val lines = remember(sc?.lines, sc?.rows) { streamLines(sc?.lines?.takeIf { it.isNotEmpty() } ?: sc?.rows ?: emptyList()) }
    val raw = sc?.rows ?: emptyList()
    val prompt = sc?.prompt
    val list = rememberLazyListState()
    val focus = remember { FocusRequester() }
    val haptic = LocalHapticFeedback.current
    var follow by remember { mutableStateOf(true) }

    LaunchedEffect(list) {
        snapshotFlow { list.isScrollInProgress to list.canScrollForward }.collect { (moving, fwd) -> if (moving) follow = !fwd }
    }
    val total = (if (original) raw.size else lines.size) + (if (prompt != null) 1 else 0)
    LaunchedEffect(total, lines.lastOrNull(), prompt?.fp, original) {
        if (follow && total > 0) list.scrollToItem(total - 1, Int.MAX_VALUE / 4)
    }
    LaunchedEffect(active) { if (active) runCatching { focus.requestFocus() } }

    // ── dictation through the Mac's Whisper ──
    val ctx = LocalContext.current
    val phase by Dictation.phase.collectAsState()
    val level by Dictation.level.collectAsState()
    var holding by remember { mutableStateOf(false) }
    var holdCancel by remember { mutableStateOf(false) }
    var tapMode by remember { mutableStateOf(false) }
    val askMic = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        if (!ok) Conn.toastLater("Mikrofon-Erlaubnis fehlt")
    }
    val hasMic = { ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED }
    val deliver: (String, Boolean) -> Unit = { text, send ->
        follow = true
        val p = Conn.screen.value?.takeIf { it.id == t.id }?.prompt
        when {
            !send -> { Conn.keys(t.id, text); Conn.toastLater("Eingefügt · ⏎ zum Senden") }
            // Claude asks and you speak: that is "No, and tell Claude …" (last option) + your words.
            p != null && p.options.size >= 2 -> Conn.answer(t.id, p.fp, p.options.size - 1, thenSend = text)
            else -> { Conn.send(t.id, text); Conn.toastLater("Gesendet") }
        }
    }
    val micGesture = Modifier.pointerInput(t.id) {
        awaitEachGesture {
            awaitFirstDown()
            if (!hasMic()) { askMic.launch(Manifest.permission.RECORD_AUDIO); return@awaitEachGesture }
            if (Dictation.phase.value != Dictation.Phase.IDLE) return@awaitEachGesture
            val up = withTimeoutOrNull(280) { waitForUpOrCancellation() }
            if (up != null) {
                if (Dictation.start(ctx)) { tapMode = true; haptic.performHapticFeedback(HapticFeedbackType.LongPress) }
                return@awaitEachGesture
            }
            if (!Dictation.start(ctx)) return@awaitEachGesture
            haptic.performHapticFeedback(HapticFeedbackType.LongPress)
            holding = true; holdCancel = false
            val origin = currentEvent.changes.firstOrNull()?.position
            while (true) {
                val ev = awaitPointerEvent()
                val c = ev.changes.firstOrNull() ?: break
                if (origin != null) holdCancel = (c.position - origin).getDistance() > 45.dp.toPx()
                if (!c.pressed) break
            }
            holding = false
            if (holdCancel) { Dictation.cancel(); Conn.toastLater("Verworfen") }
            else Dictation.finish { text -> deliver(text, t.cli != null) }
        }
    }

    Box(Modifier.fillMaxSize()) {
        // ── stream ──
        LazyColumn(
            state = list,
            modifier = Modifier
                .fillMaxSize()
                .padding(top = d(48f), bottom = d(52f))
                .edgeFade(d(10f), d(14f))
                .rotaryScrollable(RotaryScrollableDefaults.behavior(list), focus)
                .focusRequester(focus)
                .focusable(),
            contentPadding = PaddingValues(start = d(25f), end = d(25f), top = d(4f), bottom = d(16f)),
        ) {
            if (original) {
                itemsIndexed(raw, key = { i, r -> i * 31 + r.hashCode() }) { _, r ->
                    Text(r.ifEmpty { " " }, color = C.text, fontSize = s(7f * fontScale), lineHeight = s(9f * fontScale), fontFamily = FontFamily.Monospace, softWrap = false, maxLines = 1)
                }
            } else {
                itemsIndexed(lines, key = { i, l -> i * 31 + l.hashCode() }) { _, l -> StreamRow(l, fontScale) }
            }
            if (prompt != null) {
                item {
                    PromptCard(prompt, fontScale) { i ->
                        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                        Conn.answer(t.id, prompt.fp, i)
                    }
                }
            }
            if (sc == null) item { Text("Lade …", color = C.faint, fontSize = s(11f)) }
        }

        // ── head: dot · name ⌄ · device tag (tap = menu) ──
        Row(
            Modifier.align(Alignment.TopCenter).padding(top = d(21f), start = d(38f), end = d(38f)).height(d(20f)).clickable { onMenu(t.id) },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.size(d(7f)).clip(CircleShape).background(stateColor(t.state)))
            Spacer(Modifier.width(d(4f)))
            Text(t.title, color = C.text, fontSize = s(12f), fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false).padding(end = d(2f)))
            Icon(WIcons.down, contentDescription = "Menü", tint = C.text.copy(alpha = .6f), modifier = Modifier.size(d(11f)))
            Spacer(Modifier.width(d(5f)))
            Text(
                devTag(platform), color = C.faint, fontSize = s(10f), fontWeight = FontWeight.ExtraBold, letterSpacing = s(.6f),
                modifier = Modifier.border(1.dp, C.line, RoundedCornerShape(d(5f))).padding(horizontal = d(3f)),
            )
        }

        if (phase != Dictation.Phase.IDLE && active) {
            TalkBubble(
                Modifier.align(Alignment.BottomCenter).padding(start = d(24f), end = d(24f), bottom = d(54f)),
                level = level,
                waiting = phase == Dictation.Phase.WAITING,
                hint = when {
                    phase == Dictation.Phase.WAITING -> "Mac schreibt …"
                    holding && holdCancel -> "Loslassen = verwerfen"
                    holding -> if (t.cli != null) "Loslassen = senden" else "Loslassen = einfügen"
                    else -> "Sprich · dann Senden"
                },
                cancel = holding && holdCancel,
            )
        }

        // ── bottom bar: the middle button does what is due right now ──
        Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(d(52f))) {
            when {
                tapMode && phase == Dictation.Phase.RECORDING -> {
                    BarSide(left = true, icon = WIcons.x, label = "Verwerfen") { tapMode = false; Dictation.cancel() }
                    BarMid(WIcons.enter, "Senden", C.ok, C.onOk) { tapMode = false; Dictation.finish { text -> deliver(text, true) } }
                    BarSide(left = false, text = "Einf.", label = "Einfügen") { tapMode = false; Dictation.finish { text -> deliver(text, false) } }
                }
                prompt != null && prompt.options.isNotEmpty() -> {
                    BarSide(left = true, text = "Esc", label = "Esc") { Conn.keys(t.id, K.ESC) }
                    BarMid(WIcons.enter, "Wählen", C.ok, C.onOk) {
                        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                        Conn.answer(t.id, prompt.fp, prompt.options.indexOfFirst { it.selected }.coerceAtLeast(0))
                    }
                    BarSide(left = false, icon = WIcons.keys, label = "Tasten") { onKeys(t.id) }
                }
                else -> {
                    BarSide(left = true, icon = WIcons.keys, label = "Tasten") { onKeys(t.id) }
                    val rec = holding || phase == Dictation.Phase.RECORDING
                    Box(
                        Modifier.align(Alignment.BottomCenter).padding(bottom = d(7f))
                            .then(if (rec) Modifier.border(d(5f), C.err.copy(alpha = .28f), CircleShape) else Modifier)
                            .size(d(40f)).clip(CircleShape)
                            .background(if (rec) C.err else C.accent)
                            .then(micGesture),
                        contentAlignment = Alignment.Center,
                    ) {
                        if (phase == Dictation.Phase.WAITING) Text("…", color = C.onAccent, fontSize = s(16f), fontWeight = FontWeight.Bold)
                        else Icon(WIcons.mic, contentDescription = "Diktieren", tint = if (rec) Color(0xFF2A0606) else C.onAccent, modifier = Modifier.size(d(19f)))
                    }
                    BarSide(left = false, icon = WIcons.book, label = "Antwort lesen") { onRead(t.id) }
                }
            }
        }
    }
}

@Composable
private fun BoxScope.BarSide(left: Boolean, icon: ImageVector? = null, text: String? = null, label: String, onClick: () -> Unit) {
    Box(
        Modifier.align(if (left) Alignment.BottomStart else Alignment.BottomEnd)
            .padding(start = if (left) d(44f) else 0.dp, end = if (left) 0.dp else d(44f), bottom = d(15f))
            .size(d(34f)).clip(CircleShape).background(C.card2).clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        if (icon != null) Icon(icon, contentDescription = label, tint = C.text, modifier = Modifier.size(d(17f)))
        else Text(text ?: "", color = C.text, fontSize = s(11f), fontWeight = FontWeight.ExtraBold)
    }
}

@Composable
private fun BoxScope.BarMid(icon: ImageVector, label: String, bg: Color, fg: Color, onClick: () -> Unit) {
    Box(
        Modifier.align(Alignment.BottomCenter).padding(bottom = d(7f)).size(d(40f)).clip(CircleShape).background(bg).clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) { Icon(icon, contentDescription = label, tint = fg, modifier = Modifier.size(d(19f))) }
}

@Composable
fun PromptCard(p: Prompt, fs: Float, onPick: (Int) -> Unit) {
    val base = s(11.5f * fs * .95f)
    Column(Modifier.padding(top = d(4f)).fillMaxWidth()) {
        if (p.question.isNotBlank()) Text(p.question, color = C.text, fontSize = s(11.5f * fs), fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = d(4f), bottom = d(3f)))
        val opts = if (p.options.isNotEmpty()) p.options
        else if (p.kind == "confirm") listOf(PromptOpt(null, "Ja", true), PromptOpt(null, "Nein", false))
        else emptyList()
        if (opts.isEmpty()) Text(if (p.kind == "sudo") "Passwort bitte am Rechner eingeben" else "Antwort am Rechner", color = C.dim, fontSize = base)
        opts.forEachIndexed { i, o ->
            Row(
                Modifier.padding(bottom = d(3f)).fillMaxWidth().clip(RoundedCornerShape(d(9f)))
                    .background(if (o.selected) C.accent.copy(alpha = .16f) else Color.Transparent)
                    .border(1.dp, if (o.selected) C.accent.copy(alpha = .35f) else Color.Transparent, RoundedCornerShape(d(9f)))
                    .clickable { onPick(i) }.padding(horizontal = d(7f), vertical = d(5f)),
            ) {
                Text("${o.n ?: (i + 1)}", color = if (o.selected) C.accent else C.faint, fontSize = s(11.5f * fs * .85f), fontFamily = FontFamily.Monospace, modifier = Modifier.padding(end = d(6f)))
                Text(o.text, color = if (o.selected) C.text else C.dim, fontSize = base, lineHeight = s(11.5f * fs * .95f * 1.3f))
            }
        }
    }
}

@Composable
fun TalkBubble(modifier: Modifier, level: Float, waiting: Boolean, hint: String, cancel: Boolean) {
    Column(
        modifier.fillMaxWidth().clip(RoundedCornerShape(d(18f))).background(Color(0xF7121419))
            .border(1.5.dp, if (cancel) C.err else C.accent, RoundedCornerShape(d(18f))).padding(horizontal = d(10f), vertical = d(7f)),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Row(Modifier.height(d(16f)), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(d(3f))) {
            listOf(.35f, .6f, .85f, 1f, .75f, .5f, .9f, .65f, .4f, .7f, .55f, .8f, .45f).forEach { f ->
                val h = if (waiting) 3f else 3f + 13f * (level * 2.2f).coerceIn(0f, 1f) * f
                Box(Modifier.width(d(3f)).height(d(h)).clip(RoundedCornerShape(d(2f))).background(if (waiting) C.faint else C.err))
            }
        }
        Text(hint, color = if (cancel) C.err else C.accent, fontSize = s(10.5f), fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = d(3f)))
    }
}

/* ───────────────────────── reader (book) ───────────────────────── */

private val MD_BOLD = Regex("\\*\\*(.+?)\\*\\*")
private val MD_CODE = Regex("`([^`]+)`")
private val MD_NUM = Regex("^(\\d+)[.)] ")
private val MD_ITEM = Regex("^(?:[-*]|\\d+[.)]) ")

@Composable
fun ReadScreen(id: String) {
    val reading by Conn.reading.collectAsState()
    val r = reading?.takeIf { it.id == id }
    val ctx = LocalContext.current
    var tts by remember { mutableStateOf<TextToSpeech?>(null) }
    var speaking by remember { mutableStateOf(false) }
    LaunchedEffect(id) { Conn.read(id) }
    DisposableEffect(Unit) { onDispose { tts?.stop(); tts?.shutdown() } }
    val last = r?.answers?.lastOrNull()
    val list = rememberScalingLazyListState()
    val blocks = remember(last?.md) { last?.md?.split("\n")?.map { it.trimEnd() } ?: emptyList() }
    Box(Modifier.fillMaxSize()) {
        ScalingLazyColumn(
            state = list, modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(top = d(34f), bottom = d(60f), start = d(22f), end = d(22f)),
            verticalArrangement = Arrangement.spacedBy(d(3f)),
            autoCentering = null,
        ) {
            item { Text("Letzte Antwort", color = C.accent, fontSize = s(12f), fontWeight = FontWeight.Bold) }
            when {
                r == null -> item { Text("Lade …", color = C.faint, fontSize = s(11f)) }
                last == null -> item {
                    Text(
                        when (r.reason) { "no-claude" -> "Hier läuft keine KI"; "no-transcript", "empty" -> "Noch keine Antwort"; else -> "Nicht lesbar" },
                        color = C.dim, fontSize = s(11.5f),
                    )
                }
                else -> {
                    if (last.prompt.isNotBlank()) item {
                        Text(
                            buildAnnotatedString { withStyle(SpanStyle(color = C.warm, fontWeight = FontWeight.Bold)) { append("› ") }; append(last.prompt) },
                            color = C.text, fontSize = s(11f), maxLines = 3, overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(d(10f))).background(C.card).padding(horizontal = d(8f), vertical = d(5f)),
                        )
                    }
                    if (r.open) item { Text("arbeitet noch …", color = C.faint, fontSize = s(10.5f)) }
                    items(blocks.size) { i -> MdLine(blocks[i]) }
                }
            }
        }
        if (last != null) {
            Box(
                Modifier.align(Alignment.BottomCenter).padding(bottom = d(7f)).size(d(40f)).clip(CircleShape).background(C.accent).clickable {
                    if (speaking) { tts?.stop(); speaking = false; return@clickable }
                    val text = last.md.replace(MD_BOLD, "$1").replace(MD_CODE, "$1").replace(Regex("^#+\\s*", RegexOption.MULTILINE), "")
                    speaking = true
                    val engine = tts
                    if (engine != null) engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, "a")
                    else {
                        var made: TextToSpeech? = null
                        made = TextToSpeech(ctx) { st ->
                            if (st == TextToSpeech.SUCCESS) {
                                made?.language = Locale.GERMAN
                                made?.speak(text, TextToSpeech.QUEUE_FLUSH, null, "a")
                            } else { speaking = false; Conn.toastLater("Vorlesen nicht verfügbar") }
                        }
                        tts = made
                    }
                },
                contentAlignment = Alignment.Center,
            ) { Icon(if (speaking) WIcons.x else WIcons.play, contentDescription = "Vorlesen", tint = C.onAccent, modifier = Modifier.size(d(19f))) }
        }
    }
}

@Composable
fun MdLine(line: String) {
    val t = line.trim()
    when {
        t.isEmpty() -> Spacer(Modifier.height(d(4f)))
        t.startsWith("```") -> Spacer(Modifier.height(1.dp))
        t.startsWith("#") -> Text(t.trimStart('#').trim(), color = C.text, fontSize = s(12.5f), fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = d(4f)))
        MD_ITEM.containsMatchIn(t) -> Row {
            val num = MD_NUM.find(t)?.groupValues?.get(1)
            Text(if (num != null) "$num." else "•", color = C.faint, fontSize = s(11.5f), modifier = Modifier.width(d(13f)))
            MdText(t.replaceFirst(MD_ITEM, ""))
        }
        t.startsWith("|") -> Text(t, color = C.dim, fontSize = s(9.5f), fontFamily = FontFamily.Monospace, maxLines = 1, overflow = TextOverflow.Ellipsis)
        else -> MdText(t)
    }
}

@Composable
fun MdText(t: String) {
    val text = buildAnnotatedString {
        var i = 0
        val marks = (MD_BOLD.findAll(t).map { it to true } + MD_CODE.findAll(t).map { it to false }).sortedBy { it.first.range.first }
        for ((m, bold) in marks) {
            if (m.range.first < i) continue
            append(t.substring(i, m.range.first))
            if (bold) withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(m.groupValues[1]) }
            else withStyle(SpanStyle(fontFamily = FontFamily.Monospace, color = C.accent)) { append(m.groupValues[1]) }
            i = m.range.last + 1
        }
        append(t.substring(i))
    }
    Text(text, color = C.text, fontSize = s(11.5f), lineHeight = s(11.5f * 1.38f))
}

/* ───────────────────────── keys ───────────────────────── */

private val SNIPS = listOf(
    "mach weiter" to "an die KI",
    "/compact" to "Verlauf verdichten",
    "/clear" to "neu anfangen",
    "git status" to "",
    "npm test" to "",
    "npm run dev" to "",
)

private data class Key(val label: String, val data: String, val hint: String = "", val style: Int = 0)
// style: 0 normal, 1 arrow, 2 danger, 3 enter
private val PAGE0 = listOf(
    Key("Esc", K.ESC), Key("▲", K.UP, style = 1), Key("^C", K.CTRL_C, "Abbruch", 2),
    Key("◀", K.LEFT, style = 1), Key("⏎", K.ENTER, "Enter", 3), Key("▶", K.RIGHT, style = 1),
    Key("Tab", K.TAB), Key("▼", K.DOWN, style = 1), Key("⇧Tab", K.STAB, "Modus"),
)
private val PAGE1 = listOf(
    Key("1", "1"), Key("2", "2"), Key("3", "3"),
    Key("4", "4"), Key("⌫", K.BKSP, "Löschen"), Key("␣", " ", "Leer"),
    Key("⌃D", K.CTRL_D, "Ende"), Key("⌃L", K.CTRL_L, "Leeren"), Key("⌃R", K.CTRL_R, "Suche"),
)

@Composable
fun KeysScreen(id: String) {
    val pager = rememberPagerState { 3 }
    val scope = rememberCoroutineScope()
    val haptic = LocalHapticFeedback.current
    val screen by Conn.screen.collectAsState()
    val press: (String) -> Unit = { k -> haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove); Conn.keys(id, k) }
    Box(Modifier.fillMaxSize()) {
        // Preview: the last two lines, so you see what the keys do.
        val prev = screen?.takeIf { it.id == id }?.let { sc -> streamLines(sc.lines.ifEmpty { sc.rows }).filter { it.kind != LK.GAP }.takeLast(2) } ?: emptyList()
        Column(Modifier.align(Alignment.TopCenter).padding(top = d(24f), start = d(50f), end = d(50f)).height(d(24f)), horizontalAlignment = Alignment.CenterHorizontally) {
            prev.forEach { l ->
                Text(l.text, color = if (l.kind == LK.USER) C.accent else C.dim, fontSize = s(10f), lineHeight = s(12f), fontFamily = FontFamily.Monospace, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        HorizontalPager(state = pager, modifier = Modifier.fillMaxSize()) { page ->
            when (page) {
                0 -> KeyGrid(PAGE0, press)
                1 -> KeyGrid(PAGE1, press)
                else -> {
                    val st = rememberScalingLazyListState()
                    ScalingLazyColumn(
                        state = st, modifier = Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(top = d(52f), bottom = d(34f), start = d(33f), end = d(33f)),
                        verticalArrangement = Arrangement.spacedBy(d(5f)),
                        autoCentering = null,
                    ) {
                        items(SNIPS.size) { i ->
                            val (sn, hint) = SNIPS[i]
                            Column(
                                Modifier.fillMaxWidth().clip(RoundedCornerShape(d(12f))).background(C.card2)
                                    .clickable { haptic.performHapticFeedback(HapticFeedbackType.LongPress); Conn.send(id, sn); Conn.toastLater("Gesendet: $sn") }
                                    .padding(horizontal = d(10f), vertical = d(7f)),
                            ) {
                                Text(sn, color = C.text, fontSize = s(11f), fontFamily = FontFamily.Monospace)
                                if (hint.isNotEmpty()) Text(hint, color = C.faint, fontSize = s(9.5f))
                            }
                        }
                    }
                }
            }
        }
        Row(Modifier.align(Alignment.BottomCenter).padding(bottom = d(12f)), horizontalArrangement = Arrangement.spacedBy(d(4f))) {
            listOf("Steuerung", "Mehr", "Schnipsel").forEachIndexed { i, l ->
                val on = i == pager.currentPage
                Text(
                    l, color = if (on) C.text else C.faint, fontSize = s(10f), fontWeight = FontWeight.Bold,
                    modifier = Modifier.clip(RoundedCornerShape(99.dp)).background(if (on) C.card2 else Color.Transparent)
                        .clickable { scope.launch { pager.animateScrollToPage(i) } }.padding(horizontal = d(7f), vertical = d(3f)),
                )
            }
        }
    }
}

@Composable
private fun KeyGrid(keys: List<Key>, press: (String) -> Unit) {
    Column(
        Modifier.fillMaxSize().padding(start = d(33f), end = d(33f), top = d(52f), bottom = d(34f)),
        verticalArrangement = Arrangement.spacedBy(d(5f)),
    ) {
        keys.chunked(3).forEachIndexed { r, row ->
            Row(Modifier.weight(1f).fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(d(5f))) {
                row.forEachIndexed { c, k ->
                    // Outer corners follow the round screen (mockup: c-tl / c-tr / c-bl / c-br).
                    val big = d(30f)
                    val sm = d(12f)
                    val shape = RoundedCornerShape(
                        topStart = if (r == 0 && c == 0) big else sm,
                        topEnd = if (r == 0 && c == 2) big else sm,
                        bottomEnd = if (r == 2 && c == 2) big else sm,
                        bottomStart = if (r == 2 && c == 0) big else sm,
                    )
                    val bg = when (k.style) { 1 -> C.arrowKey; 3 -> C.ok; else -> C.card2 }
                    val fg = when (k.style) { 2 -> C.err; 3 -> C.onOk; else -> C.text }
                    Column(
                        Modifier.weight(1f).fillMaxHeight().clip(shape).background(bg).clickable { press(k.data) },
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center,
                    ) {
                        Text(k.label, color = fg, fontSize = s(14f), fontWeight = FontWeight.Bold, lineHeight = s(15f))
                        if (k.hint.isNotEmpty()) Text(k.hint, color = if (k.style == 3) C.onOk.copy(alpha = .6f) else C.faint, fontSize = s(9.5f), fontWeight = FontWeight.SemiBold)
                    }
                }
            }
        }
    }
}
