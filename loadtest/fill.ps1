# Starts Kafka, creates topic `load`, fills it, and leaves a consumer group `load-lagging` behind
# with half the messages still unread. Usage: ./loadtest/fill.ps1 [-Records 3000000]
param([int]$Records = 3000000, [int]$Partitions = 6)
$ErrorActionPreference = "Continue" # docker writes progress to stderr; exit codes are checked below
Set-Location $PSScriptRoot
$bin = "/opt/kafka/bin"
docker compose up -d
for ($i = 0; $i -lt 60; $i++) {
    docker compose exec -T kafka $bin/kafka-topics.sh --bootstrap-server localhost:9092 --list *> $null
    if ($LASTEXITCODE -eq 0) { break }
    Start-Sleep 2
}
if ($LASTEXITCODE -ne 0) { throw "broker did not come up" }
docker compose exec -T kafka $bin/kafka-topics.sh --bootstrap-server localhost:9092 --create --if-not-exists --topic load --partitions $Partitions --replication-factor 1
docker compose exec -T kafka $bin/kafka-producer-perf-test.sh --topic load --num-records $Records --record-size 200 --throughput -1 --producer-props bootstrap.servers=localhost:9092
if ($LASTEXITCODE -ne 0) { throw "producer failed" }
docker compose exec -T kafka $bin/kafka-console-consumer.sh --bootstrap-server localhost:9092 --topic load --group load-lagging --from-beginning --max-messages ([int]($Records / 2)) --timeout-ms 60000 *> $null
"done: $Records messages in topic load, group load-lagging is ~half behind"
