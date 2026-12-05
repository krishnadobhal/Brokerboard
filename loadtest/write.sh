#!/bin/sh
# Writes to topic `load` at a fixed rate so you can compare it with the rate the app shows.
# Usage: ./loadtest/write.sh [rate] [seconds]   (needs fill.sh run once first)
RATE=${1:-1000}; SECONDS_=${2:-60}
cd "$(dirname "$0")" || exit 1
docker compose exec -T kafka /opt/kafka/bin/kafka-producer-perf-test.sh --topic load --num-records $((RATE * SECONDS_)) --record-size 200 --throughput "$RATE" --producer-props bootstrap.servers=localhost:9092
