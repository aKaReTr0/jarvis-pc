# Jarvis tray icon + status window (doc 15). Started hidden by jarvis-pc (src/tray.ts); talks to it only on
# http://127.0.0.1:<Port> with a random per-run token. Built-in Windows Forms, nothing to install.
param(
  [Parameter(Mandatory = $true)][int]$Port,
  [Parameter(Mandatory = $true)][string]$Token,
  [Parameter(Mandatory = $true)][string]$LogsDir
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$base = "http://127.0.0.1:$Port"
$headers = @{ 'x-tray-token' = $Token }

# Stark HUD colours (same as the Android app's Theme.kt)
$cBack  = [System.Drawing.Color]::FromArgb(11, 15, 20)
$cCard  = [System.Drawing.Color]::FromArgb(18, 26, 34)
$cText  = [System.Drawing.Color]::FromArgb(220, 235, 245)
$cDim   = [System.Drawing.Color]::FromArgb(120, 140, 155)
$cOk    = [System.Drawing.Color]::FromArgb(0, 229, 255)
$cBusy  = [System.Drawing.Color]::FromArgb(120, 200, 255)
$cWarn  = [System.Drawing.Color]::FromArgb(255, 176, 32)
$cErr   = [System.Drawing.Color]::FromArgb(255, 82, 82)
$cOff   = [System.Drawing.Color]::FromArgb(70, 80, 90)

function Color-For([string]$s) {
  switch ($s) { 'ok' { $cOk } 'busy' { $cBusy } 'warn' { $cWarn } 'error' { $cErr } default { $cOff } }
}

# The Jarvis mark: a segmented reactor ring around a dot, drawn in the given colour.
function New-JarvisIcon([System.Drawing.Color]$color) {
  $bmp = New-Object System.Drawing.Bitmap 32, 32
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.Clear([System.Drawing.Color]::Transparent)
  $pen = New-Object System.Drawing.Pen $color, 3
  for ($i = 0; $i -lt 8; $i++) { $g.DrawArc($pen, 4, 4, 24, 24, ($i * 45) + 6, 33) }
  $brush = New-Object System.Drawing.SolidBrush $color
  $g.FillEllipse($brush, 12, 12, 8, 8)
  $g.Dispose(); $pen.Dispose(); $brush.Dispose()
  return [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
}
$icons = @{ ok = (New-JarvisIcon $cOk); warn = (New-JarvisIcon $cWarn); error = (New-JarvisIcon $cErr); off = (New-JarvisIcon $cOff); busy = (New-JarvisIcon $cBusy) }

function Post-Control([string]$action) {
  try { Invoke-RestMethod -Method Post -Uri "$base/control/$action" -Headers $headers -ContentType 'application/json' -Body '{}' -TimeoutSec 5 | Out-Null } catch { }
}

# ---------- status window ----------
$names = @('brain', 'link', 'gateway', 'sorter', 'backups', 'fallback')
$labels = @{ brain = 'Brain'; link = 'Link to jarvis-core'; gateway = 'Mail gateway'; sorter = 'Mail sorter'; backups = 'Backups'; fallback = 'Fallback model' }
$form = New-Object System.Windows.Forms.Form
$form.Text = 'Jarvis'
$form.Size = New-Object System.Drawing.Size 440, 400
$form.FormBorderStyle = 'FixedSingle'
$form.MaximizeBox = $false
$form.StartPosition = 'Manual'
$form.BackColor = $cBack
$form.ForeColor = $cText
$form.Font = New-Object System.Drawing.Font 'Segoe UI', 10
$form.Icon = $icons.ok
$form.ShowInTaskbar = $true
$wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$form.Location = New-Object System.Drawing.Point ($wa.Right - 460), ($wa.Bottom - 420)

$title = New-Object System.Windows.Forms.Label
$title.Text = 'J A R V I S'
$title.Font = New-Object System.Drawing.Font 'Segoe UI Semibold', 14
$title.ForeColor = $cOk
$title.Location = New-Object System.Drawing.Point 18, 12
$title.AutoSize = $true
$form.Controls.Add($title)

$dots = @{}; $notes = @{}
$y = 54
foreach ($n in $names) {
  $dot = New-Object System.Windows.Forms.Label
  $dot.Text = [char]0x25CF
  $dot.Font = New-Object System.Drawing.Font 'Segoe UI', 14
  $dot.ForeColor = $cOff
  $dot.Location = New-Object System.Drawing.Point 16, ($y - 4)
  $dot.AutoSize = $true
  $name = New-Object System.Windows.Forms.Label
  $name.Text = $labels[$n]
  $name.Location = New-Object System.Drawing.Point 44, $y
  $name.AutoSize = $true
  $note = New-Object System.Windows.Forms.Label
  $note.Text = ''
  $note.ForeColor = $cDim
  $note.Font = New-Object System.Drawing.Font 'Segoe UI', 8.5
  $note.Location = New-Object System.Drawing.Point 44, ($y + 20)
  $note.Size = New-Object System.Drawing.Size 370, 18
  $form.Controls.AddRange(@($dot, $name, $note))
  $dots[$n] = $dot; $notes[$n] = $note
  $y += 44
}

$foot = New-Object System.Windows.Forms.Label
$foot.ForeColor = $cDim
$foot.Font = New-Object System.Drawing.Font 'Segoe UI', 8.5
$foot.Location = New-Object System.Drawing.Point 18, ($y + 2)
$foot.Size = New-Object System.Drawing.Size 400, 34
$form.Controls.Add($foot)

$btnPause = New-Object System.Windows.Forms.Button
$btnPause.Text = 'Pause brain'
$btnPause.FlatStyle = 'Flat'
$btnPause.BackColor = $cCard
$btnPause.Location = New-Object System.Drawing.Point 18, ($y + 40)
$btnPause.Size = New-Object System.Drawing.Size 120, 30
$btnLogs = New-Object System.Windows.Forms.Button
$btnLogs.Text = 'Open logs'
$btnLogs.FlatStyle = 'Flat'
$btnLogs.BackColor = $cCard
$btnLogs.Location = New-Object System.Drawing.Point 148, ($y + 40)
$btnLogs.Size = New-Object System.Drawing.Size 120, 30
$form.Controls.AddRange(@($btnPause, $btnLogs))
$form.ClientSize = New-Object System.Drawing.Size 420, ($y + 86)

$script:paused = $false
$btnPause.Add_Click({ if ($script:paused) { Post-Control 'resume' } else { Post-Control 'pause' } })
$btnLogs.Add_Click({ Start-Process explorer.exe $LogsDir })
# Closing the window just hides it; Jarvis keeps running in the tray.
$form.Add_FormClosing({ param($s, $e) if ($e.CloseReason -eq 'UserClosing') { $e.Cancel = $true; $form.Hide() } })

# ---------- tray icon ----------
$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = $icons.off
$tray.Text = 'Jarvis: starting'
$tray.Visible = $true
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$miStatus = $menu.Items.Add('Status')
$miPause = $menu.Items.Add('Pause brain')
$miLogs = $menu.Items.Add('Open logs')
[void]$menu.Items.Add('-')
$miQuit = $menu.Items.Add('Quit Jarvis')
$tray.ContextMenuStrip = $menu
$showForm = { $form.Show(); $form.WindowState = 'Normal'; $form.Activate() }
$miStatus.Add_Click($showForm)
$tray.Add_MouseDoubleClick($showForm)
$miPause.Add_Click({ if ($script:paused) { Post-Control 'resume' } else { Post-Control 'pause' } })
$miLogs.Add_Click({ Start-Process explorer.exe $LogsDir })
$miQuit.Add_Click({ Post-Control 'quit'; $tray.Visible = $false; [System.Windows.Forms.Application]::Exit() })

# ---------- refresh every 3 s ----------
$script:misses = 0
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 3000
$timer.Add_Tick({
  try {
    $s = Invoke-RestMethod -Uri "$base/status" -Headers $headers -TimeoutSec 2
    $script:misses = 0
    $script:paused = [bool]$s.paused
    $worst = 'ok'
    foreach ($n in $names) {
      $l = $s.lights.$n
      $dots[$n].ForeColor = Color-For $l.state
      $notes[$n].Text = if ($l.note) { "$($l.state) · $($l.note)" } else { "$($l.state)" }
    }
    foreach ($n in @('brain', 'link')) {
      $st = $s.lights.$n.state
      if ($st -eq 'error') { $worst = 'error' } elseif ($st -in @('warn', 'off') -and $worst -ne 'error') { $worst = 'warn' } elseif ($st -eq 'busy' -and $worst -eq 'ok') { $worst = 'busy' }
    }
    $tray.Icon = $icons[$worst]
    $tip = "Jarvis: brain $($s.lights.brain.state), link $($s.lights.link.state)"
    if ($tip.Length -gt 63) { $tip = $tip.Substring(0, 63) }
    $tray.Text = $tip
    $label = if ($script:paused) { 'Resume brain' } else { 'Pause brain' }
    $miPause.Text = $label; $btnPause.Text = $label
    $dev = if ($s.device) { $s.device.name } else { 'not paired' }
    $last = if ($s.lastJob) { "last: $($s.lastJob.kind) $(if ($s.lastJob.ok) { 'ok' } else { 'failed' }) in $($s.lastJob.seconds)s" } else { 'no jobs yet' }
    $foot.Text = "$dev · v$($s.version) · $($s.jobsDone) answered · $last`nBrain switch in the app: $(if ($s.brainEnabled) { 'on' } else { 'off' })"
  } catch {
    $script:misses++
    $tray.Icon = $icons.error
    $tray.Text = 'Jarvis: not responding'
    # Node side gone for ~15 s: the tray goes too (jarvis-pc starts a fresh one when it starts).
    if ($script:misses -ge 5) { $tray.Visible = $false; [System.Windows.Forms.Application]::Exit() }
  }
})
$timer.Start()

[System.Windows.Forms.Application]::Run()
$tray.Visible = $false
$tray.Dispose()
