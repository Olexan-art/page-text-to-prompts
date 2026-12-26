// The three layers compared, and the page cut into candidate blocks.
// Pure: everything here works on the plain objects the collectors return, so it is testable without a browser.

import { countChars, countWords } from "./text.mjs";
import { compactKey, keyContains } from "./staticLayer.mjs";

export const STATUSES = ["ok", "js_only", "collapsed", "not_in_a11y"];
export const MERGE_BELOW_WORDS = 8;
export const SAMPLE_LIMIT = 8;
/** A section under one heading stays whole up to here; a longer one is cut at its subheadings. */
export const LONG_SECTION_WORDS = 1500;

/**
 * The status of one unit. `inHtml` and `inA11y` are booleans, or null when that layer was not read.
 * ok | js_only | collapsed | not_in_a11y | hidden
 */
export function unitStatus({ visible, collapsed, inHtml, inA11y }) {
  if (!visible) return collapsed ? "collapsed" : "hidden";
  if (inHtml === false) return "js_only";
  if (inA11y === false) return "not_in_a11y";
  return "ok";
}

const isHeading = (u) => /^h[1-6]$/.test(u.type);
const isNumberish = (u) => /\d/.test(u.text) && countWords(u.text) <= 5;

/** Attach status, words and chars to every unit. */
export function classifyUnits(units, { sourceKey, a11yKey }) {
  return units.map((u) => {
    const inHtml = sourceKey == null ? null : keyContains(sourceKey, u.text);
    const inA11y = a11yKey == null ? null : keyContains(a11yKey, u.text);
    return { ...u, words: countWords(u.text), chars: countChars(u.text), inHtml, inA11y, status: unitStatus({ ...u, inHtml, inA11y }) };
  });
}

const LANDMARK_EXCLUDE = { nav: "navigation", navigation: "navigation" };
const COOKIE = /cookie|consent|gdpr|файли cookie|кукі/i;
const LEGAL = /©|copyright|all rights reserved|усі права захищено|всі права захищені/i;

function sectionEvidence(section) {
  if (!section) return [];
  const out = [];
  if (section.role) out.push(`role:${section.role}`);
  if (section.label) out.push(`region "${section.label}"`);
  if (["section", "article", "header", "footer", "aside", "nav", "main", "form"].includes(section.tag)) out.push(`<${section.tag}>`);
  else out.push(`container <${section.tag}>`);
  if (section.fullWidth) out.push("full-width container");
  return out;
}

// Elements of running text. When they lie side by side in the page's main container (an article, a
// post, a help page), each is a container of its own, and only the headings say what belongs together.
const FLOW_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "p", "ul", "ol", "dl", "blockquote", "figure", "table", "pre", "details", "a", "button", "span", "small", "strong", "em", "code"]);
// Containers that may lie between them: a wrapped table, a wrapped picture, a card grid.
const LOOSE_TAGS = new Set(["div", "center", "picture"]);
const level = (u) => (isHeading(u) ? Number(u.type[1]) : 9);
const wordsOf = (list) => list.reduce((n, u) => n + u.words, 0);
const mostlyShortLinks = (list) => {
  const links = list.filter((u) => u.type === "link");
  const words = wordsOf(list);
  return words > 0 && links.length > 1 && wordsOf(links) / words > 0.7 && wordsOf(links) / links.length <= 4;
};

/** Neighbouring containers of running text joined into one run each; the others pass through. */
function joinFlow(groups) {
  const out = [];
  let run = null;
  for (const group of groups) {
    const { section, elements } = group;
    const alone = elements.every((u) => u.overlay) || mostlyShortLinks(elements);
    const flow = Boolean(section) && (section.spine || FLOW_TAGS.has(section.tag) || (LOOSE_TAGS.has(section.tag) && elements.every(isHeading)));
    if (alone && (flow || LOOSE_TAGS.has(section?.tag))) {
      out.push(group); // a contents list or an overlay between two paragraphs does not end the run
      continue;
    }
    const sameSide = run && run.section.inMain === section?.inMain;
    // A loose container belongs to the heading above it, unless it brings one of the same rank.
    const joins = sameSide && LOOSE_TAGS.has(section?.tag) && run.heading < Math.min(...elements.map(level));
    if (flow || joins) {
      if (!sameSide) out.push((run = { section, elements: [], flow: true, heading: 9 }));
      run.elements.push(...elements);
      const last = elements.filter(isHeading).pop();
      if (flow && last) run.heading = level(last);
    } else {
      run = null;
      out.push(group);
    }
  }
  return out;
}

/** A run cut at its headings: h2, or the first level used twice when there is no h2. */
function cutAtHeadings(elements) {
  const count = (n) => elements.filter((u) => level(u) === n).length;
  const cut = count(2) ? 2 : [1, 3, 4, 5, 6].find((n) => count(n) >= 2);
  if (!cut) return [elements];
  const parts = [];
  let current = [];
  for (const u of elements) {
    if (level(u) <= cut && current.some((x) => !isHeading(x) || level(x) <= cut)) {
      parts.push(current);
      current = [];
    }
    current.push(u);
  }
  parts.push(current);
  return parts;
}

/** A section past LONG_SECTION_WORDS cut at its own subheadings, into as few parts as fit. */
function cutLong(elements) {
  if (wordsOf(elements) <= LONG_SECTION_WORDS) return [elements];
  const sub = [3, 4, 5, 6].find((n) => elements.filter((u) => level(u) === n).length >= 2);
  if (!sub) return [elements];
  const parts = [[]];
  let piece = [];
  const place = () => {
    const last = parts[parts.length - 1];
    if (last.length && wordsOf(last) + wordsOf(piece) > LONG_SECTION_WORDS) parts.push(piece);
    else last.push(...piece);
    piece = [];
  };
  for (const u of elements) {
    if (level(u) <= sub && piece.length) place();
    piece.push(u);
  }
  place();
  return parts;
}

/**
 * Cut the classified units into candidate blocks.
 * Returns { blocks, excluded }; blocks carry id, evidence, elements; excluded carries reason and a sample.
 */
export function segment(units, sections) {
  const included = units.filter((u) => u.status !== "hidden");
  // 1. By section container.
  const bySection = new Map();
  for (const u of included) {
    if (!bySection.has(u.sec)) bySection.set(u.sec, []);
    bySection.get(u.sec).push(u);
  }
  let raw = [];
  const groups = [...bySection].map(([sec, elements]) => ({ section: sections[sec], elements }));
  for (const { section, elements: list, flow } of joinFlow(groups)) {
    if (flow) {
      for (const part of cutAtHeadings(list)) {
        const pieces = cutLong(part);
        for (const elements of pieces) raw.push({ section, elements, flow, long: pieces.length > 1 });
      }
      continue;
    }
    // 2. Split at h2 when a section holds two or more.
    const h2s = list.filter((u) => u.type === "h2").length;
    if (h2s >= 2) {
      let current = [];
      for (const u of list) {
        if (u.type === "h2" && current.some((x) => x.type === "h2" || countWords(x.text) >= MERGE_BELOW_WORDS)) {
          raw.push({ section, elements: current, split: true });
          current = [];
        }
        current.push(u);
      }
      if (current.length) raw.push({ section, elements: current, split: true });
    } else {
      raw.push({ section, elements: list, split: false });
    }
  }

  // 3. Exclusions: overlays, navigation, cookie banners, copyright lines.
  const excluded = [];
  const kept = [];
  for (const block of raw) {
    const words = block.elements.reduce((n, u) => n + u.words, 0);
    const links = block.elements.filter((u) => u.type === "link");
    const linkWords = links.reduce((n, u) => n + u.words, 0);
    // A menu is many short links; a row of card links is long ones and is content.
    const shortLinks = links.length > 0 && linkWords / links.length <= 4;
    const text = block.elements.map((u) => u.text).join(" ");
    const sample = text.slice(0, 120);
    const tagReason = LANDMARK_EXCLUDE[block.section?.tag] || LANDMARK_EXCLUDE[block.section?.role];
    let reason = null;
    if (block.elements.every((u) => u.overlay)) reason = COOKIE.test(text) ? "cookie_banner" : "overlay";
    else if (tagReason) reason = tagReason;
    else if (words > 0 && linkWords / words > 0.7 && shortLinks) reason = "navigation";
    // A mega-menu or a link footer: many short items (list entries, buttons, labels) and little else.
    else if (!block.flow && block.elements.length >= 15 && words > 0 && block.elements.filter((u) => u.words <= 4 && !/\d/.test(u.text) && !/^h[12]$/.test(u.type)).reduce((n, u) => n + u.words, 0) / words >= 0.7) reason = "navigation";
    else if (words < 30 && LEGAL.test(text) && !block.elements.some(isHeading)) reason = "legal";
    else if ((block.section?.tag === "footer" || block.section?.role === "contentinfo") && !block.elements.some((u) => u.type === "h2" || u.type === "button")) reason = "footer";
    else if ((block.section?.tag === "header" || block.section?.role === "banner") && !block.section?.inMain && !block.elements.some((u) => u.type === "h1" || u.type === "button")) reason = "header";
    if (reason) excluded.push({ reason, words, elements: block.elements.length, sample });
    else kept.push({ ...block, elements: block.elements.filter((u) => !u.overlay), overlays: block.elements.filter((u) => u.overlay) });
  }
  for (const block of kept) {
    if (block.overlays.length) {
      const text = block.overlays.map((u) => u.text).join(" ");
      excluded.push({ reason: COOKIE.test(text) ? "cookie_banner" : "overlay", words: block.overlays.reduce((n, u) => n + u.words, 0), elements: block.overlays.length, sample: text.slice(0, 120) });
    }
  }

  // 4. Merge small candidates: an eyebrow joins the block below, anything else the block above.
  const blocks = kept.filter((b) => b.elements.length);
  for (let i = 0; i < blocks.length; i += 1) {
    const b = blocks[i];
    const words = b.elements.reduce((n, u) => n + u.words, 0);
    const protectedBlock = b.elements.some((u) => u.type === "button") || (b.elements.length >= 2 && b.elements.every(isNumberish));
    if (words >= MERGE_BELOW_WORDS || protectedBlock || blocks.length === 1) continue;
    const next = blocks[i + 1];
    const prev = blocks[i - 1];
    const intoNext = next && isHeading(next.elements[0]) && !b.elements.some(isHeading);
    const target = intoNext ? next : prev || next;
    if (!target) continue;
    if (target === next) target.elements = [...b.elements, ...target.elements];
    else target.elements = [...target.elements, ...b.elements];
    target.merged = (target.merged || 0) + 1;
    blocks.splice(i, 1);
    i -= 1;
  }

  const out = blocks.map((b, i) => {
    const evidence = b.flow ? ["running text under one heading"] : sectionEvidence(b.section);
    if (b.long) evidence.push("long section, cut at its subheadings");
    if (b.split) evidence.push("h2 split");
    if (b.merged) evidence.push(`${b.merged} small candidate(s) merged in`);
    const statusWords = Object.fromEntries(STATUSES.map((s) => [s, 0]));
    for (const u of b.elements) statusWords[u.status] += u.words;
    return {
      id: `b${String(i + 1).padStart(2, "0")}`,
      evidence,
      words: b.elements.reduce((n, u) => n + u.words, 0),
      statusWords,
      elements: b.elements.map((u) => ({
        type: u.type,
        text: u.text,
        words: u.words,
        chars: u.chars,
        group: u.group,
        item: u.item,
        status: u.status,
      })),
    };
  });
  return { blocks: out, excluded };
}

/** The visibility summary over the blocks, plus what never reached them. */
export function visibilitySummary(units, blocks, a11yOnly) {
  const words = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const b of blocks) for (const e of b.elements) words[e.status] += e.words;
  const total = STATUSES.reduce((n, s) => n + words[s], 0);
  const hidden = units.filter((u) => u.status === "hidden");
  return {
    words,
    totalWords: total,
    jsOnlyShare: total ? words.js_only / total : 0,
    collapsedShare: total ? words.collapsed / total : 0,
    hidden: { count: hidden.length, samples: hidden.slice(0, SAMPLE_LIMIT).map((u) => u.text.slice(0, 100)) },
    a11yOnly: { count: a11yOnly.length, samples: a11yOnly.slice(0, SAMPLE_LIMIT) },
  };
}

/** Names from the accessibility tree that no visible or collapsed unit carries: aria-labels and screen-reader text. */
export function a11yOnlyNames(a11yNames, units) {
  const seen = units.filter((u) => u.status !== "hidden").map((u) => compactKey(u.text)).join("");
  const out = [];
  const dedupe = new Set();
  for (const name of a11yNames) {
    const k = compactKey(name);
    if (countWords(name) < 2 || dedupe.has(k) || seen.includes(k)) continue;
    dedupe.add(k);
    out.push(name.slice(0, 100));
  }
  return out;
}
