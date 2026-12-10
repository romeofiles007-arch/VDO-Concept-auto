"""
ถอดเสียงพากย์จากไฟล์ภายนอก → ประโยคพร้อมเวลา (แบบ SayToWords) ด้วย faster-whisper ในเครื่อง

ใช้ tts/.venv หรือ runtime/python ของลูกค้า (faster-whisper ในเครื่อง — ไม่เรียก API · ครั้งแรกดาวน์โหลดโมเดล)
โมเดล large-v3 (~3 GB) ทั้งการ์ดจอและ CPU — ลอง large-v3-turbo แล้ว ภาษาไทยเพี้ยนหนัก ("ใช้นิ้ว algunsลูก…") ใช้ไม่ได้
การ์ดจอ NVIDIA รุ่นเก่า (เช่น GTX 10xx ไม่มี float16) ใช้ int8 บนการ์ดจอแทน · ใช้การ์ดจอไม่ได้ → CPU
CPU ใช้ beam 1: วัดกับเสียงไทย 92 วิ ได้ข้อความเท่า beam 5 แต่เร็วกว่า ~25% (CPU ถอดช้ากว่าความยาวเสียงราว 6–18 เท่า)

  python tts/asr/transcribe.py <audio> <out.json> [--language th] [--model large-v3] [--device auto|cuda|cpu]

ผลลัพธ์: { "language", "duration", "segments": [{ "start", "end", "text" }] }
ประโยคยาวจะถูกซอยตรงช่วงหยุดหายใจ (จาก word timestamps) ให้เหลือไม่เกิน ~7 วิ
สถานะพิมพ์เป็น JSON ทีละบรรทัด: loading / loaded / progress / done / error
"""
import argparse
import json
import os
import sys
import time
from pathlib import Path

MAX_SECONDS = 7.0   # ประโยคยาวกว่านี้ซอยตรงจุดหยุด — ภาพ 2–3 วิ/ช็อต ต้องการจังหวะละเอียดพอ
PAUSE_SECONDS = 0.35  # ช่องว่างระหว่างคำที่ถือว่าเป็นจุดหยุดหายใจ


def log(**kw):
    print(json.dumps(kw, ensure_ascii=False), flush=True)


def split_segment(seg):
    """ซอยประโยคที่ยาวเกินตรงช่วงเงียบระหว่างคำที่กว้างที่สุด"""
    words = [w for w in (seg.words or []) if w.word.strip()]
    if seg.end - seg.start <= MAX_SECONDS or len(words) < 2:
        return [{"start": seg.start, "end": seg.end, "text": seg.text.strip()}]

    pieces, current = [], [words[0]]
    for prev, word in zip(words, words[1:]):
        long_enough = word.start - current[0].start >= MAX_SECONDS * 0.4
        if (word.start - prev.end >= PAUSE_SECONDS and long_enough) or word.end - current[0].start > MAX_SECONDS:
            pieces.append(current)
            current = []
        current.append(word)
    pieces.append(current)
    # ภาษาไทยไม่มีช่องว่างระหว่างคำ → ต่อ token ตรงๆ (whisper ใส่ช่องว่างเองเมื่อจำเป็น)
    return [
        {"start": p[0].start, "end": p[-1].end, "text": "".join(w.word for w in p).strip()}
        for p in pieces
        if "".join(w.word for w in p).strip()
    ]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("audio")
    ap.add_argument("out")
    ap.add_argument("--language", default="th")
    ap.add_argument("--model", default="large-v3")
    ap.add_argument("--device", default="auto", choices=["auto", "cuda", "cpu"])
    ap.add_argument("--beam", type=int, default=0)  # 0 = การ์ดจอ 5 · CPU 1
    args = ap.parse_args()

    started = time.time()
    try:
        import ctranslate2
        from faster_whisper import WhisperModel
    except ImportError as exc:
        log(event="error", message=f"ไม่มี faster-whisper: {exc}")
        sys.exit(2)
    # เลือกชนิดตัวเลขที่การ์ดจอรองรับจริง — เครื่องทดสอบ GTX 1080 Ti มี CUDA แต่ไม่มี float16
    # เดิมสั่ง float16 ตรงๆ → พัง → ตกไป CPU (i5 รุ่นเก่า ถอด 92 วิ ใช้ 28 นาที)
    gpu_type = None
    if args.device != "cpu":
        try:
            if ctranslate2.get_cuda_device_count() > 0:
                have = ctranslate2.get_supported_compute_types("cuda")
                gpu_type = next((t for t in ("float16", "int8_float16", "int8_float32", "int8", "float32") if t in have), None)
        except Exception:
            gpu_type = None

    def load(device):
        log(event="loading", engine=f"whisper {args.model} บน{'การ์ดจอ' if device == 'cuda' else ' CPU'} (ครั้งแรกดาวน์โหลดโมเดล ~3 GB อาจนาน 5–20 นาที)")
        if device == "cuda":
            return WhisperModel(args.model, device="cuda", compute_type=gpu_type)
        return WhisperModel(args.model, device="cpu", compute_type="int8", cpu_threads=os.cpu_count() or 4)

    def run(model):
        segments, info = model.transcribe(
            args.audio,
            language=args.language,
            beam_size=args.beam or (5 if model.model.device == "cuda" else 1),
            vad_filter=True,
            word_timestamps=True,
            condition_on_previous_text=False,  # กันประโยคซ้ำวนเมื่อเสียงยาว
        )
        out = []
        for seg in segments:
            out.extend(split_segment(seg))
            log(event="progress", seconds=round(seg.end, 1), total=round(info.duration, 1))
        return out, info

    result = None
    if gpu_type:
        try:
            model = load("cuda")
            log(event="loaded", seconds=round(time.time() - started, 1))
            result = run(model)
        except Exception as exc:  # หน่วยความจำการ์ดจอไม่พอ/ขาด cuBLAS-cuDNN (มักพังตอนถอด ไม่ใช่ตอนโหลด) → CPU
            log(event="warning", message=f"ใช้การ์ดจอไม่ได้ ({exc}) — ถอดด้วย CPU แทน")
    if result is None:
        model = load("cpu")
        log(event="loaded", seconds=round(time.time() - started, 1))
        result = run(model)
    out, info = result

    Path(args.out).write_text(
        json.dumps({"language": info.language, "duration": info.duration, "segments": out}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    log(event="done", segments=len(out), seconds=round(time.time() - started, 1))


if __name__ == "__main__":
    main()
