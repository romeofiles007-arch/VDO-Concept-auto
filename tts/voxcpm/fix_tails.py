"""
ตัด "เสียงเกินท้ายประโยค" ของ VoxCPM2 — พูดจบแล้วเงียบ แล้วมีคำต่อท้ายสั้นๆ ที่ไม่อยู่ในบท
  - พูดคำสุดท้ายซ้ำ: "ข้าได้ฟังเสียงของมันเสียที" → "…เสียที (เงียบ) เสียที"
  - คำมั่วต่อท้าย:   "ชาวบ้านต้องทิ้งบ้านเกิด"   → "…บ้านเกิด (เงียบ) เจน"
  - เสียงไม่ใช่คำ:   "…แต่ไม่มีร้านเปิด" → "…เปิด (เงียบ) เอิ๊ก" (คลิปจริง 10 ธ.ค. 2026 — 2–3 จาก 11 ประโยค ดังเท่าเสียงพูด)
(พบในคลิปจริง 27 พ.ย. 2026 — 2 จาก 18 ประโยค · เกณฑ์ "ยาวเกิน 1.6 เท่า" ใน synth_voxcpm.py จับไม่ได้ เพราะเกินแค่ ~0.5 วิ)

ดูจากความดังอย่างเดียวแยกไม่ออก: คำท้ายที่ถูกต้องหลังช่องว่าง ("ค่อยๆ | เอียง") ยาวพอๆ กับเสียงเกิน
→ ถอดเสียงสองแบบ: ทั้งประโยค กับ ตัดก้อนเสียงท้ายออก · แบบตัดตรงกับบทมากกว่า = ก้อนนั้นเกิน → ตัดทิ้ง
   แบบตัดทำให้คำในบทหาย (ตรงน้อยลง) = คำจริง → เก็บไว้
   ตรงเท่ากัน + Whisper ไม่ได้ยินคำไหนในก้อนท้ายเลย = เสียงไม่ใช่คำ (เอิ๊ก/อ๊าก ที่ Whisper ข้ามไป) → ตัดทิ้ง
ถอดเสียงตามภาษาของบท (มีอักษรไทย = th ไม่มี = en) — บังคับ th กับบทอังกฤษ ถอดออกมาเป็นไทยทับศัพท์
แล้วแบบตัดดูตรงกว่าเสมอ จนตัดคำจริงทิ้ง ("His cash cushion bought calm when panic hit" เหลือ "His cash cushion")

job (ไฟล์เดียวกับ synth_voxcpm.py): {"segments": [{"text": "...", "orig": "...", "out": "x.wav"}]}
  text = ข้อความที่ส่งให้โมเดลพูด (แปลงคำยากเป็นคำอ่านแล้ว) · orig = ตัวสะกดเดิมในบท — Whisper อาจเขียนออกมาแบบไหนก็ได้ เทียบทั้งสอง
ใช้:  <python ที่มี faster-whisper> tts/voxcpm/fix_tails.py job.json [--dry-run]
สถานะพิมพ์เป็น JSON ทีละบรรทัด: {"event":"trimmed","index":..,"seconds":..} / {"event":"done","trimmed":n}
ทุกท่อนได้ {"event":"score","index":..,"err":..,"len":..,"heard":".."} ด้วย — voxcpm.mjs ใช้ตัดสินว่าต้องพากย์ท่อนนั้นใหม่ไหม
"""
import json
import re
import sys
from pathlib import Path

import numpy as np
import soundfile as sf

GAP_S = 0.2  # ช่วงเงียบก่อนก้อนท้ายอย่างน้อยเท่านี้ (cap_pauses ย่อช่วงยาวเหลือ 0.3)
MAX_TAIL_S = 1.2  # ก้อนท้ายยาวกว่านี้ = เป็นวลีจริง ไม่ใช่เสียงเกิน
# คำมั่วต่อท้ายยาวได้หลายก้อน เช่น "คู่แข่งใหญ่กว่าหกเท่า (เงียบ) พี่ฝาแบร์ (เงียบ) การคาปั่น" 1.6 วิ (คลิปจริง 10 ธ.ค. 2026)
# → ลองตัดทุกช่องเงียบที่ส่วนหลังจากนั้นยาวไม่เกินเท่านี้ แล้วเลือกจุดที่ตรงบทที่สุด
MAX_JUNK_S = 2.0
KEEP_S = 0.12  # เก็บความเงียบหลังคำสุดท้ายไว้เท่านี้ (2_tts ตัดหัวท้ายอีกรอบ)
# คำสุดท้ายที่ Whisper ได้ยินจบก่อนก้อนท้ายเริ่ม + เผื่อเวลาคลาดของ Whisper เท่านี้ = ก้อนท้ายไม่มีคำ
WORD_SLACK_S = 0.1
_STRIP = re.compile(r"[\s.…,!?\"'“”‘’()\[\]\-–—:;ๆ]")
_THAI = re.compile(r"[\u0E00-\u0E7F]")


_TH_DIGIT = ["", "หนึ่ง", "สอง", "สาม", "สี่", "ห้า", "หก", "เจ็ด", "แปด", "เก้า"]
_TH_PLACE = ["", "สิบ", "ร้อย", "พัน", "หมื่น", "แสน"]
_EN_SMALL = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split()
_EN_TENS = "  twenty thirty forty fifty sixty seventy eighty ninety".split(" ")


def th_number(n):
    """จำนวนเต็ม → คำอ่านไทย (20 → ยี่สิบ, 21 → ยี่สิบเอ็ด, 1500000 → หนึ่งล้านห้าแสน)"""
    if n == 0:
        return "ศูนย์"
    if n >= 1_000_000:
        rest = n % 1_000_000
        return th_number(n // 1_000_000) + "ล้าน" + (th_number(rest) if rest else "")
    digits = str(n)[::-1]
    out = []
    for place, ch in enumerate(digits):
        d = int(ch)
        if d == 0:
            continue
        if place == 0 and d == 1 and n > 9:
            word = "เอ็ด"
        elif place == 1 and d == 1:
            word = ""
        elif place == 1 and d == 2:
            word = "ยี่"
        else:
            word = _TH_DIGIT[d]
        out.append(word + _TH_PLACE[place])
    return "".join(reversed(out))


def en_number(n):
    """จำนวนเต็ม → คำอ่านอังกฤษ ไม่มีช่องว่าง (40 → forty, 500 → fivehundred)"""
    if n < 20:
        return _EN_SMALL[n]
    if n < 100:
        return _EN_TENS[n // 10] + (_EN_SMALL[n % 10] if n % 10 else "")
    for size, word in ((1_000_000, "million"), (1000, "thousand"), (100, "hundred")):
        if n >= size:
            rest = n % size
            return en_number(n // size) + word + (en_number(rest) if rest else "")


def norm(text, lang="th"):
    """เทียบบทกับที่ Whisper ได้ยิน — ตัดเครื่องหมาย/ช่องว่าง และเขียนตัวเลขเป็นคำ (Whisper เขียน "ตีสี่" เป็น "ตี4" บ้าง ไม่เขียนบ้าง)"""
    text = re.sub(r"(?<=\d),(?=\d{3})", "", text)
    spell = th_number if lang == "th" else en_number
    text = re.sub(r"\d+", lambda m: spell(int(m.group())) if len(m.group()) <= 9 else m.group(), text)
    return _STRIP.sub("", text).lower()


def lang_of(text):
    return "th" if _THAI.search(text) else "en"


WILD = ""


def lev_masked(a, b):
    """เหมือน lev แต่ WILD แต่ละตัวใน a แทนอะไรก็ได้ใน b 0–2 ตัว (คำยากที่แทนด้วยคำอ่าน — Whisper เขียนคำบาลีไม่ตรงตัวสะกดไหนเลย)
    จำกัดความยาวไว้ ไม่งั้นคำมั่วต่อท้ายคำยากจะถูกนับเป็นส่วนของคำยากหมด"""
    prev = list(range(len(b) + 1))
    i = 0
    for ca in a:
        i += ca != WILD
        if ca == WILD:
            cur = [prev[0]]
            for j in range(1, len(b) + 1):
                cur.append(min(prev[j], prev[j - 1], prev[j - 2] if j >= 2 else prev[j - 1]))
        else:
            cur = [i]
            for j, cb in enumerate(b, 1):
                cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def lev(a, b):
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def speech_runs(wav, sr, hop_s=0.02, db=-40.0, join_s=0.12):
    """ช่วงที่มีเสียงพูด [(เริ่ม, จบ) วินาที] — รวมช่องว่างสั้นๆ ในคำเข้าด้วยกัน"""
    hop = max(1, int(sr * hop_s))
    n = len(wav) // hop
    if n < 3:
        return []
    rms = np.sqrt(np.mean(wav[: n * hop].reshape(n, hop) ** 2, axis=1)) + 1e-9
    loud = 20 * np.log10(rms / (np.max(np.abs(wav)) + 1e-9)) > db
    runs, i = [], 0
    while i < n:
        if not loud[i]:
            i += 1
            continue
        j = i
        while j < n and loud[j]:
            j += 1
        if runs and i * hop_s - runs[-1][1] < join_s:
            runs[-1][1] = j * hop_s
        else:
            runs.append([i * hop_s, j * hop_s])
        i = j
    return runs


def tail_span(wav, sr):
    """(จุดตัด, จุดเริ่มก้อนท้าย) วินาที — จุดตัด = ต้นช่วงเงียบก่อนก้อนเสียงสุดท้าย · ไม่มี → None"""
    runs = speech_runs(wav, sr)
    if len(runs) < 2:
        return None
    gap = runs[-1][0] - runs[-2][1]
    tail = runs[-1][1] - runs[-1][0]
    if gap < GAP_S or tail > MAX_TAIL_S:
        return None
    return runs[-2][1], runs[-1][0]


def tail_cut(wav, sr):
    """จุดตัดที่เป็นไปได้ (วินาที) = ต้นช่วงเงียบก่อนก้อนเสียงสุดท้าย · ไม่มี → None"""
    span = tail_span(wav, sr)
    return span[0] if span else None


def tail_candidates(wav, sr):
    """จุดตัดที่ลอง [(จุดตัด, จุดเริ่มส่วนที่ตัดทิ้ง)] จากท้ายไปหน้า — ทุกช่องเงียบที่ส่วนหลังจากนั้นยาวไม่เกิน MAX_JUNK_S"""
    runs = speech_runs(wav, sr)
    if len(runs) < 2:
        return []
    end = runs[-1][1]
    out = []
    for i in range(len(runs) - 1, 0, -1):
        if end - runs[i][0] > MAX_JUNK_S:
            break
        out.append((runs[i - 1][1], runs[i][0]))
    return out


def pick_cut(e_full, tries):
    """tries = [(จุดตัด, err, head)] จากท้ายไปหน้า → จุดตัดที่ตรงบทที่สุด (เท่ากัน = ตัดน้อยสุด) · ไม่ดีกว่าไม่ตัด → None"""
    ok = [t for t in tries if t[2]]
    if not ok:
        return None
    best = min(t[1] for t in ok)
    if best >= e_full:
        return None
    return next(t for t in ok if t[1] == best)


def should_trim(e_full, e_head, head, last_word_end, tail_start):
    """ตัดก้อนท้ายไหม — แบบตัดตรงบทกว่า หรือ ตรงเท่ากันแต่ Whisper ไม่ได้ยินคำไหนในก้อนท้ายเลย (เสียงไม่ใช่คำ)"""
    if not head:
        return False  # เสียงเพี้ยนจน ASR ไม่ได้ยินอะไร — ไม่รู้ว่าตัดแล้วดีขึ้นไหม
    if e_head < e_full:
        return True
    return e_head == e_full and last_word_end is not None and last_word_end <= tail_start + WORD_SLACK_S


def to16k(wav, sr):
    if sr == 16000:
        return wav.astype(np.float32)
    t = np.arange(int(len(wav) * 16000 / sr)) / 16000
    return np.interp(t, np.arange(len(wav)) / sr, wav).astype(np.float32)


def main():
    job = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    dry = "--dry-run" in sys.argv
    from faster_whisper import WhisperModel

    try:
        model = WhisperModel(job.get("asr_model", "large-v3"), device="cuda", compute_type="float16")
    except Exception:
        model = WhisperModel(job.get("asr_model", "large-v3"), device="cpu", compute_type="int8")

    def heard(audio, lang):
        """(ข้อความที่ได้ยิน, เวลาจบของคำสุดท้าย)"""
        parts, _ = model.transcribe(audio, language=lang, beam_size=5, vad_filter=False, condition_on_previous_text=False, word_timestamps=True)
        parts = list(parts)
        ends = [w.end for p in parts for w in (p.words or []) if norm(w.word, lang)]
        return norm("".join(p.text for p in parts), lang), (max(ends) if ends else None)

    def score(k, seg, ref, text):
        err, size = lev(ref, text), len(ref)
        if seg.get("masked"):
            # คำยากที่แทนด้วยคำอ่าน ไม่นับ — ดูเฉพาะคำอื่นในประโยค (คำมั่วแทรก/ท้ายประโยคยังจับได้)
            masked = norm(seg["masked"], lang_of(seg["text"]))
            m_err = lev_masked(masked, text)
            if m_err < err:
                err, size = m_err, max(1, len(masked.replace(WILD, "")))
        print(json.dumps({"event": "score", "index": seg.get("index", k), "err": err, "len": size, "heard": text}, ensure_ascii=False), flush=True)

    trimmed = 0
    for k, seg in enumerate(job["segments"]):
        out = Path(seg["out"])
        if not out.is_file():
            continue
        wav, sr = sf.read(str(out), dtype="float32")
        mono = wav.mean(axis=1) if wav.ndim > 1 else wav
        cands = tail_candidates(mono, sr)
        lang = lang_of(seg["text"])
        full, last_word_end = heard(to16k(mono, sr), lang)
        # เทียบกับข้อความที่ให้พูด หรือตัวสะกดเดิมในบท แล้วแต่แบบไหนตรงกว่า (Whisper เขียน "ปฏิจจสมุปบาท" ไม่ใช่ "ปะติดจะ…")
        refs = {norm(seg["text"], lang)}
        if seg.get("orig"):
            refs.add(norm(seg["orig"], lang))
        ref = min(refs, key=lambda r: (lev(r, full), -len(r)))
        e_full = lev(ref, full)
        if not cands:
            score(k, seg, ref, full)
            continue
        tries = []
        for c, start in cands:
            h, _ = heard(to16k(mono[: int((c + KEEP_S) * sr)], sr), lang)
            tries.append((c, lev(ref, h), h, start))
        chosen = pick_cut(e_full, tries)
        if chosen is None:
            # ตัดแล้วไม่ตรงบทขึ้น — ยังตัดก้อนสุดท้ายได้ถ้าเป็นเสียงไม่ใช่คำ (เอิ๊ก/อ๊าก) หลังช่องเงียบชัดๆ
            span = tail_span(mono, sr)
            last = next((t for t in tries if span and abs(t[0] - span[0]) < 1e-6), None)
            if last and should_trim(e_full, last[1], last[2], last_word_end, last[3]):
                chosen = last
        cut, e_head, head, tail_start = chosen if chosen else tries[0]
        info = {"index": seg.get("index", k), "text": seg["text"], "full": full, "head": head, "err_full": e_full, "err_head": e_head,
                "tail_start": round(tail_start, 2), "last_word_end": None if last_word_end is None else round(last_word_end, 2)}
        score(k, seg, ref, head if chosen else full)
        if chosen:
            seconds = round(len(mono) / sr - (cut + KEEP_S), 2)
            if not dry:
                n = int((cut + KEEP_S) * sr)
                fade = min(n, int(sr * 0.02))
                kept = np.array(wav[:n], copy=True)
                ramp = np.linspace(1.0, 0.0, fade, dtype=np.float32)
                kept[n - fade:] *= ramp[:, None] if kept.ndim > 1 else ramp
                sf.write(str(out), kept, sr)
            trimmed += 1
            print(json.dumps({"event": "trimmed", "seconds": seconds, **info}, ensure_ascii=False), flush=True)
        else:
            print(json.dumps({"event": "kept", **info}, ensure_ascii=False), flush=True)
    print(json.dumps({"event": "done", "trimmed": trimmed}), flush=True)


if __name__ == "__main__":
    main()
