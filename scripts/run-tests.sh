#!/bin/bash
# scripts/run-tests.sh

echo "=== Запуск тестов микросервисов ==="

# Проверяем, запущены ли контейнеры
if ! docker-compose ps | grep -q "Up"; then
    echo "Запускаем Docker контейнеры..."
    docker-compose up -d
    sleep 15
fi

echo "Проверка здоровья сервисов..."

# Проверяем health endpoints
curl -f http://localhost:3000/health && echo "✓ API Gateway OK" || echo "✗ API Gateway ERROR"
curl -f http://localhost:3001/health && echo "✓ Users Service OK" || echo "✗ Users Service ERROR"
curl -f http://localhost:3002/health && echo "✓ Orders Service OK" || echo "✗ Orders Service ERROR"

echo ""
echo "Запуск Postman тестов через Newman..."

# Проверяем, установлен ли Newman
if ! command -v newman &> /dev/null; then
    echo "Newman не установлен. Устанавливаем..."
    npm install -g newman
fi

# Запускаем тесты
newman run docs/postman-collection.json -e docs/postman-environment.json

# Сохраняем результат
TEST_RESULT=$?

echo ""
if [ $TEST_RESULT -eq 0 ]; then
    echo "✅ Все тесты прошли успешно!"
else
    echo "❌ Некоторые тесты не прошли"
fi

exit $TEST_RESULT