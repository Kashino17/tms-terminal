package com.tms.watch

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.dp

/**
 * The mockup's icons, path for path (mockups/watch/watch.js → IC). 24×24 viewBox,
 * round caps and joins, stroke widths as in the mockup. <rect>/<circle> are
 * written out as paths.
 */
object WIcons {
    private fun rect(x: Float, y: Float, w: Float, h: Float, r: Float) =
        "M${x + r} ${y}h${w - 2 * r}a$r $r 0 0 1 $r ${r}v${h - 2 * r}a$r $r 0 0 1 -$r ${r}h-${w - 2 * r}a$r $r 0 0 1 -$r -${r}v-${h - 2 * r}a$r $r 0 0 1 $r -${r}z"

    private fun circle(cx: Float, cy: Float, r: Float) =
        "M${cx - r} ${cy}a$r $r 0 1 0 ${2 * r} 0a$r $r 0 1 0 -${2 * r} 0z"

    private fun icon(name: String, sw: Float, vararg paths: String, filled: Boolean = false): ImageVector {
        val b = ImageVector.Builder(name = name, defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f)
        for (d in paths) {
            b.addPath(
                pathData = PathParser().parsePathString(d).toNodes(),
                fill = if (filled) SolidColor(Color.Black) else null,
                stroke = if (filled) null else SolidColor(Color.Black),
                strokeLineWidth = sw,
                strokeLineCap = StrokeCap.Round,
                strokeLineJoin = StrokeJoin.Round,
            )
        }
        return b.build()
    }

    val mic = icon("mic", 2f, rect(9f, 2.5f, 6f, 12f, 3f), "M5 11a7 7 0 0 0 14 0M12 18v3.5")
    val keys = icon(
        "keys", 2f, rect(2.5f, 5f, 19f, 14f, 3f),
        "M6.5 9h.01M10.5 9h.01M14.5 9h.01M18 9h-.5M6.5 12.5h.01M10.5 12.5h.01M14.5 12.5h.01M17.5 12.5h.01M8 16h8",
    )
    val book = icon(
        "book", 1.9f,
        "M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z",
        "M4 20.5A2.5 2.5 0 0 0 6.5 23H20v-5",
        "M8.5 7.5h7M8.5 11h5",
    )
    val enter = icon("enter", 2.2f, "M20 5v7a3 3 0 0 1-3 3H5", "m9 11-4 4 4 4")
    val x = icon("x", 2.4f, "M6 6l12 12M18 6 6 18")
    val down = icon("down", 2.4f, "m6 9 6 6 6-6")
    val back = icon("back", 2.6f, "m15 5-7 7 7 7")
    val plus = icon("plus", 2.4f, "M12 5v14M5 12h14")
    val term = icon("term", 2f, rect(3f, 4f, 18f, 16f, 2.5f), "m7 9 3 3-3 3M12.5 15H17")
    val send = icon("send", 2.2f, "M5 12h13", "m12 6 6 6-6 6")
    val play = icon("play", 2f, "M7 4.5v15l12-7.5z", filled = true)
    val eye = icon("eye", 2f, "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z", circle(12f, 12f, 3f))
    val folder = icon("folder", 2f, "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z")
    val file = icon("file", 2f, "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z", "M14 3v5h5")
    val rename = icon("rename", 2f, "M4 20h4L19 9l-4-4L4 16z", "m13.5 6.5 4 4")
    val trash = icon("trash", 2f, "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3")
    val view = icon("view", 2f, rect(3f, 4f, 18f, 16f, 2.5f), "M7 9h10M7 12.5h7M7 16h9")
    val text = icon("text", 2f, "M4 19 9 5l5 14M5.8 14h6.4M15.5 19l3-8 3 8M16.4 16.6h4.2")
    val paste = icon("paste", 2f, "M9 4h6v3H9z", "M15 5.5h2a2 2 0 0 1 2 2V19a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7.5a2 2 0 0 1 2-2h2", "M9 13h6M9 16.5h4")
    val mac = icon("mac", 2f, rect(3f, 4f, 18f, 12f, 2f), "M2 20h20")
    val win = icon("win", 2f, rect(3f, 4f, 18f, 13f, 1.5f), "M9 21h6M12 17v4")
    val phone = icon("phone", 2f, rect(6f, 2.5f, 12f, 19f, 2.5f), "M11 18.5h2")
}
