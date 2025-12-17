#!/bin/bash

if [ "$1" -gt 1 ]; then
  echo "Stress testing on `nproc` CPUs for $1 seconds"
else
  echo "Stress testing on `nproc` CPUs for $1 second"
fi
/usr/bin/stress --cpu $(nproc) --timeout $1
