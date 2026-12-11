$ErrorActionPreference = 'Stop'

$tourneoPath = 'C:\Users\Memel\Desktop\TOURNEO'
$caliPath = 'C:\Users\Memel\Desktop\SITE CALI29'
$tourneoRef = 'btrzviszmgqeirijyjaw'
$caliRef = 'vexntpftkynijqssqwro'
$caliFunctionUrl = "https://$caliRef.supabase.co/functions/v1/tourneo-status-sync"

if (-not (Test-Path -LiteralPath (Join-Path $caliPath 'supabase\migrations\202612110003_tourneo_order_authority.sql'))) { throw 'Dépôt CALI29 introuvable ou migration absente.' }
if (-not (Test-Path -LiteralPath (Join-Path $tourneoPath 'supabase\migrations\202612110004_cali29_dispatch_workflow.sql'))) { throw 'Dépôt TOURNEO introuvable ou migration absente.' }

$clientConfig = Get-Content -LiteralPath (Join-Path $caliPath 'js\Supabase\client.js') -Raw
$keyMatch = [regex]::Match($clientConfig, 'SUPABASE_PUBLISHABLE_KEY\s*=\s*"([^"]+)"')
if (-not $keyMatch.Success) { throw 'Clé publishable CALI29 introuvable dans js/Supabase/client.js.' }
$caliPublishableKey = $keyMatch.Groups[1].Value
$random = [byte[]]::new(32)
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
try { $rng.GetBytes($random) } finally { $rng.Dispose() }
$syncToken = [Convert]::ToBase64String($random).TrimEnd('=').Replace('+','-').Replace('/','_')

function Invoke-Checked([string]$Label, [scriptblock]$Command) {
  Write-Host $Label
  & $Command
  if ($LASTEXITCODE -ne 0) { throw "$Label a échoué (code $LASTEXITCODE). Rien d’autre ne sera exécuté." }
}

Push-Location $caliPath
try {
  Invoke-Checked 'Application des migrations CALI29' { npx supabase db push --project-ref $caliRef --yes }
  Invoke-Checked 'Configuration du secret CALI29' { npx supabase secrets set --project-ref $caliRef "TOURNEO_STATUS_SYNC_TOKEN=$syncToken" }
  Invoke-Checked 'Déploiement du pont de statuts CALI29' { npx supabase functions deploy tourneo-status-sync --project-ref $caliRef --yes }
  Invoke-Checked 'Déploiement de la reprise des commandes CALI29' { npx supabase functions deploy sync-tourneo-orders --project-ref $caliRef --yes }
  Invoke-Checked 'Mise à jour des commandes CALI29' { npx supabase functions deploy enregistrer-commande --project-ref $caliRef --yes }
  Invoke-Checked 'Verrouillage des discussions CALI29 aux admins' { npx supabase functions deploy cali29-chat-bridge --project-ref $caliRef --yes }
} finally { Pop-Location }

Push-Location $tourneoPath
try {
  Invoke-Checked 'Application des migrations TOURNEO' { npx supabase db push --project-ref $tourneoRef --yes }
  Invoke-Checked 'Configuration des secrets TOURNEO' { npx supabase secrets set --project-ref $tourneoRef "CALI29_STATUS_SYNC_URL=$caliFunctionUrl" "CALI29_STATUS_SYNC_TOKEN=$syncToken" "CALI29_STATUS_SYNC_API_KEY=$caliPublishableKey" }
  Invoke-Checked 'Déploiement de la reprise des statuts TOURNEO' { npx supabase functions deploy sync-cali29-status --project-ref $tourneoRef --yes }
} finally { Pop-Location }

Write-Host 'Terminé : migrations appliquées et fonctions déployées sur les deux projets.'
Write-Host 'Secret partagé généré en mémoire et configuré sur les deux projets, sans affichage.'
