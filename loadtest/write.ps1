# Writes to topic `load` at a fixed rate so you can compare it with the rate the app shows.
# Usage: ./loadtest/write.ps1 [-Rate 1000] [-Seconds 60]   (needs fill.ps1 run once first)
param([int]$Rate = 1000, [int]$Seconds = 60)
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
docker compose exec -T kafka /opt/kafka/bin/kafka-producer-perf-test.sh --topic load --num-records ($Rate * $Seconds) --record-size 200 --throughput $Rate --producer-props bootstrap.servers=localhost:9092
