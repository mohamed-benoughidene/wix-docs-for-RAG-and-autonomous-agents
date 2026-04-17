#!/usr/bin/env node

/**
 * generate-chunks.mjs
 *
 * Processes local Wix developer documentation Markdown files into
 * retrieval-ready chunks for AI search and RAG.
 *
 * Output: chunks.jsonl (one JSON object per line)
 */

import fs from "fs";
import path from "path";
import { createHash } from "crypto";

const ROOT_DIR = path.resolve(".");
const DOCS_DIR = path.join(ROOT_DIR, "docs");
const BASE_URL = "https://dev.wix.com/docs";

// ─── Configuration ──────────────────────────────────────────────────────────

const TARGET_MIN_TOKENS = 150;
const TARGET_IDEAL_MIN = 300;
const TARGET_IDEAL_MAX = 800;
const TARGET_MAX_TOKENS = 1200;

const GENERIC_SECTION_NAMES = new Set([
  "velo", "api reference", "api-reference", "wix cli", "wix-cli", "sdk",
  "build apps", "build-apps", "develop websites", "develop-websites",
  "develop websites sdk", "develop-websites-sdk",
]);

const NAV_NOISE_PATTERNS = [
  /^on this page$/i,
  /^table of contents$/i,
  /^in this section$/i,
  /^navigation$/i,
  /^menu$/i,
  /^breadcrumb/i,
];

// ─── File System Helpers ────────────────────────────────────────────────────

function walkDir(dir, ext = ".md") {
  let results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results = results.concat(walkDir(full, ext));
    } else if (entry.isFile() && entry.name.endsWith(ext)) {
      results.push(full);
    }
  }
  return results;
}

function relPath(absPath) {
  return path.relative(ROOT_DIR, absPath);
}

function toUrl(relativePath) {
  return `${BASE_URL}/${relativePath.replace(/\\/g, "/").replace(/^docs\//, "")}`;
}

function sectionFromPath(relativePath) {
  const parts = relativePath.split("/");
  if (parts.length < 2) return "root";
  return parts[1].replace(/\.md$/, "");
}

function estimateTokens(text) {
  return Math.round(text.length / 4);
}

function wordCount(text) {
  return text.split(/\s+/).filter(Boolean).length;
}

// ─── Title Extraction ───────────────────────────────────────────────────────

function cleanHeading(raw) {
  let t = raw.trim();
  const linkMatch = t.match(/^\[([^\]]+)\]\([^)]+\)$/);
  if (linkMatch) t = linkMatch[1];
  t = t.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  return t.trim();
}

function filenameToTitle(filename) {
  return filename
    .replace(/\.md$/, "")
    .replace(/[-_]/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function extractDocTitle(content, filename, relativePath) {
  const allHeadings = [];
  const re = /^(#{1,6})\s+(.+)/gm;
  let m;
  while ((m = re.exec(content)) !== null) {
    allHeadings.push({ level: m[1].length, raw: m[2] });
  }
  if (allHeadings.length === 0) return filenameToTitle(filename);

  const h1 = allHeadings.find((h) => h.level === 1);
  const h1Clean = h1 ? cleanHeading(h1.raw).toLowerCase() : "";
  if (h1 && !GENERIC_SECTION_NAMES.has(h1Clean)) return cleanHeading(h1.raw);

  const fileSlug = filename.replace(/\.md$/, "").toLowerCase();
  for (const h of allHeadings) {
    const clean = cleanHeading(h.raw).toLowerCase();
    const cleanSlug = clean.replace(/[^a-z0-9]+/g, "-").replace(/-+$/, "");
    if (cleanSlug === fileSlug || clean === fileSlug.replace(/-/g, " ")) {
      return cleanHeading(h.raw);
    }
  }

  const pathParts = relativePath.split("/");
  const parentSlugs = new Set(
    pathParts.slice(0, -1).map((p) => p.replace(/\.md$/, "").toLowerCase())
  );

  for (const h of allHeadings) {
    if (h.level >= 2) {
      const clean = cleanHeading(h.raw);
      const cleanLower = clean.toLowerCase();
      if (
        !GENERIC_SECTION_NAMES.has(cleanLower) &&
        !parentSlugs.has(cleanLower.replace(/[^a-z0-9]+/g, "-"))
      ) {
        return clean;
      }
    }
  }

  for (const h of allHeadings) {
    const clean = cleanHeading(h.raw);
    if (!GENERIC_SECTION_NAMES.has(clean.toLowerCase())) return clean;
  }

  return filenameToTitle(filename);
}

// ─── Doc Kind Inference ─────────────────────────────────────────────────────

function inferDocKind(relativePath, content, title, headingCount, linkCount) {
  const p = relativePath.toLowerCase();
  const t = title.toLowerCase();

  if (linkCount > 15 && headingCount > 5) return "index";
  const parts = relativePath.split("/");
  const filename = parts[parts.length - 1];
  const parentDir = parts.length >= 2 ? parts[parts.length - 2] : "";
  if (
    filename.replace(".md", "") === parentDir ||
    (parts.length === 2 && filename.endsWith(".md"))
  ) {
    if (linkCount > 8) return "landing";
  }

  if (p.includes("api") && (p.includes("reference") || p.includes("apis/"))) return "api";
  if (t.includes("faq") || t.includes("frequently")) return "faq";
  if (p.includes("overview") || t.includes("overview") || t.includes("about")) return "overview";
  if (p.includes("introduction") || t.includes("introduction")) return "concept";
  if (p.includes("tutorial") || t.includes("tutorial") || p.includes("how-to")) return "how-to";
  if (p.includes("reference") || p.includes("command")) return "reference";
  if (p.includes("article") || p.includes("guide")) return "how-to";

  if (
    content.includes("```") &&
    (content.includes("Parameters") || content.includes("Returns") || content.includes("Syntax"))
  )
    return "api";

  return "concept";
}

// ─── Markdown Parser ────────────────────────────────────────────────────────

/**
 * Parse a markdown document into a tree of sections, preserving heading
 * hierarchy, code blocks, tables, and list continuity.
 */
function parseMarkdownSections(content) {
  const lines = content.split("\n");
  const sections = [];
  let currentHeadingStack = []; // [{level, text}]
  let currentLines = [];
  let currentLevel = 0;
  let currentHeading = null;
  let inCodeBlock = false;
  let codeBlockFence = "";

  function flushSection() {
    const text = currentLines.join("\n").trim();
    if (text) {
      sections.push({
        heading: currentHeading,
        level: currentLevel,
        headingPath: currentHeadingStack.map((h) => h.text),
        content: text,
      });
    }
    currentLines = [];
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Track code fences
    const fenceMatch = line.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      if (!inCodeBlock) {
        inCodeBlock = true;
        codeBlockFence = fenceMatch[1].charAt(0);
        currentLines.push(line);
        continue;
      } else if (line.startsWith(codeBlockFence)) {
        inCodeBlock = false;
        codeBlockFence = "";
        currentLines.push(line);
        continue;
      }
    }
    if (inCodeBlock) {
      currentLines.push(line);
      continue;
    }

    // Heading detection
    const headingMatch = line.match(/^(#{1,6})\s+(.+)/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const rawText = headingMatch[2].trim();
      const cleanText = cleanHeading(rawText);

      // Check if this heading is navigation noise
      if (NAV_NOISE_PATTERNS.some((p) => p.test(cleanText))) {
        continue;
      }

      // Flush current section before starting a new one
      flushSection();

      // Update heading stack
      // Remove headings at same level or deeper
      while (
        currentHeadingStack.length > 0 &&
        currentHeadingStack[currentHeadingStack.length - 1].level >= level
      ) {
        currentHeadingStack.pop();
      }
      currentHeadingStack.push({ level, text: cleanText });
      currentHeading = cleanText;
      currentLevel = level;

      // Include the heading line itself in the section content
      currentLines.push(line);
      continue;
    }

    currentLines.push(line);
  }

  // Flush last section
  flushSection();

  return sections;
}

// ─── Chunk Splitter ─────────────────────────────────────────────────────────

/**
 * Split a section's content into sub-chunks if too large.
 * Respects code blocks, tables, and list groupings.
 */
function splitLargeSection(sectionContent, maxTokens) {
  const tokens = estimateTokens(sectionContent);
  if (tokens <= maxTokens) return [sectionContent];

  const lines = sectionContent.split("\n");
  const subchunks = [];
  let current = [];
  let currentTokens = 0;
  let inCodeBlock = false;
  let inTable = false;
  let inList = false;

  function flushCurrent() {
    const text = current.join("\n").trim();
    if (text) {
      subchunks.push(text);
    }
    current = [];
    currentTokens = 0;
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineTokens = estimateTokens(line);

    // Track code fences
    if (/^(`{3,}|~{3,})/.test(line)) {
      inCodeBlock = !inCodeBlock;
    }

    // Track tables
    if (line.trim().startsWith("|") && line.includes("|")) {
      inTable = true;
    } else if (inTable && !line.trim().startsWith("|")) {
      inTable = false;
    }

    // Track lists
    const isListItem = /^\s*[-*+]\s|^\s*\d+\.\s/.test(line);
    if (isListItem) {
      inList = true;
    } else if (inList && line.trim() === "") {
      inList = false;
    }

    // Don't split inside code blocks, tables, or lists
    if (inCodeBlock || inTable) {
      current.push(line);
      currentTokens += lineTokens;
      continue;
    }

    // Split opportunity: at blank lines between paragraphs/list groups
    if (
      line.trim() === "" &&
      !inList &&
      currentTokens >= TARGET_IDEAL_MIN
    ) {
      current.push(line);
      flushCurrent();
      continue;
    }

    // Force split at heading-like sub-boundaries if really large
    if (
      currentTokens > TARGET_IDEAL_MAX &&
      line.trim() === "" &&
      !inCodeBlock &&
      !inTable
    ) {
      current.push(line);
      flushCurrent();
      continue;
    }

    current.push(line);
    currentTokens += lineTokens;
  }

  flushCurrent();
  return subchunks;
}

// ─── Content Cleaning ───────────────────────────────────────────────────────

function cleanContent(text) {
  // Remove <style>...</style> blocks entirely
  let cleaned = text.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "");
  // Strip remaining HTML tags but preserve content
  // Keep blockquotes as they often contain important callouts
  cleaned = cleaned
    .replace(/<\/?(?:style|script|iframe)[^>]*>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .trim();
  return cleaned;
}

function isNavigationNoise(text) {
  const stripped = text.replace(/<[^>]+>/g, "").trim();
  // Pure link lists with no prose content
  const lines = stripped.split("\n").filter((l) => l.trim());
  if (lines.length === 0) return true;

  const linkLines = lines.filter((l) => /^\s*[-*]\s*\[.*\]\(.*\)\s*$/.test(l));
  // If >90% of lines are bare link items and there's no substantial text, it's nav
  if (linkLines.length / lines.length > 0.9 && lines.length > 3) {
    // Check if there's any non-link text worth keeping
    const nonLinkContent = lines
      .filter((l) => !linkLines.includes(l))
      .join(" ")
      .replace(/#+\s*/g, "")
      .trim();
    if (nonLinkContent.length < 50) return true;
  }
  return false;
}

// ─── Keyword Extraction ─────────────────────────────────────────────────────

function extractKeywords(content, heading, title) {
  const words = new Map();

  const STOP = new Set([
    "the", "a", "an", "and", "or", "but", "in", "on", "at", "to", "for",
    "of", "with", "by", "from", "as", "is", "was", "are", "were", "be",
    "been", "being", "have", "has", "had", "do", "does", "did", "will",
    "would", "could", "should", "may", "might", "shall", "can", "this",
    "that", "these", "those", "it", "its", "you", "your", "we", "our",
    "they", "their", "all", "each", "every", "any", "few", "more", "most",
    "other", "some", "such", "no", "not", "only", "very", "so", "too",
    "just", "about", "also", "then", "than", "when", "where", "how", "what",
    "which", "who", "whom", "why", "if", "up", "out", "see", "use", "used",
    "using", "get", "set", "new", "one", "two", "first", "last", "after",
    "before", "between", "through", "during", "into", "over", "here", "there",
    "api", "md", "docs", "com", "https", "dev", "null", "true", "false",
    "learn", "more", "information", "page", "following", "below",
    "provides", "contains", "section", "example", "note", "important", "tip",
    "blockquote", "classname", "class", "style", "button", "div", "span",
  ]);

  // Pre-clean: strip URLs, HTML tags, and link syntax
  const cleanedForKw = content
    .replace(/<[^>]+>/g, " ")
    .replace(/https?:\/\/[^\s)]+/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");

  const sources = [
    { text: title, weight: 3 },
    { text: heading, weight: 3 },
  ];

  // Bold text
  for (const m of cleanedForKw.matchAll(/\*\*([^*]+)\*\*/g)) {
    sources.push({ text: m[1], weight: 2 });
  }
  // Code spans (only alphanumeric identifiers)
  for (const m of cleanedForKw.matchAll(/`([a-zA-Z$_][a-zA-Z0-9$_.()-]{1,39})`/g)) {
    sources.push({ text: m[1], weight: 2 });
  }
  // Headings in content
  for (const m of cleanedForKw.matchAll(/^#{1,4}\s+(.+)/gm)) {
    sources.push({ text: cleanHeading(m[1]), weight: 2 });
  }
  // First 500 chars of cleaned content
  sources.push({ text: cleanedForKw.substring(0, 500), weight: 1 });

  for (const { text, weight } of sources) {
    if (!text) continue;
    const tokens = text
      .toLowerCase()
      .replace(/[^a-z0-9\-_$]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length > 2 && !STOP.has(t) && !/^\d+$/.test(t));
    for (const token of tokens) {
      words.set(token, (words.get(token) || 0) + weight);
    }
  }

  return [...words.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([w]) => w);
}

// ─── Summary Generation ─────────────────────────────────────────────────────

function generateSummary(content, heading, title, headingPath) {
  // Try to extract first meaningful sentence
  const stripped = content
    .replace(/<[^>]+>/g, "")
    .replace(/^#{1,6}\s+.+/gm, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .trim();

  const lines = stripped.split("\n").filter((l) => {
    const t = l.trim();
    return (
      t &&
      !t.startsWith("-") &&
      !t.startsWith("*") &&
      !t.startsWith("|") &&
      !t.startsWith("{") &&
      !t.startsWith("<") &&
      !t.startsWith(".wix-") &&
      !t.startsWith("background-")
    );
  });

  let firstSentence = "";
  for (const line of lines) {
    const t = line.trim();
    if (t.length > 15) {
      firstSentence = t;
      break;
    }
  }

  if (firstSentence) {
    // Truncate to one sentence
    const dotIdx = firstSentence.indexOf(".");
    if (dotIdx > 20 && dotIdx < 200) {
      return firstSentence.substring(0, dotIdx + 1);
    }
    if (firstSentence.length > 200) {
      return firstSentence.substring(0, 197) + "...";
    }
    return firstSentence;
  }

  // For link-list chunks, count linked sub-topics
  const linkMatches = content.match(/\[([^\]]+)\]\([^)]+\)/g) || [];
  if (linkMatches.length > 3) {
    const topicNames = linkMatches
      .slice(0, 4)
      .map((l) => l.replace(/\[([^\]]+)\]\([^)]+\)/, "$1"));
    const ctx = heading || title;
    return `Index of ${linkMatches.length} sub-topics under ${ctx}, including ${topicNames.join(", ")}.`;
  }

  // Synthetic summary
  const context = headingPath.length > 0 ? headingPath.join(" > ") : title;
  if (heading) {
    return `Covers ${heading} in the context of ${context}.`;
  }
  return `Documentation for ${title}.`;
}

// ─── Link Extraction ────────────────────────────────────────────────────────

function extractLinks(content) {
  const links = new Set();
  const re = /\[([^\]]*)\]\((https?:\/\/dev\.wix\.com\/docs\/[^)\s]+)\)/g;
  let m;
  while ((m = re.exec(content)) !== null) {
    try {
      const u = new URL(m[2]);
      const local = "docs/" + u.pathname.replace(/^\/docs\//, "");
      links.add(local);
    } catch {}
  }
  return [...links];
}

// ─── Importance Scoring ─────────────────────────────────────────────────────

function scoreImportance(chunk, docImportance) {
  let score = docImportance || 3;

  // Boost if chunk has code (concrete examples are high-value)
  if (chunk.has_code) score += 0.5;

  // Boost if chunk has meaningful prose (not just links)
  if (chunk.word_count > 100 && chunk.word_count < 600) score += 0.5;

  // Penalize very short chunks
  if (chunk.token_estimate < 100) score -= 1;

  // Penalize very large chunks (might be unfocused)
  if (chunk.token_estimate > 1000) score -= 0.5;

  // First chunk of a doc (intro) is often important
  if (chunk.chunk_index === 0) score += 0.5;

  return Math.max(1, Math.min(5, Math.round(score)));
}

// ─── Load Knowledge Map for Metadata ────────────────────────────────────────

let knowledgeMap = {};
try {
  const km = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, "knowledge-map.json"), "utf-8")
  );
  for (const doc of km.documents || []) {
    knowledgeMap[doc.path] = doc;
  }
  console.log(`📘 Loaded knowledge-map.json (${Object.keys(knowledgeMap).length} docs)`);
} catch {
  console.log("⚠ No knowledge-map.json found, metadata inferred from content.");
}

// Load manifest for URL mapping
let manifestMap = {};
try {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, "manifest.json"), "utf-8")
  );
  for (const f of manifest.files || []) {
    const normalized = f.path.replace(/^wix-docs\//, "");
    manifestMap[normalized] = f;
  }
} catch {}

// ─── Main Processing ────────────────────────────────────────────────────────

console.log("🔍 Scanning markdown files...\n");

const allFiles = walkDir(DOCS_DIR).sort();
console.log(`  Total .md files found: ${allFiles.length}`);

const sectionSet = new Set();
for (const f of allFiles) sectionSet.add(sectionFromPath(relPath(f)));
console.log(`  Detected sections: ${[...sectionSet].sort().join(", ")}`);

// Estimate chunk count
let totalChars = 0;
let problematicFiles = [];
for (const f of allFiles) {
  const stat = fs.statSync(f);
  totalChars += stat.size;
  if (stat.size < 50) problematicFiles.push({ path: relPath(f), reason: "Very small (<50 bytes)" });
  if (stat.size > 200000)
    problematicFiles.push({
      path: relPath(f),
      reason: `Very large (${Math.round(stat.size / 1024)}KB)`,
    });
}
const estChunks = Math.round(totalChars / 4 / 500); // ~500 tokens per chunk avg
console.log(`  Estimated chunk count: ~${estChunks}`);

if (problematicFiles.length > 0) {
  console.log(`  Potentially problematic files: ${problematicFiles.length}`);
  for (const pf of problematicFiles) {
    console.log(`    - ${pf.path}: ${pf.reason}`);
  }
}

console.log("\n📦 Generating chunks...\n");

const allChunks = [];
const skippedFiles = [];
const fileChunkCounts = {};

for (const absFile of allFiles) {
  const relative = relPath(absFile);
  let content;
  try {
    content = fs.readFileSync(absFile, "utf-8");
  } catch (e) {
    skippedFiles.push({ path: relative, reason: `Read error: ${e.message}` });
    continue;
  }

  if (content.trim().length === 0) {
    skippedFiles.push({ path: relative, reason: "Empty file" });
    continue;
  }

  const filename = path.basename(absFile);
  const section = sectionFromPath(relative);
  const title = extractDocTitle(content, filename, relative);

  // Get URL
  let url = null;
  if (manifestMap[relative] && manifestMap[relative].url) {
    url = manifestMap[relative].url;
  } else {
    url = toUrl(relative);
  }

  // Get metadata from knowledge map if available
  const kmDoc = knowledgeMap[relative] || {};
  const docKindFromKm = kmDoc.doc_kind;
  const docImportance = kmDoc.importance || 3;

  // Clean the content
  const cleaned = cleanContent(content);

  // Parse into sections based on headings
  const mdSections = parseMarkdownSections(cleaned);

  if (mdSections.length === 0) {
    skippedFiles.push({ path: relative, reason: "No parseable content" });
    continue;
  }

  // Count headings and links for doc_kind inference
  const headingCount = (cleaned.match(/^#{1,6}\s+/gm) || []).length;
  const linkCount = (cleaned.match(/\[.*?\]\(.*?\)/g) || []).length;
  const docKind = docKindFromKm || inferDocKind(relative, cleaned, title, headingCount, linkCount);

  // Build chunks from sections
  const fileChunks = [];

  for (const section_data of mdSections) {
    const sectionContent = section_data.content;

    // Check for navigation noise
    if (isNavigationNoise(sectionContent)) {
      // Still create a chunk but mark it accordingly for very large nav sections
      // Actually, skip pure nav chunks that are just link lists
      if (estimateTokens(sectionContent) < TARGET_IDEAL_MAX) {
        // Small nav sections — keep them, they may be useful context
      } else {
        // Large nav sections — split them and keep
      }
    }

    // Split large sections
    const subchunks = splitLargeSection(sectionContent, TARGET_MAX_TOKENS);

    for (const subchunkContent of subchunks) {
      const trimmedContent = subchunkContent.trim();
      if (!trimmedContent || trimmedContent.length < 20) continue;

      const tokenEst = estimateTokens(trimmedContent);
      const charCount = trimmedContent.length;
      const wc = wordCount(trimmedContent);
      const hasCode = /```[\s\S]*?```|`[^`]+`/.test(trimmedContent);
      const hasTable = /^\|.*\|.*\|/m.test(trimmedContent);
      const links = extractLinks(trimmedContent);
      const keywords = extractKeywords(
        trimmedContent,
        section_data.heading,
        title
      );
      const summary = generateSummary(
        trimmedContent,
        section_data.heading,
        title,
        section_data.headingPath
      );

      const chunkIndex = fileChunks.length;
      const chunkId = `${relative}::${String(chunkIndex).padStart(4, "0")}`;

      const chunk = {
        chunk_id: chunkId,
        path: relative,
        url,
        title,
        section,
        doc_kind: docKind,
        heading_path: section_data.headingPath,
        heading: section_data.heading,
        level: section_data.level,
        chunk_index: chunkIndex,
        content: trimmedContent,
        summary,
        keywords,
        token_estimate: tokenEst,
        char_count: charCount,
        word_count: wc,
        has_code: hasCode,
        has_table: hasTable,
        importance: 0, // calculated after
        outgoing_links: links,
        prev_chunk_id: null,
        next_chunk_id: null,
      };

      chunk.importance = scoreImportance(chunk, docImportance);
      fileChunks.push(chunk);
    }
  }

  // Link prev/next within file
  for (let i = 0; i < fileChunks.length; i++) {
    if (i > 0) fileChunks[i].prev_chunk_id = fileChunks[i - 1].chunk_id;
    if (i < fileChunks.length - 1)
      fileChunks[i].next_chunk_id = fileChunks[i + 1].chunk_id;
  }

  fileChunkCounts[relative] = fileChunks.length;
  allChunks.push(...fileChunks);
}

// ─── Merge Tiny Chunks ──────────────────────────────────────────────────────

// Multi-pass greedy merge: keep merging adjacent small chunks until stable
function mergeChunkGroup(chunks) {
  let arr = chunks.map((c) => ({ ...c }));
  let changed = true;

  while (changed) {
    changed = false;
    const next = [];
    let i = 0;
    while (i < arr.length) {
      const chunk = { ...arr[i] };

      // Merge if current chunk is below ideal minimum OR next chunk is below minimum,
      // AND the combined size stays under max
      if (
        i + 1 < arr.length &&
        (chunk.token_estimate < TARGET_IDEAL_MIN ||
          arr[i + 1].token_estimate < TARGET_MIN_TOKENS) &&
        chunk.token_estimate + arr[i + 1].token_estimate <= TARGET_MAX_TOKENS
      ) {
        const other = arr[i + 1];
        chunk.content = chunk.content + "\n\n" + other.content;
        chunk.token_estimate = estimateTokens(chunk.content);
        chunk.char_count = chunk.content.length;
        chunk.word_count = wordCount(chunk.content);
        chunk.has_code = chunk.has_code || other.has_code;
        chunk.has_table = chunk.has_table || other.has_table;
        chunk.outgoing_links = [
          ...new Set([...chunk.outgoing_links, ...other.outgoing_links]),
        ];
        chunk.keywords = [
          ...new Set([...chunk.keywords, ...other.keywords]),
        ].slice(0, 10);
        if (other.heading && !chunk.heading_path.includes(other.heading)) {
          chunk.heading_path = [...chunk.heading_path, other.heading];
        }
        if (other.summary.length > chunk.summary.length) {
          chunk.summary = other.summary;
        }
        changed = true;
        i += 2;
      } else {
        i += 1;
      }

      next.push(chunk);
    }
    arr = next;
  }

  // Re-index and re-link
  for (let j = 0; j < arr.length; j++) {
    arr[j].chunk_index = j;
    arr[j].chunk_id = `${arr[j].path}::${String(j).padStart(4, "0")}`;
    arr[j].prev_chunk_id = j > 0 ? arr[j - 1].chunk_id : null;
    arr[j].next_chunk_id =
      j < arr.length - 1
        ? `${arr[j].path}::${String(j + 1).padStart(4, "0")}`
        : null;
    // Re-score importance after merge
    const kmDoc = knowledgeMap[arr[j].path] || {};
    arr[j].importance = scoreImportance(arr[j], kmDoc.importance || 3);
  }

  return arr;
}

const mergedChunks = [];
let currentFileChunks = [];
let prevPath = null;

function flushFileChunks() {
  if (currentFileChunks.length === 0) return;
  const merged = mergeChunkGroup(currentFileChunks);
  mergedChunks.push(...merged);
  currentFileChunks = [];
}

for (const chunk of allChunks) {
  if (chunk.path !== prevPath) {
    flushFileChunks();
    prevPath = chunk.path;
  }
  currentFileChunks.push(chunk);
}
flushFileChunks();

// ─── Write chunks.jsonl ─────────────────────────────────────────────────────

const outPath = path.join(ROOT_DIR, "chunks.jsonl");
const fd = fs.openSync(outPath, "w");
for (const chunk of mergedChunks) {
  fs.writeSync(fd, JSON.stringify(chunk) + "\n");
}
fs.closeSync(fd);
console.log(`✅ chunks.jsonl written (${mergedChunks.length} chunks)`);

// ─── Write chunks-stats.json ────────────────────────────────────────────────

const avgTokens =
  mergedChunks.reduce((sum, c) => sum + c.token_estimate, 0) / mergedChunks.length;
const avgChars =
  mergedChunks.reduce((sum, c) => sum + c.char_count, 0) / mergedChunks.length;
const avgWords =
  mergedChunks.reduce((sum, c) => sum + c.word_count, 0) / mergedChunks.length;

const tokenBuckets = {
  "< 150": 0,
  "150-300": 0,
  "300-800": 0,
  "800-1200": 0,
  "> 1200": 0,
};
for (const c of mergedChunks) {
  if (c.token_estimate < 150) tokenBuckets["< 150"]++;
  else if (c.token_estimate < 300) tokenBuckets["150-300"]++;
  else if (c.token_estimate < 800) tokenBuckets["300-800"]++;
  else if (c.token_estimate < 1200) tokenBuckets["800-1200"]++;
  else tokenBuckets["> 1200"]++;
}

const sectionCounts = {};
for (const c of mergedChunks) {
  sectionCounts[c.section] = (sectionCounts[c.section] || 0) + 1;
}

const docKindCounts = {};
for (const c of mergedChunks) {
  docKindCounts[c.doc_kind] = (docKindCounts[c.doc_kind] || 0) + 1;
}

// Top files by chunk count after merge
const mergedFileCounts = {};
for (const c of mergedChunks) {
  mergedFileCounts[c.path] = (mergedFileCounts[c.path] || 0) + 1;
}
const topFiles = Object.entries(mergedFileCounts)
  .sort((a, b) => b[1] - a[1])
  .slice(0, 30);

const stats = {
  generated_at: new Date().toISOString(),
  total_chunks: mergedChunks.length,
  total_files_processed: allFiles.length - skippedFiles.length,
  skipped_files: skippedFiles.length,
  avg_token_estimate: Math.round(avgTokens),
  avg_char_count: Math.round(avgChars),
  avg_word_count: Math.round(avgWords),
  token_size_distribution: tokenBuckets,
  chunks_by_section: sectionCounts,
  chunks_by_doc_kind: docKindCounts,
  top_files_by_chunk_count: topFiles.map(([p, c]) => ({ path: p, chunks: c })),
  has_code_count: mergedChunks.filter((c) => c.has_code).length,
  has_table_count: mergedChunks.filter((c) => c.has_table).length,
};

fs.writeFileSync(
  path.join(ROOT_DIR, "chunks-stats.json"),
  JSON.stringify(stats, null, 2),
  "utf-8"
);
console.log(`✅ chunks-stats.json written`);

// Write skipped files
if (skippedFiles.length > 0) {
  fs.writeFileSync(
    path.join(ROOT_DIR, "skipped-files.json"),
    JSON.stringify(skippedFiles, null, 2),
    "utf-8"
  );
  console.log(`✅ skipped-files.json written`);
}

// ─── Final Report ───────────────────────────────────────────────────────────

console.log(`\n${"═".repeat(60)}`);
console.log(`📊 FINAL REPORT`);
console.log(`${"═".repeat(60)}`);
console.log(`  Total chunks generated: ${mergedChunks.length}`);
console.log(`  Average chunk size: ~${Math.round(avgTokens)} tokens, ~${Math.round(avgWords)} words`);
console.log(`  Token size distribution:`);
for (const [bucket, count] of Object.entries(tokenBuckets)) {
  const pct = ((count / mergedChunks.length) * 100).toFixed(1);
  console.log(`    ${bucket.padEnd(12)} ${String(count).padStart(5)} (${pct}%)`);
}
console.log(`\n  Chunks by section:`);
for (const [sec, count] of Object.entries(sectionCounts).sort(
  (a, b) => b[1] - a[1]
)) {
  console.log(`    ${sec.padEnd(25)} ${count}`);
}
console.log(`\n  Chunks by doc_kind:`);
for (const [kind, count] of Object.entries(docKindCounts).sort(
  (a, b) => b[1] - a[1]
)) {
  console.log(`    ${kind.padEnd(15)} ${count}`);
}
console.log(`\n  Code chunks: ${stats.has_code_count}`);
console.log(`  Table chunks: ${stats.has_table_count}`);

console.log(`\n  Top 20 files by chunk count:`);
for (let i = 0; i < Math.min(20, topFiles.length); i++) {
  console.log(
    `    ${(i + 1).toString().padStart(3)}. ${topFiles[i][0]} (${topFiles[i][1]} chunks)`
  );
}

if (skippedFiles.length > 0) {
  console.log(`\n  Skipped files: ${skippedFiles.length}`);
  for (const s of skippedFiles) {
    console.log(`    - ${s.path}: ${s.reason}`);
  }
} else {
  console.log(`\n  Skipped files: 0`);
}

console.log(`\n${"═".repeat(60)}`);
console.log(`✨ Done! Output: ${outPath}`);
console.log(`${"═".repeat(60)}`);
