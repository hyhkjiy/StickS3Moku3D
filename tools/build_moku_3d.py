#!/usr/bin/env python3
"""Build Moku 3D sprite-stacking parts, crisp facial decals, bundle data, and visual check sheet.

Geometry uses a smooth 3D SDF metaball union (smooth-min of a plump lower belly ellipsoid and a
rounded head dome) so the silhouette reads as a real ink droplet at every yaw. The facial decals
are authored on a 22x14 pixel grid and, at render time, are splatted onto the *actual* ellipsoid
front surface (exported as `bodyShape`) instead of a flat plane, so the face never floats.
"""
from __future__ import annotations

import base64
import json
import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

SKILL_SCRIPTS = Path("/Users/james/.agents/skills/sprite-stacking/scripts")
sys.path.insert(0, str(SKILL_SCRIPTS))

from articulate import (  # noqa: E402
    MAT_GLASS,
    MAT_SATIN,
    VoxelVolume,
    build_rig_viewer,
    export_decal,
    export_part,
    write_rig_manifest,
)

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "assets" / "moku3d"

# Rig bounds: X right [0..38), Y front (+y) [0..50), Z up [0..42)
BOUNDS = (38, 50, 42)
CX, CY = 18.5, 18.5

# Smooth-min metaball body description, mirrored by the renderer for decal surface placement.
BELLY = {"c": (CX, CY + 0.6, 14.2), "r": (14.4, 12.8, 13.0)}
HEAD = {"c": (CX, CY, 27.2), "r": (10.6, 9.8, 10.3)}
BODY_K = 0.42

# 4-tone hue-shifted glossy ink ramp (reads crisply on the pitch-black StickS3 LCD)
INK_DEEP = (27, 31, 41)
INK_MID = (40, 45, 58)
INK_WARM_TOP = (58, 66, 82)
INK_RIM_GLOSS = (86, 98, 120)


def _smin(a: np.ndarray, b: np.ndarray, k: float) -> np.ndarray:
    """Polynomial smooth-minimum for organic droplet/pear metaball blending."""
    h = np.clip(0.5 + 0.5 * (b - a) / k, 0.0, 1.0)
    return b * (1.0 - h) + a * h - k * h * (1.0 - h)


def build_body() -> VoxelVolume:
    """Sculpt Moku's plump pear-droplet liquid ink body via smooth 3D SDF metaball union."""
    vol = VoxelVolume(*BOUNDS)
    W, L, H = BOUNDS
    zz, yy, xx = np.mgrid[0:H, 0:L, 0:W].astype(np.float32)

    bcx, bcy, bcz = BELLY["c"]
    brx, bry, brz = BELLY["r"]
    hcx, hcy, hcz = HEAD["c"]
    hrx, hry, hrz = HEAD["r"]

    d_belly = np.sqrt(((xx - bcx) / brx) ** 2 + ((yy - bcy) / bry) ** 2 + ((zz - bcz) / brz) ** 2) - 1.0
    d_head = np.sqrt(((xx - hcx) / hrx) ** 2 + ((yy - hcy) / hry) ** 2 + ((zz - hcz) / hrz) ** 2) - 1.0
    sdf = _smin(d_belly, d_head, BODY_K)

    mask = (sdf <= 0.0) & (zz >= 1)
    # Soft seated contact rim: trim the outermost ring of the ground slice only.
    mask = mask & ~((zz == 1) & (sdf > -0.085))

    vol.occ[mask] = True
    vol.mat[mask] = MAT_SATIN
    vol.rgb[mask] = INK_MID

    dx = xx - CX
    dy = yy - CY

    # Only the hidden rear and the ground contact stay dark; the live normal shading supplies
    # the left/right volume, so a baked half-body shadow would just flatten Moku into a slab.
    sh_mask = mask & ((dy < -8.4) | (zz <= 2))
    vol.rgb[sh_mask] = INK_DEEP

    # Warm highlight only on the crown cap, so the body never turns into grey blotches.
    hi_mask = mask & (zz >= 35)
    vol.rgb[hi_mask] = INK_WARM_TOP

    # Thin glossy liquid specular crescents (upper-left rim + lower-right belly rim).
    shell = mask & (sdf > -0.10)
    gloss_ul = shell & (dx < -7.6) & (dy > 1.8) & (zz >= 22) & (zz <= 32)
    gloss_lr = shell & (dx > 10.4) & (dy > 2.8) & (zz >= 9) & (zz <= 16)
    vol.rgb[gloss_ul | gloss_lr] = INK_RIM_GLOSS
    vol.mat[gloss_ul | gloss_lr] = MAT_GLASS

    return vol


def build_ear(side: int) -> tuple[VoxelVolume, tuple[float, float, float]]:
    """Sculpt a rounded ink ear nubbin anchored into the head dome."""
    vol = VoxelVolume(*BOUNDS)
    W, L, H = BOUNDS
    ex = CX + side * 5.5
    ey = CY - 0.4
    ez = 36.4
    rx, ry, rz = 3.2, 2.85, 4.1

    zz, yy, xx = np.mgrid[0:H, 0:L, 0:W].astype(np.float32)
    tilt_x = (xx - ex) - side * (zz - 33.4) * 0.20
    d2 = (tilt_x / rx) ** 2 + ((yy - ey) / ry) ** 2 + ((zz - ez) / rz) ** 2
    mask = (d2 <= 1.0) & (zz >= 33.4)

    vol.occ[mask] = True
    vol.rgb[mask] = INK_MID
    vol.mat[mask] = MAT_SATIN

    hi = mask & ((zz > ez + 1.2) | (tilt_x < -0.7))
    sh = mask & ~hi & ((tilt_x > 0.9) | (yy < ey - 0.8))
    gloss = mask & (d2 > 0.52) & (zz > ez + 1.4) & (tilt_x < -0.3) & (yy >= ey)
    vol.rgb[hi] = INK_WARM_TOP
    vol.rgb[sh] = INK_DEEP
    vol.rgb[gloss] = INK_RIM_GLOSS
    vol.mat[gloss] = MAT_GLASS

    pivot = (CX + side * 5.1, ey, 33.4)
    return vol, pivot


def build_hand(side: int) -> tuple[VoxelVolume, tuple[float, float, float]]:
    """Sculpt a cute round ink paw resting on Moku's front-side belly."""
    vol = VoxelVolume(*BOUNDS)
    W, L, H = BOUNDS
    hx = CX + side * 9.7
    hy = CY + 10.6
    hz = 12.0
    rx, ry, rz = 3.4, 3.1, 3.4

    zz, yy, xx = np.mgrid[0:H, 0:L, 0:W].astype(np.float32)
    d2 = ((xx - hx) / rx) ** 2 + ((yy - hy) / ry) ** 2 + ((zz - hz) / rz) ** 2
    mask = d2 <= 1.0

    vol.occ[mask] = True
    vol.rgb[mask] = INK_MID
    vol.mat[mask] = MAT_SATIN

    hi = mask & (zz > hz + 0.6) & ((xx - hx) < 0.9)
    sh = mask & ~hi & (zz < hz - 0.7)
    gloss = mask & (d2 > 0.55) & (zz > hz + 0.9) & ((yy - hy) > 0.5)
    vol.rgb[hi] = INK_WARM_TOP
    vol.rgb[sh] = INK_DEEP
    vol.rgb[gloss] = INK_RIM_GLOSS
    vol.mat[gloss] = MAT_GLASS

    pivot = (CX + side * 9.0, CY + 5.6, 16.8)
    return vol, pivot


def build_foot(side: int) -> tuple[VoxelVolume, tuple[float, float, float]]:
    """Sculpt a small rounded foot pad peeking out at the base."""
    vol = VoxelVolume(*BOUNDS)
    W, L, H = BOUNDS
    fx = CX + side * 9.8
    fy = CY + 6.2
    fz = 2.0
    rx, ry, rz = 3.5, 4.0, 2.0

    zz, yy, xx = np.mgrid[0:H, 0:L, 0:W].astype(np.float32)
    d2 = ((xx - fx) / rx) ** 2 + ((yy - fy) / ry) ** 2 + ((zz - fz) / rz) ** 2
    mask = (d2 <= 1.0) & (zz >= 1)

    vol.occ[mask] = True
    vol.rgb[mask] = INK_DEEP
    vol.mat[mask] = MAT_SATIN
    hi = mask & (zz >= 2) & ((yy - fy) > 0.5)
    vol.rgb[hi] = INK_WARM_TOP

    pivot = (CX + side * 8.4, CY + 4.6, 2.6)
    return vol, pivot


def build_soul_flame(angry: bool = False) -> tuple[VoxelVolume, tuple[float, float, float]]:
    """Sculpt Moku's glowing belly soul-flame, nestled on the front of the belly."""
    vol = VoxelVolume(*BOUNDS)
    W, L, H = BOUNDS
    yy, xx = np.mgrid[0:L, 0:W].astype(np.float32)

    fx, fy = CX, CY + 14.0
    z_bot, z_top = 9, 17
    for z in range(z_bot, z_top + 1):
        u = (z - z_bot) / float(z_top - z_bot)
        if u < 0.36:
            r = 2.15 + 1.25 * math.sin((u / 0.36) * math.pi * 0.5)
        else:
            t = (u - 0.36) / 0.64
            r = max(1.3, 3.4 * ((1.0 - t) ** 0.82))
        sway_x = 0.5 * math.sin(u * math.pi * 1.1) if u > 0.45 else 0.0
        d2 = ((xx - (fx + sway_x)) / r) ** 2 + ((yy - fy) / (r * 0.72)) ** 2
        mask = d2 <= 1.0
        if not mask.any():
            continue

        vol.occ[z][mask] = True
        vol.emi[z][mask] = True
        vol.mat[z][mask] = MAT_GLASS

        if not angry:
            core = mask & (d2 <= 0.28) & (u < 0.52)
            mid = mask & ~core & (d2 <= 0.66)
            outer = mask & ~core & ~mid
            vol.rgb[z][outer] = (20, 136, 248)
            vol.rgb[z][mid] = (72, 214, 255)
            vol.rgb[z][core] = (236, 253, 255)
        else:
            # Blue outer flame tongue + blazing orange-red inner core, matching the ANGRY artwork.
            hot_core = mask & (d2 <= 0.24) & (u < 0.45)
            orange_heart = mask & ~hot_core & (d2 <= 0.60) & (u < 0.72)
            blue_aura = mask & ~hot_core & ~orange_heart
            vol.rgb[z][blue_aura] = (36, 162, 255)
            vol.rgb[z][orange_heart] = (255, 102, 24)
            vol.rgb[z][hot_core] = (255, 246, 208)

    pivot = (fx, fy, 9.0)
    return vol, pivot


def build_holo_keyboard() -> tuple[VoxelVolume, tuple[float, float, float]]:
    """Sculpt a compact glowing cyan holographic keypad with distinct individual keycaps."""
    vol = VoxelVolume(*BOUNDS)
    x0, x1 = 9.0, 29.0
    y0, y1 = 33.0, 40.0

    # Dim navy deck + one bright cyan rim so the panel reads as a hologram, not a light bar.
    vol.rrect_prism(x0, x1, y0, y1, 1, 1, r=1.6, col=(8, 34, 62), material=MAT_GLASS)
    vol.rrect_prism(x0, x1, y0, y1, 1, 1, r=1.6, wall=1.0, col=(30, 156, 216), emissive=True, material=MAT_GLASS)

    # Single-voxel keycaps with 2px gaps: readable rows instead of one solid cyan slab.
    for ky in (34, 36, 38):
        for kx in range(11, 28, 3):
            vol.set(kx, ky, 1, (132, 226, 252), emissive=True, material=MAT_GLASS)

    pivot = (CX, 36.5, 1.0)
    return vol, pivot


# ==============================================================================
# Crisp 2D Facial Expression Decals (22x14 pixel grid)
# ==============================================================================

EYE_CREAM = (246, 238, 218, 255)
EYE_PUPIL = (14, 17, 24, 255)
EYE_SHINE = (255, 255, 255, 255)
MOUTH_RED = (228, 84, 80, 255)
MOUTH_DARK = (96, 26, 32, 255)
GLASSES_FRAME = (14, 18, 26, 255)
GLASSES_RIM = (128, 154, 188, 255)
INK_LID = (33, 39, 53, 255)

# One char = one art pixel, pasted verbatim so every expression stays crisp and symmetric.
FACE_PALETTE = {
    "c": EYE_CREAM,
    "p": EYE_PUPIL,
    "w": EYE_SHINE,
    "r": MOUTH_RED,
    "d": MOUTH_DARK,
    "f": GLASSES_FRAME,
    "l": GLASSES_RIM,
    "k": INK_LID,
}
FACE_W, FACE_H = 22, 14

EYE_OPEN = [
    "..cc..",
    ".cccc.",
    "cccccc",
    "ccppcc",
    "cppppc",
    "cppppc",
    "ccppcc",
    "cccccc",
    ".cccc.",
]
EYE_UP = [
    "..cc..",
    ".cccc.",
    "cccccc",
    "cppppc",
    "cppppc",
    "ccppcc",
    "cccccc",
    ".cccc.",
]
EYE_DOWN = [
    "..cc..",
    ".cccc.",
    "cccccc",
    "cccccc",
    "ccppcc",
    "cppppc",
    "cppppc",
    "ccppcc",
    ".cccc.",
]
EYE_ARCH = [
    "..cc..",
    ".cccc.",
    "cc..cc",
]
EYE_LINE = ["cccccc"]
EYE_CLOSED = [
    "c....c",
    ".cccc.",
]
EYE_SPIRAL = [
    "..ccc..",
    ".c...c.",
    "c.ccp.c",
    "c.c.p.c",
    "c.cc..c",
    ".c...c.",
    "..ccc..",
]
EYE_WINK = [
    "cc....",
    "..cc..",
    "....cc",
    "..cc..",
    "cc....",
]


def _blank_grid() -> list[list[str]]:
    return [["." for _ in range(FACE_W)] for _ in range(FACE_H)]


def _stamp(grid: list[list[str]], art: list[str], x0: int, y0: int) -> None:
    for dy, row in enumerate(art):
        for dx, ch in enumerate(row):
            x, y = x0 + dx, y0 + dy
            if 0 <= x < FACE_W and 0 <= y < FACE_H:
                grid[y][x] = ch


def _grid_to_image(grid: list[list[str]]) -> Image.Image:
    im = Image.new("RGBA", (FACE_W, FACE_H), (0, 0, 0, 0))
    px = im.load()
    for y in range(FACE_H):
        for x in range(FACE_W):
            ch = grid[y][x]
            if ch != ".":
                px[x, y] = FACE_PALETTE[ch]
    return im


def build_face_decals() -> dict[str, Image.Image]:
    """Author all nine expressions on a 22x14 grid; left eye at x=2, right at x=13."""
    faces: dict[str, Image.Image] = {}
    LX, RX = 2, 13
    EY = 2

    # 1. IDLE: big glossy cream eyes, centered pupils, a 1px glint on each.
    g = _blank_grid()
    _stamp(g, EYE_OPEN, LX, EY)
    _stamp(g, EYE_OPEN, RX, EY)
    g[4][LX + 1] = "w"
    g[4][RX + 1] = "w"
    faces["idle"] = _grid_to_image(g)

    # 1b. BLINK: two flat cream lids.
    g = _blank_grid()
    _stamp(g, EYE_LINE, LX, 7)
    _stamp(g, EYE_LINE, RX, 7)
    faces["blink"] = _grid_to_image(g)

    # 2. HAPPY: arch eyes + a small open smile.
    g = _blank_grid()
    _stamp(g, EYE_ARCH, LX, 3)
    _stamp(g, EYE_ARCH, RX, 3)
    _stamp(g, [".dd.", "drrd", ".rr."], 9, 9)
    faces["happy"] = _grid_to_image(g)

    # 3. LISTENING: wide eyes with pupils raised toward the stretched radar ear.
    g = _blank_grid()
    _stamp(g, EYE_UP, LX, EY)
    _stamp(g, EYE_UP, RX, EY)
    g[3][LX + 1] = "w"
    g[3][RX + 1] = "w"
    faces["listening"] = _grid_to_image(g)

    # 4. WORKING: eyes cast down at the holo-keyboard, dark geek glasses on top.
    g = _blank_grid()
    _stamp(g, EYE_DOWN, LX, EY)
    _stamp(g, EYE_DOWN, RX, EY)
    for fx0 in (1, 12):
        for x in range(fx0, fx0 + 8):
            g[3][x] = "l"
            g[12][x] = "f"
        for y in range(4, 12):
            g[y][fx0] = "f"
            g[y][fx0 + 7] = "f"
    g[6][9] = "l"
    g[6][10] = "l"
    g[6][11] = "l"
    g[6][0] = "l"
    g[6][21] = "l"
    faces["working"] = _grid_to_image(g)

    # 5. ANGRY: ink lids slant down toward the nose plus hard brows.
    g = _blank_grid()
    _stamp(g, EYE_OPEN, LX, EY)
    _stamp(g, EYE_OPEN, RX, EY)
    for i in range(6):
        for y in range(0, 2 + i // 2):
            g[y][LX + 5 - i] = "k"
    for i in range(6):
        for y in range(0, 2 + i // 2):
            g[y][RX + i] = "k"
    faces["angry"] = _grid_to_image(g)

    # 6. DIZZY: spiral eyes with a small stunned mouth.
    g = _blank_grid()
    _stamp(g, EYE_SPIRAL, LX, 3)
    _stamp(g, EYE_SPIRAL, RX, 3)
    _stamp(g, ["dr"], 10, 12)
    faces["dizzy"] = _grid_to_image(g)

    # 7. SLEEPY: heavy lids over the eyes plus a wide yawn.
    g = _blank_grid()
    _stamp(g, EYE_OPEN, LX, EY)
    _stamp(g, EYE_OPEN, RX, EY)
    for i in range(6):
        for y in range(2, 5):
            g[y][LX + i] = "k"
            g[y][RX + i] = "k"
        g[5][LX + i] = "c"
        g[5][RX + i] = "c"
    _stamp(g, ["..dd..", ".drrd.", ".drrd.", "..rr.."], 8, 9)
    faces["sleepy"] = _grid_to_image(g)

    # 8. SLEEPING: calm closed arcs.
    g = _blank_grid()
    _stamp(g, EYE_CLOSED, LX, 7)
    _stamp(g, EYE_CLOSED, RX, 7)
    faces["sleeping"] = _grid_to_image(g)

    # 9. WAKING: one wide eye plus a squeezed wink.
    g = _blank_grid()
    _stamp(g, EYE_OPEN, LX, EY)
    g[4][LX + 1] = "w"
    _stamp(g, EYE_WINK, RX, 4)
    _stamp(g, [".dd.", "drrd", ".rr."], 9, 9)
    faces["waking"] = _grid_to_image(g)

    return faces


# ==============================================================================
# Verification sheet: software sprite-stack renderer with surface-hugging decals
# ==============================================================================

def _front_y(x: float, z: float) -> float | None:
    """Approximate front surface Y of the metaball body at local (x, z), mirroring the renderer."""
    best = None
    for shape in (BELLY, HEAD):
        cx, cy, cz = shape["c"]
        rx, ry, rz = shape["r"]
        a = 1.0 - ((x - cx) / rx) ** 2 - ((z - cz) / rz) ** 2
        if a <= 0.0:
            continue
        y = cy + ry * math.sqrt(a)
        if best is None or y > best:
            best = y
    return best


def _uri(path: Path) -> str:
    return "data:image/png;base64," + base64.b64encode(path.read_bytes()).decode("ascii")


def render_verification_sheet(bundle: dict, out_path: Path) -> None:
    parts_data = {}
    for p in bundle["parts"]:
        s_arr = np.asarray(Image.open(OUT_DIR / p["slices"]).convert("RGBA"))
        n_arr = np.asarray(Image.open(OUT_DIR / p["normals"]).convert("RGBA"))
        e_arr = np.asarray(Image.open(OUT_DIR / p["emissive"]).convert("RGBA")) if p.get("emissive") else None
        w, l, h = p["w"], p["l"], p["h"]
        pts = []
        for z in range(h):
            sl = s_arr[:, z * w : (z + 1) * w]
            nl = n_arr[:, z * w : (z + 1) * w]
            el = e_arr[:, z * w : (z + 1) * w] if e_arr is not None else None
            ys, xs = np.nonzero(sl[:, :, 3] > 127)
            for y, x in zip(ys, xs):
                r, g, b, _ = sl[y, x]
                nx = nl[y, x, 0] / 127.5 - 1.0
                ny = nl[y, x, 1] / 127.5 - 1.0
                nz = nl[y, x, 2] / 127.5 - 1.0
                emi = bool(el is not None and el[y, x, 3] > 127)
                pts.append((x + p["offset"][0], y + p["offset"][1], z + p["offset"][2], r, g, b, nx, ny, nz, emi))
        parts_data[p["name"]] = {"meta": p, "pts": pts}

    faces_arr = {
        name: np.asarray(Image.open(OUT_DIR / meta["file"]).convert("RGBA"))
        for name, meta in bundle["faces"].items()
    }

    def render_tile(yaw_deg: float, pitch_deg: float, state_name: str) -> Image.Image:
        aw, ah, scale = 45, 80, 3
        buf = np.zeros((ah, aw, 3), dtype=np.uint8)
        buf[:] = (5, 7, 11)
        zbuf = np.full((ah, aw), -1e9, dtype=np.float32)
        idbuf = np.zeros((ah, aw), dtype=np.uint8)
        emibuf = np.zeros((ah, aw), dtype=bool)

        yaw = math.radians(yaw_deg)
        pitch = math.radians(pitch_deg)
        squash = math.sin(pitch)
        lift = math.cos(pitch)
        ct, st = math.cos(yaw), math.sin(yaw)

        squash_z, spread_xy, jump_z, shear = 1.0, 1.0, 0.0, 0.0
        show_kbd = state_name == "working"
        angry_flame = state_name == "angry"
        flame_active = state_name != "sleeping"

        if state_name == "sleeping":
            squash_z, spread_xy = 0.40, 1.40
        elif state_name == "sleepy":
            squash_z, spread_xy = 0.88, 1.06
        elif state_name == "happy":
            squash_z, spread_xy, jump_z = 1.10, 0.95, 7.0
        elif state_name == "angry":
            squash_z, spread_xy = 0.93, 1.13
        elif state_name == "dizzy":
            shear, squash_z, spread_xy = 0.14, 0.90, 1.06
        elif state_name == "waking":
            squash_z, spread_xy = 1.08, 0.96

        cx_scr, cy_scr = 22.0, 60.0
        lx, ly, lz = -0.52, 0.48, 0.70

        part_order = ["body", "ear_l", "ear_r", "foot_l", "foot_r", "hand_l", "hand_r"]
        if flame_active:
            part_order.append("flame_angry" if angry_flame else "flame_blue")
        if show_kbd:
            part_order.append("holo_kbd")

        for pid, pname in enumerate(part_order, start=1):
            if state_name == "sleeping" and pname in ("foot_l", "foot_r", "hand_l", "hand_r"):
                continue
            kbd_pivot = parts_data["holo_kbd"]["meta"]["pivot"] if "holo_kbd" in parts_data else [CX, 37.0, 1.5]
            for x, y, z, r, g, b, nx, ny, nz, emi in parts_data[pname]["pts"]:
                vx, vy, vz = x - CX, y - CY, z
                if pname == "holo_kbd":
                    a_k = -0.70
                    dy_k = vy - kbd_pivot[1]
                    dz_k = vz - kbd_pivot[2]
                    vy = kbd_pivot[1] + dy_k * math.cos(a_k) - dz_k * math.sin(a_k)
                    vz = kbd_pivot[2] + dy_k * math.sin(a_k) + dz_k * math.cos(a_k)
                if pname != "holo_kbd":
                    if state_name == "listening" and pname == "ear_r":
                        vz = 33.4 + (vz - 33.4) * 1.62
                        vx += (vz - 33.4) * 0.16
                    if state_name in ("happy", "waking") and pname in ("hand_l", "hand_r"):
                        side = -1 if pname == "hand_l" else 1
                        vx += side * 2.2
                        vz += 10.5
                        vy -= 2.4
                    if state_name == "sleepy" and pname == "hand_l":
                        vx += 1.6
                        vz += 6.4
                        vy += 1.2
                    if state_name == "working" and pname in ("hand_l", "hand_r"):
                        vy += 5.4
                        vz -= 4.6

                    bend = min(1.0, max(0.0, vz / 32.0)) ** 1.42
                    vx = vx * spread_xy + shear * 16.0 * bend
                    vy = vy * spread_xy
                    vz = vz * squash_z + jump_z

                wx = ct * vx - st * vy
                wy = st * vx + ct * vy
                sx = int(round(cx_scr + wx))
                sy = int(round(cy_scr + wy * squash - vz * lift))
                if sx < 1 or sx >= aw - 1 or sy < 1 or sy >= ah - 1:
                    continue
                depth = wy * lift + vz * squash

                if emi:
                    cr, cg, cb = (min(255, int(v * 1.12 + 10)) for v in (r, g, b))
                else:
                    wnx = ct * nx - st * ny
                    wny = st * nx + ct * ny
                    ndl = wnx * lx + wny * ly + nz * lz
                    shade = 0.86 + 0.30 * min(1.0, max(0.0, ndl * 0.5 + 0.5))
                    cr, cg, cb = int(r * shade), int(g * shade), int(b * shade * 1.04)
                    if flame_active and pname == "body" and (y - CY) > 6.8 and 8 <= z <= 20 and abs(x - CX) < 6.4:
                        atten = max(0.0, 1.0 - math.hypot((x - CX) / 6.4, (z - 13.0) / 7.0)) * 0.55
                        if angry_flame:
                            cr += int(120 * atten)
                            cg += int(40 * atten)
                        else:
                            cg += int(46 * atten)
                            cb += int(110 * atten)
                    cr, cg, cb = max(0, min(255, cr)), max(0, min(255, cg)), max(0, min(255, cb))

                if depth > zbuf[sy, sx]:
                    zbuf[sy, sx] = depth
                    buf[sy, sx] = (cr, cg, cb)
                    idbuf[sy, sx] = pid
                    emibuf[sy, sx] = emi
                df = depth - 1.1
                for ny_i, nx_i in ((sy, sx - 1), (sy, sx + 1), (sy - 1, sx), (sy + 1, sx)):
                    if df > zbuf[ny_i, nx_i]:
                        zbuf[ny_i, nx_i] = df
                        buf[ny_i, nx_i] = (cr, cg, cb)
                        idbuf[ny_i, nx_i] = pid

        # Surface-hugging crisp decal: forward-splat every texel onto the real ellipsoid front.
        if ct > -0.05:
            f_arr = faces_arr[state_name]
            fh, fw, _ = f_arr.shape
            u_scale = 0.92
            # v_scale is applied in deformed space, so a flattened pancake needs a tighter step.
            v_scale = 0.95 if state_name != "sleeping" else 0.50
            face_z_top = 31.0 * squash_z + jump_z
            top_bend = min(1.0, max(0.0, (face_z_top - jump_z) / (32.0 * squash_z))) ** 1.42
            shift_x = shear * 16.0 * top_bend

            for v in range(fh):
                for u in range(fw):
                    texel = f_arr[v, u]
                    if texel[3] < 128:
                        continue
                    lx_f = (u - (fw - 1) * 0.5) * u_scale * spread_xy
                    lz_f = (face_z_top - v * v_scale - jump_z) / max(0.35, squash_z)
                    y_surf = _front_y(CX + lx_f / max(0.4, spread_xy), lz_f)
                    if y_surf is None:
                        continue
                    vy_f = (y_surf - CY) * spread_xy + 1.35
                    vz_f = lz_f * squash_z + jump_z
                    vx_f = lx_f + shift_x * (vz_f / max(1.0, 32.0))

                    wx = ct * vx_f - st * vy_f
                    wy = st * vx_f + ct * vy_f
                    sx = int(round(cx_scr + wx))
                    sy = int(round(cy_scr + wy * squash - vz_f * lift))
                    if sx < 1 or sx >= aw - 1 or sy < 1 or sy >= ah - 1:
                        continue
                    depth = wy * lift + vz_f * squash + 0.9
                    if depth >= zbuf[sy, sx] - 0.7:
                        zbuf[sy, sx] = depth
                        buf[sy, sx] = texel[:3]
                        idbuf[sy, sx] = 99

        rim_col = (44, 56, 76)
        for y in range(1, ah - 1):
            for x in range(1, aw - 1):
                if idbuf[y, x] == 0:
                    if (
                        (idbuf[y, x - 1] and idbuf[y, x - 1] < 90)
                        or (idbuf[y, x + 1] and idbuf[y, x + 1] < 90)
                        or (idbuf[y - 1, x] and idbuf[y - 1, x] < 90)
                        or (idbuf[y + 1, x] and idbuf[y + 1, x] < 90)
                    ):
                        buf[y, x] = rim_col

        ys_e, xs_e = np.nonzero(emibuf)
        for y, x in zip(ys_e, xs_e):
            ec = buf[y, x].astype(np.float32)
            for dy_g in range(-2, 3):
                for dx_g in range(-2, 3):
                    d2 = dx_g * dx_g + dy_g * dy_g
                    if d2 == 0 or d2 > 5:
                        continue
                    yy_g, xx_g = y + dy_g, x + dx_g
                    if 0 <= yy_g < ah and 0 <= xx_g < aw and idbuf[yy_g, xx_g] == 0:
                        if (xx_g + yy_g) % 2 == 0 or d2 <= 2:
                            k = 0.34 if d2 <= 2 else 0.16
                            buf[yy_g, xx_g] = np.clip(buf[yy_g, xx_g] + ec * k, 0, 255).astype(np.uint8)

        return Image.fromarray(buf).resize((aw * scale, ah * scale), Image.NEAREST)

    angles = [0, 45, 90, 135, 180, 225, 270, 315]
    states = ["idle", "happy", "listening", "working", "angry", "dizzy", "sleepy", "sleeping", "waking"]

    pad = 14
    tw, th = 135, 240
    cols = 9
    sheet_w = pad + cols * (tw + pad)
    sheet_h = pad + 26 + th + pad + 26 + th + pad
    sheet = Image.new("RGB", (sheet_w, sheet_h), (15, 19, 26))
    dr = ImageDraw.Draw(sheet)

    for i, ang in enumerate(angles):
        x0 = pad + i * (tw + pad)
        y0 = pad + 22
        dr.text((x0 + 36, pad + 4), f"YAW {ang}deg", fill=(150, 195, 230))
        tile = render_tile(float(ang), 24.0, "idle")
        sheet.paste(tile, (x0, y0))
        dr.rectangle([x0 - 1, y0 - 1, x0 + tw, y0 + th], outline=(45, 58, 74))

    for i, st_name in enumerate(states):
        x0 = pad + i * (tw + pad)
        y0 = pad + 26 + th + pad + 22
        dr.text((x0 + 24, y0 - 18), st_name.upper(), fill=(80, 215, 255))
        tile = render_tile(14.0 if st_name != "sleeping" else 8.0, 22.0, st_name)
        sheet.paste(tile, (x0, y0))
        dr.rectangle([x0 - 1, y0 - 1, x0 + tw, y0 + th], outline=(45, 58, 74))

    sheet.save(out_path)


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    parts_meta = []
    parts_meta.append(export_part(build_body(), OUT_DIR, "body", pivot=(CX, CY, 1.0)))

    ear_l_vol, ear_l_piv = build_ear(-1)
    parts_meta.append(export_part(ear_l_vol, OUT_DIR, "ear_l", pivot=ear_l_piv, axis="x"))

    ear_r_vol, ear_r_piv = build_ear(1)
    parts_meta.append(export_part(ear_r_vol, OUT_DIR, "ear_r", pivot=ear_r_piv, axis="x"))

    hand_l_vol, hand_l_piv = build_hand(-1)
    parts_meta.append(export_part(hand_l_vol, OUT_DIR, "hand_l", pivot=hand_l_piv, axis="x"))

    hand_r_vol, hand_r_piv = build_hand(1)
    parts_meta.append(export_part(hand_r_vol, OUT_DIR, "hand_r", pivot=hand_r_piv, axis="x"))

    foot_l_vol, foot_l_piv = build_foot(-1)
    parts_meta.append(export_part(foot_l_vol, OUT_DIR, "foot_l", pivot=foot_l_piv, axis="x"))

    foot_r_vol, foot_r_piv = build_foot(1)
    parts_meta.append(export_part(foot_r_vol, OUT_DIR, "foot_r", pivot=foot_r_piv, axis="x"))

    flame_b_vol, flame_b_piv = build_soul_flame(angry=False)
    parts_meta.append(export_part(flame_b_vol, OUT_DIR, "flame_blue", pivot=flame_b_piv))

    flame_a_vol, flame_a_piv = build_soul_flame(angry=True)
    parts_meta.append(export_part(flame_a_vol, OUT_DIR, "flame_angry", pivot=flame_a_piv))

    kbd_vol, kbd_piv = build_holo_keyboard()
    parts_meta.append(export_part(kbd_vol, OUT_DIR, "holo_kbd", pivot=kbd_piv, axis="x"))

    faces = build_face_decals()
    faces_manifest = {}
    rig_decals = []
    for name, im in faces.items():
        fname = f"face_{name}_decal.png"
        fpath = OUT_DIR / fname
        im.save(fpath)
        faces_manifest[name] = {"w": im.width, "h": im.height, "file": fname, "uri": _uri(fpath)}
        if name == "idle":
            rig_decals.append(
                export_decal(
                    im,
                    OUT_DIR,
                    "face_idle",
                    origin=(CX - im.width * 0.46, CY + 10.2, 31.0),
                    u_axis=(0.92, 0.0, 0.0),
                    v_axis=(0.0, 0.0, -0.95),
                    part="body",
                )
            )

    rig_parts_default = [p for p in parts_meta if p["name"] not in ("flame_angry", "holo_kbd")]
    rig_path = write_rig_manifest(OUT_DIR, rig_parts_default, BOUNDS, decals=rig_decals)
    build_rig_viewer(rig_path, OUT_DIR / "rig_viewer.html", title="Moku 3D Liquid Pet Rig")

    embedded_parts = []
    for p in parts_meta:
        ep = dict(p)
        ep["slicesUri"] = _uri(OUT_DIR / p["slices"])
        if p.get("normals"):
            ep["normalsUri"] = _uri(OUT_DIR / p["normals"])
        if p.get("emissive"):
            ep["emissiveUri"] = _uri(OUT_DIR / p["emissive"])
        if p.get("materials"):
            ep["materialsUri"] = _uri(OUT_DIR / p["materials"])
        embedded_parts.append(ep)

    def shape_json(shape: dict) -> dict:
        return {"c": list(shape["c"]), "r": list(shape["r"])}

    bundle = {
        "format": "sticks3-moku-3d",
        "version": 3,
        "name": "Moku 3D",
        "screen": {"width": 135, "height": 240, "artWidth": 45, "artHeight": 80, "scale": 3},
        "bounds": {"w": BOUNDS[0], "l": BOUNDS[1], "h": BOUNDS[2]},
        "center": [CX, CY, 0.0],
        "bodyShape": {"belly": shape_json(BELLY), "head": shape_json(HEAD)},
        "facePlane": {"uScale": 0.92, "vScale": 0.95, "zTop": 31.0, "zTopSleeping": 27.0},
        "parts": embedded_parts,
        "faces": faces_manifest,
        "animations": {
            "idle": {"fps": 60, "loop": True, "durationMs": 0, "next": None, "label": "待机呼吸"},
            "happy": {"fps": 60, "loop": False, "durationMs": 1450, "next": "idle", "label": "开心弹跳"},
            "listening": {"fps": 60, "loop": True, "durationMs": 0, "next": None, "label": "竖耳倾听"},
            "working": {"fps": 60, "loop": True, "durationMs": 0, "next": None, "label": "全息敲键"},
            "angry": {"fps": 60, "loop": False, "durationMs": 1350, "next": "dizzy", "label": "怒火膨胀"},
            "dizzy": {"fps": 60, "loop": False, "durationMs": 2400, "next": "idle", "label": "立体眩晕"},
            "sleepy": {"fps": 60, "loop": False, "durationMs": 1900, "next": "sleeping", "label": "揉眼哈欠"},
            "sleeping": {"fps": 60, "loop": True, "durationMs": 0, "next": None, "label": "摊成墨饼"},
            "waking": {"fps": 60, "loop": False, "durationMs": 1300, "next": "idle", "label": "伸懒腰唤醒"},
        },
    }

    (OUT_DIR / "moku3d.json").write_text(json.dumps(bundle, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (OUT_DIR / "moku3d_bundle.js").write_text(
        "window.MOKU3D_BUNDLE = " + json.dumps(bundle, ensure_ascii=False) + ";\n", encoding="utf-8"
    )

    check_path = OUT_DIR / "check.png"
    render_verification_sheet(bundle, check_path)

    total_png_bytes = sum(f.stat().st_size for f in OUT_DIR.glob("*_slices.png")) + sum(
        f.stat().st_size for f in OUT_DIR.glob("face_*_decal.png")
    )
    shell = sum(p["voxels"] for p in parts_meta)
    print(f"Built Moku 3D rig: {len(parts_meta)} parts, {len(faces)} decals, {shell:,} voxels")
    print(f"Raw slice + face PNG payload: {total_png_bytes:,} bytes ({total_png_bytes / 1024:.1f} KB)")
    print(f"Verification sheet -> {check_path}")


if __name__ == "__main__":
    main()
