# CLAUDE.md — AgentPet Project Context

## Project

2D/3D/Live2D multi-modal desktop pet agent. Electron + TypeScript monorepo.
Desktop pets are AI agents with visual feedback — they plan, execute tools, converse, and collaborate.

## Architecture

```
src/
  core/           # Shared logic (runs in both main & renderer)
    types/        # All shared interfaces & enums
    agent/        # AgentEngine, ToolScheduler, MultiAgentCoordinator, AgentBus
    behavior/     # FSM, EmotionEngine, BehaviorDecisionEngine
    config-runtime.ts  # Centralized runtime-configurable behavior/animation/emotion mappings
    memory/       # MemorySystem, SharedMemoryPool
    animation/    # AgentAnimationMapper, AnimationClock
    ai/           # LLMProvider, ConversationManager
    rendering/    # RendererPool, BaseRenderer
    pet-manager.ts  # Central multi-instance orchestrator
  main/           # Electron main process
    index.ts      # App entry, tray, lifecycle
    window-manager.ts  # Transparent overlay windows
    ipc-handlers.ts    # Main ↔ Renderer bridge
    http-server.ts     # REST API server for web control panel
    persistence.ts     # electron-store disk persistence
  renderer/       # Per-pet window (canvas-based)
    index.html    # Pet window shell
    pet-window.ts # Canvas rendering, drag, IPC events

  tools/          # Built-in tool implementations
    registry.ts   # File search, web search, calendar, system monitor, etc.
```

## Key patterns

- **PetManager** is the central hub — creates/destroys pets, routes instructions, manages coordination
- **One window per pet** — each pet gets its own transparent BrowserWindow
- **Agent states map to animations** via `AgentAnimationMapper` (3-layer: forced + emotional + physical)
- **Multi-agent coordination** supports Central (master decomposes) and Democratic (bid-based) strategies
- **AnimationClock** is shared across all pets — single `requestAnimationFrame` loop with per-slot FPS control
- **RendererPool** caps WebGL contexts at 3 — suspends low-priority renderers when limit hit
- **Tools** follow OpenAI function-calling format for LLM compatibility

## Commands

```bash
npm run build       # tsc
npm run dev         # tsc --watch + electron .
npm start           # electron .
```

## Dependencies

- Electron 28+ for cross-platform desktop
- OpenAI/Anthropic/Ollama for LLM (configurable)
- electron-store for persistence
- uuid for ID generation

## State flow

User input → PetManager.processInstruction() →
  → [optional] MultiAgentCoordinator decomposes to multiple pets
  → AgentEngine.plans (LLM call) → AgentEngine.executes (tool calls + reasoning)
  → AgentAnimationMapper resolves state → animation
  → BehaviorDecisionEngine emits actions → renderer plays animations + bubbles
