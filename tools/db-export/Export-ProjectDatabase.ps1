<#
.SYNOPSIS
  Reads one project database from a desktop reserves program's local SQL Server and writes it to a single JSON
  file that AIsopach Forecast imports (Portfolio > From another program's database). Read-only: it runs SELECT
  statements only and changes nothing in SQL Server or the program.

.DESCRIPTION
  Some desktop reserves programs keep each project in an ordinary SQL Server database on the computer they run on
  (one database per project). This script signs in with Windows authentication, finds those project databases,
  reads every table of the chosen one that has rows, and writes them as
  { kind: "project-db", tables: { "Schema.Table": { columns: [...], rows: [[...], ...] } } }.
  Columns SQL Server can't hand to PowerShell as-is (hierarchyid, geography, geometry, xml, sql_variant) are read
  as text. Fixed-width text is trimmed. Binary columns are left out.

.EXAMPLE
  .\Export-ProjectDatabase.ps1                                  # lists the SQL Server instances and project databases here
  .\Export-ProjectDatabase.ps1 -Server .\NAME -Database MyProj  # writes MyProj.project.json beside the script
  .\Export-ProjectDatabase.ps1 -Server .\NAME -Database MyProj -Out C:\temp\myproj.project.json
#>
param(
  [string]$Server,
  [string]$Database,
  [string]$Out
)
$ErrorActionPreference = "Stop"

function Open-Db([string]$db) {
  $cs = "Server=$Server;Database=$db;Integrated Security=True;TrustServerCertificate=True;Application Name=AIsopach project export;ApplicationIntent=ReadOnly"
  $c = New-Object System.Data.SqlClient.SqlConnection $cs
  $c.Open()
  return $c
}
function Query($conn, [string]$sql) {
  $cmd = $conn.CreateCommand()
  $cmd.CommandText = $sql
  $cmd.CommandTimeout = 300
  $t = New-Object System.Data.DataTable
  $r = $cmd.ExecuteReader()
  $t.Load($r)
  $r.Close()
  return , $t
}

# A project database is one with the case and projection tables these projects have.
$IsProject = "SELECT CASE WHEN OBJECT_ID('Cases.Cases') IS NOT NULL AND OBJECT_ID('Model.ProjSegment') IS NOT NULL THEN 1 ELSE 0 END AS ok"
function Local-Instances {
  $key = "HKLM:\SOFTWARE\Microsoft\Microsoft SQL Server\Instance Names\SQL"
  if (-not (Test-Path $key)) { return @() }
  (Get-ItemProperty $key).PSObject.Properties | Where-Object { $_.Name -notlike "PS*" } | ForEach-Object {
    if ($_.Name -eq "MSSQLSERVER") { "." } else { ".\" + $_.Name }
  }
}
function Project-Databases([string]$srv) {
  $script:Server = $srv
  $m = Open-Db "master"
  $t = Query $m "SELECT name FROM sys.databases WHERE database_id > 4 AND state = 0 ORDER BY name"
  $m.Close()
  $found = @()
  foreach ($row in $t.Rows) {
    try {
      $c = Open-Db $row.name
      $ok = (Query $c $IsProject).Rows[0].ok
      $c.Close()
      if ($ok -eq 1) { $found += [string]$row.name }
    } catch { }
  }
  return $found
}

if (-not $Server -or -not $Database) {
  $servers = if ($Server) { @($Server) } else { Local-Instances }
  if (-not $servers.Count) { Write-Host "No SQL Server instances found on this computer."; exit 1 }
  foreach ($srv in $servers) {
    try {
      $dbs = Project-Databases $srv
      if ($dbs.Count) {
        Write-Host "Project databases on ${srv}:"
        foreach ($d in $dbs) { Write-Host "  $d" }
      }
    } catch { Write-Host "Could not read ${srv}: $($_.Exception.Message)" }
  }
  Write-Host "Run again with -Server <instance> -Database <name>."
  exit 0
}
if (-not $Out) { $Out = Join-Path $PSScriptRoot "$Database.project.json" }

$conn = Open-Db $Database
$tables = Query $conn @"
SELECT s.name AS sch, t.name AS tbl, SUM(p.rows) AS n
FROM sys.tables t JOIN sys.schemas s ON s.schema_id = t.schema_id
JOIN sys.partitions p ON p.object_id = t.object_id AND p.index_id IN (0, 1)
GROUP BY s.name, t.name HAVING SUM(p.rows) > 0 ORDER BY s.name, t.name
"@

# JSON by hand: PowerShell 5's ConvertTo-Json is slow and mangles dates.
function J($v) {
  if ($v -is [System.DBNull] -or $null -eq $v) { return "null" }
  if ($v -is [bool]) { return $(if ($v) { "true" } else { "false" }) }
  if ($v -is [datetime]) { return '"' + $v.ToString("yyyy-MM-ddTHH:mm:ss") + '"' }
  if ($v -is [byte] -or $v -is [int16] -or $v -is [int32] -or $v -is [int64] -or $v -is [decimal] -or $v -is [double] -or $v -is [single]) {
    $d = [double]$v
    if ([double]::IsNaN($d) -or [double]::IsInfinity($d)) { return "null" }
    return $v.ToString([System.Globalization.CultureInfo]::InvariantCulture)
  }
  if ($v -is [guid]) { return '"' + $v.ToString() + '"' }
  $s = ([string]$v).TrimEnd()
  $sb = New-Object System.Text.StringBuilder
  [void]$sb.Append('"')
  foreach ($ch in $s.ToCharArray()) {
    switch ($ch) {
      '"' { [void]$sb.Append('\"') }
      '\' { [void]$sb.Append('\\') }
      "`n" { [void]$sb.Append('\n') }
      "`r" { [void]$sb.Append('\r') }
      "`t" { [void]$sb.Append('\t') }
      default { if ([int]$ch -lt 32) { [void]$sb.Append(('\u{0:x4}' -f [int]$ch)) } else { [void]$sb.Append($ch) } }
    }
  }
  [void]$sb.Append('"')
  return $sb.ToString()
}

$w = New-Object System.IO.StreamWriter($Out, $false, (New-Object System.Text.UTF8Encoding($false)))
$w.Write('{"kind":"project-db","version":1,"database":' + (J $Database) + ',"exportedAt":' + (J (Get-Date).ToUniversalTime()) + ',"tables":{')
$first = $true
$count = 0
foreach ($t in $tables.Rows) {
  $full = "$($t.sch).$($t.tbl)"
  $cols = Query $conn @"
SELECT c.name, ty.name AS ty FROM sys.columns c JOIN sys.types ty ON ty.user_type_id = c.user_type_id
WHERE c.object_id = OBJECT_ID('[$($t.sch)].[$($t.tbl)]') ORDER BY c.column_id
"@
  $names = @()
  $select = @()
  foreach ($c in $cols.Rows) {
    $ty = [string]$c.ty
    if ($ty -in @("varbinary", "binary", "image", "timestamp", "rowversion")) { continue }
    $q = "[" + $c.name + "]"
    if ($ty -in @("hierarchyid", "geography", "geometry")) { $q = "$q.ToString() AS $q" }
    elseif ($ty -in @("xml", "sql_variant")) { $q = "CAST($q AS nvarchar(max)) AS $q" }
    $names += [string]$c.name
    $select += $q
  }
  if (-not $select.Count) { continue }
  $data = Query $conn ("SELECT " + ($select -join ", ") + " FROM [$($t.sch)].[$($t.tbl)]")
  if (-not $first) { $w.Write(",") }
  $first = $false
  $w.Write((J $full) + ':{"columns":[' + (($names | ForEach-Object { J $_ }) -join ",") + '],"rows":[')
  $rf = $true
  foreach ($row in $data.Rows) {
    if (-not $rf) { $w.Write(",") }
    $rf = $false
    $vals = for ($i = 0; $i -lt $names.Count; $i++) { J $row[$i] }
    $w.Write("[" + ($vals -join ",") + "]")
  }
  $w.Write("]}")
  $count++
}
$w.Write("}}")
$w.Close()
$conn.Close()
Write-Host "Wrote $count tables from $Database to $Out"
