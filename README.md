# Academic Command Center

**AI-assisted academic planning with human-in-the-loop verification.**

I built Academic Command Center to explore how AI can help students turn scattered course information into a reliable plan of action without treating every generated answer as fact. The full system combines evidence-backed extraction, a desktop workspace, agent-assisted study workflows, and a deterministic scheduling engine.

This repository contains a standalone, sanitized TypeScript implementation of the planning engine, with synthetic test cases. It is not the complete private application.

## Architecture

```mermaid
flowchart LR
    A[Course materials] --> B[AI-assisted extraction]
    B --> C[Evidence register]
    C --> D{Human verification}
    D -->|Verified| E[Deterministic planner]
    D -->|Conflict or missing| F[Review queue]
    E --> G[Personalized study plan]
    F --> D
    G --> H[Local progress events]
    H --> E
```

The AI-assisted extraction and evidence workflow are part of the broader private system; the deterministic planning layer and its tests are included here.

## Engineering decisions

| Challenge | Approach |
| --- | --- |
| Unreliable AI-generated deadlines | Preserve source confidence and route conflicts, missing dates, and unresolved evidence to review rather than guessing. |
| Competing tasks and deadlines | Rank by deadline tier and transparent priority score; respect actual task estimates and available capacity. |
| Real-world student constraints | Account for meetings, travel buffers, breaks, energy settings, and user-defined availability. |
| Scheduling correctness | Use timezone-aware date calculations, handle daylight saving changes, and never schedule blocks in the past. |
| Human agency | Keep source claims immutable; local progress and manual choices remain separate from authoritative course evidence. |

## What's included

- [Planning engine](src/planning-service.ts): deterministic scheduling and prioritization.
- [Typed contracts](src/shared/): explicit input, result, and event schemas.
- [Regression tests](tests/planning-service.test.mjs): synthetic actions covering conflicts, missing deadlines, capacity, travel, daylight saving, and idempotent progress accounting.

## Run locally

Node.js 24+ is required. No API key, account, external services or real course data are needed.

```sh
npm test
```

**Verification:** 16/16 tests passed on the curated public implementation using Node.js 24.

## Privacy and scope

The public export contains no actual courses, deadlines, instructor information, lecture material, Canvas session data, private study logs, or credentials. The AI integration, UI, and source data remain private. The selected original engine code has minimal import and type-boundary changes so it can run independently.

My goal is to build AI systems that are useful, transparent, and grounded in evidence rather than blindly autonomous.

**Technical areas:** applied AI · LLM workflows · human-in-the-loop verification · evidence provenance · constraint-based scheduling · TypeScript · deterministic algorithms · software testing.
