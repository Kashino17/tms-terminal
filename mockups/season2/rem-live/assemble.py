#!/usr/bin/env python3
"""Baut liquid-deck/rem-live.html = echte index.html + Demo-Simulator + Rem-Live-Raum.
Nach Änderungen an index.html neu laufen lassen; rem-live.css/js werden live nachgeladen."""
import pathlib
root = pathlib.Path(__file__).parent.parent
d = root / 'liquid-deck'
s = (d / 'index.html').read_text()
sim = '<script src="../shared/sim.js" charset="utf-8"></script>'
assert s.count(sim) == 1
s = s.replace(sim, '<script src="fold-sim.js" charset="utf-8"></script>')
css = '<link rel="stylesheet" href="fold.css">'
assert s.count(css) == 1
s = s.replace(css, css + '\n<link rel="stylesheet" href="../rem-live/rem-live.css">')
end = '</body>'
assert s.count(end) == 1
s = s.replace(end, '''<script src="../rem-live/vendor/live2dcubismcore.min.js"></script>
<script src="../rem-live/vendor/pixi.min.js"></script>
<script src="../rem-live/vendor/cubism4.min.js"></script>
<script src="../rem-live/rem-live.js"></script>
</body>''')
s = s.replace('<title>', '<title>Rem Live · ', 1)
(d / 'rem-live.html').write_text(s)
print('rem-live.html geschrieben')
