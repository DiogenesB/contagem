# ═══════════════════════════════════════════════════════════════
#  ATUALIZAR OS ROBÔS · copia a versão nova para C:\RoboSaldo
#
#  Copia atualizar-saldo.ps1 e atualizar-movimentos.ps1 desta pasta para
#  C:\RoboSaldo, mantendo o que já estava configurado lá (planilha, aba,
#  filiais, tipos e horários). A versão anterior fica como .bak.
#  Não mexe na chave, nas planilhas nem no Agendador.
# ═══════════════════════════════════════════════════════════════
$ErrorActionPreference = 'Stop'
$Pasta    = 'C:\RoboSaldo'
$Origem   = $PSScriptRoot
$Manter   = 'Planilha','Aba','Supabase','ArqChave','Log','Filiais','Tipos','HoraIni','HoraFim','MovJunto'
$utf8Bom  = New-Object System.Text.UTF8Encoding $true

function Config($linhas) {
  $cfg = @{}; $dentro = $false
  foreach ($l in $linhas) {
    if ($l -match 'CONFIGURE AQUI') { $dentro = $true; continue }
    if ($dentro -and $l -match '^#\s*─+\s*$') { break }
    if ($dentro -and $l -match '^\$(\w+)\s*=') { $cfg[$Matches[1]] = $l }
  }
  return $cfg
}

try {
  Write-Host ''
  Write-Host '  Atualizando os robôs em C:\RoboSaldo' -ForegroundColor Cyan
  if (-not (Test-Path $Pasta)) { throw 'Não achei C:\RoboSaldo. Instale primeiro com o INSTALAR.bat.' }
  foreach ($nome in 'atualizar-saldo.ps1', 'atualizar-movimentos.ps1') {
    $novo = Join-Path $Origem $nome; $atual = Join-Path $Pasta $nome
    if (-not (Test-Path $novo)) { Write-Host "   - $nome não veio nesta pasta: pulei"; continue }
    if (-not (Test-Path $atual)) { Write-Host "   - $nome não está instalado: pulei (use o instalador dele)"; continue }
    $velho = Get-Content $atual -Encoding UTF8
    $cfg   = Config $velho
    $linhas = Get-Content $novo -Encoding UTF8
    $dentro = $false
    $saida = foreach ($l in $linhas) {
      if ($l -match 'CONFIGURE AQUI') { $dentro = $true; $l; continue }
      if ($dentro -and $l -match '^#\s*─+\s*$') { $dentro = $false; $l; continue }
      if ($dentro -and $l -match '^\$(\w+)\s*=' -and $Manter -contains $Matches[1] -and $cfg.ContainsKey($Matches[1])) { $cfg[$Matches[1]]; continue }
      $l
    }
    Copy-Item $atual "$atual.bak" -Force
    [IO.File]::WriteAllLines($atual, [string[]]$saida, $utf8Bom)
    try { Unblock-File $atual -ErrorAction SilentlyContinue } catch {}
    Write-Host "   OK  $nome (configuração mantida; anterior em $nome.bak)" -ForegroundColor Green
  }
  Write-Host ''
  Write-Host '  PRONTO. Na próxima rodada do saldo as movimentações vão junto.' -ForegroundColor Green
} catch {
  Write-Host ''
  Write-Host "  ERRO: $($_.Exception.Message)" -ForegroundColor Red
}
Write-Host ''
