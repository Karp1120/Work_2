# scripts/test-simple.ps1
Write-Host "=== Простой тест API Gateway ===" -ForegroundColor Cyan

# 1. Health check
Write-Host "`n1. Health check API Gateway:" -ForegroundColor Yellow
try {
    $response = Invoke-RestMethod -Uri "http://localhost:3000/health" -Method Get
    Write-Host "  ✓ API Gateway работает: $($response.status)" -ForegroundColor Green
} catch {
    Write-Host "  ✗ API Gateway не отвечает" -ForegroundColor Red
    exit 1
}

# 2. Тест публичного маршрута /register через Gateway
Write-Host "`n2. Тест регистрации через API Gateway:" -ForegroundColor Yellow
$regData = @{
    email = "testuser@example.com"
    password = "TestPass123!"
    name = "Test User"
} | ConvertTo-Json

try {
    $response = Invoke-RestMethod -Uri "http://localhost:3000/v1/users/register" `
        -Method Post `
        -Body $regData `
        -ContentType "application/json"
    
    Write-Host "  ✓ Регистрация через Gateway успешна!" -ForegroundColor Green
    Write-Host "    User ID: $($response.data.userId)" -ForegroundColor Green
    
    $userId = $response.data.userId
    
    # 3. Тест логина через Gateway
    Write-Host "`n3. Тест логина через API Gateway:" -ForegroundColor Yellow
    
    $loginData = @{
        email = "testuser@example.com"
        password = "TestPass123!"
    } | ConvertTo-Json
    
    $loginResponse = Invoke-RestMethod -Uri "http://localhost:3000/v1/users/login" `
        -Method Post `
        -Body $loginData `
        -ContentType "application/json"
    
    $token = $loginResponse.data.token
    Write-Host "  ✓ Логин через Gateway успешен" -ForegroundColor Green
    Write-Host "    Token получен" -ForegroundColor Green
    
    # 4. Тест защищенного маршрута с токеном
    Write-Host "`n4. Тест защищенного маршрута (получение профиля):" -ForegroundColor Yellow
    
    $headers = @{
        "Authorization" = "Bearer $token"
    }
    
    $profileResponse = Invoke-RestMethod -Uri "http://localhost:3000/v1/users/profile" `
        -Method Get `
        -Headers $headers
    
    Write-Host "  ✓ Профиль получен успешно" -ForegroundColor Green
    Write-Host "    Email: $($profileResponse.data.email)" -ForegroundColor Green
    
    # 5. Тест создания заказа
    Write-Host "`n5. Тест создания заказа:" -ForegroundColor Yellow
    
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
    
    $orderResponse = Invoke-RestMethod -Uri "http://localhost:3000/v1/orders" `
        -Method Post `
        -Body $orderData `
        -Headers $headers `
        -ContentType "application/json"
    
    Write-Host "  ✓ Заказ создан успешно" -ForegroundColor Green
    Write-Host "    Order ID: $($orderResponse.data.orderId)" -ForegroundColor Green
    
    Write-Host "`n=== ВСЕ ТЕСТЫ ПРОЙДЕНЫ УСПЕШНО! ===" -ForegroundColor Green
    
} catch {
    Write-Host "  ✗ Ошибка: $($_.Exception.Message)" -ForegroundColor Red
    if ($_.Exception.Response) {
        Write-Host "    Статус код: $($_.Exception.Response.StatusCode.value__)" -ForegroundColor Red
        $reader = New-Object System.IO.StreamReader($_.Exception.Response.GetResponseStream())
        $reader.BaseStream.Position = 0
        $reader.DiscardBufferedData()
        $responseBody = $reader.ReadToEnd()
        Write-Host "    Тело ответа: $responseBody" -ForegroundColor Red
    }
}