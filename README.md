# Clipdesk

A simple, free video editor for Linux, made for Reels, TikTok, Shorts and YouTube.
It runs on your own computer: no account, no watermark, and your videos are never uploaded.

![Clipdesk with two clips, captions, a title and music on the timeline](docs/screenshot.png)

## What it can do

- **Edit:** cut, trim, reorder, duplicate, undo
- **Zoom, crop and position:** drag the picture to move it, scroll to zoom, tilt or turn it, with a blurred background if it doesn't fill the frame
- **Formats:** vertical 9:16, wide 16:9 and square 1:1
- **Automatic captions:** made on your computer, with each spoken word highlighted. You can fix any word and download an `.srt` file.
- **Text:** ready-made styles, including Arabic
- **Speed:** 0.25x to 4x, and voices keep their normal pitch
- **Colors:** 9 looks and 8 sliders
- **Transitions:** crossfade, slide, wipe and more
- **Sound:** music, fades, and volume points to make one moment quieter
- **Export:** MP4 in 1080p or 720p, using your graphics chip when it can

## Install

You need Ubuntu 22.04 or newer, and Google Chrome, Chromium, Brave or Edge.

```bash
git clone https://github.com/bdaanoun/clipdesk.git
cd clipdesk
bash install.sh
```

Then open **Clipdesk** from your apps menu.

The installer adds FFmpeg and Python tools if they are missing, and Ubuntu asks for your password for that.
Don't run it with `sudo`. You need internet to install, and again the first time you make captions,
because the speech model is downloaded then. After that, Clipdesk works offline.

Clipdesk is developed and tested on Ubuntu with Chrome. Other Linux systems may work if you install
FFmpeg and Python 3.10 or newer (with `venv`) yourself first.

## Make your first video

1. Choose a format, such as **Vertical**.
2. Click **Import** and pick your videos, photos or music.
3. Double-click a file to add it to the timeline.
4. Move the yellow line and press **S** to cut. Click a part you don't want and press **Delete**.
5. Open **Captions** and click **Make captions**.
6. Click **Export**. Your video is saved in `Videos/Clipdesk`.

To make the sound quieter at one moment, click a clip, click the yellow line on its sound, then drag the point down.

## Shortcuts

| Key | Action |
|---|---|
| Space | Play or pause |
| S | Cut at the yellow line |
| Q / W | Remove what is before / after the yellow line |
| Delete | Delete selected |
| Ctrl + Z | Undo |
| Shift + < / > | Slower / faster |
| P | Add a volume point |
| M | Mute or unmute |
| T / C / X | Text / captions / transition |
| 3 | Zoom, crop and position |
| H | Hide or show the left menu |
| Shift + Z | Show the whole video |
| Ctrl + E | Export |

Press **?** in the editor for the full list.

## Your files

| What | Where |
|---|---|
| Finished videos | `Videos/Clipdesk` |
| Projects, with copies of the files you import | `~/.local/share/clipdesk/projects` |
| Log | `~/.local/share/clipdesk/clipdesk.log` |

Your original files are never changed.

## Update

Let any export finish and close the Clipdesk window. Then, in the `clipdesk` folder:

```bash
git pull
bash install.sh
```

Your projects are kept.

## Problems

- **It won't start:** look in the log file listed above.
- **Captions don't work:** run `bash install.sh` again while online.
- **It feels slow:** close other apps and browser tabs. For captions, choose **Faster, less memory**.
- **Export is slow:** without a supported graphics chip (VA-API, common on Intel and AMD), Clipdesk uses the processor, which takes longer.

If you report a problem, say which Ubuntu version you use and include the last lines of the log.
Check them first and remove anything private.

## Uninstall

**This also deletes your Clipdesk projects.** Exported videos stay.

```bash
rm -rf ~/.local/share/clipdesk
rm -f ~/.local/bin/clipdesk ~/.local/share/applications/clipdesk.desktop
```

## For developers

There is no build step. The server uses only the Python standard library and FFmpeg, and the editor is plain JavaScript.

| File | Purpose |
|---|---|
| `server.py` | Local server, importing and exporting |
| `transcribe.py` | Speech to text, with [faster-whisper](https://github.com/SYSTRAN/faster-whisper) |
| `static/` | The editor |

To run a separate copy that doesn't touch your installed projects:

```bash
CLIPDESK_PORT=8800 CLIPDESK_DATA=/tmp/clipdesk-dev python3 server.py
```

Then open http://127.0.0.1:8800. The server only accepts connections from your own computer.

## Fonts

The fonts in `static/fonts` are under the SIL Open Font License. Each license is next to its font.
