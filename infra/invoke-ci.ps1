$ErrorActionPreference = 'Stop'
$expectedRevision = $env:SSH_ORIGINAL_COMMAND
if ($expectedRevision -cnotmatch '^[0-9a-f]{40}$') {
    throw 'Expected a full commit SHA.'
}

Push-Location (Join-Path $PSScriptRoot 'source')
try {
    if ((git branch --show-current) -cne 'main') { throw 'The deployment checkout must be on main.' }
    $changes = git status --porcelain --untracked-files=no
    if ($LASTEXITCODE -ne 0 -or $changes) { throw 'The deployment checkout has uncommitted tracked changes.' }

    git fetch origin main
    if ($LASTEXITCODE -ne 0) { throw 'Could not fetch main.' }

    $latest = git rev-parse FETCH_HEAD
    if ($LASTEXITCODE -ne 0) { throw 'Could not read the fetched revision.' }
    if ($latest -cne $expectedRevision) {
        Write-Output 'main has advanced. Its CI run will handle deployment.'
        return
    }

    git merge --ff-only $latest
    if ($LASTEXITCODE -ne 0) { throw 'Could not fast-forward the deployment checkout.' }
    if ((git rev-parse HEAD) -cne $latest) { throw 'Deployment checkout did not reach the verified revision.' }

    & .\infra\deploy.ps1
} finally {
    Pop-Location
}
