"""Build the optional search index from OurAirports' public-domain airports.csv."""
import csv
import json
import re
import sys
from pathlib import Path

with open(sys.argv[1], encoding="utf-8-sig") as source:
    rows = []
    for row in csv.DictReader(source):
        code = row["iata_code"]
        if row["scheduled_service"] != "yes" or not re.fullmatch("[A-Z]{3}", code):
            continue
        city = row["municipality"].split(",")[0].strip()
        name = re.sub(r" (International )?Airport$", "", row["name"])
        rows.append([code, city or name, row["iso_country"], "" if name == city else name])
path = Path(__file__).resolve().parents[1] / "data" / "airports.json"
path.write_text(json.dumps(sorted(rows), ensure_ascii=False, separators=(",", ":")) + "\n")
