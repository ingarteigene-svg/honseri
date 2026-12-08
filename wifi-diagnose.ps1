<#
  wifi-diagnose.ps1
  Kartlegger hva som senker WiFi-hastigheten sett fra denne PC-en.

  Kjør:  høyreklikk > "Kjør med PowerShell"
  eller: powershell -ExecutionPolicy Bypass -File .\wifi-diagnose.ps1

  Krever ikke administrator. Tar ca. 1-2 minutter.
  Rapporten lagres på skrivebordet og åpnes i Notisblokk.
#>

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference    = 'SilentlyContinue'

$funn = New-Object System.Collections.Generic.List[object]
function Funn($alvor, $omrade, $tekst, $tiltak) {
    $funn.Add([pscustomobject]@{ Alvor = $alvor; Omrade = $omrade; Funn = $tekst; Tiltak = $tiltak })
}
function Verdi($linjer, $monster) {
    $l = $linjer | Where-Object { $_ -match "^\s*($monster)\s*:" } | Select-Object -First 1
    if ($l) { return ($l -replace '^[^:]*:\s*', '').Trim() }
    return $null
}
function Baand($ch, $bandStr) {
    if ($bandStr -match '6') { return '6 GHz' }
    if ($bandStr -match '5') { return '5 GHz' }
    if ($bandStr -match '2[,.]4') { return '2.4 GHz' }
    if ($ch -and $ch -le 14) { return '2.4 GHz' }
    return '5 GHz'
}
function Blokk5($ch) {
    # 80 MHz-blokk i 5 GHz-båndet (36-48, 52-64, 100-112, 116-128, 132-144, 149-161)
    if ($ch -ge 149) { return 100 + [math]::Floor(($ch - 149) / 16) }
    return [math]::Floor(($ch - 36) / 16)
}
function Overlapper($a, $b, $band) {
    if ($band -eq '2.4 GHz') { return ([math]::Abs($a - $b) -le 4) }
    if ($band -eq '5 GHz')   { return ((Blokk5 $a) -eq (Blokk5 $b)) }
    return ($a -eq $b)
}
function Mal-Ping($mal, $antall) {
    $p = New-Object System.Net.NetworkInformation.Ping
    $tider = @(); $tapt = 0
    for ($i = 0; $i -lt $antall; $i++) {
        try {
            $r = $p.Send($mal, 1000)
            if ($r.Status -eq 'Success') { $tider += [int]$r.RoundtripTime } else { $tapt++ }
        } catch { $tapt++ }
        Start-Sleep -Milliseconds 200
    }
    $snitt = $null; $maks = $null; $jitter = $null
    if ($tider.Count -gt 0) {
        $snitt = [math]::Round(($tider | Measure-Object -Average).Average, 1)
        $maks  = ($tider | Measure-Object -Maximum).Maximum
    }
    if ($tider.Count -gt 1) {
        $sum = 0
        for ($i = 1; $i -lt $tider.Count; $i++) { $sum += [math]::Abs($tider[$i] - $tider[$i - 1]) }
        $jitter = [math]::Round($sum / ($tider.Count - 1), 1)
    }
    $tapPst = [math]::Round(100 * $tapt / $antall, 1)
    return [pscustomobject]@{ Mal = $mal; Snitt = $snitt; Maks = $maks; Jitter = $jitter; TapPst = $tapPst }
}

# ---------------------------------------------------------------- 1. Tilkobling
Write-Host "1/7 Leser WiFi-tilkobling..." -ForegroundColor Cyan
$ifRaw  = netsh wlan show interfaces
$ssid   = Verdi $ifRaw 'SSID'
$bssid  = Verdi $ifRaw 'BSSID|AP BSSID'
$radio  = Verdi $ifRaw 'Radio type|Radiotype|Radiotyp'
$bandS  = Verdi $ifRaw 'Band'
$kanal  = Verdi $ifRaw 'Channel|Kanal'
$rx     = Verdi $ifRaw 'Receive rate[^:]*|Mottak[^:]*'
$tx     = Verdi $ifRaw 'Transmit rate[^:]*|Overf[^:]*|Sende[^:]*'
$sig    = Verdi $ifRaw 'Signal'

if (-not $ssid) {
    Write-Host "Ikke koblet til WiFi. Koble til og kjør på nytt." -ForegroundColor Red
    Read-Host "Trykk Enter for å lukke"
    exit
}

$signal = [int]($sig -replace '[^\d]', '')
$kanalN = [int]($kanal -replace '[^\d]', '')
$rxN    = [double](($rx -replace ',', '.') -replace '[^\d\.]', '')
$txN    = [double](($tx -replace ',', '.') -replace '[^\d\.]', '')
$band   = Baand $kanalN $bandS

if ($signal -lt 50) {
    Funn 'Høy' 'Signal' "Svakt signal ($signal %). Linkhastigheten faller kraftig under ca. 50 %." 'Flytt PC/ruter nærmere, fjern hindringer (betong, metall, kjøleskap, speil), eller sett inn mesh-node / ekstra aksesspunkt med kabel tilbake.'
} elseif ($signal -lt 70) {
    Funn 'Middels' 'Signal' "Middels signal ($signal %)." 'Vurder plassering av ruter/aksesspunkt. Over 70 % er målet for stabil høy hastighet.'
}

if ($radio -match '802\.11[abg](\s|$)') {
    Funn 'Høy' 'WiFi-standard' "Tilkoblet med gammel standard ($radio)." 'Sjekk at ruteren ikke står i "legacy"/kompatibilitetsmodus, og at PC-ens adapter støtter 802.11ac/ax. Byttes adapter eller ruter er dette ofte største enkeltgevinst.'
} elseif ($radio -match '802\.11n') {
    Funn 'Middels' 'WiFi-standard' "Tilkoblet med 802.11n (WiFi 4). Praktisk tak ca. 100-200 Mbit/s." 'Hvis ruter og PC støtter ac/ax: sjekk at 5 GHz er aktivert og at PC-en kobler dit.'
}

if ($rxN -gt 0 -and $rxN -lt 30) {
    Funn 'Høy' 'Linkhastighet' "Svært lav forhandlet linkhastighet ($rxN Mbit/s ned / $txN Mbit/s opp)." 'Henger normalt sammen med svakt signal, 2,4 GHz eller gammel standard. Se de andre funnene.'
} elseif ($rxN -gt 0 -and $rxN -lt 150) {
    Funn 'Middels' 'Linkhastighet' "Lav forhandlet linkhastighet ($rxN Mbit/s ned / $txN Mbit/s opp). Reell kapasitet er typisk 50-60 % av dette." 'Se signal/bånd/kanal-funn.'
}

# ---------------------------------------------------------------- 2. Nabonett og kanaler
Write-Host "2/7 Skanner nabonett og kanaler..." -ForegroundColor Cyan
$netRaw = netsh wlan show networks mode=bssid
$naboer = @(); $curSsid = $null; $cur = $null
foreach ($l in $netRaw) {
    if ($l -match '^SSID\s+\d+\s*:\s*(.*)$') { $curSsid = $matches[1].Trim(); continue }
    if ($l -match '^\s*BSSID\s+\d+\s*:\s*(.*)$') {
        if ($cur) { $naboer += $cur }
        $cur = [pscustomobject]@{ SSID = $curSsid; BSSID = $matches[1].Trim(); Signal = 0; Kanal = 0; BandTxt = $null; Band = $null }
        continue
    }
    if ($cur -and $l -match '^\s*Signal\s*:\s*(\d+)') { $cur.Signal = [int]$matches[1] }
    elseif ($cur -and $l -match '^\s*(Channel|Kanal)\s*:\s*(\d+)') { $cur.Kanal = [int]$matches[2] }
    elseif ($cur -and $l -match '^\s*Band\s*:\s*(.*)$') { $cur.BandTxt = $matches[1].Trim() }
}
if ($cur) { $naboer += $cur }
foreach ($n in $naboer) { $n.Band = Baand $n.Kanal $n.BandTxt }

if ($naboer.Count -eq 0 -and ($netRaw -join ' ') -match 'location|plassering|posisjon') {
    Funn 'Info' 'Skanning' 'Windows blokkerer kanalskanning fordi posisjonstjenester er av (Windows 11 24H2+).' 'Innstillinger > Personvern og sikkerhet > Plassering: slå på, og tillat skrivebordsapper. Kjør skriptet på nytt for kanalanalyse.'
}

if ($naboer.Count -gt 0) {
    # Samme nett finnes på 5/6 GHz, men PC-en sitter på 2,4?
    $egne = $naboer | Where-Object { $_.SSID -eq $ssid }
    if ($band -eq '2.4 GHz') {
        $egne5 = $egne | Where-Object { $_.Band -ne '2.4 GHz' }
        if ($egne5) {
            $best5 = ($egne5 | Sort-Object Signal -Descending | Select-Object -First 1)
            Funn 'Høy' 'Bånd' "PC-en er på 2,4 GHz selv om '$ssid' også sendes på $($best5.Band) (signal $($best5.Signal) %)." 'Sett "Preferred Band/Foretrukket bånd" til 5 GHz i adapterens avanserte innstillinger, eller aktiver band steering / separate navn for 2,4 og 5 GHz i ruteren.'
        } else {
            Funn 'Middels' 'Bånd' "PC-en er på 2,4 GHz og '$ssid' ble ikke funnet på 5 GHz." 'Aktiver 5 GHz i ruteren hvis den støtter det. 2,4 GHz er tregt og utsatt for støy fra naboer, Bluetooth og mikrobølgeovn.'
        }
    }

    # Sticky client: sterkere aksesspunkt for samme nett tilgjengelig
    $sterkere = $egne | Where-Object { $_.BSSID -ne $bssid -and $_.Signal -ge ($signal + 15) } | Sort-Object Signal -Descending | Select-Object -First 1
    if ($sterkere) {
        Funn 'Middels' 'Roaming' "PC-en henger på et svakere aksesspunkt ($signal %). Et annet punkt for samme nett har $($sterkere.Signal) % (kanal $($sterkere.Kanal))." 'Koble fra og til WiFi. Varig: øk "Roaming Aggressiveness" i adapterinnstillingene.'
    }

    # Kanalkonkurranse
    $konk = $naboer | Where-Object { $_.SSID -ne $ssid -and $_.Band -eq $band -and $_.Signal -ge 30 -and (Overlapper $_.Kanal $kanalN $band) }
    $antKonk = @($konk).Count
    if ($band -eq '2.4 GHz') { $kandidater = 1, 6, 11 } elseif ($band -eq '5 GHz') { $kandidater = 36, 52, 100, 149 } else { $kandidater = @() }
    $beste = $null
    if ($kandidater.Count -gt 0) {
        $beste = $kandidater | ForEach-Object {
            $k = $_
            [pscustomobject]@{ Kanal = $k; Antall = @($naboer | Where-Object { $_.SSID -ne $ssid -and $_.Band -eq $band -and $_.Signal -ge 25 -and (Overlapper $_.Kanal $k $band) }).Count }
        } | Sort-Object Antall, Kanal | Select-Object -First 1
    }
    $bytteTekst = ''
    if ($beste -and $beste.Kanal -ne $kanalN) { $bytteTekst = " Minst belastet alternativ: kanal $($beste.Kanal) ($($beste.Antall) konkurrenter)." }
    if ($antKonk -ge 6) {
        Funn 'Høy' 'Kanal' "$antKonk fremmede nett med brukbart signal deler/overlapper kanal $kanalN ($band). Dere deler sendetid med alle disse." ("Bytt kanal manuelt i ruteren." + $bytteTekst)
    } elseif ($antKonk -ge 3) {
        Funn 'Middels' 'Kanal' "$antKonk fremmede nett deler/overlapper kanal $kanalN ($band)." ("Vurder kanalbytte i ruteren." + $bytteTekst)
    }
    if ($band -eq '2.4 GHz' -and $kanalN -notin 1, 6, 11) {
        Funn 'Middels' 'Kanal' "Kanal $kanalN på 2,4 GHz overlapper både med kanalene over og under." 'Bruk bare kanal 1, 6 eller 11 på 2,4 GHz.'
    }
}

# ---------------------------------------------------------------- 3. Adapter og driver
Write-Host "3/7 Sjekker adapter og driver..." -ForegroundColor Cyan
$ad = Get-NetAdapter | Where-Object { $_.Status -eq 'Up' -and ($_.NdisPhysicalMedium -eq 9 -or $_.InterfaceDescription -match 'Wi-?Fi|Wireless|WLAN|802\.11') } | Select-Object -First 1
$adv = @()
if ($ad) {
    $dd = $null
    try { $dd = [datetime]$ad.DriverDate } catch {}
    if ($dd -and ((Get-Date) - $dd).TotalDays -gt 730) {
        Funn 'Middels' 'Driver' ("WiFi-driveren er fra {0:yyyy-MM-dd} ({1})." -f $dd, $ad.InterfaceDescription) 'Last ned siste driver fra PC-produsenten eller Intel/Realtek/MediaTek. Gamle drivere gir ofte ustabil link og dårlig roaming.'
    }
    $adv = Get-NetAdapterAdvancedProperty -Name $ad.Name
    foreach ($p in $adv) {
        if ($p.DisplayName -match 'MIMO Power Save|SMPS' -and $p.DisplayValue -notmatch 'No SMPS|Ingen|Disable|Deaktiv') {
            Funn 'Lav' 'Strømsparing' "Adapteren har MIMO-strømsparing på ($($p.DisplayValue))." 'Sett "MIMO Power Save Mode" til "No SMPS".'
        }
        if ($p.DisplayName -match 'Wireless Mode|Trådløs modus|802\.11n/ac/ax|802\.11ac Mode|HT Mode|VHT' -and $p.DisplayValue -match '802\.11b|802\.11g|Disabled|Deaktiv|^11b|^11g') {
            Funn 'Høy' 'Adapter' "Adapteren er begrenset: $($p.DisplayName) = $($p.DisplayValue)." 'Sett til høyeste modus (802.11ax/ac eller Auto).'
        }
        if ($p.DisplayName -match 'Channel Width.*5|Kanalbredde.*5|Bandwidth.*5' -and $p.DisplayValue -match '^20') {
            Funn 'Middels' 'Adapter' "Kanalbredde på 5 GHz er låst til 20 MHz." 'Sett til Auto.'
        }
        if ($band -eq '2.4 GHz' -and $p.DisplayName -match 'Preferred Band|Foretrukket|Band Preference' -and $p.DisplayValue -notmatch '5') {
            Funn 'Lav' 'Adapter' "Foretrukket bånd er '$($p.DisplayValue)'." 'Sett til "Prefer 5 GHz".'
        }
    }
}

# ---------------------------------------------------------------- 4. Bakgrunnstrafikk
Write-Host "4/7 Måler bakgrunnstrafikk (10 sek, ikke bruk nettet nå)..." -ForegroundColor Cyan
$bakMbit = $null
if ($ad) {
    $s1 = Get-NetAdapterStatistics -Name $ad.Name
    Start-Sleep -Seconds 10
    $s2 = Get-NetAdapterStatistics -Name $ad.Name
    $bakMbit = [math]::Round(((($s2.ReceivedBytes - $s1.ReceivedBytes) + ($s2.SentBytes - $s1.SentBytes)) * 8 / 10 / 1e6), 2)
}
$kjente = 'OneDrive', 'Dropbox', 'GoogleDriveFS', 'iCloudDrive', 'iCloudServices', 'Box', 'ms-teams', 'Teams', 'Zoom', 'Steam', 'EpicGamesLauncher', 'Battle.net', 'bztransmit', 'bzserv', 'CrashPlanService', 'qbittorrent', 'uTorrent', 'BitTorrent', 'Spotify', 'Creative Cloud', 'CCXProcess', 'AdobeIPCBroker', 'Backup', 'veeam*'
$syncere = Get-Process | Where-Object { $n = $_.ProcessName; ($kjente | Where-Object { $n -like $_ }).Count -gt 0 } | Select-Object -ExpandProperty ProcessName -Unique
$tcpTopp = Get-NetTCPConnection -State Established | Group-Object OwningProcess | Sort-Object Count -Descending | Select-Object -First 8 | ForEach-Object {
    $pr = Get-Process -Id ([int]$_.Name)
    [pscustomobject]@{ Prosess = $pr.ProcessName; PID = $_.Name; Tilkoblinger = $_.Count }
}
if ($bakMbit -ne $null -and $bakMbit -ge 2) {
    $sv = 'Middels'; if ($bakMbit -ge 10) { $sv = 'Høy' }
    Funn $sv 'Bakgrunnstrafikk' "PC-en bruker $bakMbit Mbit/s i bakgrunnen uten at du gjør noe. Synk/oppdatering kjørende: $($syncere -join ', ')" 'Pause synk (OneDrive/Dropbox/iCloud) og sjekk Windows Update. Se prosesslisten i rådata.'
}
$do = Get-DeliveryOptimizationStatus | Where-Object { $_.Status -match 'Download' }
if ($do) {
    Funn 'Middels' 'Windows Update' "Windows laster ned oppdateringer nå ($(@($do).Count) jobber)." 'Innstillinger > Windows Update > Avanserte alternativer > Leveringsoptimalisering: slå av deling med andre PC-er og sett båndbreddegrense.'
}
$vpn = Get-NetAdapter | Where-Object { $_.Status -eq 'Up' -and $_.InterfaceDescription -match 'VPN|TAP-|WireGuard|AnyConnect|Fortinet|PANGP|GlobalProtect|Zscaler|Wintun|Tailscale|NordLynx|Juniper|Check Point' }
if ($vpn) {
    Funn 'Middels' 'VPN' "VPN er aktiv ($($vpn.InterfaceDescription -join ', ')). Trafikken går via VPN-serveren." 'Mål på nytt med VPN av for å skille VPN-treghet fra WiFi-treghet.'
}

# ---------------------------------------------------------------- 5. Forsinkelse
Write-Host "5/7 Måler ping til ruter og internett (ca. 20 sek)..." -ForegroundColor Cyan
$gw = $null
if ($ad) { $gw = (Get-NetRoute -DestinationPrefix '0.0.0.0/0' -InterfaceIndex $ad.ifIndex | Sort-Object RouteMetric | Select-Object -First 1).NextHop }
$pGw = $null; $pNet = $null
if ($gw) { $pGw = Mal-Ping $gw 40 }
$pNet = Mal-Ping '1.1.1.1' 40

$wifiStabil = $true
if ($pGw) {
    if ($pGw.TapPst -gt 0) {
        $wifiStabil = $false
        Funn 'Høy' 'WiFi-hopp' "Pakketap $($pGw.TapPst) % mellom PC og ruter." 'Typisk interferens eller svakt signal. Pakketap gir retransmisjoner og kan halvere effektiv hastighet.'
    }
    if ($pGw.Snitt -gt 10 -or $pGw.Maks -gt 100 -or $pGw.Jitter -gt 10) {
        $wifiStabil = $false
        Funn 'Middels' 'WiFi-hopp' "Ustabil forsinkelse til ruter: snitt $($pGw.Snitt) ms, maks $($pGw.Maks) ms, jitter $($pGw.Jitter) ms (bør være under 5/30/5)." 'Peker på belastet kanal eller mange klienter. Merk: enkelte rutere nedprioriterer ping til seg selv, så sammenhold med internett-pingen.'
    }
}
if ($pNet) {
    $ekstra = $pNet.Snitt; if ($pGw -and $pGw.Snitt) { $ekstra = [math]::Round($pNet.Snitt - $pGw.Snitt, 1) }
    if ($pNet.TapPst -gt 0 -and $wifiStabil) {
        Funn 'Høy' 'Internettlinje' "Pakketap $($pNet.TapPst) % mot internett, men ikke på WiFi-hoppet." 'Problemet ligger i ruterens WAN-side eller hos leverandør. Ta en kablet test for å bekrefte, og kontakt ISP.'
    }
    if ($ekstra -gt 40) {
        Funn 'Middels' 'Internettlinje' "Høy forsinkelse etter ruteren: +$ekstra ms (snitt $($pNet.Snitt) ms totalt)." 'Sjekk om noen andre i nettet laster opp/ned tungt (backup, kamera-opplasting). Opplastingsmetning gir høy ping for alle.'
    }
}

# ---------------------------------------------------------------- 6. DNS
Write-Host "6/7 Måler DNS..." -ForegroundColor Cyan
$dnsSrv = $null; $dnsSnitt = $null
if ($ad) { $dnsSrv = (Get-DnsClientServerAddress -InterfaceIndex $ad.ifIndex -AddressFamily IPv4).ServerAddresses | Select-Object -First 1 }
if ($dnsSrv) {
    $tider = @()
    foreach ($navn in 'www.nrk.no', 'www.finn.no', 'www.microsoft.com', 'www.vg.no') {
        $t = Measure-Command { Resolve-DnsName $navn -Server $dnsSrv -DnsOnly -NoHostsFile -QuickTimeout | Out-Null }
        $tider += $t.TotalMilliseconds
    }
    $dnsSnitt = [math]::Round(($tider | Measure-Object -Average).Average, 0)
    if ($dnsSnitt -gt 100) {
        Funn 'Middels' 'DNS' "Treg navneoppslag: snitt $dnsSnitt ms via $dnsSrv. Hver ny nettside føles treg å starte selv om båndbredden er god." 'Sett DNS i ruteren til 1.1.1.1 og 8.8.8.8, eller sjekk ruterens DNS-proxy.'
    }
}

# ---------------------------------------------------------------- 7. Nedlasting
Write-Host "7/7 Nedlastingstest (25 MB)..." -ForegroundColor Cyan
$mbit = $null
try {
    $wc = New-Object System.Net.WebClient
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $data = $wc.DownloadData('https://speed.cloudflare.com/__down?bytes=25000000')
    $sw.Stop()
    $mbit = [math]::Round(($data.Length * 8 / 1e6) / $sw.Elapsed.TotalSeconds, 0)
} catch {}
if ($mbit -and $rxN -gt 0) {
    if ($mbit -lt 0.3 * $rxN -and $wifiStabil) {
        Funn 'Middels' 'Flaskehals' "Nedlasting $mbit Mbit/s mot WiFi-link $rxN Mbit/s, og WiFi-hoppet er stabilt." 'Flaskehalsen er sannsynligvis etter WiFi: abonnement, ruterens WAN, eller andre brukere i nettet. Sammenlign med abonnert hastighet og test med kabel.'
    } elseif ($mbit -ge 0.5 * $rxN) {
        Funn 'Info' 'Flaskehals' "Nedlasting $mbit Mbit/s er over halvparten av WiFi-linken ($rxN Mbit/s). WiFi-linken er taket." 'Øk linkhastigheten: bedre signal, 5 GHz, nyere standard.'
    }
}

$devs = $null
if ($ad) {
    $devs = @(Get-NetNeighbor -InterfaceIndex $ad.ifIndex -AddressFamily IPv4 | Where-Object { $_.State -in 'Reachable', 'Stale', 'Delay', 'Probe' -and $_.LinkLayerAddress -notmatch '^(FF-FF-FF|01-00-5E|00-00-00-00-00-00)' -and $_.IPAddress -notmatch '\.255$' }).Count
}

# ---------------------------------------------------------------- Rapport
$rang = @{ 'Høy' = 0; 'Middels' = 1; 'Lav' = 2; 'Info' = 3 }
$sortert = $funn | Sort-Object { $rang[$_.Alvor] }
if ($sortert.Count -eq 0) { $sortert = @([pscustomobject]@{ Alvor = 'OK'; Omrade = 'Alt'; Funn = 'Ingen tydelige problemer funnet fra denne PC-en.'; Tiltak = 'Hvis det fortsatt er tregt: problemet sitter trolig i ruteren eller hos andre enheter. Se ruterens klientliste/trafikkstatistikk.' }) }

$out = New-Object System.Collections.Generic.List[string]
$out.Add("WIFI-DIAGNOSE  {0:yyyy-MM-dd HH:mm}  PC: {1}" -f (Get-Date), $env:COMPUTERNAME)
$out.Add("=" * 78)
$out.Add("TILKOBLING")
$out.Add("  Nett: $ssid   BSSID: $bssid")
$out.Add("  Bånd: $band   Kanal: $kanalN   Signal: $signal %   Standard: $radio")
$out.Add("  Linkhastighet: $rxN Mbit/s ned / $txN Mbit/s opp")
$out.Add("MÅLINGER")
if ($pGw)  { $out.Add("  Ping ruter ($gw): snitt $($pGw.Snitt) ms, maks $($pGw.Maks) ms, jitter $($pGw.Jitter) ms, tap $($pGw.TapPst) %") }
if ($pNet) { $out.Add("  Ping internett (1.1.1.1): snitt $($pNet.Snitt) ms, maks $($pNet.Maks) ms, jitter $($pNet.Jitter) ms, tap $($pNet.TapPst) %") }
$out.Add("  Nedlasting (én strøm, 25 MB): $mbit Mbit/s")
$out.Add("  DNS ($dnsSrv): snitt $dnsSnitt ms")
$out.Add("  Bakgrunnstrafikk fra PC-en: $bakMbit Mbit/s")
$out.Add("  Enheter PC-en har sett på nettet: $devs (undertall, ruteren viser alle)")
$out.Add("  Nabo-aksesspunkt funnet: $($naboer.Count)")
$out.Add("")
$out.Add("FUNN (viktigst først)")
$out.Add("=" * 78)
$i = 1
foreach ($f in $sortert) {
    $out.Add("$i. [$($f.Alvor)] $($f.Omrade)")
    $out.Add("   Funn:   $($f.Funn)")
    $out.Add("   Tiltak: $($f.Tiltak)")
    $out.Add("")
    $i++
}
$out.Add("BEGRENSNINGER")
$out.Add("  Målt fra én PC. Andre enheter som stjeler sendetid, ruterens CPU og mesh-backhaul")
$out.Add("  synes bare indirekte. Nedlastingstesten bruker én strøm og kan undervurdere linjer over ca. 300 Mbit/s.")
$out.Add("")
$out.Add("=" * 78)
$out.Add("RÅDATA")
$out.Add("--- netsh wlan show interfaces")
$ifRaw | ForEach-Object { $out.Add($_) }
$out.Add("--- Nabo-aksesspunkt (sortert på signal)")
($naboer | Sort-Object Signal -Descending | Format-Table SSID, BSSID, Band, Kanal, Signal -AutoSize | Out-String -Width 200).Split("`n") | ForEach-Object { $out.Add($_.TrimEnd()) }
$out.Add("--- Adapter")
if ($ad) { $out.Add("  $($ad.InterfaceDescription)  Driver $($ad.DriverVersionString) ($($ad.DriverDate))") }
($adv | Format-Table DisplayName, DisplayValue -AutoSize | Out-String -Width 200).Split("`n") | ForEach-Object { $out.Add($_.TrimEnd()) }
$out.Add("--- Prosesser med flest nettverkstilkoblinger")
($tcpTopp | Format-Table -AutoSize | Out-String -Width 200).Split("`n") | ForEach-Object { $out.Add($_.TrimEnd()) }
$out.Add("--- Synk/oppdatering kjørende: $($syncere -join ', ')")

$dir = [Environment]::GetFolderPath('Desktop')
$fil = Join-Path $dir ("wifi-rapport-{0:yyyy-MM-dd_HHmm}.txt" -f (Get-Date))
$out | Out-File -FilePath $fil -Encoding utf8

Write-Host ""
foreach ($f in $sortert) { Write-Host ("[{0}] {1}: {2}" -f $f.Alvor, $f.Omrade, $f.Funn) }
Write-Host ""
Write-Host "Rapport lagret: $fil" -ForegroundColor Green
Start-Process notepad.exe $fil
Read-Host "Trykk Enter for å lukke"
