#!/bin/sh
# Starts Kafka, creates topic `load`, fills it, and leaves a consumer group `load-lagging` behind
# with half the messages still unread. Usage: ./loadtest/fill.sh [records] [partitions]
RECORDS=${1:-3000000}; PARTITIONS=${2:-6}
cd "$(dirname "$0")" || exit 1
BIN=/opt/kafka/bin
docker compose up -d || exit 1
i=0
until docker compose exec -T kafka $BIN/kafka-topics.sh --bootstrap-server localhost:9092 --list >/dev/null 2>&1; do
  i=$((i + 1)); [ "$i" -ge 60 ] && { echo "broker did not come up" >&2; exit 1; }
  sleep 2
done
docker compose exec -T kafka $BIN/kafka-topics.sh --bootstrap-server localhost:9092 --create --if-not-exists --topic load --partitions "$PARTITIONS" --replication-factor 1
docker compose exec -T kafka $BIN/kafka-producer-perf-test.sh --topic load --num-records "$RECORDS" --record-size 200 --throughput -1 --producer-props bootstrap.servers=localhost:9092 || { echo "producer failed" >&2; exit 1; }
docker compose exec -T kafka $BIN/kafka-console-consumer.sh --bootstrap-server localhost:9092 --topic load --group load-lagging --from-beginning --max-messages $((RECORDS / 2)) --timeout-ms 60000 >/dev/null 2>&1
echo "done: $RECORDS messages in topic load, group load-lagging is ~half behind"
