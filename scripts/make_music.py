# -*- coding: utf-8 -*-
import json, math, os, wave
import numpy as np

SR = 32000
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'assets', 'music')
os.makedirs(OUT, exist_ok=True)

def freq(midi):
    return 440.0 * (2.0 ** ((midi - 69) / 12.0))

def add_note(buf, start, dur, midi, amp=0.5, timbre='box'):
    n = int(dur * SR)
    if n <= 0: return
    t = np.arange(n) / SR
    f = freq(midi)
    if timbre == 'box':
        wave_data = np.sin(2*np.pi*f*t) + 0.42*np.sin(2*np.pi*2*f*t) + 0.18*np.sin(2*np.pi*3*f*t)
        env = np.minimum(1.0, t / 0.012) * np.exp(-3.4 * t)
    elif timbre == 'bass':
        wave_data = np.sin(2*np.pi*f*t) + 0.18*np.sin(2*np.pi*2*f*t)
        env = np.minimum(1.0, t / 0.02) * np.exp(-1.5 * t)
    else:
        wave_data = np.sin(2*np.pi*f*t)
        env = np.minimum(1.0, t / 0.01) * np.exp(-2.0 * t)
    end = min(buf.shape[0], start + n)
    if end <= start: return
    buf[start:end] += amp * env[:end-start] * wave_data[:end-start]

def add_shaker(buf, start, amp=0.05):
    n = int(0.045 * SR)
    if start + n >= buf.shape[0]: return
    rng = np.random.default_rng(int(start))
    noise = rng.normal(0, 1, n)
    env = np.exp(-35 * np.arange(n) / SR)
    buf[start:start+n] += amp * env * noise

def build_melody(melody, bpm=100, repeats=1, bass_every=2, bass_amp=0.18):
    beat = 60.0 / bpm
    total_beats = sum(d for _, d in melody) * repeats
    total = total_beats * beat + 1.2
    buf = np.zeros(int(total * SR), dtype=np.float64)
    pos = 0.0
    for _ in range(repeats):
        for midi, beats in melody:
            start = int(pos * beat * SR)
            dur = beats * beat * 0.92
            add_note(buf, start, dur, midi, 0.42, 'box')
            pos += beats
    bass_notes = [midi for midi, _ in melody if True]
    roots = {
        'twinkle': [60, 67, 65, 60, 60, 67, 65, 60],
        'twotigers': [60, 60, 65, 60],
        'birthday': [67, 67, 72, 67, 65, 60],
        'ode': [64, 64, 65, 67],
        'lullaby': [52, 52, 55, 52],
    }
    roots = roots.get(getattr(build_melody, 'name', ''), [60, 60, 67, 60])
    return buf

def render(melody, bpm, repeats, root_seq):
    beat = 60.0 / bpm
    total_beats = sum(d for _, d in melody) * repeats
    buf = np.zeros(int((total_beats * beat + 1.4) * SR), dtype=np.float64)
    pos = 0.0
    for _ in range(repeats):
        for midi, beats in melody:
            start = int(pos * beat * SR)
            add_note(buf, start, beats * beat * 0.92, midi, 0.42, 'box')
            pos += beats
    total = pos
    # bass every 2 beats
    i = 0
    b = 0.0
    while b < total - 0.1:
        root = root_seq[i % len(root_seq)]
        add_note(buf, int(b * beat * SR), min(2.2, total - b) * beat * 0.9, root, 0.22, 'bass')
        add_shaker(buf, int(b * beat * SR), 0.035)
        b += 2
        i += 1
    # gentle fade in/out
    fade = int(0.04 * SR)
    if fade > 0:
        buf[:fade] *= np.linspace(0, 1, fade)
        buf[-fade:] *= np.linspace(1, 0, fade)
    peak = np.max(np.abs(buf)) or 1.0
    buf = buf / peak * 0.86
    return buf

def write_wav(name, data):
    pcm = np.clip(data, -1, 1)
    pcm = (pcm * 32767).astype(np.int16)
    path = os.path.join(OUT, name)
    with wave.open(path, 'wb') as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(SR)
        f.writeframes(pcm.tobytes())
    return len(pcm) / SR

# note numbers: C4=60, D4=62, E4=64, F4=65, G4=67, A4=69, B4=71, C5=72
twinkle = [(60,1),(60,1),(67,1),(67,1),(69,1),(69,1),(67,2),(65,1),(65,1),(64,1),(64,1),(62,1),(62,1),(60,2)]
two_tigers = [(60,1),(62,1),(64,1),(60,1),(60,1),(62,1),(64,1),(60,1),(64,1),(65,1),(67,2),(64,1),(65,1),(67,2)]
birthday = [(67,0.75),(67,0.25),(69,1),(67,1),(72,1),(71,2),(67,0.75),(67,0.25),(69,1),(67,1),(74,1),(72,2),(67,0.75),(67,0.25),(79,1),(76,1),(72,1),(71,1),(69,2)]
ode = [(64,1),(64,1),(65,1),(67,1),(67,1),(65,1),(64,1),(62,1),(60,1),(60,1),(62,1),(64,1),(64,1.5),(62,0.5),(62,2)]
lullaby = [(64,1),(64,1),(67,2),(64,1),(64,1),(67,2),(64,1),(67,1),(72,2),(71,1),(69,1),(67,2),(62,1),(64,1),(67,2.5)]

tracks = [
    ('twinkle.wav', '小星星', 'twinkle', '欢快、睡前', twinkle, 100, 2, [60,67,65,60], '一闪一闪亮晶晶，满天都是小星星。挂在天上放光明，好像许多小眼睛。'),
    ('two-tigers.wav', '两只老虎', 'two-tigers', '欢快', two_tigers, 118, 2, [60,60,65,60], '两只老虎，两只老虎，跑得快，跑得快。一只没有耳朵，一只没有尾巴，真奇怪，真奇怪。'),
    ('birthday.wav', '生日快乐', 'birthday', '欢快', birthday, 108, 2, [67,67,72,67], '祝你生日快乐，祝你生日快乐。祝你生日快乐，祝你生日快乐。'),
    ('ode-to-joy.wav', '欢乐颂', 'ode-to-joy', '欢快、安静', ode, 96, 2, [60,64,67,64], '欢乐女神，圣洁美丽，灿烂光芒照大地。'),
    ('lullaby.wav', '摇篮曲', 'lullaby', '睡前、安静', lullaby, 70, 2, [52,52,55,52], '睡吧，睡吧，小宝贝，月亮星星陪着你。'),
]

library = {'tracks': []}
for file, title, tid, mood, melody, bpm, repeats, roots, lyrics in tracks:
    data = render(melody, bpm, repeats, roots)
    duration = write_wav(file, data)
    library['tracks'].append({
        'id': tid,
        'title': title,
        'file': file,
        'mood': mood,
        'duration': round(duration, 1),
        'lyrics': lyrics,
    })
    print(file, round(duration, 1), 's')

with open(os.path.join(OUT, 'library.json'), 'w', encoding='utf-8') as f:
    json.dump(library, f, ensure_ascii=False, indent=2)
print('done')
