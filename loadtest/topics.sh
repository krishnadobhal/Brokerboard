#!/bin/sh
# Adds several small topics with different shapes and consumer groups in different states, next to the big `load` topic.
# Usage: ./loadtest/topics.sh   (broker must be up: fill.sh starts it). Safe to re-run: topics are kept, messages are added again.
cd "$(dirname "$0")" || exit 1
BIN=/opt/kafka/bin
BS=localhost:9092
# Realistic values (JSON, plain text, one very long line); the perf test picks one per record.
docker compose cp payloads.txt kafka:/tmp/payloads.txt
# name partitions records
while read -r name parts n; do
  docker compose exec -T kafka $BIN/kafka-topics.sh --bootstrap-server $BS --create --if-not-exists --topic "$name" --partitions "$parts" --replication-factor 1
  if [ "$n" -gt 0 ]; then
    docker compose exec -T kafka $BIN/kafka-producer-perf-test.sh --topic "$name" --num-records "$n" --payload-file /tmp/payloads.txt --throughput -1 --producer-props bootstrap.servers=$BS | tail -n 1
  fi
done <<LIST
orders 3 20000
payments 12 50000
events 1 5000
clicks 24 100000
audit 2 300
empty-topic 4 0
notifications 6 2000
LIST
# Consumer groups: caught-up, half behind, spanning two topics, and one that never consumed.
consume() { docker compose exec -T kafka $BIN/kafka-console-consumer.sh --bootstrap-server $BS --include "$2" --group "$1" --from-beginning --max-messages "$3" --timeout-ms 20000 >/dev/null 2>&1; }
consume order-service orders 20000          # fully caught up
consume billing payments 25000              # half behind on payments
consume analytics 'clicks|events' 60000     # reads two topics, behind on both
consume audit-writer audit 100              # barely started
echo "done: topics orders payments events clicks audit empty-topic notifications; groups order-service billing analytics audit-writer"
