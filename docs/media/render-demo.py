#!/usr/bin/env python3
"""Renders docs/media/demo.gif and demo.mp4 from the real output of the demo commands.

Run from the repo root after `pnpm build`:  python3 docs/media/render-demo.py
Needs Pillow, ffmpeg and the JetBrains Mono font.
"""
import os, subprocess, sys
from PIL import Image, ImageDraw, ImageFont

OUT = os.path.join(os.path.dirname(__file__))
FONT = '/usr/share/fonts/truetype/jetbrains-mono/JetBrainsMono-Regular.ttf'
BOLD = '/usr/share/fonts/truetype/jetbrains-mono/JetBrainsMono-Bold.ttf'
W, H, PAD, SIZE, LH = 1200, 640, 28, 19, 27
BG, FG, DIM, GREEN, RED, YELLOW, CYAN = '#0f1117', '#d8dee9', '#7b8394', '#a3d977', '#ff7b72', '#e5c07b', '#79c0ff'
font, bold = ImageFont.truetype(FONT, SIZE), ImageFont.truetype(BOLD, SIZE)

SCENES = [
    ('# An AI SDK agent pays invoice #42. Unsure the email went out, it sends it again.', None),
    ('node examples/agent/demo.ts --no-gateway', ['node', 'examples/agent/demo.ts', '--no-gateway']),
    ('# Same agent, same model, now through mcp-tollgate:', None),
    ('node examples/agent/demo.ts', ['node', 'examples/agent/demo.ts']),
]

def color(line):
    if line.startswith('#'): return DIM, font
    if 'duplicate' in line: return YELLOW, bold
    if 'emails actually sent: 2' in line: return RED, bold
    if 'emails actually sent: 1' in line: return GREEN, bold
    if line.startswith('agent'): return CYAN, font
    return FG, font

def frame(lines, cursor=False):
    img = Image.new('RGB', (W, H), BG)
    d = ImageDraw.Draw(img)
    for i, (c, r) in enumerate([(RED, 0), (YELLOW, 1), (GREEN, 2)]):
        d.ellipse((PAD + i * 24, 16, PAD + i * 24 + 13, 29), fill=c)
    d.text((W // 2, 22), 'mcp-tollgate demo', fill=DIM, font=font, anchor='mm')
    visible = lines[-((H - 70) // LH):]
    y = 56
    for kind, text in visible:
        if kind == 'cmd':
            d.text((PAD, y), '$ ', fill=GREEN, font=bold)
            d.text((PAD + font.getlength('$ '), y), text, fill=FG, font=font)
        else:
            c, f = color(text)
            d.text((PAD, y), text, fill=c, font=f)
        y += LH
    if cursor:
        last = visible[-1] if visible else ('cmd', '')
        x = PAD + font.getlength(('$ ' if last[0] == 'cmd' else '') + last[1])
        d.rectangle((x + 2, y - LH + 4, x + 12, y - 4), fill=FG)
    return img

frames, durations = [], []
def push(lines, ms, cursor=False):
    frames.append(frame(lines, cursor)); durations.append(ms)

lines = []
for text, cmd in SCENES:
    if cmd is None:
        lines.append(('out', text)); push(lines, 1400); continue
    lines.append(('cmd', ''))
    for i in range(0, len(text) + 1, 2):
        lines[-1] = ('cmd', text[:i]); push(lines, 45, cursor=True)
    lines[-1] = ('cmd', text); push(lines, 400)
    out = subprocess.run(cmd, capture_output=True, text=True, check=True).stdout.rstrip('\n').split('\n')
    for o in out:
        lines.append(('out', o)); push(lines, 350 if o else 120)
    lines.append(('out', '')); push(lines, 1800)
push(lines, 3500)

frames[0].save(os.path.join(OUT, 'demo.gif'), save_all=True, append_images=frames[1:], duration=durations, loop=0, optimize=True)
# mp4 for LinkedIn and the like: rebuild at 25 fps from the same frames
tmp = os.path.join(OUT, '.frames'); os.makedirs(tmp, exist_ok=True)
n = 0
for f, ms in zip(frames, durations):
    for _ in range(max(1, round(ms / 40))):
        f.save(os.path.join(tmp, f'{n:05d}.png')); n += 1
subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-framerate', '25', '-i', os.path.join(tmp, '%05d.png'),
                '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', os.path.join(OUT, 'demo.mp4')], check=True)
for p in os.listdir(tmp): os.remove(os.path.join(tmp, p))
os.rmdir(tmp)
print('wrote', os.path.join(OUT, 'demo.gif'), 'and demo.mp4')
