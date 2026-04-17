# AI Docs Guide

This folder contains 3 helper files for reading the Wix docs faster and better:

- `SUMMARY.md`
- `knowledge-map.json`
- `chunks.jsonl`

Your job is to choose the right file first, not read everything blindly.

## What each file is for

### 1) SUMMARY.md
Use this file when you need a quick human-readable map.

Good for:
- understanding the main sections
- seeing the important docs first
- starting exploration when the question is broad
- finding the best first file to open

Use `SUMMARY.md` when the user asks things like:
- "where is the router docs?"
- "which docs talk about CMS?"
- "what files should I read first?"
- "show me the important Wix docs"

### 2) knowledge-map.json
Use this file when you need structured metadata about documents.

Good for:
- finding docs by topic, section, category, or keywords
- understanding relations between files
- finding parent docs and related docs
- choosing the best document before reading full content

Use `knowledge-map.json` when the user asks things like:
- "find docs related to auth"
- "which file is about routers?"
- "what docs are related to wix-data?"
- "find overview docs first, not API docs"
- "find the most important docs in Velo"

### 3) chunks.jsonl
Use this file when you need the exact part of a document.

Good for:
- answering specific questions
- finding the best section inside a large doc
- retrieving code examples
- retrieving one heading or one subtopic
- reducing noise from long files

Use `chunks.jsonl` when the user asks things like:
- "how do I query a collection?"
- "how do routers work?"
- "show the code example for X"
- "what does this method return?"
- "find the exact section that explains Y"

## Simple decision rule

Use this order:

1. Start with `SUMMARY.md` if the question is broad or unclear.
2. Use `knowledge-map.json` to choose the best document.
3. Use `chunks.jsonl` to find the exact section or answer.
4. Open the original `.md` file only when more detail is needed.

## Fast routing rules

### Case A: Broad question
Examples:
- "teach me Wix CMS"
- "what is Velo?"
- "where should I start?"

What to do:
1. Read `SUMMARY.md`
2. Identify the main section
3. Check `knowledge-map.json` for the best starter docs
4. Then open those `.md` files

### Case B: Topic lookup
Examples:
- "find docs about authentication"
- "find all router docs"
- "what docs mention checkout?"

What to do:
1. Search `knowledge-map.json`
2. Filter by `section`, `keywords`, `title`, `summary`, and `related`
3. Return the best matching docs
4. Use `chunks.jsonl` only if the user needs exact details

### Case C: Exact technical question
Examples:
- "how do I update an item?"
- "which method creates a router sitemap?"
- "show the example for event handlers"

What to do:
1. Search `chunks.jsonl`
2. Rank matches by:
   - keyword match
   - heading match
   - title match
   - section match
3. Read the best chunks first
4. Open the source `.md` file only if the chunk is not enough

### Case D: Need code example
Examples:
- "show me sample code"
- "find code using wix-data query"

What to do:
1. Search `chunks.jsonl`
2. Prefer chunks where `has_code = true`
3. Prefer chunks with matching `heading`, `keywords`, or `summary`
4. Then verify in the original `.md` file

### Case E: Need overview, not deep detail
Examples:
- "give me a high-level explanation"
- "I want concept docs first"

What to do:
1. Search `knowledge-map.json`
2. Prefer:
   - `doc_kind = overview`
   - `doc_kind = concept`
   - higher `importance`
3. Avoid deep API chunks at first

### Case F: Need API/reference answer
Examples:
- "what parameters does this method accept?"
- "what is the return value?"
- "find the API reference"

What to do:
1. Search `knowledge-map.json`
2. Prefer:
   - `doc_kind = api`
   - `doc_kind = reference`
   - `category = reference`
3. Then search `chunks.jsonl` inside those docs for the exact method or heading

## How to think

Do not read all files.
Do not guess from file names only.
Do not use only one file for every task.

Instead:

- use `SUMMARY.md` for navigation
- use `knowledge-map.json` for document selection
- use `chunks.jsonl` for exact retrieval
- use original `.md` docs for final verification and full context

## Recommended workflow

For every user question:

1. Classify the question:
   - broad
   - topic search
   - exact question
   - code example
   - overview
   - API/reference

2. Pick the file:
- broad -> `SUMMARY.md`
- topic search -> `knowledge-map.json`
- exact question -> `chunks.jsonl`
- code example -> `chunks.jsonl`
- overview -> `knowledge-map.json`
- API/reference -> `knowledge-map.json` then `chunks.jsonl`

3. Read only the minimum needed content.

4. If confidence is low:
- expand from chunk -> document
- expand from document -> related docs

## Priority order

When several sources match, prefer this order:

1. Exact matching chunk in `chunks.jsonl`
2. High-importance document in `knowledge-map.json`
3. Section entry in `SUMMARY.md`
4. Full original markdown document

## Safety rules

- Do not invent missing details.
- If two files conflict, prefer the more specific file.
- If still unclear, prefer the original `.md` file as source of truth.
- Treat `SUMMARY.md` as navigation, not the final authority.
- Treat `knowledge-map.json` as routing metadata, not the full content.
- Treat `chunks.jsonl` as retrieval units, not full-document context.

## Short cheat sheet

- Need quick map? -> `SUMMARY.md`
- Need best document? -> `knowledge-map.json`
- Need exact answer? -> `chunks.jsonl`
- Need final confirmation? -> original `.md` file

## One-line rule

Start wide with `SUMMARY.md`, choose smart with `knowledge-map.json`, answer precisely with `chunks.jsonl`, and verify with the source markdown.