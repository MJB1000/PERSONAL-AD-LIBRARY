#!/usr/bin/env python3
"""Transcribe video ads locally (free) with faster-whisper on CPU.

Usage:
  python3 transcribe_new.py --ads <ads.json> --out <transcripts.json> [--media-root DIR ...]
         [--model small.en] [--workers 4] [--only-ids id1,id2] [--force]

- Re-runnable: ad ids already present in --out are skipped unless --force.
- Media lookup: each ad's videos[] path ("media/<brand>/<id>/video.mp4") is searched under
  every --media-root (default: the viewer's public/ dir and VIEWER_MEDIA_DIR, and every snapshot under SNAPSHOTS_DIR).
  If not found locally it is fetched read-only from the bucket with r2_store.py (skipped with --no-r2).
- Audio is extracted with ffmpeg (16 kHz mono) first, then transcribed in a process pool.
- Silent / music-only ads are stored with text "" and empty: true.
Output: {"<ad_id>": {"text": str, "empty": bool, "duration": float, "model": str, "videos": int}}
"""
import argparse, glob, json, os, re, subprocess, sys, tempfile, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import paths
import r2_store
from concurrent.futures import ProcessPoolExecutor, as_completed

HALLU = re.compile(r"^(\W*(thank you( for watching)?|thanks for watching|you|music|\[music\]|\(music\)|bye|subscribe|okay|oh|um|uh|hmm)\W*)+$", re.I)

def find_media(rel, roots):
    for r in roots:
        p = os.path.join(r, rel)
        if os.path.exists(p) and os.path.getsize(p) > 0:
            return p
    return None

def r2_fetch(rel, tmpdir):
    out = os.path.join(tmpdir, rel.replace('/', '_'))
    try:
        return out if r2_store.download(rel, out) and os.path.exists(out) else None
    except Exception:
        return None

def extract(src, dst):
    r = subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-y', '-i', src, '-vn', '-ac', '1', '-ar', '16000',
                        '-c:a', 'pcm_s16le', dst], capture_output=True)
    return r.returncode == 0 and os.path.exists(dst) and os.path.getsize(dst) > 1000

_model = None
def load_wav(p):
    # read 16 kHz mono s16 wav without PyAV (some PyAV builds are incompatible with faster-whisper's decoder)
    import wave, numpy as np
    with wave.open(p, 'rb') as f:
        b = f.readframes(f.getnframes())
    return np.frombuffer(b, dtype=np.int16).astype(np.float32) / 32768.0

def _init(model_name, threads):
    global _model
    from faster_whisper import WhisperModel
    _model = WhisperModel(model_name, device='cpu', compute_type='int8', cpu_threads=threads)

def clean_text(segs):
    keep = []
    for s in segs:
        t = s.text.strip()
        if not t: continue
        if s.no_speech_prob > 0.75 and s.avg_logprob < -0.8: continue
        if s.avg_logprob < -1.2: continue
        if HALLU.match(t): continue
        if re.fullmatch(r"[\W\s♪]+", t): continue
        keep.append(t)
    text = re.sub(r"\s+", " ", " ".join(keep)).strip()
    # collapse a phrase repeated 3+ times in a row (whisper loop)
    text = re.sub(r"(\b.{8,80}?\b)(?:\s*\1){2,}", r"\1", text)
    return text

def _work(job):
    ad_id, wavs = job
    texts, dur = [], 0.0
    for w in wavs:
        audio = load_wav(w)
        segs, info = _model.transcribe(audio, language='en', beam_size=1, vad_filter=True,
                                       vad_parameters={'min_silence_duration_ms': 500},
                                       condition_on_previous_text=False, temperature=0.0)
        segs = list(segs)
        dur += float(info.duration or 0)
        t = clean_text(segs)
        if not t and (info.duration or 0) > 3:
            # VAD drops speech under music beds; retry without VAD with stricter per-segment filters
            segs2, _ = _model.transcribe(audio, language='en', beam_size=1, vad_filter=False,
                                         condition_on_previous_text=False, temperature=0.0)
            segs2 = [x for x in segs2 if x.no_speech_prob < 0.6 and x.avg_logprob > -0.8 and x.compression_ratio < 2.4]
            t = clean_text(segs2)
        if len(set(w.lower() for w in re.findall(r"[A-Za-z]{2,}", t))) >= 4:
            texts.append(t)
    import difflib
    uniq = []
    for t in texts:
        if not any(difflib.SequenceMatcher(None, t, u).ratio() > 0.6 for u in uniq): uniq.append(t)
    text = "\n\n".join(uniq)
    return ad_id, {'text': text, 'empty': not text, 'duration': round(dur, 1), 'videos': len(wavs)}

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--ads', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--media-root', action='append', default=[])
    ap.add_argument('--model', default='small.en')
    ap.add_argument('--workers', type=int, default=4)
    ap.add_argument('--only-ids', default='')
    ap.add_argument('--force', action='store_true')
    ap.add_argument('--no-r2', action='store_true', help='never fetch missing media from the bucket')
    a = ap.parse_args()
    ads = json.load(open(a.ads))
    if isinstance(ads, dict): ads = ads.get('ads', [])
    roots = a.media_root or ([os.path.dirname(paths.VIEWER_MEDIA_DIR.rstrip('/')), paths.VIEWER_MEDIA_DIR]
                             + sorted(glob.glob(os.path.join(paths.SNAPSHOTS_DIR, '*/')), reverse=True)
                             + sorted(glob.glob(os.path.join(paths.ROOT, '*/')), reverse=True))
    if a.no_r2:
        global r2_fetch
        r2_fetch = lambda rel, tmpdir: None
    out = json.load(open(a.out)) if os.path.exists(a.out) else {}
    only = set(x for x in a.only_ids.split(',') if x)
    todo = [x for x in ads if x.get('videos') and (not only or x['ad_id'] in only) and (a.force or x['ad_id'] not in out)]
    print(f'{len(todo)} video ads to transcribe ({len(out)} already done)', flush=True)
    if not todo: return
    t0 = time.time()
    tmp = tempfile.mkdtemp(prefix='transcribe-')
    jobs, failed = [], []
    for x in todo:
        wavs = []
        for i, rel in enumerate(x['videos']):
            src = find_media(rel, roots) or r2_fetch(rel, tmp)
            if not src:
                failed.append((x['ad_id'], rel, 'missing')); continue
            dst = os.path.join(tmp, f"{x['ad_id']}_{i}.wav")
            if extract(src, dst): wavs.append(dst)
            else: failed.append((x['ad_id'], rel, 'no-audio'))
        if wavs: jobs.append((x['ad_id'], wavs))
        else: out[x['ad_id']] = {'text': '', 'empty': True, 'duration': 0.0, 'videos': 0, 'note': 'no audio track'}
    print(f'audio extracted for {len(jobs)} ads in {time.time()-t0:.0f}s; problems: {len(failed)}', flush=True)
    threads = max(1, (os.cpu_count() or 4) // a.workers)
    done = 0
    with ProcessPoolExecutor(a.workers, initializer=_init, initargs=(a.model, threads)) as ex:
        futs = [ex.submit(_work, j) for j in sorted(jobs, key=lambda j: -sum(os.path.getsize(w) for w in j[1]))]
        for f in as_completed(futs):
            try:
                ad_id, rec = f.result()
            except Exception as e:
                print('ERR', e, flush=True); continue
            rec['model'] = a.model
            out[ad_id] = rec; done += 1
            if done % 20 == 0:
                json.dump(out, open(a.out + '.tmp', 'w'), indent=1, ensure_ascii=False); os.replace(a.out + '.tmp', a.out)
                print(f'{done}/{len(jobs)} done, {time.time()-t0:.0f}s', flush=True)
    json.dump(out, open(a.out + '.tmp', 'w'), indent=1, ensure_ascii=False); os.replace(a.out + '.tmp', a.out)
    for w in glob.glob(os.path.join(tmp, '*')): os.remove(w)
    os.rmdir(tmp)
    n_empty = sum(1 for x in todo if out.get(x['ad_id'], {}).get('empty'))
    print(f'DONE {done} transcribed, {n_empty} empty, problems {failed}, total {time.time()-t0:.0f}s', flush=True)

if __name__ == '__main__':
    main()
