# scripts/test-direct.ps1
Write-Host "=== Прямое тестирование сервисов ===" -ForegroundColor Cyan

# 1. Проверка health endpoints
Write-Host "`n1. Health checks:" -ForegroundColor Yellow

$services = @(
    @{Name="API Gateway"; Url="http://localhost:3000/health"},
    @{Name="Users Service"; Url="http://localhost:3001/health"},
    @{Name="Orders Service"; Url="http://localhost:3002/health"}
)

foreach ($service in $services) {
    try {
        $response = Invoke-RestMethod -Uri $service.Url -Method Get -TimeoutSec 5
        Write-Host "  ✓ $($service.Name): $($response | ConvertTo-Json -Compress)" -ForegroundColor Green
    } catch {
        Write-Host "  ✗ $($service.Name): $($_.Exception.Message)" -ForegroundColor Red
    }
}

# 2. Прямой тест регистрации в Users Service
Write-Host "`n2. Тест регистрации напрямую:" -ForegroundColor Yellow

$regData = @{
    email = "testuser@example.com"
    password = "TestPass123!"
    name = "Test User"
} | ConvertTo-Json

try {
    $response = Invoke-RestMethod -Uri "http://localhost:3001/register" `
        -Method Post `
        -Body $regData `
        -ContentType "application/json" `
        -TimeoutSec 10
    
    Write-Host "  ✓ Регистрация успешна" -ForegroundColor Green
    Write-Host "    Ответ: $($response | ConvertTo-Json -Compress)" -ForegroundColor Green
    
    $userId = $response.data.userId
    Write-Host "    User ID: $userId" -ForegroundColor Green
    
    # Тест логина
    $loginData = @{
        email = "testuser@example.com"
        password = "TestPass123!"
    } | ConvertTo-Json
    
    $loginResponse = Invoke-RestMethod -Uri "http://localhost:3001/login" `
        -Method Post `
        -Body $loginData `
        -ContentType "application/json"
    
    $token = $loginResponse.data.token
    Write-Host "  ✓ Логин успешен" -ForegroundColor Green
    Write-Host "    Token получен (первые 20 символов): $($token.Substring(0, 20))..." -ForegroundColor Green
    
} catch {
    Write-Host "  ✗ Ошибка: $($_.Exception.Message)" -ForegroundColor Red
    if ($_.Exception.Response) {
        $statusCode = $_.Exception.Response.StatusCode.value__
        Write-Host "    Статус код: $statusCode" -ForegroundColor Red
        
        # Читаем тело ответа
        $reader = New-Object System.IO.StreamReader($_.Exception.Response.GetResponseStream())
        $reader.BaseStream.Position = 0
        $reader.DiscardBufferedData()
        $responseBody = $reader.ReadToEnd()
        Write-Host "    Тело ответа: $responseBody" -ForegroundColor Red
    }
}

# 3. Проверка API Gateway
Write-Host "`n3. Проверка API Gateway:" -ForegroundColor Yellow

if ($token) {
    Write-Host "  Тестирование с токеном..." -ForegroundColor Yellow
    
    $headers = @{
        "Authorization" = "Bearer $token"
        "Content-Type" = "application/json"
    }
    
    # Создание заказа через Gateway
    $orderData = @{
        items = @(
            @{
                productId = "550e8400-e29b-41d4-a716-446655440000"
                name = "Test Product"
                quantity = 2
                price = 100
            }
        )
        totalAmount = 200
    } | ConvertTo-Json
    
    try {
        $orderResponse = Invoke-RestMethod -Uri "http://localhost:3000/v1/orders" `
            -Method Post `
            -Body $orderData `
            -Headers $headers `
            -ContentType "application/json"
        
        Write-Host "  ✓ Заказ создан через Gateway" -ForegroundColor Green
        Write-Host "    Order ID: $($orderResponse.data.orderId)" -ForegroundColor Green
        
    } catch {
        Write-Host "  ✗ Ошибка создания заказа: $($_.Exception.Message)" -ForegroundColor Red
    }
}

Write-Host "`n=== Тестирование завершено ===" -ForegroundColor Cyan