# scripts/test-quick.ps1
Write-Host "=== Быстрая проверка сервисов ===" -ForegroundColor Cyan

# 1. Проверка контейнеров
Write-Host "`n1. Проверка контейнеров:" -ForegroundColor Yellow
docker-compose ps

# 2. Проверка health endpoints
Write-Host "`n2. Проверка health endpoints:" -ForegroundColor Yellow
$services = @(
    @{Name="API Gateway"; Url="http://localhost:3000/health"},
    @{Name="Users Service"; Url="http://localhost:3001/health"},
    @{Name="Orders Service"; Url="http://localhost:3002/health"}
)

foreach ($service in $services) {
    try {
        $response = Invoke-RestMethod -Uri $service.Url -Method Get -TimeoutSec 5
        Write-Host "  ✓ $($service.Name): OK" -ForegroundColor Green
    } catch {
        Write-Host "  ✗ $($service.Name): $($_.Exception.Message)" -ForegroundColor Red
    }
}

# 3. Прямой тест регистрации
Write-Host "`n3. Прямой тест регистрации в Users Service:" -ForegroundColor Yellow
$regData = @{
    email = "testuser@example.com"
    password = "TestPass123!"
    name = "Test User"
} | ConvertTo-Json

try {
    $response = Invoke-RestMethod -Uri "http://localhost:3001/register" -Method Post -Body $regData -ContentType "application/json"
    Write-Host "  ✓ Регистрация успешна" -ForegroundColor Green
    Write-Host "    User ID: $($response.data.userId)" -ForegroundColor Green
} catch {
    Write-Host "  ✗ Регистрация не удалась: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host "    Статус: $($_.Exception.Response.StatusCode.value__)" -ForegroundColor Red
}

# 4. Проверка проксирования через Gateway
Write-Host "`n4. Проверка API Gateway (публичный маршрут):" -ForegroundColor Yellow
try {
    $response = Invoke-WebRequest -Uri "http://localhost:3000/v1/users/register" -Method Post -Body $regData -ContentType "application/json"
    Write-Host "  ✓ Gateway проксирует запрос (статус: $($response.StatusCode))" -ForegroundColor Green
} catch {
    Write-Host "  ✗ Gateway ошибка: $($_.Exception.Message)" -ForegroundColor Red
}