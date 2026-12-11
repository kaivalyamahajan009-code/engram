"""Rebuild README images with Python, Pillow, matplotlib and Bun.

Run from any directory with `python docs/render_diagrams.py`.
The charts evaluate the TypeScript kernel directly through Bun.
"""

import json
import math
import os
from pathlib import Path
import shutil
import subprocess

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib import font_manager
from PIL import Image, ImageDraw, ImageFont


ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "docs"
SCALE = 2
BG = "#F6F3ED"
CARD = "#FFFDFA"
BORDER = "#C9C2B7"
INK = "#292522"
MUTED = "#625C55"
ACCENT = "#783F50"
CHARCOAL = "#34312F"
SECONDARY = "#766D60"
SLATE = "#615C5B"


def font_path(bold=False):
    windows = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
    segoe = windows / ("seguisb.ttf" if bold else "segoeui.ttf")
    if segoe.exists():
        return str(segoe)
    return font_manager.findfont(
        font_manager.FontProperties(family="DejaVu Sans", weight="bold" if bold else "normal")
    )


class Diagram:
    def __init__(self, height, title, subtitle):
        self.image = Image.new("RGB", (1200 * SCALE, height * SCALE), BG)
        self.draw = ImageDraw.Draw(self.image)
        self.text(40, 34, title, 36, bold=True)
        self.text(40, 88, subtitle, 22, MUTED)

    def text(self, x, y, value, size=24, color=INK, bold=False, center=False):
        font = ImageFont.truetype(font_path(bold), size * SCALE)
        self.draw.text(
            (x * SCALE, y * SCALE), value, font=font, fill=color,
            anchor="mt" if center else "lt",
        )

    def box(self, x, y, width, height, color=BORDER, fill=CARD):
        self.draw.rounded_rectangle(
            (x * SCALE, y * SCALE, (x + width) * SCALE, (y + height) * SCALE),
            radius=4 * SCALE, fill=fill, outline=color, width=2 * SCALE,
        )

    def path(self, points, color=MUTED, arrow=True, dashed=False):
        scaled = [(x * SCALE, y * SCALE) for x, y in points]
        if dashed:
            for (x, y), (xx, yy) in zip(scaled, scaled[1:]):
                length = math.hypot(xx - x, yy - y)
                for start in range(0, int(length), 16 * SCALE):
                    end = min(start + 8 * SCALE, length)
                    self.draw.line(
                        [(x + (xx - x) * p / length, y + (yy - y) * p / length)
                         for p in (start, end)], fill=color, width=2 * SCALE,
                    )
        else:
            self.draw.line(scaled, fill=color, width=2 * SCALE, joint="curve")
        if arrow:
            (a, b), (x, y) = points[-2:]
            angle = math.atan2(y - b, x - a)
            head = [(x * SCALE, y * SCALE)] + [
                ((x - 11 * math.cos(angle + delta)) * SCALE,
                 (y - 11 * math.sin(angle + delta)) * SCALE)
                for delta in (-0.48, 0.48)
            ]
            self.draw.polygon(head, fill=color)

    def node(self, x, y, width, height, title, lines=(), color=ACCENT):
        self.box(x, y, width, height, color)
        self.text(x + 22, y + 17, title, 27, color, True)
        for index, value in enumerate(lines):
            self.text(x + 22, y + 59 + 30 * index, value, 22, MUTED)

    def save(self, name):
        self.image.save(OUT / name, optimize=True)


def architecture():
    d = Diagram(1010, "One memory service across your tools", "Each client has its own identity. Authorized agents share the same stored memories.")
    d.node(40, 140, 720, 126, "Coding agents", [
        "Claude Code  ·  Codex  ·  Cursor  ·  OpenCode",
        "Gemini CLI  ·  Antigravity  ·  other MCP clients",
    ])
    d.node(800, 140, 360, 126, "Observatory", ["Browser dashboard", "Review, explore and administer"], CHARCOAL)
    d.path([(400, 266), (400, 332)], ACCENT)
    d.text(420, 284, "POST /mcp", 21, ACCENT)
    d.path([(980, 266), (980, 332)], CHARCOAL)
    d.text(997, 284, "/api/v1", 21, CHARCOAL)
    d.node(40, 332, 1120, 120, "Authentication and memory policy", [
        "Bearer tokens / admin sessions  →  signed context  →  workspace and project scope",
    ], SECONDARY)
    d.path([(390, 452), (390, 502)], SECONDARY)
    d.node(40, 502, 700, 170, "Memory operations", [
        "Context  ·  Recall  ·  Save  ·  Wrap  ·  Revise",
        "Search fusion, history, review and deletion",
        "Bun + Hono  /  @cortex/server + @cortex/db",
    ])
    d.node(800, 502, 360, 170, "Background worker", [
        "Periodic consolidation",
        "Embeddings and entity links",
        "Briefing cards and vault sync",
    ], SLATE)
    d.path([(390, 672), (390, 806)], ACCENT)
    d.text(410, 735, "Scoped transactions", 21, ACCENT)
    d.path([(900, 672), (900, 716), (700, 716), (700, 806)], SLATE)
    d.path([(1060, 672), (1060, 806)], SLATE, dashed=True)
    d.text(1080, 755, "Optional", 18, SLATE)
    d.node(40, 806, 700, 154, "PostgreSQL + pgvector", [
        "Memories, sources, versions, entities and relationships",
        "Row-level security  ·  review queue  ·  deletion ledger",
    ], CHARCOAL)
    d.node(800, 806, 360, 154, "OpenAI API", [
        "Embeddings and summaries",
        "Budgeted model calls",
    ], SLATE)
    d.text(40, 975, "Recall can also request embeddings and an explicit synthesized answer through the same model client.", 19, MUTED)
    d.save("architecture.png")


def handoff():
    d = Diagram(930, "A decision survives the switch between agents", "Example workflow for two clients authorized to work on the same repository.")
    positions = [180, 600, 1020]
    for x, name, color in zip(positions, ["Claude Code", "Engram", "Codex"], [ACCENT, SECONDARY, CHARCOAL]):
        d.box(x - 132, 142, 264, 62, color)
        d.text(x, 157, name, 28, color, True, center=True)
        d.path([(x, 204), (x, 820)], BORDER, arrow=False, dashed=True)

    def message(start, end, y, label, color):
        d.text((start + end) / 2, y - 33, label, 23, color, center=True)
        d.path([(start, y), (end, y)], color)

    message(180, 600, 266, "memory_context", ACCENT)
    message(600, 180, 325, "Project briefing + ctx", SECONDARY)
    message(180, 600, 392, "memory_save", ACCENT)
    d.box(240, 412, 560, 70, ACCENT)
    d.text(260, 427, "“Retry once because the upstream feed stalls.”", 23)
    message(180, 600, 540, "memory_wrap", ACCENT)
    d.text(194, 554, "Next step: test the timeout path", 21, MUTED)
    message(1020, 600, 634, "memory_context", CHARCOAL)
    message(600, 1020, 696, "Briefing + new ctx", SECONDARY)
    message(1020, 600, 758, "memory_recall", CHARCOAL)
    message(600, 1020, 820, "Decision + memory IDs", SECONDARY)
    d.text(40, 875, "Codex receives the project briefing, can retrieve the decision, and can continue the unfinished work.", 22, MUTED)
    d.save("agent-handoff.png")


def retrieval():
    d = Diagram(1040, "How a query becomes a useful memory", "Candidate searches run within the caller’s scope, status and time filters.")
    d.node(40, 138, 1120, 100, "memory_recall", ["Question + signed context + mode + optional historical dates"], ACCENT)
    d.path([(600, 238), (600, 274)], ACCENT, arrow=False)
    d.path([(132, 274), (1068, 274)], ACCENT, arrow=False)
    channels = [
        ("Dense", ["Vector", "similarity"], CHARCOAL),
        ("Full text", ["Word and", "stem matches"], ACCENT),
        ("Trigram", ["Similar", "wording"], SECONDARY),
        ("Graph", ["Entity links", "up to 2 hops"], SLATE),
        ("Prospective", ["Task and", "path triggers"], ACCENT),
        ("Temporal", ["Recent work", "and history"], CHARCOAL),
    ]
    for i, (name, lines, color) in enumerate(channels):
        x = 40 + i * 188
        cx = x + 90
        d.path([(cx, 274), (cx, 310)], ACCENT)
        d.box(x, 310, 180, 144, color)
        d.text(cx, 327, name, 24, color, True, center=True)
        for j, value in enumerate(lines):
            d.text(cx, 373 + j * 30, value, 21, MUTED, center=True)
        d.path([(cx, 454), (cx, 490)], color, arrow=False)
    d.path([(130, 490), (1070, 490)], MUTED, arrow=False)
    d.path([(600, 490), (600, 533)])
    d.node(200, 533, 800, 106, "Weighted reciprocal rank fusion", ["Combine active channel rankings with k = 60"], SECONDARY)
    d.path([(600, 639), (600, 679)], SECONDARY)
    d.node(200, 679, 800, 106, "Relevance × (0.6 + 0.4 × memory prior)", ["Retrievability, importance, trust, confidence and working-memory recency"], ACCENT)
    d.path([(600, 785), (600, 825)], ACCENT)
    d.node(200, 825, 800, 106, "Diverse results within a context budget", ["MMR selection  ·  token target  ·  abstain when evidence is weak"], CHARCOAL)
    d.text(40, 964, "Dense search needs query and stored embeddings. Temporal candidates serve recent/history modes.", 21, MUTED)
    d.text(40, 995, "The output contains memory IDs, content, scope, scores, trust labels and a recall receipt.", 21, MUTED)
    d.save("retrieval.png")


def knowledge_graph():
    d = Diagram(650, "Remember relationships as well as sentences", "Illustrative entity graph for an import pipeline. Every relationship can cite a stored memory.")
    d.node(40, 300, 300, 102, "Import job", ["Project component"], ACCENT)
    d.node(475, 150, 290, 102, "Upstream feed", ["External service"], CHARCOAL)
    d.node(475, 450, 290, 102, "Retry policy", ["Saved decision"], SECONDARY)
    d.node(900, 150, 260, 102, "Timeout", ["Failure mode"], SLATE)
    d.node(900, 450, 260, 102, "Timeout test", ["Open task"], ACCENT)
    d.path([(340, 326), (407, 326), (407, 201), (475, 201)], ACCENT)
    d.text(275, 271, "depends_on", 19, ACCENT)
    d.path([(340, 376), (407, 376), (407, 501), (475, 501)], SECONDARY)
    d.text(361, 421, "uses", 20, SECONDARY)
    d.path([(765, 201), (900, 201)], CHARCOAL)
    d.text(832, 164, "causes", 20, CHARCOAL, center=True)
    d.path([(765, 501), (900, 501)], ACCENT)
    d.text(832, 464, "informs", 20, ACCENT, center=True)
    d.path([(620, 252), (620, 450)], SECONDARY)
    d.text(641, 337, "motivates", 21, SECONDARY)
    d.text(40, 598, "Graph recall starts from named entities, follows up to two edges, then returns the linked memories.", 22, MUTED)
    d.save("knowledge-graph.png")


def kernel_data():
    bun = shutil.which("bun.exe") if os.name == "nt" else shutil.which("bun")
    if not bun:
        raise RuntimeError("Bun must be on PATH to evaluate the memory kernel")
    code = """
        import { computeFastTrace, computeInitialStability, computeRetrievability,
          computeReinforcementUpdate } from './packages/kernel/src/cognitive.ts';
        const hours = Array.from({length: 385}, (_, i) => i / 4);
        const days = Array.from({length: 361}, (_, i) => i / 4);
        const kinds = ['event', 'decision', 'preference'];
        const curves = kinds.map(kind => {
          const stability = computeInitialStability({kind, importance: 5});
          return {kind, stability, values: days.map(day => computeRetrievability(day, stability))};
        });
        const signals = ['passive_impression', 'used_id', 'corroborated', 'human_confirmed', 'wrong_id'];
        const feedback = signals.map(signal => ({signal,
          ...computeReinforcementUpdate(10, 0.5, signal, null, 86400000)}));
        console.log(JSON.stringify({hours, fast: hours.map(computeFastTrace), days, curves, feedback}));
    """
    return json.loads(subprocess.check_output(
        [bun, "--no-env-file", "-e", code], cwd=ROOT, text=True,
    ))


def memory_charts():
    data = kernel_data()
    font_manager.fontManager.addfont(font_path())
    plt.rcParams.update({
        "font.family": font_manager.FontProperties(fname=font_path()).get_name(),
        "font.size": 13, "text.color": INK, "axes.labelcolor": MUTED,
        "xtick.color": MUTED, "ytick.color": MUTED, "axes.edgecolor": BORDER,
        "axes.facecolor": BG, "figure.facecolor": BG, "savefig.facecolor": BG,
    })
    fig = plt.figure(figsize=(12, 10.7), dpi=180)
    fig.text(.035, .96, "What fades, and what strengthens", fontsize=24, weight="bold")
    fig.text(.035, .927, "Computed from Engram’s memory kernel using illustrative inputs.", color=MUTED, fontsize=14)
    grid = fig.add_gridspec(2, 2, left=.075, right=.965, bottom=.12, top=.82, hspace=.62, wspace=.28)
    fast = fig.add_subplot(grid[0, 0])
    slow = fig.add_subplot(grid[0, 1])
    feedback = fig.add_subplot(grid[1, :])
    for ax in (fast, slow, feedback):
        ax.spines[["top", "right"]].set_visible(False)
        ax.grid(axis="y", color=BORDER, linewidth=.6, alpha=.7)
        ax.set_axisbelow(True)
    fast.set_title("Recent working memory", loc="left", pad=20, color=ACCENT, weight="bold")
    fast.plot(data["hours"], data["fast"], color=ACCENT, linewidth=2.5)
    fast.fill_between(data["hours"], data["fast"], color=ACCENT, alpha=.12)
    fast.axvline(72, color=SECONDARY, linestyle="--", linewidth=1)
    fast.text(69, .8, "72 h cutoff", color=SECONDARY, ha="right")
    fast.set(xlabel="Hours since creation", ylabel="Fast-trace value", xlim=(0, 96), ylim=(0, 1.05), xticks=[0, 24, 48, 72, 96])
    slow.set_title("Longer-term retrievability", loc="left", pad=20, color=CHARCOAL, weight="bold")
    for curve, color, style in zip(data["curves"], [SECONDARY, CHARCOAL, ACCENT], ["--", ":", "-"]):
        slow.plot(data["days"], curve["values"], label=curve["kind"].capitalize(), color=color, linestyle=style, linewidth=2.5)
    slow.legend(frameon=False, loc="upper right", labelcolor=INK, fontsize=11)
    slow.set(xlabel="Days since creation", ylabel="Retrievability score", xlim=(0, 90), ylim=(0, 1.05), xticks=[0, 30, 60, 90])
    feedback.set_title("Feedback changes stability", loc="left", pad=22, color=SECONDARY, weight="bold")
    labels = ["Passive\nrecall", "Used in\na task", "Corroborated\nacross sessions", "Human\nconfirmation", "Flagged\nwrong"]
    values = [item["stabilityDays"] for item in data["feedback"]]
    bars = feedback.bar(labels, values, color=[BORDER, CHARCOAL, ACCENT, SECONDARY, SLATE], width=.58)
    feedback.axhline(10, color=MUTED, linestyle="--", linewidth=1)
    for bar, value in zip(bars, values):
        feedback.text(bar.get_x() + bar.get_width() / 2, value + .65, f"{value:g} days", ha="center", fontsize=13)
    feedback.text(4.6, 10.4, "10-day starting stability", color=MUTED, ha="right", fontsize=11)
    feedback.set(ylabel="Stability after one signal (days)", ylim=(0, 24))
    feedback.tick_params(axis="x", length=0, pad=10)
    fig.text(.035, .045, "Decay examples use importance 5 and the kernel’s default inputs, with no reinforcement.", fontsize=12, color=MUTED)
    fig.text(.035, .022, "Feedback bars show one eligible signal. All values are illustrative outputs from the implemented formulas.", fontsize=12, color=MUTED)
    fig.savefig(OUT / "memory-curves.png")
    plt.close(fig)


if __name__ == "__main__":
    architecture()
    handoff()
    retrieval()
    knowledge_graph()
    memory_charts()
    print("Rendered five README figures in docs/")
