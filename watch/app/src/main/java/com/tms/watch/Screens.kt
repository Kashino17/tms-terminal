package com.tms.watch

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.core.content.ContextCompat
import androidx.wear.compose.foundation.lazy.ScalingLazyColumn
import androidx.wear.compose.foundation.lazy.ScalingLazyListScope
import androidx.wear.compose.foundation.lazy.rememberScalingLazyListState
import androidx.wear.compose.material.Icon
import androidx.wear.compose.material.Text
import kotlinx.coroutines.delay

/* Screens after the mockup's s-title / s-list / .mi rows (watch.css 361–387). */

/** .row--act: centred accent action under the terminal list. */
@Composable
fun ActRow(icon: ImageVector, label: String, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().defaultMinSize(minHeight = d(40f)).clip(RoundedCornerShape(d(26f))).background(C.card).clickable(onClick = onClick),
        horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, tint = C.accent, modifier = Modifier.size(d(16f)))
        Spacer(Modifier.width(d(7f)))
        Text(label, color = C.accent, fontSize = s(13f), fontWeight = FontWeight.SemiBold)
    }
}

/** .mi: icon · title (+ sub) · value, card with the round-screen radius. */
@Composable
fun Mi(
    icon: ImageVector, title: String, sub: String? = null, value: String? = null,
    danger: Boolean = false, dir: Boolean = false, onClick: () -> Unit,
) {
    Row(
        Modifier.fillMaxWidth().defaultMinSize(minHeight = d(40f)).clip(RoundedCornerShape(d(24f))).background(C.card)
            .clickable(onClick = onClick).padding(horizontal = d(12f), vertical = d(9f)),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, tint = if (danger) C.err else if (dir) C.accent else C.dim, modifier = Modifier.size(d(16f)))
        Spacer(Modifier.width(d(9f)))
        Column(Modifier.weight(1f)) {
            Text(title, color = if (danger) C.err else C.text, fontSize = s(13f), fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (sub != null) Text(sub, color = C.faint, fontSize = s(10.5f), fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (value != null) Text(value, color = C.accent, fontSize = s(11f), fontWeight = FontWeight.Bold)
    }
}

/** .s-title + .s-list (galaxy: title at top 25, list padded 50 / 22 / 66). */
@Composable
fun SList(title: String, content: ScalingLazyListScope.() -> Unit) {
    val st = rememberScalingLazyListState()
    Box(Modifier.fillMaxSize()) {
        ScalingLazyColumn(
            // Rows fade out under the title instead of running through it.
            state = st, modifier = Modifier.fillMaxSize().edgeFade(d(50f), d(24f)),
            contentPadding = PaddingValues(top = d(50f), bottom = d(66f), start = d(22f), end = d(22f)),
            verticalArrangement = Arrangement.spacedBy(d(5f)),
            autoCentering = null,
            content = content,
        )
        Text(
            title, color = C.accent, fontSize = s(12.5f), fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis,
            textAlign = TextAlign.Center,
            modifier = Modifier.align(Alignment.TopCenter).padding(top = d(25f), start = d(40f), end = d(40f)).fillMaxWidth(),
        )
    }
}

@Composable
private fun Crumb(path: String) {
    Text(
        shortPath(path), color = C.faint, fontSize = s(9.5f), fontFamily = FontFamily.Monospace, maxLines = 1,
        overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center,
        modifier = Modifier.fillMaxWidth().padding(start = d(4f), end = d(4f), bottom = d(1f)),
    )
}

fun shortPath(p: String): String {
    if (p.length <= 24) return p
    val parts = p.split('/', '\\')
    return "…/" + parts.takeLast(2).joinToString("/")
}

fun baseName(p: String) = p.trimEnd('/').substringAfterLast('/').ifEmpty { p }

/* ───────── terminal menu: view, font, files, rename, new, close ───────── */

private val FS_STEPS = listOf(.9f to "Klein", 1f to "Normal", 1.15f to "Groß")

@Composable
fun TermMenu(
    id: String, original: Boolean, fontScale: Float,
    onView: () -> Unit, onFont: (Float) -> Unit, onFiles: () -> Unit,
    onRename: () -> Unit, onNew: () -> Unit, onClose: () -> Unit,
) {
    val terms by Conn.terms.collectAsState()
    val name = terms.firstOrNull { it.id == id }?.title ?: "Terminal"
    var armed by remember { mutableStateOf(false) }
    LaunchedEffect(armed) { if (armed) { delay(3000); armed = false } }
    SList(name) {
        item { Mi(WIcons.view, "Ansicht", if (original) "echtes Terminal-Raster" else "für die Uhr umbrochen", if (original) "Original" else "Fluss", onClick = onView) }
        item {
            val i = FS_STEPS.indexOfFirst { it.first == fontScale }.coerceAtLeast(0)
            Mi(WIcons.text, "Schrift", value = FS_STEPS[i].second) { onFont(FS_STEPS[(i + 1) % FS_STEPS.size].first) }
        }
        item { Mi(WIcons.folder, "Dateien", onClick = onFiles) }
        item { Mi(WIcons.rename, "Umbenennen", "per Diktat", onClick = onRename) }
        item { Mi(WIcons.plus, "Neues Terminal", onClick = onNew) }
        item {
            Mi(WIcons.trash, if (armed) "Wirklich schließen?" else "Terminal schließen", if (armed) "nochmal tippen" else null, danger = true) {
                if (armed) onClose() else armed = true
            }
        }
    }
}

/* ───────── new terminal ───────── */

@Composable
fun NewScreen(onCreate: (String?) -> Unit) {
    val platform by Conn.platform.collectAsState()
    val rtt by Conn.rtt.collectAsState()
    val ms = if (rtt >= 0) " · $rtt ms" else ""
    val (icon, dev) = if (platform == "win32") WIcons.win to "Windows PC" else WIcons.mac to "MacBook"
    SList("Neues Terminal") {
        item { Mi(icon, dev, "~$ms") { onCreate(null) } }
        item { Mi(WIcons.term, "$dev · Claude", "startet claude") { onCreate("claude") } }
    }
}

/* ───────── rename by dictation (mockup "dict" screen, rename mode) ───────── */

@Composable
fun RenameScreen(id: String, onDone: () -> Unit) {
    val ctx = LocalContext.current
    val phase by Dictation.phase.collectAsState()
    val level by Dictation.level.collectAsState()
    var t0 by remember { mutableLongStateOf(System.currentTimeMillis()) }
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    var started by remember { mutableStateOf(false) }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        if (ok) { started = Dictation.start(ctx); t0 = System.currentTimeMillis() } else { Conn.toastLater("Mikrofon-Erlaubnis fehlt"); onDone() }
    }
    LaunchedEffect(Unit) {
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            started = Dictation.start(ctx); t0 = System.currentTimeMillis()
        } else ask.launch(Manifest.permission.RECORD_AUDIO)
    }
    LaunchedEffect(phase) { while (phase == Dictation.Phase.RECORDING) { now = System.currentTimeMillis(); delay(250) } }
    DisposableEffect(Unit) { onDispose { if (Dictation.phase.value == Dictation.Phase.RECORDING) Dictation.cancel() } }
    val sec = ((now - t0) / 1000).coerceAtLeast(0)
    Box(Modifier.fillMaxSize()) {
        Text(
            "→ Neuer Name", color = C.dim, fontSize = s(10.5f), textAlign = TextAlign.Center,
            modifier = Modifier.align(Alignment.TopCenter).padding(top = d(28f)).fillMaxWidth(),
        )
        Row(
            Modifier.align(Alignment.TopCenter).padding(top = d(44f)).height(d(34f)),
            horizontalArrangement = Arrangement.spacedBy(d(3f)), verticalAlignment = Alignment.CenterVertically,
        ) {
            val rec = phase == Dictation.Phase.RECORDING
            listOf(.3f, .55f, .8f, .5f, 1f, .7f, .45f, .9f, .6f, .35f, .75f, .95f, .5f, .65f, .4f).forEach { f ->
                val h = if (rec) 4f + 28f * (level * 2.2f).coerceIn(0f, 1f) * f else 4f
                Box(Modifier.width(d(3f)).height(d(h)).clip(RoundedCornerShape(d(2f))).background(if (rec) C.err else C.faint))
            }
        }
        Text(
            "%d:%02d".format(sec / 60, sec % 60), color = C.err, fontSize = s(11f), fontWeight = FontWeight.Bold, textAlign = TextAlign.Center,
            modifier = Modifier.align(Alignment.TopCenter).padding(top = d(80f)).fillMaxWidth(),
        )
        Text(
            when (phase) { Dictation.Phase.WAITING -> "Mac schreibt …"; Dictation.Phase.RECORDING -> "Sprich jetzt …"; else -> if (started) "" else "…" },
            color = C.faint, fontSize = s(13.5f), lineHeight = s(13.5f * 1.35f), textAlign = TextAlign.Center,
            modifier = Modifier.align(Alignment.TopCenter).padding(top = d(96f), start = d(30f), end = d(30f)).fillMaxWidth(),
        )
        Row(
            Modifier.align(Alignment.BottomCenter).padding(start = d(30f), end = d(30f), bottom = d(12f)).fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(d(5f)), verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                Modifier.size(d(32f)).clip(CircleShape).background(C.card2).clickable { Dictation.cancel(); onDone() },
                contentAlignment = Alignment.Center,
            ) { Icon(WIcons.x, contentDescription = "Verwerfen", tint = C.text, modifier = Modifier.size(d(15f))) }
            Box(
                Modifier.weight(1f).height(d(34f)).clip(RoundedCornerShape(d(17f))).background(C.accent).clickable {
                    if (Dictation.phase.value != Dictation.Phase.RECORDING) return@clickable
                    Dictation.finish { text ->
                        val name = text.trim().trimEnd('.', '!', '?').take(60)
                        if (name.isNotBlank()) { Conn.rename(id, name); Conn.toastLater("Heißt jetzt „$name“") }
                        onDone()
                    }
                },
                contentAlignment = Alignment.Center,
            ) { Text("Übernehmen", color = C.onAccent, fontSize = s(12f), fontWeight = FontWeight.Bold) }
        }
    }
}

/* ───────── files ───────── */

@Composable
fun FilesScreen(path: String, onDir: (String) -> Unit, onFile: (String) -> Unit) {
    val folder by Conn.folder.collectAsState()
    LaunchedEffect(path) { Conn.listFiles(path) }
    val f = folder?.takeIf { it.path == path }
    SList(if (path == "~") "Dateien" else baseName(path)) {
        item { Crumb(path) }
        when {
            f == null -> item { Text("Lade …", color = C.faint, fontSize = s(10f)) }
            f.error != null -> item { Text(f.error, color = C.err, fontSize = s(11f)) }
            f.items.isEmpty() -> item { Text("Leer", color = C.faint, fontSize = s(10f)) }
            else -> f.items.forEach { it0 ->
                item {
                    val sub = "$path/${it0.name}"
                    Mi(if (it0.dir) WIcons.folder else WIcons.file, it0.name, dir = it0.dir) { if (it0.dir) onDir(sub) else onFile(sub) }
                }
            }
        }
    }
}

private val PREVIEW_EXT = Regex("\\.(md|txt|json|ts|tsx|js|jsx|mjs|cjs|py|kt|kts|java|swift|sh|zsh|ya?ml|toml|ini|css|scss|html|xml|sql|go|rs|rb|php|c|h|cpp|hpp|gradle|properties|log|csv)$", RegexOption.IGNORE_CASE)

/** Shell-safe path for typing into a terminal (keeps ~ expandable). */
private fun shellPath(p: String) = p.replace(Regex("([ '\"()&;|<>$`\\\\])"), "\\\\$1")

@Composable
fun FileMenu(path: String, termId: String, onPreview: () -> Unit, onDone: () -> Unit) {
    val terms by Conn.terms.collectAsState()
    val term = terms.firstOrNull { it.id == termId }
    SList(baseName(path)) {
        item { Crumb(path) }
        if (term != null) item {
            Mi(WIcons.paste, "Pfad einfügen", "→ ${term.title}") {
                Conn.keys(term.id, shellPath(path) + " ")
                Conn.toastLater("Pfad eingefügt")
                onDone()
            }
        }
        if (PREVIEW_EXT.containsMatchIn(path)) item { Mi(WIcons.eye, "Vorschau", onClick = onPreview) }
    }
}

@Composable
fun PreviewScreen(path: String) {
    val file by Conn.file.collectAsState()
    LaunchedEffect(path) { Conn.readFile(path) }
    val f = file?.takeIf { it.path == path }
    val md = path.endsWith(".md", ignoreCase = true)
    val lines = remember(f?.text) { f?.text?.split('\n')?.take(600) ?: emptyList() }
    SList(baseName(path)) {
        when {
            f == null -> item { Text("Lade …", color = C.faint, fontSize = s(10f)) }
            f.error != null -> item { Text(f.error, color = C.err, fontSize = s(11f)) }
            md -> lines.forEach { l -> item { Box(Modifier.fillMaxWidth()) { MdLine(l) } } }
            else -> lines.forEach { l ->
                item {
                    Text(
                        l.ifEmpty { " " }, color = Color(0xFFD6DAE2), fontSize = s(10f), lineHeight = s(14f),
                        fontFamily = FontFamily.Monospace, modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
        }
        if (f?.cut == true) item { Text("… gekürzt", color = C.faint, fontSize = s(10f)) }
    }
}
