"""Writes the intake crate's test fixtures. Run from services/lambdas/intake: python3 scripts/make_fixtures.py"""
import datetime, io, zipfile
import openpyxl, docx

HEAD = ["Owner", "API Number", "Well Name", "Lease", "Operator", "Prod Month", "Oil (bbl)", "Gas (mcf)",
        "Gross Revenue", "Severance Tax", "LOE", "Latitude", "Longitude", "WI", "NRI"]
ROWS = [["Fifth Meridian", "42-329-41234", "HENSLEY 1H", "HENSLEY UNIT", "Diamondback", datetime.date(2025, 1, 1),
         1200, 2400, 90000, 5940, 9100, 31.98, -102.11, 0.05, 0.039],
        ["Fifth Meridian", "42-329-41234", "HENSLEY 1H", "HENSLEY UNIT", "Diamondback", datetime.date(2025, 2, 1),
         1150, 2300, 86000, 5676, 8800, 31.98, -102.11, 0.05, 0.039]]

wb = openpyxl.Workbook()
ws = wb.active
ws.title = "Cover"
ws["A1"] = "Lease operating statement"
ws2 = wb.create_sheet("Production")
ws2.append(HEAD)
for r in ROWS:
    ws2.append(r)
ws2["F2"].number_format = "yyyy-mm-dd"
ws2["F3"].number_format = "yyyy-mm-dd"
wb.create_sheet("Empty")
wb.save("fixtures/production.xlsx")

d = docx.Document()
d.add_paragraph("Reserve report summary & notes")
t = d.add_table(rows=3, cols=3)
for i, row in enumerate([["Category", "Net Oil (Mbbl)", "PV10 ($M)"], ["PDP", "120.5", "3,400"], ["PUD", "80", "1,100"]]):
    for j, v in enumerate(row):
        t.cell(i, j).text = v
d.save("fixtures/report.docx")

buf = io.BytesIO()
with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
    z.write("fixtures/production.xlsx", "data/production.xlsx")
    z.write("fixtures/report.docx", "data/report.docx")
    z.writestr("data/readme.txt", "Dropped by the operator.")
    z.writestr("data/wells.csv", ",".join(HEAD) + "\n" + "Fifth Meridian,42-329-41234,HENSLEY 1H,HENSLEY UNIT,Diamondback,2025-01,1200,2400,90000,5940,9100,31.98,-102.11,0.05,0.039\n")
open("fixtures/bundle.zip", "wb").write(buf.getvalue())

buf = io.BytesIO()
with zipfile.ZipFile(buf, "w") as z:
    z.writestr("PROJECT.PHD", b"\x00\x01\x00\x00Standard Jet DB\x00" + b"\x00" * 64)
open("fixtures/project.phz", "wb").write(buf.getvalue())
