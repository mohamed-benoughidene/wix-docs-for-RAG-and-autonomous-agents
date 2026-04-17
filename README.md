# Wix Developer Docs (AI & RAG Optimized)

This repository contains a local, offline collection of the Wix developer documentation, specifically processed and structured to be consumed by Large Language Models (LLMs) and autonomous AI agents. 

Instead of relying on web scraping, this repository provides pre-computed, AI-friendly navigation artifacts to enable highly accurate Retrieval-Augmented Generation (RAG).

## Core AI Navigation Artifacts

We provide three layers of context designed for AI consumption natively in the repository:

1. **`SUMMARY.md`** — A high-level, human and AI-readable map of all broad categories and main entry points. (Best for broad orientation)
2. **`knowledge-map.json`** — Rich metadata for every document, including inferred topics, doc kinds (e.g., api, guide, overview), relation mapping, and importance scoring. (Best for semantic file selection)
3. **`chunks.jsonl`** — The entire documentation corpus aggressively processed into semantic chunks. Features heading boundaries preservation, noise filtering, and token estimates (ideal target ~500 tokens). (Best for exact answer retrieval and code extraction)

For instructions on how to prompt an AI to use this repository effectively, please see the [AI Docs Guide](AI-DOCS_GUIDE.md).
