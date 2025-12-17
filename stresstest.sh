#!/bin/bash

if [ -z "$1" ]; then
  echo "Usage: $0 <duration_in_seconds>"
  exit 1
fi

if [ "$1" -gt 1 ]; then
  echo "Stress testing on `nproc` CPUs for $1 seconds"
else
  echo "Stress testing on `nproc` CPUs for $1 second"
fi
/usr/bin/stress --cpu $(nproc) --timeout $1
