#!/bin/bash
# Opens the Deep Space observatory in your default browser (no server needed).
cd "$(dirname "$0")" || exit 1
open "app/index.html"
