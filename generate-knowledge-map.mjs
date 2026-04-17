#!/usr/bin/env node

/**
 * generate-knowledge-map.mjs
 * 
 * Scans local Wix developer documentation Markdown files and generates:
 *   1. knowledge-map.json — structured, AI-friendly content map
 *   2. SUMMARY.md — human-readable navigation document
 */

import fs from "fs";
import path from "path";
import { createHash } from "crypto";

const ROOT_DIR = path.resolve(".");
const DOCS_DIR = path.join(ROOT_DIR, "docs");
const BASE_URL = "https://dev.wix.com/docs";

// ─── Helpers ───────────────────────────────────────────────────────────────────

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

function toUrl(relativeDocsPath) {
  // relativeDocsPath is like "docs/velo/apis/wix-data.md"
  const urlPath = relativeDocsPath.replace(/\\/g, "/");
  return `${BASE_URL}/${urlPath.replace(/^docs\//, "")}`;
}

function folderDepth(relativeDocsPath) {
  return relativeDocsPath.split("/").length - 1; // subtract "docs" prefix
}

function sectionFromPath(relativeDocsPath) {
  const parts = relativeDocsPath.split("/");
  // parts[0] = "docs", parts[1] = section top-level
  if (parts.length < 2) return "root";
  return parts[1].replace(/\.md$/, "");
}

function estimateTokens(charCount) {
  return Math.round(charCount / 4);
}

// Generic section names that appear as H1 across most docs
const GENERIC_SECTION_NAMES = new Set([
  "velo", "api reference", "api-reference", "wix cli", "wix-cli", "sdk",
  "build apps", "build-apps", "develop websites", "develop-websites",
  "develop websites sdk", "develop-websites-sdk"
]);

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
    .replace(/\$w\b/g, "$w")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function extractTitle(content, filename, relativeDocsPath) {
  // Collect all headings by level
  const allHeadings = [];
  const re = /^(#{1,6})\s+(.+)/gm;
  let m;
  while ((m = re.exec(content)) !== null) {
    allHeadings.push({ level: m[1].length, raw: m[2] });
  }

  if (allHeadings.length === 0) {
    return filenameToTitle(filename);
  }

  const h1 = allHeadings.find((h) => h.level === 1);
  const h1Clean = h1 ? cleanHeading(h1.raw).toLowerCase() : "";

  // Is the H1 a generic top-level section name?
  const h1IsGeneric = GENERIC_SECTION_NAMES.has(h1Clean);

  if (h1 && !h1IsGeneric) {
    return cleanHeading(h1.raw);
  }

  // H1 is generic — find the doc-specific title
  // Strategy 1: Look for the heading whose text matches the filename slug
  const fileSlug = filename.replace(/\.md$/, "").toLowerCase();
  for (const h of allHeadings) {
    const clean = cleanHeading(h.raw).toLowerCase();
    const cleanSlug = clean.replace(/[^a-z0-9]+/g, "-").replace(/-+$/, "");
    if (cleanSlug === fileSlug || clean === fileSlug.replace(/-/g, " ")) {
      return cleanHeading(h.raw);
    }
  }

  // Strategy 2: Find the deepest specific heading (H3 preferred for these index-like files)
  // Skip headings that match parent folder names
  const pathParts = relativeDocsPath.split("/");
  const parentSlugs = new Set(
    pathParts.slice(0, -1).map((p) => p.replace(/\.md$/, "").toLowerCase())
  );

  for (const h of allHeadings) {
    if (h.level >= 2) {
      const clean = cleanHeading(h.raw);
      const cleanLower = clean.toLowerCase();
      if (!GENERIC_SECTION_NAMES.has(cleanLower) && !parentSlugs.has(cleanLower.replace(/[^a-z0-9]+/g, "-"))) {
        return clean;
      }
    }
  }

  // Strategy 3: Use the first non-generic heading at any level
  for (const h of allHeadings) {
    const clean = cleanHeading(h.raw);
    if (!GENERIC_SECTION_NAMES.has(clean.toLowerCase())) {
      return clean;
    }
  }

  // Final fallback: filename
  return filenameToTitle(filename);
}

function extractHeadings(content) {
  const headings = [];
  const re = /^(#{2,3})\s+(.+)/gm;
  let match;
  while ((match = re.exec(content)) !== null) {
    let heading = match[2].trim();
    // Clean markdown links
    heading = heading.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
    headings.push(heading);
  }
  return headings;
}

function extractOutgoingLinks(content) {
  const links = new Set();
  const re = /\[([^\]]*)\]\((https?:\/\/dev\.wix\.com\/docs\/[^)\s]+)\)/g;
  let match;
  while ((match = re.exec(content)) !== null) {
    const url = match[2];
    // Convert URL to local path
    try {
      const u = new URL(url);
      const localPath = "docs/" + u.pathname.replace(/^\/docs\//, "");
      links.add(localPath);
    } catch {
      // skip bad URLs
    }
  }
  // Also capture relative links
  const relRe = /\[([^\]]*)\]\((?!https?:\/\/)([^)\s#]+\.md)\)/g;
  while ((match = relRe.exec(content)) !== null) {
    links.add(match[2]);
  }
  return [...links];
}

function extractSummary(content) {
  // Remove the H1 line
  const withoutH1 = content.replace(/^#\s+.+\n*/m, "");

  // Take the first substantial paragraph (non-heading, non-empty, non-HTML)
  const lines = withoutH1.split("\n");
  let paragraph = "";
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (paragraph) break;
      continue;
    }
    if (trimmed.startsWith("#")) {
      if (paragraph) break;
      continue;
    }
    if (trimmed.startsWith("-") || trimmed.startsWith("*") || trimmed.startsWith("|")) {
      if (paragraph) break;
      continue;
    }
    // Skip HTML lines (style blocks, blockquotes, etc.)
    if (trimmed.startsWith("<")) {
      if (paragraph) break;
      continue;
    }
    paragraph += (paragraph ? " " : "") + trimmed;
  }

  if (!paragraph || paragraph.length < 10) {
    // Fallback: combine title + headings for a synthetic summary
    return null;
  }

  // Clean markdown formatting and strip HTML (including content between tags)
  paragraph = paragraph
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

  // Detect non-prose content (CSS, code, etc.) and reject
  if (!paragraph || paragraph.length < 10) {
    return null;
  }
  if (/^[.#{}:;\s\w-]+$/.test(paragraph) && paragraph.includes("{") && paragraph.includes(":")) {
    return null; // Likely CSS
  }
  if (paragraph.startsWith(".wix-") || paragraph.startsWith("background-color")) {
    return null; // CSS leak
  }

  // Truncate to ~200 chars at a sentence boundary
  if (paragraph.length > 250) {
    const truncated = paragraph.substring(0, 250);
    const lastDot = truncated.lastIndexOf(".");
    if (lastDot > 100) {
      paragraph = truncated.substring(0, lastDot + 1);
    } else {
      paragraph = truncated + "...";
    }
  }

  return paragraph;
}

function extractKeywords(content, title, sectionName) {
  const words = new Map();

  // Important sources: title, headings, bold text, code spans
  const sources = [title, sectionName];

  // Get all headings
  const headingRe = /^#{1,4}\s+(.+)/gm;
  let m;
  while ((m = headingRe.exec(content)) !== null) {
    sources.push(m[1].replace(/\[([^\]]+)\]\([^)]+\)/g, "$1"));
  }

  // Get bold text
  const boldRe = /\*\*([^*]+)\*\*/g;
  while ((m = boldRe.exec(content)) !== null) {
    sources.push(m[1]);
  }

  // Get code spans (likely API names)
  const codeRe = /`([^`]{2,40})`/g;
  while ((m = codeRe.exec(content)) !== null) {
    sources.push(m[1]);
  }

  // Tokenize and count
  const stopWords = new Set([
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
    "api", "md", "api-reference", "docs", "com", "wix", "https", "dev",
    "introduction", "learn", "more", "information", "page", "following",
    "provides", "contains", "section", "example", "file", "function",
    "note", "important", "tip", "return", "returns", "method"
  ]);

  for (const source of sources) {
    if (!source) continue;
    const tokens = source
      .toLowerCase()
      .replace(/[^a-z0-9\-_$]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length > 2 && !stopWords.has(t));
    for (const token of tokens) {
      words.set(token, (words.get(token) || 0) + 1);
    }
  }

  // Sort by frequency, take top 12
  return [...words.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([w]) => w);
}

function inferCategory(relativeDocsPath, content, headings) {
  const p = relativeDocsPath.toLowerCase();
  const c = content.toLowerCase();

  if (p.includes("article") || p.includes("tutorial") || p.includes("how-to") || p.includes("guide"))
    return "guide";
  if (p.includes("api") || p.includes("reference")) return "reference";
  if (p.includes("overview") || p.includes("introduction") || p.includes("about"))
    return "overview";
  if (headings.length > 10) return "reference";
  return "guide";
}

function inferDocKind(relativeDocsPath, content, title, headings, outgoingLinks) {
  const p = relativeDocsPath.toLowerCase();
  const t = title.toLowerCase();
  const numLinks = outgoingLinks.length;

  // Index pages: many outbound links, or file at directory boundary
  if (numLinks > 15 && (t.includes("overview") || headings.length > 5)) return "index";
  
  // Landing pages: section root files
  const parts = relativeDocsPath.split("/");
  const filename = parts[parts.length - 1];
  const parentDir = parts.length >= 2 ? parts[parts.length - 2] : "";
  if (filename.replace(".md", "") === parentDir || (parts.length === 2 && filename.endsWith(".md"))) {
    if (numLinks > 8) return "landing";
  }

  if (p.includes("api") && (p.includes("reference") || p.includes("apis/"))) return "api";
  if (t.includes("faq") || t.includes("frequently")) return "faq";
  if (p.includes("overview") || t.includes("overview") || t.includes("about")) return "overview";
  if (
    p.includes("introduction") ||
    t.includes("introduction") ||
    t.includes("concept")
  )
    return "concept";
  if (p.includes("tutorial") || t.includes("tutorial") || p.includes("how-to"))
    return "how-to";
  if (p.includes("reference") || p.includes("command")) return "reference";

  // Guess from content structure
  if (
    content.includes("```") &&
    (content.includes("Parameters") || content.includes("Returns") || content.includes("Syntax"))
  )
    return "api";

  return "concept";
}

function scoreImportance(doc) {
  let score = 3; // default mid

  // Boost for shallow depth (closer to root = more foundational)
  if (doc.depth <= 1) score += 1;
  if (doc.depth === 0) score += 1;

  // Boost for large files (likely comprehensive)
  if (doc.tokens_estimate > 5000) score += 1;
  if (doc.tokens_estimate > 15000) score += 1;

  // Boost for many outgoing links (index/hub pages)
  if (doc.outgoing_links.length > 10) score += 1;

  // Boost for key doc kinds
  if (doc.doc_kind === "landing" || doc.doc_kind === "index") score += 1;
  if (doc.doc_kind === "overview" && doc.depth <= 2) score += 1;

  // Penalize very small files
  if (doc.tokens_estimate < 100) score -= 1;
  if (doc.tokens_estimate < 50) score -= 1;

  // Clamp
  return Math.max(1, Math.min(5, score));
}

function buildSyntheticSummary(title, sectionName, headings, docKind) {
  const topicParts = [];
  if (sectionName) topicParts.push(sectionName);

  if (docKind === "api") {
    return `API reference for ${title} in the ${sectionName} section. Covers methods, properties, and usage.`;
  }
  if (docKind === "landing" || docKind === "index") {
    return `Index page for the ${title} area. Lists and links to sub-topics${headings.length > 0 ? ` including ${headings.slice(0, 3).join(", ")}` : ""}.`;
  }
  if (docKind === "overview") {
    return `Overview of ${title}. Provides high-level concepts and orientation.`;
  }
  if (headings.length > 0) {
    return `${title} — covers ${headings.slice(0, 4).join(", ")}.`;
  }
  return `Documentation about ${title} in the ${sectionName} area.`;
}

// ─── Main Processing ───────────────────────────────────────────────────────────

console.log("🔍 Scanning markdown files...\n");

const allFiles = walkDir(DOCS_DIR);
console.log(`  Total .md files found: ${allFiles.length}`);

// Parse manifest for supplemental URL data
let manifestMap = {};
try {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "manifest.json"), "utf-8"));
  for (const f of manifest.files || []) {
    // manifest paths are prefixed with "wix-docs/"
    const normalized = f.path.replace(/^wix-docs\//, "");
    manifestMap[normalized] = f;
  }
} catch {
  console.log("  ⚠ No manifest.json found, URLs reconstructed from paths.");
}

// Detect sections
const sectionSet = new Set();
for (const f of allFiles) {
  sectionSet.add(sectionFromPath(relPath(f)));
}
const sectionNames = [...sectionSet].sort();
console.log(`  Detected major sections: ${sectionNames.join(", ")}`);

// Process each file
const documents = [];
const anomalies = [];
const titleCounts = {};
const contentHashes = {};
const skipped = [];

for (const absFile of allFiles) {
  const relative = relPath(absFile);
  let content;
  try {
    content = fs.readFileSync(absFile, "utf-8");
  } catch (e) {
    skipped.push({ path: relative, reason: `Read error: ${e.message}` });
    continue;
  }

  if (content.trim().length === 0) {
    skipped.push({ path: relative, reason: "Empty file" });
    anomalies.push(`Empty: ${relative}`);
    continue;
  }

  const filename = path.basename(absFile);
  const section = sectionFromPath(relative);
  const title = extractTitle(content, filename, relative);
  const headings = extractHeadings(content);
  const outgoing = extractOutgoingLinks(content);
  const depth = folderDepth(relative);
  const charCount = content.length;
  const tokensEst = estimateTokens(charCount);
  const category = inferCategory(relative, content, headings);
  const docKind = inferDocKind(relative, content, title, headings, outgoing);

  let summary = extractSummary(content);
  if (!summary) {
    summary = buildSyntheticSummary(title, section, headings, docKind);
  }

  const keywords = extractKeywords(content, title, section);

  // Determine URL — prefer manifest, else reconstruct
  let url;
  if (manifestMap[relative] && manifestMap[relative].url) {
    url = manifestMap[relative].url;
  } else {
    url = toUrl(relative);
  }

  // Determine parent
  const parts = relative.split("/");
  let parent = null;
  if (parts.length > 2) {
    // Check if parent dir has an index file
    const parentDir = parts.slice(0, -1).join("/");
    const parentDirName = parts[parts.length - 2];
    const possibleParent = parentDir + ".md";
    if (fs.existsSync(path.join(ROOT_DIR, possibleParent))) {
      parent = possibleParent;
    }
  }

  const doc = {
    path: relative,
    url,
    title,
    section,
    category,
    doc_kind: docKind,
    summary,
    keywords,
    headings: headings.slice(0, 30),
    parent,
    related: [],
    outgoing_links: outgoing,
    depth,
    importance: 0,
    tokens_estimate: tokensEst,
  };

  doc.importance = scoreImportance(doc);
  documents.push(doc);

  // Track titles for duplicate detection
  if (!titleCounts[title]) titleCounts[title] = [];
  titleCounts[title].push(relative);

  // Track content hash for near-duplicate detection
  const hash = createHash("md5").update(content.substring(0, 2000)).digest("hex");
  if (!contentHashes[hash]) contentHashes[hash] = [];
  contentHashes[hash].push(relative);
}

// Report anomalies - duplicate titles
for (const [title, paths] of Object.entries(titleCounts)) {
  if (paths.length > 1) {
    anomalies.push(`Duplicate title "${title}": ${paths.join(", ")}`);
  }
}

console.log(`\n  Anomalies detected: ${anomalies.length}`);
for (const a of anomalies.slice(0, 15)) {
  console.log(`    - ${a}`);
}
if (anomalies.length > 15) console.log(`    ... and ${anomalies.length - 15} more`);

// ─── Build Related Docs ─────────────────────────────────────────────────────

// Build an index by section and keywords for efficient lookup
const sectionIndex = {};
for (const doc of documents) {
  if (!sectionIndex[doc.section]) sectionIndex[doc.section] = [];
  sectionIndex[doc.section].push(doc);
}

const keywordIndex = {};
for (const doc of documents) {
  for (const kw of doc.keywords) {
    if (!keywordIndex[kw]) keywordIndex[kw] = [];
    keywordIndex[kw].push(doc.path);
  }
}

for (const doc of documents) {
  const candidates = new Map();

  // Same section peers (weighted)
  for (const peer of sectionIndex[doc.section] || []) {
    if (peer.path === doc.path) continue;
    candidates.set(peer.path, (candidates.get(peer.path) || 0) + 1);
  }

  // Shared keyword peers (weighted by count)
  for (const kw of doc.keywords) {
    for (const p of keywordIndex[kw] || []) {
      if (p === doc.path) continue;
      candidates.set(p, (candidates.get(p) || 0) + 2);
    }
  }

  // Outgoing link targets
  for (const link of doc.outgoing_links) {
    if (link === doc.path) continue;
    candidates.set(link, (candidates.get(link) || 0) + 3);
  }

  // Sort by score and take top 8
  doc.related = [...candidates.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([p]) => p);
}

// ─── Detect Duplicates ──────────────────────────────────────────────────────

const duplicates = [];
for (const [hash, paths] of Object.entries(contentHashes)) {
  if (paths.length > 1) {
    // Pick canonical as the shorter path
    const sorted = [...paths].sort((a, b) => a.length - b.length);
    duplicates.push({
      canonical: sorted[0],
      others: sorted.slice(1),
    });
  }
}

// ─── Build Aliases ──────────────────────────────────────────────────────────

const aliases = {
  cms: ["content-management-system", "wix-data", "data-collections"],
  ecom: ["e-commerce", "wix-ecom", "online-store"],
  crm: ["customer-relationship-management", "contacts", "members"],
  seo: ["search-engine-optimization", "meta-tags"],
  sdk: ["javascript-sdk", "wix-sdk", "client-sdk"],
  velo: ["corvid", "wix-code", "wix-velo"],
  bookings: ["appointments", "scheduling", "calendar"],
  stores: ["wix-stores", "product-catalog", "inventory"],
};

// ─── Build Section Hierarchy ────────────────────────────────────────────────

const sectionTitles = {
  "api-reference": "API Reference",
  "build-apps": "Build Apps",
  "develop-websites": "Develop Websites (Velo)",
  "develop-websites-sdk": "Develop Websites (SDK)",
  sdk: "Wix JavaScript SDK",
  velo: "Velo",
  "wix-cli": "Wix CLI",
};

const sections = sectionNames.map((name) => {
  const docs = sectionIndex[name] || [];

  // Build subtopics from path segments
  const subtopicMap = {};
  for (const doc of docs) {
    const parts = doc.path.split("/");
    if (parts.length > 2) {
      const subtopicName = parts[2].replace(/\.md$/, "");
      if (!subtopicMap[subtopicName]) {
        subtopicMap[subtopicName] = {
          name: subtopicName,
          summary: "",
          docs: [],
        };
      }
      subtopicMap[subtopicName].docs.push(doc.path);
    }
  }

  // Generate subtopic summaries
  for (const st of Object.values(subtopicMap)) {
    const stDocs = documents.filter((d) => st.docs.includes(d.path));
    const topDoc = stDocs.sort((a, b) => b.importance - a.importance)[0];
    if (topDoc) {
      st.summary =
        topDoc.summary.length > 120
          ? topDoc.summary.substring(0, 120) + "..."
          : topDoc.summary;
    }
  }

  // Top docs (importance >= 4, max 5)
  const topDocs = docs
    .filter((d) => d.importance >= 4)
    .sort((a, b) => b.importance - a.importance)
    .slice(0, 5)
    .map((d) => ({ path: d.path, title: d.title, importance: d.importance }));

  // Section summary from root doc
  const rootDoc = docs.find(
    (d) => d.path === `docs/${name}.md` || d.depth === 1
  );
  const sectionSummary = rootDoc
    ? rootDoc.summary
    : `Documentation for the ${sectionTitles[name] || name} area.`;

  return {
    name,
    title: sectionTitles[name] || name.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
    summary:
      sectionSummary.length > 200
        ? sectionSummary.substring(0, 200) + "..."
        : sectionSummary,
    doc_count: docs.length,
    top_docs: topDocs,
    subtopics: Object.values(subtopicMap).sort((a, b) => b.docs.length - a.docs.length),
  };
});

// ─── Sort Documents ─────────────────────────────────────────────────────────

documents.sort((a, b) => {
  if (a.section !== b.section) return a.section.localeCompare(b.section);
  if (a.importance !== b.importance) return b.importance - a.importance;
  return a.path.localeCompare(b.path);
});

// ─── Stats ──────────────────────────────────────────────────────────────────

const indexDocs = documents.filter(
  (d) => d.doc_kind === "index" || d.doc_kind === "landing"
).length;
const leafDocs = documents.filter(
  (d) => d.doc_kind !== "index" && d.doc_kind !== "landing"
).length;

const stats = {
  total_files: documents.length,
  sections: sections.length,
  leaf_docs: leafDocs,
  index_docs: indexDocs,
};

// ─── Build knowledge-map.json ───────────────────────────────────────────────

const knowledgeMap = {
  project: "Wix Developer Docs",
  root_dir: ROOT_DIR,
  generated_at: new Date().toISOString(),
  stats,
  sections,
  documents,
  aliases,
  duplicates,
};

fs.writeFileSync(
  path.join(ROOT_DIR, "knowledge-map.json"),
  JSON.stringify(knowledgeMap, null, 2),
  "utf-8"
);
console.log(`\n✅ knowledge-map.json written`);

// ─── Build SUMMARY.md ──────────────────────────────────────────────────────

let md = "";

md += "# Wix Developer Docs — Knowledge Map\n\n";
md +=
  "A structured navigation map of the Wix developer documentation for fast AI-assisted retrieval.\n\n";

// Table of contents
md += "## Table of Contents\n\n";
for (const sec of sections) {
  const anchor = sec.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/-+$/, "");
  md += `- [${sec.title}](#${anchor}) (${sec.doc_count} docs)\n`;
}
md += "- [Core Docs](#core-docs)\n";
md += "- [Cross-Links](#cross-links)\n";
md += "\n---\n\n";

// Sections
for (const sec of sections) {
  md += `## ${sec.title}\n\n`;
  md += `${sec.summary}\n\n`;

  // Top important docs first
  const secDocs = documents
    .filter((d) => d.section === sec.name)
    .sort((a, b) => b.importance - a.importance);

  const shown = secDocs.slice(0, 20);
  for (const doc of shown) {
    const tags = [];
    if (doc.doc_kind !== "concept") tags.push(doc.doc_kind.toUpperCase());
    if (doc.category !== "guide") tags.push(doc.category);
    const tagStr = tags.length > 0 ? ` *(${tags.join(", ")})* ` : " ";
    md += `- [${doc.title}](${doc.path}) — ${doc.summary.substring(0, 120)}${doc.summary.length > 120 ? "..." : ""}${tagStr}\n`;
  }

  if (secDocs.length > 20) {
    md += `- *...and ${secDocs.length - 20} more docs in this section*\n`;
  }

  // Subtopics
  if (sec.subtopics.length > 0) {
    md += `\n### Subtopics\n\n`;
    for (const st of sec.subtopics.slice(0, 15)) {
      md += `- **${st.name.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())}** (${st.docs.length} docs)`;
      if (st.summary) md += ` — ${st.summary}`;
      md += "\n";
    }
    if (sec.subtopics.length > 15) {
      md += `- *...and ${sec.subtopics.length - 15} more subtopics*\n`;
    }
  }

  md += "\n---\n\n";
}

// Core Docs
md += "## Core Docs\n\n";
md +=
  "The most foundational documents across the entire knowledge base. Start here for orientation.\n\n";

const coreDocs = documents
  .filter((d) => d.importance >= 4)
  .sort((a, b) => b.importance - a.importance)
  .slice(0, 20);

for (const doc of coreDocs) {
  md += `- [${doc.title}](${doc.path}) — ${doc.summary.substring(0, 120)}${doc.summary.length > 120 ? "..." : ""} *(${doc.section}, ${doc.doc_kind})*\n`;
}

md += "\n---\n\n";

// Cross-Links
md += "## Cross-Links\n\n";
md +=
  "Useful relationships between docs across sections.\n\n";

// Build meaningful cross-links from related docs that cross sections
const crossLinks = [];
const seenCross = new Set();

for (const doc of documents) {
  for (const relPath of doc.related) {
    const relDoc = documents.find((d) => d.path === relPath);
    if (relDoc && relDoc.section !== doc.section) {
      const key = [doc.path, relDoc.path].sort().join("||");
      if (!seenCross.has(key) && doc.importance >= 3 && relDoc.importance >= 3) {
        seenCross.add(key);
        crossLinks.push({ from: doc, to: relDoc });
      }
    }
  }
}

// Take top 25 most interesting cross-links
const topCrossLinks = crossLinks
  .sort((a, b) => b.from.importance + b.to.importance - (a.from.importance + a.to.importance))
  .slice(0, 25);

for (const cl of topCrossLinks) {
  md += `- **${cl.from.title}** *(${cl.from.section})* ↔ **${cl.to.title}** *(${cl.to.section})*\n`;
}

md += "\n---\n\n";
md += `*Generated: ${new Date().toISOString()} | ${documents.length} documents | ${sections.length} sections*\n`;

fs.writeFileSync(path.join(ROOT_DIR, "SUMMARY.md"), md, "utf-8");
console.log(`✅ SUMMARY.md written`);

// ─── Final Report ───────────────────────────────────────────────────────────

console.log(`\n${"═".repeat(60)}`);
console.log(`📊 FINAL REPORT`);
console.log(`${"═".repeat(60)}`);
console.log(`  Total documents indexed: ${documents.length}`);
console.log(`  Total sections: ${sections.length}`);
console.log(`  Index/landing docs: ${indexDocs}`);
console.log(`  Leaf docs: ${leafDocs}`);
console.log(`  Duplicates detected: ${duplicates.length}`);

console.log(`\n  Top 10 most important docs:`);
const top10 = documents
  .sort((a, b) => b.importance - a.importance || b.tokens_estimate - a.tokens_estimate)
  .slice(0, 10);
for (let i = 0; i < top10.length; i++) {
  console.log(
    `    ${i + 1}. [${top10[i].importance}★] ${top10[i].title} — ${top10[i].path} (${top10[i].tokens_estimate} tokens)`
  );
}

if (skipped.length > 0) {
  console.log(`\n  Files skipped: ${skipped.length}`);
  for (const s of skipped) {
    console.log(`    - ${s.path}: ${s.reason}`);
  }
} else {
  console.log(`\n  Files skipped: 0`);
}

console.log(`\n${"═".repeat(60)}`);
console.log(`✨ Done! Files written to:`);
console.log(`   ${path.join(ROOT_DIR, "knowledge-map.json")}`);
console.log(`   ${path.join(ROOT_DIR, "SUMMARY.md")}`);
console.log(`${"═".repeat(60)}`);
