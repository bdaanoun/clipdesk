#!/usr/bin/env python3
"""Clipdesk: a small local video editor. Python standard library + FFmpeg."""
import array, json, math, os, queue, re, secrets, shutil, subprocess, sys, tempfile, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

APP = Path(__file__).resolve().parent
STATIC = APP / "static"
PORT = int(os.environ.get("CLIPDESK_PORT", "8765"))
DATA = Path(os.environ.get("CLIPDESK_DATA", Path.home() / ".local/share/clipdesk/projects")).resolve()
IDLE_EXIT = 900  # seconds without a window open before the server stops itself


def videos_dir():
    if os.environ.get("CLIPDESK_OUT"):
        return Path(os.environ["CLIPDESK_OUT"])
    try:
        p = subprocess.run(["xdg-user-dir", "VIDEOS"], capture_output=True, text=True).stdout.strip()
        if p and Path(p) != Path.home():
            return Path(p) / "Clipdesk"
    except OSError:
        pass
    return Path.home() / "Videos" / "Clipdesk"


OUT = videos_dir()
IMAGE_EXT = {".png", ".jpg", ".jpeg", ".webp", ".bmp"}
ID_RE = re.compile(r"^[a-f0-9]{12}$")
BAKE_RE = re.compile(r"^[a-z0-9_]{1,40}\.(png|cube)$")
TRANSITIONS = {"fade", "fadeblack", "fadewhite", "slideleft", "slideup", "wipeleft", "circleopen"}
MIME = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css",
        ".svg": "image/svg+xml", ".woff2": "font/woff2", ".mp4": "video/mp4", ".m4a": "audio/mp4",
        ".jpg": "image/jpeg", ".png": "image/png", ".json": "application/json"}

lock = threading.RLock()
render_lock = threading.Lock()
jobs = {}
imports = queue.Queue()
last_seen = time.monotonic()


class Bad(Exception):
    def __init__(self, msg, code=400):
        super().__init__(msg)
        self.code = code


# ---------- storage ----------
def pdir(pid):
    if not ID_RE.match(pid or ""):
        raise Bad("Unknown project", 404)
    d = DATA / pid
    if not d.is_dir():
        raise Bad("Unknown project", 404)
    return d


def read_json(path, default):
    try:
        return json.loads(path.read_text("utf-8"))
    except (OSError, ValueError):
        return default


def write_json(path, obj):
    fd, tmp = tempfile.mkstemp(dir=path.parent)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False)
    os.replace(tmp, path)


def set_media(d, mid, **kw):
    with lock:
        items = read_json(d / "media.json", [])
        for m in items:
            if m["id"] == mid:
                m.update(kw)
        write_json(d / "media.json", items)


def source_of(d, mid):
    for m in read_json(d / "media.json", []):
        if m["id"] == mid:
            return m, d / "media" / m["file"]
    raise Bad("A file used in this project is missing")


# ---------- ffmpeg ----------
def run(cmd):
    r = subprocess.run(cmd, capture_output=True, text=True, errors="replace", stdin=subprocess.DEVNULL)
    if r.returncode:
        raise RuntimeError(r.stderr.strip().splitlines()[-1] if r.stderr.strip() else "FFmpeg failed")
    return r.stdout


RGB709 = "scale=out_color_matrix=bt709:out_range=tv,format=yuva420p"
FF = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y"]


def has_filter(name):
    try:
        return re.search(rf"\s{name}\s", run(["ffmpeg", "-hide_banner", "-filters"])) is not None
    except (OSError, RuntimeError):
        return False


HAS_ZSCALE = has_filter("zscale") and has_filter("tonemap")


def tonemap(hdr):
    if hdr and HAS_ZSCALE:
        return ("zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,"
                "zscale=t=bt709:m=bt709:r=tv,format=yuv420p,")
    return ""


def probe(path):
    info = json.loads(run(["ffprobe", "-v", "error", "-show_format", "-show_streams", "-of", "json", str(path)]))
    v = next((s for s in info["streams"] if s["codec_type"] == "video"
              and not s.get("disposition", {}).get("attached_pic")), None)
    a = next((s for s in info["streams"] if s["codec_type"] == "audio"), None)
    dur = float(info["format"].get("duration") or (v or a or {}).get("duration") or 0)
    return v, a, dur


def do_import(d, mid):
    m, src = source_of(d, mid)
    cache = d / "cache"
    if src.suffix.lower() in IMAGE_EXT:
        run(FF + ["-i", str(src), "-frames:v", "1", "-vf",
                  "scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease", str(cache / f"{mid}.png")])
        run(FF + ["-i", str(cache / f"{mid}.png"), "-frames:v", "1", "-vf", "scale=-2:64", str(cache / f"{mid}.jpg")])
        set_media(d, mid, kind="image", dur=0, audio=False, status="ready", tiles=1, step=1)
        return
    v, a, dur = probe(src)
    if dur <= 0 or not (v or a):
        raise RuntimeError("This file has no video or sound that can be read")
    if v:
        hdr = v.get("color_transfer") in ("arib-std-b67", "smpte2084")
        proxy = cache / f"{mid}.mp4"
        cmd = FF + ["-i", str(src), "-map", f"0:{v['index']}"]
        if a:
            cmd += ["-map", f"0:{a['index']}", "-c:a", "aac", "-b:a", "128k", "-ac", "2", "-ar", "48000",
                    "-af", "aresample=async=1:first_pts=0"]
        cmd += ["-vf", tonemap(hdr) + "scale='if(gt(iw,ih),-2,min(540,iw))':'if(gt(iw,ih),min(540,ih),-2)',"
                "fps=30,format=yuv420p", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "26", "-g", "15",
                "-movflags", "+faststart", str(proxy)]
        run(cmd)
        step = max(1.0, dur / 120)
        n = max(1, int(dur / step))
        run(FF + ["-i", str(proxy), "-an", "-frames:v", "1", "-vf",
                  f"fps=1/{step:.4f},tpad=stop=3:stop_mode=clone,scale=-2:64,tile={n}x1", str(cache / f"{mid}.jpg")])
        info = dict(kind="video", tiles=n, step=step, hdr=hdr, sd=v.get("color_space") in ("smpte170m", "bt470bg"), w=v.get("width"), h=v.get("height"))
        heard = proxy
    else:
        heard = cache / f"{mid}.m4a"
        run(FF + ["-i", str(src), "-map", f"0:{a['index']}", "-c:a", "aac", "-b:a", "160k", "-ac", "2",
                  "-ar", "48000", str(heard)])
        info = dict(kind="audio")
    if a:
        raw = subprocess.run(FF + ["-i", str(heard), "-vn", "-ac", "1", "-ar", "4000", "-f", "s16le", "-"],
                             capture_output=True, stdin=subprocess.DEVNULL).stdout
        s = array.array("h", raw[:len(raw) // 2 * 2])
        peaks = [min(99, max(map(abs, s[i:i + 200])) * 99 // 32768) for i in range(0, len(s), 200)]
        write_json(cache / f"{mid}.json", peaks)  # 20 values per second
    set_media(d, mid, status="ready", dur=dur, audio=bool(a), **info)


def import_worker():
    while True:
        d, mid = imports.get()
        try:
            do_import(d, mid)
        except Exception as e:
            print("import failed:", e, file=sys.stderr)
            if d.is_dir():
                set_media(d, mid, status="error", error="Couldn't read this file")


# ---------- jobs ----------
def start_job(fn, *args):
    jid = secrets.token_hex(6)
    job = jobs[jid] = {"status": "running", "progress": 0, "message": "Starting", "proc": None, "procs": set(), "cancel": False}

    def go():
        try:
            job["result"] = fn(job, *args)
            job.update(status="done", progress=1)
        except Exception as e:
            if job["cancel"]:
                job.update(status="cancelled")
            else:
                print("job failed:", e, file=sys.stderr)
                job.update(status="error", message=str(e)[:400])
    threading.Thread(target=go, daemon=True).start()
    return jid


def run_progress(job, cmd, total, lo, hi, cwd=None):
    if job["cancel"]:
        raise RuntimeError("cancelled")
    with tempfile.TemporaryFile("w+") as err:
        p = subprocess.Popen(cmd[:1] + ["-progress", "pipe:1"] + cmd[1:], stdout=subprocess.PIPE, stderr=err,
                             text=True, stdin=subprocess.DEVNULL, cwd=cwd)
        job["procs"].add(p)
        if job["cancel"]:
            p.terminate()
        for line in p.stdout:
            if line.startswith("out_time_us="):
                try:
                    done = int(line.split("=")[1]) / 1e6
                except ValueError:
                    continue
                if hi > lo:
                    job["progress"] = lo + (hi - lo) * min(1, max(0, done / total))
        code = p.wait()
        job["procs"].discard(p)
        if code:
            err.seek(0)
            lines = err.read().strip().splitlines()
            raise RuntimeError(lines[-1] if lines else "Export failed")


def listed(path):
    """One line of an FFmpeg file list. Folder names may contain an apostrophe."""
    return "file '" + str(path).replace("'", "'\\''") + "'"


def num(v, lo, hi):
    v = float(v)
    if not lo <= v <= hi:
        raise Bad("A value in the project is out of range")
    return v


def speed_of(c):
    return num(c.get("speed") or 1, 0.25, 4)


def envelope(points):
    """FFmpeg filters that follow the volume points: [[seconds, volume], ...] joined by straight lines."""
    if not points:
        return ""
    if len(points) > 1000:
        raise Bad("There are too many volume points")
    pts = [(num(t, 0, 1e6), num(v, 0, 1)) for t, v in points]
    expr, slope = f"{pts[0][1]:.4f}", 0
    for (t0, v0), (t1, v1) in zip(pts, pts[1:]):
        if t1 - t0 < 1e-4:
            continue
        s = (v1 - v0) / (t1 - t0)
        if abs(s - slope) > 1e-9:
            expr += f"+({s - slope:.8f})*max(t-{t0:.5f},0)"
        slope = s
    return f",asetnsamples=n=256:p=0,volume=volume='clip({expr},0,1)':eval=frame"


gpu_ok = {}


def gpu_for(W, H):
    """The graphics chip that can make a video of this size, or None. Much faster than the processor."""
    if (W, H) not in gpu_ok:
        gpu_ok[W, H] = None
        for dev in sorted(str(x) for x in Path("/dev/dri").glob("renderD*")):
            try:
                ok = subprocess.run(FF + ["-vaapi_device", dev, "-f", "lavfi", "-i", f"color=gray:s={W}x{H}:r=30:d=0.2", "-vf",
                                          "format=nv12,hwupload", "-c:v", "h264_vaapi", "-rc_mode", "CQP", "-qp", "23", "-f", "null", "-"],
                                    capture_output=True, stdin=subprocess.DEVNULL, timeout=15).returncode == 0
            except (OSError, subprocess.TimeoutExpired):
                ok = False
            if ok:
                gpu_ok[W, H] = dev
                break
    return gpu_ok[W, H]


poster_lock = threading.Lock()


def poster(d, mid):
    """A sharp picture for the media list, made the first time it is needed."""
    out = d / "cache" / f"{mid}.p.jpg"
    with poster_lock:
        if not out.is_file():
            m, _ = source_of(d, mid)
            src = d / "cache" / f"{mid}.{'png' if m.get('kind') == 'image' else 'mp4'}"
            if not src.is_file():
                raise Bad("Not found", 404)
            tmp = out.with_name(f"{mid}.tmp.jpg")
            run(FF + (["-ss", "0.5"] if m.get("dur", 0) > 1 else []) + ["-i", str(src), "-frames:v", "1", "-vf", "scale=-2:240", "-q:v", "4", str(tmp)])
            tmp.replace(out)
    return out


rates = {}


def rate_of(src):
    """Pictures per second in a file."""
    if src not in rates:
        try:
            a, b = run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=avg_frame_rate",
                        "-of", "csv=p=0", str(src)]).split()[0].strip(",").split("/")
            rates[src] = float(a) / float(b)
        except (ValueError, IndexError, ZeroDivisionError, RuntimeError, subprocess.CalledProcessError):
            rates[src] = 1000.0
    return rates[src]


sizes = {}


def size_of(d, m, src):
    """Width and height of the picture as it is shown. Phones often store it lying on its side."""
    if src not in sizes:
        def wh(path):
            s = json.loads(run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height",
                                "-of", "json", str(path)]))["streams"][0]
            return s["width"], s["height"]
        w, h = wh(src)
        pw, ph = wh(d / "cache" / f"{m['id']}.{'png' if m['kind'] == 'image' else 'mp4'}")
        sizes[src] = (h, w) if (pw > ph) != (w > h) and pw != ph else (w, h)
    return sizes[src]


def framing(p, w, h, W, H, color, early, i):
    """FFmpeg filters for a clip's zoom, crop and position. The same rule as place() in static/frame.js."""
    q, z, tilt = int(num(p.get("q") or 0, 0, 3)), num(p.get("z") or 1, 0.01, 50), num(p.get("tilt") or 0, -45, 45)
    crop = [num(v, 0, 0.9) for v in p.get("crop") or (0, 0, 0, 0)]
    if len(crop) != 4 or crop[0] + crop[2] > 0.95 or crop[1] + crop[3] > 0.95:
        raise Bad("A value in the project is out of range")
    top, right, bottom, left = (crop[(k - q) % 4] for k in range(4))  # the sides after the quarter turns
    if q % 2:
        w, h = h, w
    pw, ph = w * (1 - left - right), h * (1 - top - bottom)
    r = math.radians(tilt)
    cos, sin = math.cos(r), math.sin(r)
    C, S = abs(cos), abs(sin)
    fw, fh = W * C + H * S, W * S + H * C
    k = z * (min(W / (pw * C + ph * S), H / (pw * S + ph * C)) if p.get("fit") else max(fw / pw, fh / ph))
    X, Y = num(p.get("x") or 0, -50, 50) * W, num(p.get("y") or 0, -50, 50) * H
    mx, my = abs(pw * k - fw) / 2, abs(ph * k - fh) / 2
    u, v = max(-mx, min(mx, X * cos + Y * sin)), max(-my, min(my, Y * cos - X * sin))
    full = pw * k > fw - 0.5 and ph * k > fh - 0.5

    def even(x):
        return max(2, round(x / 2) * 2)

    def axis(size, off, room, at, edge):
        """Only the part that will be seen: (pixels to take, from, enlarged to, trim, final size, its middle)"""
        lo, hi = max(-size * k / 2, -at - room / 2), min(size * k / 2, -at + room / 2)
        mid = off + size / 2
        a = max(0, math.floor((mid + lo / k) / 2) * 2)
        b = max(a + 2, min(edge // 2 * 2, math.ceil((mid + hi / k) / 2) * 2))
        length = even(hi - lo)
        skip = max(0, round(lo - (a - mid) * k))
        return b - a, a, max(round((b - a) * k), length + skip), skip, length, (lo + hi) / 2
    aw, ax, sw, tx, dw, midx = axis(pw, left * w, fw, u, w)
    ah, ay, sh, ty, dh, midy = axis(ph, top * h, fh, v, h)
    turn = ["", "transpose=clock", "hflip,vflip", "transpose=cclock"][q]
    first = [color if early else "", turn]
    fg = [f"crop={aw}:{ah}:{ax}:{ay}", f"scale={sw}:{sh}", "" if early else color, f"crop={dw}:{dh}:{tx}:{ty}"]
    cx, cy = W / 2 + (u + midx) * cos - (v + midy) * sin, H / 2 + (u + midx) * sin + (v + midy) * cos
    blur = not full and p.get("bg") != "black"
    if tilt:
        ow, oh = math.ceil((dw * C + dh * S) / 2) * 2, math.ceil((dw * S + dh * C) / 2) * 2
        fg += ["format=yuva420p" if blur else "", f"rotate={r:.6f}:ow={ow}:oh={oh}:c={'black@0' if blur else 'black'}"]
        dw, dh = ow, oh
    x, y = round((cx - dw / 2) / 2) * 2, round((cy - dh / 2) / 2) * 2
    if blur:
        s = 108 / min(W, H)
        bw, bh = even(W * s), even(H * s)
        back = [f"crop={max(2, int(pw))}:{max(2, int(ph))}:{int(left * w)}:{int(top * h)}",
                f"scale={bw}:{bh}:force_original_aspect_ratio=increase,crop={bw}:{bh}", "" if early else color,
                f"format=yuv420p,gblur=sigma=4,scale={W}:{H}",
                "lutyuv=y=(val-16)*0.7+16:u=(val-128)*0.7+128:v=(val-128)*0.7+128"]
        return (",".join(x for x in first + [f"split[fa{i}][fb{i}]"] if x) + f";\n[fb{i}]" + ",".join(x for x in back if x)
                + f"[fc{i}];\n[fa{i}]" + ",".join(x for x in fg if x) + f"[fd{i}];\n[fc{i}][fd{i}]overlay={x}:{y}")
    # cut off what is outside the frame, then add black where the picture doesn't reach
    x0, y0, x1, y1 = max(0, x), max(0, y), min(W, x + dw), min(H, y + dh)
    fg += [f"crop={x1 - x0}:{y1 - y0}:{x0 - x}:{y0 - y}", f"pad={W}:{H}:{x0}:{y0}:black"]
    return ",".join(x for x in first + fg if x)


def chunks_of(clips, size=5):
    """Split the timeline into short runs of clips. A run may end at a plain cut or in the middle of a clip,
    never inside a transition."""
    out, cur, tin = [], [], 0
    for i, c in enumerate(clips):
        c = {**c, "frames": int(c["frames"]), "tframes": int(c["tframes"]) if i < len(clips) - 1 else 0}
        tout = c["tframes"]
        if len(cur) >= size - 1 and tout:
            free = c["frames"] - tin - tout
            if free >= 2:
                mid = tin + free // 2
                fps = c["fps"]
                out.append(cur + [{**c, "frames": mid, "tframes": 0}])
                cur, c = [], {**c, "in": float(c["in"]) + mid / fps * speed_of(c), "frames": c["frames"] - mid}
        cur.append(c)
        if len(cur) >= size and not tout:
            out.append(cur)
            cur = []
        tin = tout
    return out + ([cur] if cur else [])


def render_part(job, d, plan, clips, W, H, fps, start, count, work, out, lo, hi, gpu=None):
    t0, t1 = start / fps, (start + count) / fps
    bake = d / "bake"

    def baked(name):
        if not BAKE_RE.match(name) or not (bake / name).is_file():
            raise RuntimeError("Something for this export could not be prepared. Try the export again.")
        return bake / name
    cmd, g = FF + (['-vaapi_device', gpu] if gpu else []), []
    for i, c in enumerate(clips):
        m, src = source_of(d, c["media"])
        frames = int(c["frames"])
        dur = frames / fps
        if m["kind"] == "image":
            cmd += ["-loop", "1", "-framerate", str(fps), "-t", f"{dur + 0.2:.4f}", "-i", str(src)]
        else:
            cmd += ["-threads", "2", "-an", "-ss", f"{num(c['in'], 0, 1e6):.4f}", "-t", f"{dur * speed_of(c) + 0.1:.4f}", "-i", str(src)]
        # everything is exported as BT.709, the HD colour standard
        to709 = ("scale=out_color_matrix=bt709:out_range=tv,format=yuv444p," if m["kind"] == "image" else
                 "scale=in_color_matrix=bt601:out_color_matrix=bt709," if m.get("sd") else "")
        sp = 1 if m["kind"] == "image" else speed_of(c)
        pre = f"[{i}:v:0]{f'setpts=PTS/{sp:.4f},' if sp != 1 else ''}{tonemap(m.get('hdr'))}"
        # Do the heavy work on as few pictures as possible: change the frame rate last if that adds pictures,
        # and change the colors before enlarging.
        late = m["kind"] != "image" and rate_of(src) * sp <= fps
        early = m["kind"] != "image" and 0 < (m.get("w") or 0) * (m.get("h") or 0) < W * H
        pre += ("" if late else f"fps={fps},") + to709
        # Clip colors. FFmpeg runs inside the bake folder,
        # so the table's name needs no quoting.
        color = (f"scale=in_color_matrix=bt709,format=gbrp,lut3d=file={baked(c['lut']).name}:interp=trilinear,"
                 "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p" if c.get("lut") else "")
        cover = f"scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H}"
        end = (f"setsar=1,format=yuv420p,tpad=stop_mode=clone:stop_duration=2,trim=end_frame={frames},"
               f"setpts=PTS-STARTPTS,settb=1/{fps}[v{i}]")
        steps = [color, cover] if early else [cover, color]
        if c.get("pos"):
            steps = [framing(c["pos"], *size_of(d, m, src), W, H, color, early, i)]
        g.append(pre + ",".join(x for x in steps + [f"fps={fps}" if late else "", end] if x))
    n = 0
    norm = f"fps={fps},settb=1/{fps}"

    def vflush(group):
        nonlocal n
        if len(group) == 1:
            return group[0]
        n += 1
        g.append("".join(f"[{x}]" for x in group) + f"concat=n={len(group)}:v=1:a=0,{norm}[c{n}]")
        return f"c{n}"
    acc, acclen, pending = None, 0, None
    group, glen = ["v0"], int(clips[0]["frames"])

    def join():
        nonlocal acc, acclen, n
        part = vflush(group)
        if acc is None:
            acc, acclen = part, glen
        else:
            kind, tf = pending
            n += 1
            g.append(f"[{acc}][{part}]xfade=transition={kind}:duration={tf / fps:.5f}:"
                     f"offset={(acclen - tf) / fps:.5f},{norm}[c{n}]")
            acc, acclen = f"c{n}", acclen + glen - tf
    for i in range(1, len(clips)):
        tf = int(clips[i - 1]["tframes"])
        if tf > 0:
            join()
            kind = clips[i - 1]["ttype"]
            pending = (kind if kind in TRANSITIONS else "fade", tf)
            group, glen = [f"v{i}"], int(clips[i]["frames"])
        else:
            group.append(f"v{i}")
            glen += int(clips[i]["frames"])
    join()
    g.append(f"[{acc}]setpts=PTS+{t0:.6f}/TB,settb=AVTB[base]")  # whole-video time, so text times line up
    cur, idx = "base", len(clips)
    caps = plan.get("caps")
    seq, at, first = [], 0, None
    for name, dur in (caps or {}).get("seq", []):
        dur = num(dur, 0, 1e6)
        if at + dur > t0 and at < t1:
            first = at if first is None else first
            seq.append((baked(name), dur))
        at += dur
    if seq:
        lst = work / "caps.txt"
        rows = ["ffconcat version 1.0"]
        for name, dur in seq:
            rows += [listed(name), f"duration {dur:.4f}"]
        rows.append(listed(seq[-1][0]))
        lst.write_text("\n".join(rows))
        cmd += ["-f", "concat", "-safe", "0", "-i", str(lst)]
        g.append(f"[{idx}:v]format=rgba,{RGB709},setpts=PTS+{first:.4f}/TB[caps]")
        g.append(f"[{cur}][caps]overlay=0:{int(num(caps['y'], -9999, 9999))}:eof_action=repeat[wc]")
        cur, idx = "wc", idx + 1
    for k, t in enumerate(plan.get("texts", [])):
        s, e = num(t["start"], 0, 1e6), num(t["end"], 0, 1e6)
        x, y, dur = int(num(t["x"], -9999, 9999)), int(num(t["y"], -9999, 9999)), e - s
        f = min(0.3, dur / 2)
        if dur <= 0 or e <= t0 or s >= t1:
            continue
        on = f"enable='gte(t,{s:.4f})*lt(t,{e:.4f})'"
        if t["anim"] == "none":
            cmd += ["-i", str(baked(t["png"]))]
            g.append(f"[{idx}:v]format=rgba,{RGB709}[t{k}]")
            g.append(f"[{cur}][t{k}]overlay={x}:{y}:{on}[w{k}]")
        else:
            cmd += ["-loop", "1", "-framerate", str(fps), "-t", f"{dur:.4f}", "-i", str(baked(t["png"]))]
            g.append(f"[{idx}:v]format=rgba,fade=t=in:st=0:d={f:.3f}:alpha=1,"
                     f"fade=t=out:st={dur - f:.3f}:d={f:.3f}:alpha=1,{RGB709},setpts=PTS+{s:.4f}/TB[t{k}]")
            yy = f"{y}+{H * 0.04:.1f}*max(0\\,1-(t-{s:.4f})/{f:.3f})" if t["anim"] == "slide" else str(y)
            g.append(f"[{cur}][t{k}]overlay=x={x}:y='{yy}':eof_action=pass:{on}[w{k}]")
        cur, idx = f"w{k}", idx + 1
    g.append(f"[{cur}]setpts=PTS-STARTPTS,fps={fps},tpad=stop=5:stop_mode=clone,format={'nv12,hwupload' if gpu else 'yuv420p'}[out]")
    script = work / "video.txt"
    script.write_text(";\n".join(g))
    high = plan.get("quality") != "small"
    codec = (["h264_vaapi", "-rc_mode", "CQP", "-qp", "23" if high else "26"] if gpu else
             ["libx264", "-preset", "veryfast", "-crf", "20" if high else "24"])
    run_progress(job, cmd + ["-filter_complex_script", str(script), "-map", "[out]", "-an", "-c:v", *codec, "-r", str(fps), "-video_track_timescale", str(fps * 512), "-color_primaries", "bt709",
                             "-color_trc", "bt709", "-colorspace", "bt709", "-frames:v", str(count), str(out)],
                 count / fps, lo, hi, cwd=bake if bake.is_dir() else None)


def export(job, d, plan):
    with render_lock:
        return _export(job, d, plan)


def _export(job, d, plan):
    W, H = int(num(plan["w"], 16, 4096)), int(num(plan["h"], 16, 4096))
    fps = int(num(plan["fps"], 1, 120))
    clips = plan["clips"]
    if not clips:
        raise RuntimeError("Add a video or photo to the timeline first")
    work = Path(tempfile.mkdtemp(prefix="export_", dir=d))
    mixing = None
    try:
        # --- sound ---
        total = sum(int(c["frames"]) for c in clips) - sum(int(c["tframes"]) for c in clips[:-1])
        total_s = total / fps
        cmd, g, idx = FF[:], [], 0
        fmt = "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo"
        metas = []
        for i, c in enumerate(clips):
            m, src = source_of(d, c["media"])
            metas.append((m, src))
            dur = int(c["frames"]) / fps
            vol = num(c["vol"], 0, 1)
            sp = speed_of(c)
            # atempo keeps the voice's pitch; one step can't go below half speed
            tempo = "" if sp == 1 else f"atempo={sp:.4f}," if sp >= 0.5 else f"atempo=0.5,atempo={sp / 0.5:.4f},"
            if m["audio"] and vol > 0:
                cmd += ["-vn", "-ss", f"{num(c['in'], 0, 1e6):.4f}", "-t", f"{dur * sp + (0.2 if sp != 1 else 0):.4f}", "-i", str(src)]
                g.append(f"[{idx}:a:0]aresample=48000:async=1:first_pts=0,{fmt},{tempo}volume={vol:.3f},"
                         f"apad,atrim=0:{dur:.5f},asetpts=PTS-STARTPTS{envelope(c.get('env'))}[a{i}]")
                idx += 1
            else:
                g.append(f"anullsrc=r=48000:cl=stereo,{fmt},atrim=0:{dur:.5f}[a{i}]")
        cur = "a0"
        group = ["a0"]
        n = 0

        def flush(group):
            nonlocal n
            if len(group) == 1:
                return group[0]
            n += 1
            g.append("".join(f"[{x}]" for x in group) + f"concat=n={len(group)}:v=0:a=1[g{n}]")
            return f"g{n}"
        acc = None
        for i in range(len(clips)):
            if i and int(clips[i - 1]["tframes"]) > 0:
                part = flush(group)
                if acc:
                    n += 1
                    g.append(f"[{acc[0]}][{part}]acrossfade=d={acc[1] / fps:.5f}[g{n}]")
                    part = f"g{n}"
                acc = (part, int(clips[i - 1]["tframes"]))
                group = [f"a{i}"]
            elif i:
                group.append(f"a{i}")
        cur = flush(group)
        if acc:
            g.append(f"[{acc[0]}][{cur}]acrossfade=d={acc[1] / fps:.5f}[amain]")
            cur = "amain"
        mix = [cur]
        for k, mu in enumerate(plan.get("music", [])):
            m, src = source_of(d, mu["media"])
            start, dur = num(mu["start"], 0, 1e6), num(mu["dur"], 0, 1e6)
            dur = min(dur, total_s - start)
            if dur <= 0.05 or not m["audio"]:
                continue
            fi, fo = min(num(mu["fi"], 0, 30), dur / 2), min(num(mu["fo"], 0, 30), dur / 2)
            fades = (f",afade=t=in:d={fi:.3f}" if fi else "") + (f",afade=t=out:st={dur - fo:.3f}:d={fo:.3f}" if fo else "")
            cmd += ["-vn", "-ss", f"{num(mu['in'], 0, 1e6):.4f}", "-t", f"{dur:.4f}", "-i", str(src)]
            ms = int(start * 1000)
            g.append(f"[{idx}:a:0]{fmt},asetpts=PTS-STARTPTS,volume={num(mu['vol'], 0, 1):.3f}{fades}{envelope(mu.get('env'))},"
                     f"adelay={ms}|{ms}[m{k}]")
            mix.append(f"m{k}")
            idx += 1
        tail = f"apad,atrim=0:{total_s:.5f},alimiter=limit=0.97:level=disabled[out]"
        if len(mix) > 1:
            g.append("".join(f"[{x}]" for x in mix) + f"amix=inputs={len(mix)}:duration=longest:normalize=0,{tail}")
        else:
            g.append(f"[{cur}]{tail}")
        script = work / "audio.txt"
        script.write_text(";\n".join(g))
        sound = {}

        def mix_sound():
            try:
                run_progress(job, cmd + ["-filter_complex_script", str(script), "-map", "[out]", "-c:a", "aac", "-b:a", "192k",
                                         str(work / "sound.m4a")], total_s, 0, 0)
            except Exception as e:
                sound["error"] = e
        mixing = threading.Thread(target=mix_sound, daemon=True)
        mixing.start()

        # --- meanwhile: picture, a few clips at a time so memory use stays low ---
        job["message"] = "Making the video"
        gpu = gpu_for(W, H)

        def picture(gpu):
            parts, at = [], 0
            for k, chunk in enumerate(chunks_of([{**c, "fps": fps} for c in clips])):
                n = sum(c["frames"] for c in chunk) - sum(c["tframes"] for c in chunk[:-1])
                part = work / f"part{k}.mp4"
                lo, hi = 0.98 * at / total, 0.98 * (at + n) / total
                render_part(job, d, plan, chunk, W, H, fps, at, n, work, part, lo, hi, gpu)
                parts.append(part)
                at += n
            return parts
        try:
            parts = picture(gpu)
        except RuntimeError as e:
            if not gpu or job["cancel"]:
                raise
            print("graphics chip failed, using the processor:", e, file=sys.stderr)
            gpu_ok[W, H] = None
            parts = picture(None)
        mixing.join()
        if "error" in sound:
            raise sound["error"]
        (work / "parts.txt").write_text("".join(listed(x) + "\n" for x in parts))
        OUT.mkdir(parents=True, exist_ok=True)
        base = re.sub(r'[^\w .()-]', "", plan.get("name") or "").strip(" .")[:80] or "Video"
        dest, k = OUT / f"{base}.mp4", 2
        while dest.exists():
            dest, k = OUT / f"{base} {k}.mp4", k + 1
        tmp = work / "final.mp4"
        run_progress(job, FF + ["-f", "concat", "-safe", "0", "-i", str(work / "parts.txt"), "-i", str(work / "sound.m4a"),
                                "-map", "0:v", "-map", "1:a", "-c", "copy", "-movflags", "+faststart", str(tmp)],
                     total_s, 0.98, 0.99)
        shutil.move(tmp, dest)
        return {"file": dest.name, "folder": str(OUT), "size": dest.stat().st_size, "dur": total_s}
    finally:
        if mixing and mixing.is_alive():  # the picture failed or was stopped
            for x in list(job["procs"]):
                x.terminate()
            mixing.join()
        shutil.rmtree(work, ignore_errors=True)
        shutil.rmtree(d / "bake", ignore_errors=True)


def captions(job, d, ranges, lang, model):
    out = {}
    with render_lock:
        for k, r in enumerate(ranges):
            m, src = source_of(d, r["media"])
            a, b = num(r["in"], 0, 1e6), num(r["out"], 0, 1e6)
            if not m["audio"]:
                continue
            with tempfile.TemporaryDirectory(dir=d) as tmp:
                wav = Path(tmp) / "speech.wav"
                run(FF + ["-ss", f"{a:.3f}", "-t", f"{b - a:.3f}", "-i", str(src), "-vn", "-ac", "1", "-ar", "16000", str(wav)])
                if job["cancel"]:
                    raise RuntimeError("cancelled")
                job["message"] = "Loading speech recognition (the first time downloads it)"
                p = subprocess.Popen([sys.executable, str(APP / "transcribe.py"), str(wav), lang, model],
                                     stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, stdin=subprocess.DEVNULL)
                job["proc"] = p
                words, err = [], None
                for line in p.stdout:
                    try:
                        msg = json.loads(line)
                    except ValueError:
                        continue
                    if "error" in msg:
                        err = msg["error"]
                    if "words" in msg:
                        job["message"] = "Listening to your video"
                        words += [{"s": w["s"] + a, "e": w["e"] + a, "w": w["w"]} for w in msg["words"]]
                    if "progress" in msg:
                        job["progress"] = (k + min(1, msg["progress"])) / len(ranges)
                code = p.wait()
                job["proc"] = None
                if code:
                    raise RuntimeError(err or "Speech recognition stopped. Close other apps to free memory and try again.")
                out[r["media"]] = {"in": a, "out": b, "words": words}
    return out


# ---------- web ----------
class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def reply(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > 50_000_000:
            raise Bad("Too large", 413)
        return self.rfile.read(n)

    def data(self):
        try:
            return json.loads(self.body() or b"{}")
        except ValueError:
            raise Bad("Bad request")

    def file(self, path, keep=False):
        try:
            size = path.stat().st_size
            f = open(path, "rb")
        except OSError:
            raise Bad("Not found", 404)
        with f:
            start, end, code = 0, size - 1, 200
            m = re.match(r"bytes=(\d*)-(\d*)$", self.headers.get("Range") or "")
            if m and (m[1] or m[2]) and size:
                if m[1]:
                    start = int(m[1])
                    end = min(int(m[2]), size - 1) if m[2] else size - 1
                else:
                    start = max(0, size - int(m[2]))
                if start > end:
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{size}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                code = 206
            self.send_response(code)
            self.send_header("Content-Type", MIME.get(path.suffix, "application/octet-stream"))
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Cache-Control", "private, max-age=604800, immutable" if keep else "no-cache")
            self.send_header("Content-Length", str(end - start + 1))
            if code == 206:
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.end_headers()
            f.seek(start)
            left = end - start + 1
            while left > 0:
                chunk = f.read(min(262144, left))
                if not chunk:
                    break
                self.wfile.write(chunk)
                left -= len(chunk)

    def handle_any(self):
        global last_seen
        last_seen = time.monotonic()
        try:
            # Only this computer's own Clipdesk page may talk to the server.
            ok = {f"127.0.0.1:{PORT}", f"localhost:{PORT}"}
            origin = self.headers.get("Origin")
            if self.headers.get("Host") not in ok or (origin and origin.replace("http://", "") not in ok):
                raise Bad("Not allowed", 403)
            if self.command != "GET" and self.headers.get("X-Clipdesk") != "1":
                raise Bad("Not allowed", 403)
            u = urlparse(self.path)
            self.route(self.command, [unquote(p) for p in u.path.split("/") if p], parse_qs(u.query))
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True
        except Bad as e:
            self.close_connection = True
            self.reply({"error": str(e)}, e.code)
        except Exception as e:
            print("error:", repr(e), file=sys.stderr)
            self.close_connection = True
            self.reply({"error": "Something went wrong: " + str(e)}, 500)

    do_GET = do_POST = do_PUT = do_DELETE = handle_any

    def route(self, method, p, q):
        if p[:1] != ["api"]:
            if method != "GET":
                raise Bad("Not found", 404)
            path = (STATIC / "/".join(p or ["index.html"])).resolve()
            if not path.is_relative_to(STATIC):
                raise Bad("Not found", 404)
            return self.file(path)
        p = p[1:]
        match (method, *p):
            case ("GET", "ping"):
                return self.reply({"app": "clipdesk"})
            case ("GET", "projects"):
                rows = []
                for d in DATA.iterdir():
                    e = read_json(d / "project.json", None)
                    if e:
                        thumb = next((m["id"] for m in read_json(d / "media.json", [])
                                      if m.get("status") == "ready" and m.get("kind") in ("video", "image")), None)
                        rows.append({"id": d.name, "name": e["name"], "w": e["w"], "h": e["h"], "thumb": thumb,
                                     "changed": (d / "project.json").stat().st_mtime})
                return self.reply(sorted(rows, key=lambda r: -r["changed"]))
            case ("POST", "projects"):
                e = self.data()
                pid = secrets.token_hex(6)
                d = DATA / pid
                for sub in ("media", "cache"):
                    (d / sub).mkdir(parents=True)
                write_json(d / "media.json", [])
                write_json(d / "project.json", e)
                return self.reply({"id": pid})
            case ("GET", "p", pid):
                d = pdir(pid)
                return self.reply({"edit": read_json(d / "project.json", {}), "media": read_json(d / "media.json", [])})
            case ("PUT", "p", pid):
                d, e = pdir(pid), self.data()
                with lock:
                    write_json(d / "project.json", e)
                return self.reply({"ok": True})
            case ("DELETE", "p", pid):
                shutil.rmtree(pdir(pid))
                return self.reply({"ok": True})
            case ("GET", "p", pid, "media"):
                return self.reply(read_json(pdir(pid) / "media.json", []))
            case ("POST", "p", pid, "media"):
                d = pdir(pid)
                name = Path(q.get("name", ["file"])[0]).name[:200]
                size = int(self.headers.get("Content-Length") or 0)
                if size > shutil.disk_usage(d).free - 1_000_000_000:
                    raise Bad("Not enough free disk space for this file")
                mid = secrets.token_hex(6)
                ext = Path(name).suffix.lower()
                fname = mid + (ext if re.match(r"^\.[a-z0-9]{1,5}$", ext) else "")
                left = size
                try:
                    with open(d / "media" / fname, "wb") as f:
                        while left > 0:
                            chunk = self.rfile.read(min(1 << 20, left))
                            if not chunk:
                                raise Bad("The copy was interrupted")
                            f.write(chunk)
                            left -= len(chunk)
                except BaseException:
                    (d / "media" / fname).unlink(missing_ok=True)
                    raise
                with lock:
                    items = read_json(d / "media.json", [])
                    items.append({"id": mid, "name": name, "file": fname, "status": "working", "dur": 0, "audio": False})
                    write_json(d / "media.json", items)
                imports.put((d, mid))
                return self.reply({"id": mid})
            case ("DELETE", "p", pid, "media", mid):
                d = pdir(pid)
                _, src = source_of(d, mid)
                with lock:
                    write_json(d / "media.json", [m for m in read_json(d / "media.json", []) if m["id"] != mid])
                src.unlink(missing_ok=True)
                for f in (d / "cache").glob(mid + ".*"):
                    f.unlink(missing_ok=True)
                return self.reply({"ok": True})
            case ("GET", "p", pid, "cache", name) if re.match(r"^[a-f0-9]{12}\.(mp4|m4a|jpg|png|json)$", name):
                return self.file(pdir(pid) / "cache" / name, keep=True)  # these files never change
            case ("GET", "p", pid, "cache", name) if re.match(r"^[a-f0-9]{12}\.p\.jpg$", name):
                return self.file(poster(pdir(pid), name[:12]), keep=True)
            case ("POST", "p", pid, "bake", name) if BAKE_RE.match(name):
                b = pdir(pid) / "bake"
                b.mkdir(exist_ok=True)
                (b / name).write_bytes(self.body())
                return self.reply({"ok": True})
            case ("POST", "p", pid, "export"):
                return self.reply({"job": start_job(export, pdir(pid), self.data())})
            case ("POST", "p", pid, "captions"):
                b = self.data()
                if not re.match(r"^(auto|[a-z]{2,3})$", b["lang"]) or b["model"] not in ("base", "small"):
                    raise Bad("Bad request")
                return self.reply({"job": start_job(captions, pdir(pid), b["ranges"], b["lang"], b["model"])})
            case ("GET", "job", jid) if jid in jobs:
                return self.reply({k: v for k, v in jobs[jid].items() if k not in ("proc", "procs", "cancel")})
            case ("DELETE", "job", jid) if jid in jobs:
                jobs[jid]["cancel"] = True
                for x in [jobs[jid]["proc"], *list(jobs[jid]["procs"])]:
                    if x:
                        x.terminate()
                return self.reply({"ok": True})
            case ("POST", "open-folder"):
                OUT.mkdir(parents=True, exist_ok=True)
                subprocess.Popen(["xdg-open", str(OUT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                return self.reply({"ok": True})
        raise Bad("Not found", 404)


def idle_watch(server):
    while True:
        time.sleep(20)
        busy = any(j["status"] == "running" for j in list(jobs.values())) or not imports.empty()
        if not busy and time.monotonic() - last_seen > IDLE_EXIT:
            server.shutdown()
            return


def main():
    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        sys.exit("FFmpeg is missing. Install it with: sudo apt install ffmpeg")
    DATA.mkdir(parents=True, exist_ok=True)
    for d in DATA.iterdir():  # finish imports that were interrupted last time
        for m in read_json(d / "media.json", []):
            if m.get("status") == "working":
                imports.put((d, m["id"]))
        for junk in d.glob("export_*"):
            shutil.rmtree(junk, ignore_errors=True)
    threading.Thread(target=import_worker, daemon=True).start()
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    server.daemon_threads = True
    threading.Thread(target=idle_watch, args=(server,), daemon=True).start()
    print(f"Clipdesk is running at http://127.0.0.1:{PORT}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
