# PHDWin export

PHDWin 3 keeps each project in a SQL Server database on the PC it runs on (instance `.\PHDWIN`, one database per
project, named `Phd_<project>`). Its `.phz3` transfer files are encrypted, so AIsopach reads the database instead.

1. On the PC with PHDWin, open PowerShell in this folder.
2. `.\Export-PhdwinProject.ps1` lists the project databases.
3. `.\Export-PhdwinProject.ps1 -Database Phd_<project>` writes `Phd_<project>.phdwin.json` beside the script.
4. In AIsopach, Portfolio > **From PHDWin**, pick that file. It becomes a new project, and the app says how close
   its numbers come to PHDWin's own results for each case and what it could not bring over.

The script only runs `SELECT` statements with Windows sign-in and changes nothing in SQL Server or PHDWin.

What comes over: cases and location fields, ID codes (API number), monthly history, decline segments (moved on to
the report date when fitted to history, part-month starts kept), ownership and reversions, prices, fixed and
variable costs, transport fees, investments (tangible and intangible, category, multiplier), reserve categories,
scenarios, incremental and recompletion links, group cases (check their types), prospect projects with offsets,
and risk. Texas cases pay PHDWin's Texas taxes (4.6% oil, 7.5% gas, 2.5% local on revenue less severance).

Not yet: other qualifiers than Default, ratio and NGL projections, shrinkage, energy factors, differentials and
escalations decks, NPI, and production taxes of other states as PHDWin figures them (the app's state table is used).
The reader is `applications/app/src/phdwindb.ts`.
