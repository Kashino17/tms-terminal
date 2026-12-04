package com.tms.watch

import android.content.Context
import androidx.concurrent.futures.SuspendToFutureAdapter
import androidx.wear.protolayout.ActionBuilders
import androidx.wear.protolayout.ColorBuilders.argb
import androidx.wear.protolayout.DeviceParametersBuilders.DeviceParameters
import androidx.wear.protolayout.DimensionBuilders.dp
import androidx.wear.protolayout.DimensionBuilders.expand
import androidx.wear.protolayout.LayoutElementBuilders
import androidx.wear.protolayout.LayoutElementBuilders.LayoutElement
import androidx.wear.protolayout.ModifiersBuilders
import androidx.wear.protolayout.ResourceBuilders
import androidx.wear.protolayout.TimelineBuilders
import androidx.wear.protolayout.material.ChipColors
import androidx.wear.protolayout.material.CompactChip
import androidx.wear.protolayout.material.Text
import androidx.wear.protolayout.material.Typography
import androidx.wear.protolayout.material.layouts.PrimaryLayout
import androidx.wear.tiles.RequestBuilders
import androidx.wear.tiles.TileBuilders
import androidx.wear.tiles.TileService
import com.google.common.util.concurrent.ListenableFuture
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

private const val TEXT = 0xFFF0F2F6.toInt()
private const val DIM = 0xA3F0F2F6.toInt()
private const val FAINT = 0x61F0F2F6.toInt()
private const val ACCENT = 0xFF8AB8FF.toInt()
private const val ON_ACCENT = 0xFF071021.toInt()
private const val WARN = 0xFFFBBF24.toInt()
private const val OK = 0xFF4ADE80.toInt()
private const val CARD = 0xFF1D1F24.toInt()

/** Tile: who waits, who works — one tap opens that terminal. */
class TmsTile : TileService() {
    override fun onTileRequest(req: RequestBuilders.TileRequest): ListenableFuture<TileBuilders.Tile> =
        SuspendToFutureAdapter.launchFuture {
            val prefs = getSharedPreferences("tms", Context.MODE_PRIVATE)
            // Fresh list when reachable (WLAN or phone), else the last one seen.
            val fresh = withContext(Dispatchers.IO) { runCatching { Links.oneShot(emptyList(), waitFor = "list", timeoutMs = 6000) }.getOrNull() }
            if (!fresh.isNullOrBlank()) prefs.edit().putString("tile_list", fresh).apply()
            val list = runCatching { JSONObject(prefs.getString("tile_list", null) ?: "{}") }.getOrNull() ?: JSONObject()
            TileBuilders.Tile.Builder()
                .setResourcesVersion("1")
                .setFreshnessIntervalMillis(10 * 60_000L)
                .setTileTimeline(TimelineBuilders.Timeline.fromLayoutElement(layout(this@TmsTile, list, fresh != null, req.deviceConfiguration)))
                .build()
        }

    override fun onTileResourcesRequest(req: RequestBuilders.ResourcesRequest): ListenableFuture<ResourceBuilders.Resources> =
        SuspendToFutureAdapter.launchFuture { ResourceBuilders.Resources.Builder().setVersion("1").build() }

    private fun open(ctx: Context, id: String?, tag: String): ModifiersBuilders.Clickable {
        val act = ActionBuilders.AndroidActivity.Builder().setPackageName(ctx.packageName).setClassName(MainActivity::class.java.name)
        if (id != null) act.addKeyToExtraMapping("open", ActionBuilders.AndroidStringExtra.Builder().setValue(id).build())
        return ModifiersBuilders.Clickable.Builder().setId(tag).setOnClick(ActionBuilders.LaunchAction.Builder().setAndroidActivity(act.build()).build()).build()
    }

    private fun text(ctx: Context, t: String, typo: Int, color: Int) =
        Text.Builder(ctx, t).setTypography(typo).setColor(argb(color)).setMaxLines(1).build()

    private fun layout(ctx: Context, list: JSONObject, live: Boolean, dp: DeviceParameters): LayoutElement {
        val arr = list.optJSONArray("terms")
        val terms = if (arr == null) emptyList() else (0 until arr.length()).map { arr.getJSONObject(it) }
        val state = { o: JSONObject -> o.optString("state").takeIf { it != "null" }.orEmpty() }
        val waiting = terms.count { state(it) == "waiting" }
        val working = terms.count { state(it) == "working" }
        val summary = when {
            terms.isEmpty() -> if (live) "Keine Terminals" else "Nicht verbunden"
            waiting > 0 -> "$waiting wartet" + if (working > 0) " · $working arbeitet" else ""
            working > 0 -> "$working ${if (working > 1) "arbeiten" else "arbeitet"}"
            else -> "Alles ruhig"
        }
        // Waiting first, then working, then the rest.
        val order = terms.sortedBy { when (state(it)) { "waiting" -> 0; "working" -> 1; else -> 2 } }.take(3)
        val col = LayoutElementBuilders.Column.Builder().setWidth(expand()).setHorizontalAlignment(LayoutElementBuilders.HORIZONTAL_ALIGN_CENTER)
        col.addContent(text(ctx, summary, Typography.TYPOGRAPHY_CAPTION1, if (waiting > 0) WARN else DIM))
        order.forEachIndexed { i, o ->
            val st = state(o)
            val dot = when (st) { "waiting" -> WARN; "working" -> ACCENT; "done" -> OK; else -> FAINT }
            col.addContent(LayoutElementBuilders.Spacer.Builder().setHeight(dp(4f)).build())
            col.addContent(
                LayoutElementBuilders.Row.Builder()
                    .setVerticalAlignment(LayoutElementBuilders.VERTICAL_ALIGN_CENTER)
                    .setModifiers(
                        ModifiersBuilders.Modifiers.Builder()
                            .setClickable(open(ctx, o.optString("id"), "t$i"))
                            .setBackground(ModifiersBuilders.Background.Builder().setColor(argb(CARD)).setCorner(ModifiersBuilders.Corner.Builder().setRadius(dp(14f)).build()).build())
                            .setPadding(ModifiersBuilders.Padding.Builder().setStart(dp(10f)).setEnd(dp(10f)).setTop(dp(5f)).setBottom(dp(5f)).build())
                            .build(),
                    )
                    .addContent(text(ctx, "●", Typography.TYPOGRAPHY_CAPTION2, dot))
                    .addContent(LayoutElementBuilders.Spacer.Builder().setWidth(dp(6f)).build())
                    .addContent(text(ctx, o.optString("title").take(18), Typography.TYPOGRAPHY_CAPTION1, TEXT))
                    .build(),
            )
        }
        return PrimaryLayout.Builder(dp)
            .setResponsiveContentInsetEnabled(true)
            .setPrimaryLabelTextContent(text(ctx, "TMS", Typography.TYPOGRAPHY_CAPTION1, ACCENT))
            .setContent(col.build())
            .setPrimaryChipContent(
                CompactChip.Builder(ctx, "Öffnen", open(ctx, null, "app"), dp).setChipColors(ChipColors(argb(ACCENT), argb(ON_ACCENT))).build(),
            )
            .build()
    }
}
