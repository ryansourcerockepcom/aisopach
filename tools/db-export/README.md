# Project database export

Some desktop reserves programs keep each project in a SQL Server database on the PC they run on (one database per
project). Their own transfer files can be encrypted, so AIsopach reads the database instead.

1. On that PC, open PowerShell in this folder.
2. `.\Export-ProjectDatabase.ps1` lists the SQL Server instances on the PC and the project databases in each.
3. `.\Export-ProjectDatabase.ps1 -Server .\<instance> -Database <name>` writes `<name>.project.json` beside the script.
4. In AIsopach, Portfolio > **From another program's database**, pick that file. It becomes a new project, and the
   app says how close its numbers come to the source program's own results for each case and what it could not
   bring over.

The script only runs `SELECT` statements with Windows sign-in and changes nothing in SQL Server or the program.

What comes over: cases and location fields, ID codes (API number), monthly history, decline segments (moved on to
the report date when fitted to history, part-month starts kept), GOR, WOR and water cut forecasts (as ratios), NGL
forecasts and NGL yields, ownership and reversions, prices and costs with escalation, percent and dollar
differentials, energy factors and gas shrinkage, transport fees, investments (tangible and intangible, category,
multiplier), reserve categories, scenarios, qualifiers (as versions, with each scenario's order), incremental and
recompletion links, group cases (check their types), prospect projects with offsets, and risk. Texas cases pay
4.6% oil, 7.5% gas and 2.5% local tax on revenue less severance.

Not yet: condensate yield and oil cut forecasts, NPI, and other states' production taxes as the source program
figures them (the app's state table is used). The reader is `applications/app/src/dbimport.ts`.
