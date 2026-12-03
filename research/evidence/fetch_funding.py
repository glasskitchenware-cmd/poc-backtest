#!/usr/bin/env python3
"""Download Binance USD-M funding-rate history (official monthly archives) into bars/<SYMBOL>_funding.json as
[[time_ms, rate], ...]. Usage: python fetch_funding.py SYMBOL[,SYMBOL...] [FIRST_MONTH] [LAST_MONTH]"""
import io, json, sys, zipfile
from pathlib import Path
import requests

SYMBOLS = sys.argv[1].split(",")
FIRST = sys.argv[2] if len(sys.argv) > 2 else "2020-01"
LAST = sys.argv[3] if len(sys.argv) > 3 else "2026-10"
MONTHS = [f"{y}-{m:02d}" for y in range(2019, 2027) for m in range(1, 13) if FIRST <= f"{y}-{m:02d}" <= LAST]
BASE = "https://data.binance.vision/data/futures/um/monthly/fundingRate"
out = Path("bars"); out.mkdir(exist_ok=True)
s = requests.Session()
for sym in SYMBOLS:
    rows = []
    for ym in MONTHS:
        r = s.get(f"{BASE}/{sym}/{sym}-fundingRate-{ym}.zip", timeout=60)
        if r.status_code == 404:
            continue
        r.raise_for_status()
        with zipfile.ZipFile(io.BytesIO(r.content)) as z:
            text = z.read(z.namelist()[0]).decode()
        for line in text.splitlines():
            p = line.split(",")
            if not p[0].isdigit():
                continue
            rows.append([int(p[0]), float(p[-1])])
    rows.sort()
    if not rows:
        print(f"{sym}: no funding data"); continue
    (out / f"{sym}_funding.json").write_text(json.dumps(rows))
    print(f"{sym}: {len(rows)} funding prints")
