#!/usr/bin/env bash
set -e
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR/.."

echo ""
echo "  ╔══════════════════════════════════════╗"
echo "  ║       AgentPet - 桌宠智能体          ║"
echo "  ║   Multi-modal Desktop Pet Agent     ║"
echo "  ╚══════════════════════════════════════╝"
echo ""

if ! command -v node &>/dev/null; then
    echo "[ERROR] Node.js not found. Install Node.js 18+ from https://nodejs.org/"
    exit 1
fi

echo "  Node.js : $(node --version)"
echo "  npm     : $(npm --version)"
echo ""

if [ ! -d "node_modules" ]; then
    echo "[1/3] Installing dependencies..."
    npm install
else
    echo "[1/3] Dependencies already installed."
fi

echo "[2/3] Building TypeScript..."
npm run build

echo "[3/3] Launching AgentPet..."
echo ""
echo "  Right-click the tray icon to create pets."
echo "  Double-click a pet to chat."
echo ""

# Clear ELECTRON_RUN_AS_NODE (critical: ensures full Electron mode)
unset ELECTRON_RUN_AS_NODE
exec node_modules/electron/dist/electron.exe .
