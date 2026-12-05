# Adds several small topics with different shapes and consumer groups in different states, next to the big `load` topic.
# Usage: ./loadtest/topics.ps1   (broker must be up: fill.ps1 starts it). Safe to re-run: topics are kept, messages are added again.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
$bin = "/opt/kafka/bin"
$bs = @("--bootstrap-server", "localhost:9092") # an array, so PowerShell passes two arguments
# name, partitions, records
$topics = @(
    @("orders", 3, 20000), @("payments", 12, 50000), @("events", 1, 5000),
    @("clicks", 24, 100000), @("audit", 2, 300), @("empty-topic", 4, 0), @("notifications", 6, 2000)
)
# Realistic values (JSON, plain text, one very long line); the perf test picks one per record.
docker compose cp payloads.txt kafka:/tmp/payloads.txt
foreach ($t in $topics) {
    $name, $parts, $n = $t
    docker compose exec -T kafka $bin/kafka-topics.sh $bs --create --if-not-exists --topic $name --partitions $parts --replication-factor 1
    if ($n -gt 0) {
        docker compose exec -T kafka $bin/kafka-producer-perf-test.sh --topic $name --num-records $n --payload-file /tmp/payloads.txt --throughput -1 --producer-props bootstrap.servers=localhost:9092 | Select-Object -Last 1
    }
}
# Consumer groups: caught-up, half behind, spanning two topics, and one that never consumed.
function Consume($group, $include, $max) {
    docker compose exec -T kafka $bin/kafka-console-consumer.sh $bs --include $include --group $group --from-beginning --max-messages $max --timeout-ms 20000 *> $null
}
Consume "order-service" "orders" 20000          # fully caught up
Consume "billing" "payments" 25000              # half behind on payments
Consume "analytics" "clicks|events" 60000       # reads two topics, behind on both
Consume "audit-writer" "audit" 100              # barely started
"done: topics orders payments events clicks audit empty-topic notifications; groups order-service billing analytics audit-writer"
