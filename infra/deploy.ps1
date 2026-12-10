param(
    [string]$EnvFile = (Join-Path $PSScriptRoot '..\..\compose.env')
)

$ErrorActionPreference = 'Stop'
$dockerConfig = Join-Path (Split-Path -Parent $EnvFile) 'docker-cli'
$dockerConfigFile = Join-Path $dockerConfig 'config.json'
if (!(Test-Path -LiteralPath $dockerConfigFile)) {
    New-Item -ItemType Directory -Path $dockerConfig -Force | Out-Null
    # Anonymous pulls from SSH must not use the signed-in user's credential helper.
    '{"auths":{"https://index.docker.io/v1/":{}}}' | Set-Content -LiteralPath $dockerConfigFile -Encoding ascii
}
$compose = @('--config', $dockerConfig, '--host', 'npipe:////./pipe/dockerDesktopLinuxEngine',
    'compose', '--env-file', $EnvFile,
    '-p', 'bangpick', '-f', 'compose.yaml', '-f', 'infra/compose.deploy.yaml')

Push-Location (Join-Path $PSScriptRoot '..')
try {
    docker @compose config --quiet
    if ($LASTEXITCODE -ne 0) { throw 'Invalid deployment configuration.' }

    docker @compose build
    if ($LASTEXITCODE -ne 0) { throw 'Image build failed.' }

    docker @compose up -d --wait --wait-timeout 150 db backend
    if ($LASTEXITCODE -ne 0) { throw 'The database or backend did not become healthy.' }

    # Nginx resolves the backend name when starting, including after backend-only updates.
    docker @compose up -d --no-deps --force-recreate --wait --wait-timeout 45 frontend
    if ($LASTEXITCODE -ne 0) { throw 'The frontend did not become healthy.' }

    docker @compose exec -T frontend wget -q -O - http://127.0.0.1/api/actuator/health
    if ($LASTEXITCODE -ne 0) { throw 'The API did not respond through the frontend.' }
} finally {
    Pop-Location
}
