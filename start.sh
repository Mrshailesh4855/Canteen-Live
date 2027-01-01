#!/usr/bin/env bash
cd "$(dirname "$0")"
export NODE_ENV=production
echo "CanteenLive (production): http://localhost:3000"
echo "First run: complete the one-time setup to create your staff PIN."
node server.js
