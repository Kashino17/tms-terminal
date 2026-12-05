package com.tms.terminal.rem

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.Point
import android.graphics.Shader
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.hardware.display.DisplayManager
import android.os.Handler
import android.os.Looper
import android.text.TextUtils
import android.view.Display
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import android.view.animation.LinearInterpolator
import android.view.animation.PathInterpolator
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import com.tms.terminal.R
import com.tms.terminal.bubble.BubbleConfig
import com.tms.terminal.bubble.BubbleRules
import kotlin.math.abs
import kotlin.math.hypot

/**
 * Rem outside TMS: her circle and, beside it, a speech bubble (matte, opaque — a work
 * surface, no glass). Same gestures as the Rem circle in the app: hold = talk (250 ms
 * still), drag = move (to the "z z" target = sleep 15 min), short press = open TMS
 * with the room.
 */
class RemOverlay(
    private val ctx: Context,
    private val config: BubbleConfig,
    private val callbacks: Callbacks,
    private val log: (String) -> Unit = {},
) {
    interface Callbacks {
        fun onHold(down: Boolean)
        fun onTap()
        fun onSnooze()
    }

    private val wm = ctx.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    private val main = Handler(Looper.getMainLooper())
    private val density = ctx.resources.displayMetrics.density
    private fun dp(v: Int) = (v * density).toInt()
    private val ease = PathInterpolator(0.2f, 0f, 0f, 1f)
    private val spring = PathInterpolator(0.34f, 1.4f, 0.64f, 1f)

    var visible = false
        private set

    // ── circle ──────────────────────────────────────────────────────────
    private val circle = RemCircleView(ctx, dp(56).toFloat(), density)
    private val size = dp(84)               // window: face + room for the ring / pulse
    private val circleParams = params(size, size)
    private var attached = false
    private var homeX = -1
    private var homeY = -1

    // ── speech bubble ───────────────────────────────────────────────────
    private val youWho = label("DU", Color.argb(140, 236, 232, 255))
    // Compact (field 05.12.: the bubble covered half the screen): only her latest words.
    private val youText = text(14f, Color.rgb(223, 234, 255), Typeface.NORMAL).apply { maxLines = 2 }
    private val remWho = label("REM", Color.rgb(255, 179, 107))
    private val remText = text(14f, Color.rgb(236, 232, 255), Typeface.BOLD).apply { maxLines = 3 }
    private val confTo = label("", Color.rgb(138, 184, 255))
    private val confText = text(14.5f, Color.rgb(236, 232, 255), Typeface.BOLD)
    private val confFill = View(ctx).apply { setBackgroundColor(Color.rgb(138, 184, 255)); pivotX = 0f }
    private val confX = TextView(ctx).apply {
        text = "✕"; textSize = 14f; gravity = Gravity.CENTER; setTextColor(Color.rgb(236, 232, 255))
        background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(Color.argb(22, 255, 255, 255)) }
        contentDescription = "Nicht senden"
    }
    private val confBox = FrameLayout(ctx).apply {
        background = GradientDrawable().apply {
            setColor(Color.rgb(34, 30, 58)); cornerRadius = dp(11).toFloat(); setStroke(dp(1), Color.argb(64, 138, 184, 255))
        }
        setPadding(dp(10), dp(8), dp(38), dp(9))
        val col = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        // Her own wording can be long: a few lines, the end cut (the room shows it whole).
        confText.maxLines = 7; confText.ellipsize = android.text.TextUtils.TruncateAt.END
        col.addView(confTo); col.addView(confText, lp(top = 3))
        val track = FrameLayout(ctx).apply {
            background = GradientDrawable().apply { setColor(Color.argb(26, 255, 255, 255)); cornerRadius = dp(2).toFloat() }
            clipToOutline = true
        }
        track.addView(confFill, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        col.addView(track, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(3)).apply { topMargin = dp(7) })
        addView(col)
        addView(confX, FrameLayout.LayoutParams(dp(28), dp(28), Gravity.TOP or Gravity.END).apply { setMargins(0, -dp(2), -dp(32), 0) })
        visibility = View.GONE
    }
    private val youBox = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL; addView(youWho); addView(youText) }
    private val remBox = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL; addView(remWho); addView(remText); visibility = View.GONE }
    private val talk = LinearLayout(ctx).apply {
        orientation = LinearLayout.VERTICAL
        background = GradientDrawable().apply {
            setColor(Color.rgb(23, 20, 42)); cornerRadius = dp(16).toFloat(); setStroke(dp(1), Color.argb(26, 255, 255, 255))
        }
        elevation = dp(8).toFloat()
        setPadding(dp(12), dp(10), dp(12), dp(10))
        addView(youBox); addView(remBox, lp(top = 8)); addView(confBox, lp(top = 8))
        alpha = 0f
    }
    private val talkParams = params(WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT).apply {
        flags = flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
    }
    private var talkAttached = false
    private var talkOn = false
    private var confirmDone: ((Boolean) -> Unit)? = null

    // ── sleep target ────────────────────────────────────────────────────
    private val sleepSize = dp(64)
    private val sleepTarget = TextView(ctx).apply {
        text = "z z"; textSize = 15f; gravity = Gravity.CENTER; letterSpacing = 0.05f
        setTextColor(Color.argb(220, 255, 255, 255))
        background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(Color.argb(200, 18, 18, 24)); setStroke(dp(1), Color.argb(70, 255, 255, 255))
        }
        alpha = 0f
    }
    private val sleepParams = params(sleepSize, sleepSize).apply { flags = flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE }
    private var sleepAttached = false

    init {
        setupTouch()
        confX.setOnClickListener { finishConfirm(false) }
    }

    // ── public API ──────────────────────────────────────────────────────
    fun show() {
        if (visible && circle.isAttachedToWindow) return
        visible = true
        place()
        circleParams.x = homeX; circleParams.y = homeY
        try {
            if (!circle.isAttachedToWindow) wm.addView(circle, circleParams) else wm.updateViewLayout(circle, circleParams)
            attached = true
        } catch (e: Exception) {
            attached = false
            log("Rem-Fenster fehlgeschlagen: ${e.javaClass.simpleName}")
            return
        }
        // Opaque at once (the Fold's bubble process sometimes got no animation frames).
        circle.alpha = 1f; circle.scaleX = 0.9f; circle.scaleY = 0.9f
        circle.animate().scaleX(1f).scaleY(1f).setDuration(200).setInterpolator(spring).start()
        main.postDelayed({ circle.scaleX = 1f; circle.scaleY = 1f }, 350)
    }

    fun hide() {
        if (!visible) return
        visible = false
        finishConfirm(false)
        hideTalkNow()
        hideSleepTarget()
        circle.setHolding(false); circle.setLevel(0f)
        detach(circle); attached = false
    }

    fun setHolding(on: Boolean) = circle.setHolding(on)

    /** 0..1 — her voice (or yours while held) makes the ring pulse. */
    fun setLevel(fraction: Float) = circle.setLevel(fraction)

    /**
     * The speech bubble: [you] replaces the exchange (live grey until [youFinal]),
     * [rem] appends her words, [done] fades it 4 s later.
     */
    fun say(you: String? = null, youFinal: Boolean = false, rem: String? = null, done: Boolean = false) {
        if (!visible) return
        main.removeCallbacks(fadeTalk)
        if (you != null) {
            youWho.visibility = View.VISIBLE
            youText.text = you.ifEmpty { "…" }
            youText.setTextColor(if (youFinal) Color.rgb(223, 234, 255) else Color.argb(140, 223, 234, 255))
            youText.textSize = 14f
            youBox.visibility = View.VISIBLE
            if (!youFinal) { remText.text = ""; remBox.visibility = View.GONE; finishConfirm(false) }
        }
        if (!rem.isNullOrEmpty()) {
            remBox.visibility = View.VISIBLE
            remText.text = if (remText.text.isNullOrEmpty()) rem else "${remText.text} $rem"
        }
        showTalk()
        if (done) main.postDelayed(fadeTalk, 4000)
    }

    /** A hint on its own (too short, no connection …), gone after 4 s. */
    fun note(message: String) {
        if (!visible) return
        main.removeCallbacks(fadeTalk)
        finishConfirm(false)
        youWho.visibility = View.GONE
        youText.text = message; youText.textSize = 13.5f; youText.setTextColor(Color.argb(190, 236, 232, 255))
        youBox.visibility = View.VISIBLE
        remText.text = ""; remBox.visibility = View.GONE
        showTalk()
        main.postDelayed(fadeTalk, 4000)
    }

    /** Verbatim words about to go to a terminal: [secs] to stop them with ✕. */
    fun confirm(name: String, words: String, secs: Int, onDone: (Boolean) -> Unit) {
        if (!visible) { onDone(true); return }
        finishConfirm(false)
        main.removeCallbacks(fadeTalk)
        confirmDone = onDone
        confTo.text = "„ an $name"
        confText.text = words
        confBox.visibility = View.VISIBLE
        confFill.animate().cancel(); confFill.scaleX = 1f
        confFill.animate().scaleX(0f).setDuration(secs * 1000L).setInterpolator(LinearInterpolator()).start()
        main.postDelayed(confirmTimeout, secs * 1000L)
        // The ✕ must be tappable while the bar runs.
        setTalkTouchable(true)
        showTalk()
    }

    fun onScreenChanged() {
        if (!visible || !attached) return
        place()
        circleParams.x = homeX; circleParams.y = homeY
        try { wm.updateViewLayout(circle, circleParams) } catch (_: Exception) {}
        if (talkOn) placeTalk()
    }

    fun destroy() {
        main.removeCallbacksAndMessages(null)
        hide()
        detach(talk); talkAttached = false
        circle.release()
    }

    // ── speech bubble ───────────────────────────────────────────────────
    private val confirmTimeout = Runnable { finishConfirm(true) }

    private fun finishConfirm(ok: Boolean) {
        val done = confirmDone ?: return
        confirmDone = null
        main.removeCallbacks(confirmTimeout)
        confFill.animate().cancel()
        if (!ok) confFill.setBackgroundColor(Color.rgb(255, 138, 138))
        setTalkTouchable(false)
        done(ok)
        main.postDelayed({ if (confirmDone == null) { confBox.visibility = View.GONE; confFill.setBackgroundColor(Color.rgb(138, 184, 255)); if (talkOn) placeTalk() } }, 900)
    }

    private fun showTalk() {
        placeTalk()
        try {
            if (!talk.isAttachedToWindow) wm.addView(talk, talkParams) else wm.updateViewLayout(talk, talkParams)
            talkAttached = true
        } catch (_: Exception) { talkAttached = false; return }
        if (!talkOn) {
            talkOn = true
            talk.animate().cancel()
            talk.alpha = 1f; talk.translationY = dp(6).toFloat()
            talk.animate().translationY(0f).setDuration(220).setInterpolator(ease).start()
        }
    }

    private val fadeTalk = Runnable {
        if (confirmDone != null) return@Runnable
        talk.animate().alpha(0f).setDuration(250).setInterpolator(ease).withEndAction { if (talk.alpha == 0f) hideTalkNow() }.start()
    }

    private fun hideTalkNow() {
        main.removeCallbacks(fadeTalk)
        talkOn = false
        talk.animate().cancel(); talk.alpha = 0f
        detach(talk); talkAttached = false
        remText.text = ""
    }

    /** Beside the circle, on the side away from the screen edge; above unless the circle is high up. */
    private fun placeTalk() {
        val (w, h) = screen()
        val pad = (size - circle.face.toInt()) / 2
        val cx = circleParams.x + size / 2
        val right = cx > w / 2
        val gap = dp(8)
        val side = if (right) circleParams.x + pad - gap - dp(8) else w - (circleParams.x + size - pad + gap) - dp(8)
        val maxW = side.coerceIn(dp(160), dp(250))
        talk.measure(View.MeasureSpec.makeMeasureSpec(maxW, View.MeasureSpec.AT_MOST), View.MeasureSpec.makeMeasureSpec(h, View.MeasureSpec.AT_MOST))
        val tw = talk.measuredWidth.coerceAtLeast(dp(170)).coerceAtMost(maxW)
        val th = talk.measuredHeight
        talkParams.width = tw
        talkParams.x = (if (right) circleParams.x + pad - gap - tw else circleParams.x + size - pad + gap).coerceIn(dp(4), (w - tw - dp(4)).coerceAtLeast(dp(4)))
        val circleTop = circleParams.y + pad
        val circleBottom = circleParams.y + size - pad
        talkParams.y = (if (circleTop + size / 2 < h * 0.3f) circleTop else circleBottom - th).coerceIn(dp(24), (h - th - dp(8)).coerceAtLeast(dp(24)))
        if (talk.isAttachedToWindow) try { wm.updateViewLayout(talk, talkParams) } catch (_: Exception) {}
    }

    private fun setTalkTouchable(on: Boolean) {
        val f = WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
        talkParams.flags = if (on) talkParams.flags and f.inv() else talkParams.flags or f
        if (talk.isAttachedToWindow) try { wm.updateViewLayout(talk, talkParams) } catch (_: Exception) {}
    }

    // ── gestures ────────────────────────────────────────────────────────
    @SuppressLint("ClickableViewAccessibility")
    private fun setupTouch() {
        val slop = ViewConfiguration.get(ctx).scaledTouchSlop
        var downX = 0f; var downY = 0f; var startX = 0; var startY = 0
        var dragging = false; var held = false
        val hold = Runnable {
            held = true
            circle.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
            callbacks.onHold(true)
        }
        circle.setOnTouchListener { _, e ->
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downX = e.rawX; downY = e.rawY; startX = circleParams.x; startY = circleParams.y
                    dragging = false; held = false
                    main.postDelayed(hold, HOLD_MS)
                }
                MotionEvent.ACTION_MOVE -> {
                    if (held) return@setOnTouchListener true   // talking: the circle stays put
                    val dx = e.rawX - downX; val dy = e.rawY - downY
                    if (!dragging && hypot(dx, dy) > slop) {
                        dragging = true
                        main.removeCallbacks(hold)
                        showSleepTarget()
                    }
                    if (dragging) {
                        circleParams.x = startX + dx.toInt(); circleParams.y = startY + dy.toInt()
                        try { wm.updateViewLayout(circle, circleParams) } catch (_: Exception) {}
                        if (talkOn) placeTalk()
                        highlightSleep(overSleepTarget())
                    }
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    main.removeCallbacks(hold)
                    when {
                        // A cancelled hold still ends the talk (what was said goes to her).
                        held -> callbacks.onHold(false)
                        dragging -> {
                            val sleep = overSleepTarget()
                            hideSleepTarget()
                            if (sleep) { resetPosition(); callbacks.onSnooze() } else settleAfterDrag()
                        }
                        e.actionMasked == MotionEvent.ACTION_UP -> callbacks.onTap()
                    }
                    held = false; dragging = false
                }
            }
            true
        }
    }

    private fun resetPosition() {
        circleParams.x = homeX; circleParams.y = homeY
        try { if (attached) wm.updateViewLayout(circle, circleParams) } catch (_: Exception) {}
    }

    private fun settleAfterDrag() {
        val (w, h) = screen()
        val (x, y) = BubbleRules.placeBubble(circleParams.x.coerceAtLeast(0), circleParams.y.coerceAtLeast(0), w, h, size, dp(24))
        homeX = x; homeY = y
        resetPosition()
        config.remX = homeX; config.remY = homeY
        if (talkOn) placeTalk()
    }

    /** Saved place, or (first time) right edge in the upper third — away from the dictation bubble. */
    private fun place() {
        val (w, h) = screen()
        val y = if (config.remY >= 0) config.remY else (h * 0.25f).toInt()
        val (px, py) = BubbleRules.placeBubble(config.remX, y, w, h, size, dp(24))
        homeX = px; homeY = py
    }

    private fun showSleepTarget() {
        val (w, h) = screen()
        sleepParams.x = w / 2 - sleepSize / 2
        sleepParams.y = h - dp(150)
        if (!sleepAttached) {
            try { wm.addView(sleepTarget, sleepParams); sleepAttached = true } catch (_: Exception) { return }
        }
        sleepTarget.animate().cancel()
        sleepTarget.scaleX = 0.7f; sleepTarget.scaleY = 0.7f
        sleepTarget.animate().alpha(0.75f).scaleX(1f).scaleY(1f).setDuration(200).setInterpolator(spring).start()
    }

    private var sleepHot = false
    private fun highlightSleep(hot: Boolean) {
        if (hot == sleepHot) return
        sleepHot = hot
        if (hot) circle.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
        sleepTarget.animate().alpha(if (hot) 1f else 0.75f).scaleX(if (hot) 1.18f else 1f).scaleY(if (hot) 1.18f else 1f)
            .setDuration(140).setInterpolator(spring).start()
    }

    private fun hideSleepTarget() {
        sleepHot = false
        if (!sleepAttached) return
        sleepTarget.animate().cancel()
        detach(sleepTarget); sleepAttached = false; sleepTarget.alpha = 0f
    }

    private fun overSleepTarget(): Boolean {
        if (!sleepAttached) return false
        val cx = circleParams.x + size / 2f; val cy = circleParams.y + size / 2f
        val tx = sleepParams.x + sleepSize / 2f; val ty = sleepParams.y + sleepSize / 2f
        return abs(cx - tx) < dp(56) && abs(cy - ty) < dp(56)
    }

    // ── helpers ─────────────────────────────────────────────────────────
    private fun label(t: String, color: Int) = TextView(ctx).apply {
        text = t; textSize = 10.5f; setTextColor(color); typeface = Typeface.DEFAULT_BOLD; letterSpacing = 0.06f
    }

    private fun text(sp: Float, color: Int, style: Int) = TextView(ctx).apply {
        textSize = sp; setTextColor(color); setTypeface(typeface, style); setLineSpacing(0f, 1.15f)
        maxLines = 8; ellipsize = TextUtils.TruncateAt.START
    }

    private fun lp(top: Int) = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(top) }

    private fun screen(): Pair<Int, Int> = try {
        val d = (ctx.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager).getDisplay(Display.DEFAULT_DISPLAY)
        val p = Point()
        @Suppress("DEPRECATION") d.getRealSize(p)
        if (p.x > 0 && p.y > 0) Pair(p.x, p.y) else ctx.resources.displayMetrics.let { Pair(it.widthPixels, it.heightPixels) }
    } catch (_: Exception) { ctx.resources.displayMetrics.let { Pair(it.widthPixels, it.heightPixels) } }

    private fun detach(v: View) {
        try { if (v.isAttachedToWindow) wm.removeView(v) } catch (_: Exception) {}
    }

    private fun params(w: Int, h: Int) = WindowManager.LayoutParams(
        w, h,
        WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
            WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
            WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
        PixelFormat.TRANSLUCENT,
    ).apply { gravity = Gravity.TOP or Gravity.START }

    companion object {
        /** Same as the in-app circle (rem-live.js CIRCLE_HOLD_MS). */
        const val HOLD_MS = 250L
    }
}

/** Rem's face in a circle; orange ring, blue while held, the ring pulses with the level. */
class RemCircleView(ctx: Context, val face: Float, private val density: Float) : View(ctx) {
    private val bitmap: Bitmap? = BitmapFactory.decodeResource(ctx.resources, R.drawable.rem_face)
    private val facePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        bitmap?.let { shader = BitmapShader(it, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP) }
    }
    private val bg = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(29, 24, 56) }
    private val ring = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val halo = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val shaderMatrix = Matrix()
    private var holding = false
    private var level = 0f
    private var shown = 0f

    init {
        isHapticFeedbackEnabled = true
        contentDescription = "Rem – halten zum Sprechen"
    }

    fun setHolding(on: Boolean) { if (holding != on) { holding = on; invalidate() } }

    fun setLevel(f: Float) {
        val v = f.coerceIn(0f, 1f)
        if (abs(v - level) < 0.02f) return
        level = v; invalidate()
    }

    fun release() { bitmap?.recycle() }

    override fun onDraw(canvas: Canvas) {
        val cx = width / 2f; val cy = height / 2f; val r = face / 2f
        // Smooth the pulse a little (no animator: the level comes ~10× a second).
        shown += (level - shown) * 0.6f
        val accent = if (holding) Color.rgb(138, 184, 255) else Color.rgb(255, 179, 107)
        if (shown > 0.02f || holding) {
            halo.color = Color.argb((40 + 70 * shown).toInt(), Color.red(accent), Color.green(accent), Color.blue(accent))
            canvas.drawCircle(cx, cy, r + (3 + 11 * shown) * density, halo)
        }
        canvas.drawCircle(cx, cy, r, bg)
        bitmap?.let {
            val s = face / minOf(it.width, it.height)
            shaderMatrix.setScale(s, s)
            shaderMatrix.postTranslate(cx - it.width * s / 2, cy - it.height * s / 2)
            facePaint.shader.setLocalMatrix(shaderMatrix)
            canvas.drawCircle(cx, cy, r, facePaint)
        }
        ring.color = accent
        ring.strokeWidth = (if (holding) 3f else 2f) * density
        canvas.drawCircle(cx, cy, r, ring)
        if (abs(level - shown) > 0.02f) postInvalidateOnAnimation()
    }
}
