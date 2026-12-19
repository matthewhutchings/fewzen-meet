# ruff: noqa: E501 - HTML and CSS templates
"""Publish matched local results only after checking that all variants are present."""

import csv
import json
import math
from pathlib import Path
from statistics import fmean

OUT = Path(__file__).resolve().parents[3] / ".fewzen-avatar/lab/mouth-model/theval"
MODES = {
    "driver": "Driver only",
    "trained": "Trained",
    "adaptive": "Adaptive",
    "restore": "Restored",
    "stable": "Stable",
}
METRICS = {
    "mouth_quality": ("Mouth quality", 2),
    "lip_dynamics": ("Lip motion", 4),
    "eyebrow_dynamics": ("Brow motion", 5),
    "lip_sync": ("Speech mismatch", 4),
    "silent_lip_stability": ("Silent variation", 5),
}
CASES = {
    f"{portrait}-contact-{line}-performance": f"{portrait.title()} · {line}"
    for portrait in ("business", "studio", "relaxed")
    for line in ("calls", "figures", "tomorrow")
}


def scores(metric: str) -> dict:
    """Reject incomplete, duplicated or nonfinite output from upstream scripts."""
    expected = {f"{case}-{mode}" for case in CASES for mode in MODES}
    data = {}
    with (OUT / f"{metric}.csv").open() as stream:
        for row in csv.reader(stream):
            if row and row[0].endswith(".mp4"):
                key = Path(row[0]).stem
                expected.remove(key)
                if not math.isfinite(float(row[1])):
                    raise ValueError(key)
                data[key] = float(row[1])
    if expected:
        raise ValueError(sorted(expected))
    return data


STYLE = """
*{box-sizing:border-box}body{background:#101817;color:#ecf4f1;font:16px/1.55 system-ui;
margin:0 auto;padding:28px 5vw 60px;max-width:1080px}a,b,strong{color:#9feacc}
nav,header{display:flex;justify-content:space-between;align-items:center;gap:18px}
nav,small{color:#b4cac3;font-size:.86rem}h1{font-size:clamp(2rem,5vw,3rem);
letter-spacing:-.045em;line-height:1.1;margin:32px 0 10px}h2{margin:28px 0 8px}
p{color:#c4d4d0;max-width:80ch;margin:8px 0 16px}figure{margin:0}
video{display:block;width:100%;border-radius:12px;background:#202b28}
figcaption{display:grid;grid-template-columns:1fr 1fr;text-align:center;margin:8px 0}
section{display:grid;grid-template-columns:1fr 1fr;gap:28px;align-items:center;margin:22px 0}
article{overflow:auto}table{border-collapse:collapse;width:100%;white-space:nowrap;
font-variant-numeric:tabular-nums}td,th{text-align:right;padding:10px 12px;
border-bottom:1px solid #32423e}th:first-child{text-align:left}thead{font-size:14px;color:#bacbc5}
tr:last-child td,tr:last-child th{border-bottom:0}tr.active{background:#203a32;color:#a0f1cf}
details{margin:16px 0;padding:12px 0;border-top:1px solid #32423e}
summary{cursor:pointer;color:#9feacc}footer,aside{font-size:.91rem;color:#b7cac3}
aside{border-left:3px solid #ddbd83;padding:0 14px}footer{margin-top:24px}
@media(max-width:780px){section{display:block}figure{margin:0 0 20px}body{font-size:15px}
th,td{padding:8px}nav{flex-wrap:wrap}}
"""


def score_rows(raw: dict) -> str:
    """Give every test case equal weight for the upstream metrics."""
    rows = []
    for mode, label in MODES.items():
        cells = []
        for metric, (_, places) in METRICS.items():
            mean = fmean(raw[metric][f"{case}-{mode}"] for case in CASES)
            cells.append(f"<td>{mean:.{places}f}</td>")
        cls = "active" if mode == "stable" else ""
        rows.append(f'<tr class="{cls}"><th>{label}</th>{"".join(cells)}</tr>')
    return "".join(rows)


def timing() -> str:
    """Show independent timing checks when SyncNet is installed locally."""
    log = OUT / "sync.log"
    if not log.is_file():
        return ""
    entries = {}
    for line in log.read_text().splitlines():
        filename, result = line.split(" ", 1)
        entries[filename] = json.loads(result)
    if set(entries) != {f"{case}-stable.mp4" for case in CASES}:
        raise ValueError(log)
    aligned = sum(data["lip_delay_ms"] == 0 for data in entries.values())
    detected = sum(
        data[f"with_{ms}ms_added"] == ms
        for data in entries.values()
        for ms in (-200, 200)
    )
    n = len(entries)
    return f"""<aside><b>SyncNet timing</b> · Stable had no measured offset in
        {aligned} of {n} clips at 40 ms resolution. The timing check recovered
        {detected} of {2 * n} simulated shifts of ±200 ms exactly.
        This checks overall alignment. Look at individual sounds in the replay.</aside>"""


def build() -> str:
    """Summarize equal-weight clip means and distinguish local diagnostics."""
    raw = {metric: scores(metric) for metric in METRICS}
    motion = json.loads((OUT / "motion.json").read_text())
    if motion.keys() != CASES.keys():
        raise ValueError(OUT / "motion.json")
    headers = "".join(f"<th>{label}</th>" for label, _ in METRICS.values())
    matched = []
    wins = 0
    quality = raw["mouth_quality"]
    for case, label in CASES.items():
        a, b = quality[case + "-restore"], quality[case + "-stable"]
        previous = motion[case]["restore"]["temporal_change"]
        current = motion[case]["stable"]["temporal_change"]
        wins += current < previous
        matched.append(
            f"<tr><th>{label}</th><td>{previous:.2f} → {current:.2f}</td>"
            f"<td>{a:.2f} → {b:.2f}</td></tr>"
        )

    def total(version: str, field: str) -> int:
        return sum(c[version][field] for c in motion.values())

    fast = total("stable", "moving_pairs")
    pairs = total("stable", "pairs")
    versions = ("restore", "stable")
    changes = []
    for name, label in (
        ("temporal_change", "Frame difference"),
        ("contrast_fast", "Fast lip contrast"),
        ("contrast_all", "Overall lip contrast"),
    ):
        a, b = (fmean(c[v][name] for c in motion.values()) for v in versions)
        changes.append(f"<tr><th>{label}</th><td>{a:.2f}</td><td>{b:.2f}</td></tr>")
    for key, label, count in (
        ("jumps", "Large jaw steps", None),
        ("seals", "P/B/M closures", "expected"),
        ("exposed", "F/V tooth detections", "labial"),
    ):
        cells = []
        for version in versions:
            suffix = f" / {total(version, count)}" if count else ""
            cells.append(f"<td>{total(version, key)}{suffix}</td>")
        changes.append(f"<tr><th>{label}</th>{''.join(cells)}</tr>")
    video = ""
    if (OUT.parents[1] / "stable-review.mp4").is_file():
        video = """
        <figure><video controls playsinline preload="metadata" src="/stable-review.mp4"></video>
        <figcaption><span>Restored · left</span><b>Stable · right</b></figcaption></figure>"""
    wide = ""
    if (OUT.parents[1] / "stable-rehearsal.mp4").is_file():
        wide = '<a href="/stable-rehearsal.mp4">Watch in widescreen ↗</a>'
    return f"""<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Moving lips · Fewzen Lab</title><style>{STYLE}</style>
    <nav><a href="/">← Fewzen Lab</a><span>LOCAL EVALUATION · {len(CASES) * len(MODES)} CLIPS</span>{wide}</nav>
    <main><h1>Lip stability and teeth</h1>
    <p>Stable had smaller differences between motion-aligned frames in <strong>{wins} of {len(CASES)}
    matched clips</strong>. Watch the lower lip on “both”, the upper teeth on “five”
    and the transition into a pause.</p>
    <section>{video}<div><article><table>
    <thead><tr><th>Local test</th><th>Restored</th><th>Stable</th></tr></thead>
    <tbody>{"".join(changes)}</tbody></table></article>
    <small>Fast lip contrast covers the fastest quarter of each clip
    ({fast} of {pairs} pairs for Stable). Tooth detection uses colour and brightness.
    Listen and watch to judge the contact.</small></div></section>
    {timing()}
    <h2>Five THEval measurements</h2>
    <p>Each row averages the same three lines in Fable across Business, Studio and Relaxed.
    Each clip counts equally. The values use separate scales.</p>
    <article><table><thead><tr><th>Version</th>{headers}</tr></thead>
    <tbody>{score_rows(raw)}</tbody></table></article>
    <p>MUSIQ estimates image quality on mouth crops. Higher is better for that measure.
    Lip and brow motion describe variation. More movement alone can look unnatural.
    Lower speech mismatch means mouth opening follows volume more closely.
    Lower silent variation means a steadier mouth during pauses.</p>
    <aside>A sharp crop can still contain implausible teeth. These raw measurements cannot
    establish a percentage of realism. We have no matched recording of you speaking for
    reference.</aside>
    <details><summary>Restored → Stable by portrait and line</summary>
    <article><table><thead><tr><th>Test</th><th>Frame difference</th><th>Mouth quality</th>
    </tr></thead><tbody>{"".join(matched)}</tbody></table></article></details>
    <details><summary>How the local motion tests work</summary>
    <p>Because the jaw paths differ, this test now estimates landmarks and optical flow
    independently on each encoded clip. Both versions were measured again. Lip contrast
    measures the absolute difference from a lightly blurred copy in 8-bit luminance units.
    Frame difference measures changes after motion compensation, excluding the mouth
    interior and newly revealed pixels. A change can mean shimmer, real changes in
    texture or tracking error.</p>
    <p>A large jaw step means the inner lip gap changed by more than eight pixels
    in one 40 ms frame. Closures use a 1.6 pixel threshold within 60 ms of the scheduled
    contact. F/V counts frames with a strong sound cue and at least five light,
    low-redness pixels near the upper incisors. These are local checks outside THEval.</p>
    </details></main>
    <footer><a href="https://github.com/Newbyl/THEval" rel="noreferrer">THEval source</a>
    · <a href="https://arxiv.org/abs/2511.04520" rel="noreferrer">Paper</a>
    · Five of eight metrics · Run again with <code>./Fewzen.command --evaluate</code></footer></html>"""


if __name__ == "__main__":
    stage = OUT / "index.tmp"
    stage.write_text(build(), encoding="utf-8")
    stage.replace(OUT / "index.html")
