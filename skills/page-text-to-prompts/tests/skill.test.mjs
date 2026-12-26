import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { countWords, countChars, rangeVerdict, shingles } from "../scripts/lib/text.mjs";
import { unitStatus, classifyUnits, segment } from "../scripts/lib/layers.mjs";
import { staticUnits, sourceKey, keyContains, pageFields } from "../scripts/lib/staticLayer.mjs";
import { runChecks, brandTerms } from "../scripts/lib/checks.mjs";
import { renderReport } from "../scripts/lib/report.mjs";
import { buildMarkdown, buildJson } from "../scripts/lib/outputs.mjs";
import { readPage } from "../scripts/lib/reading.mjs";
import { parseCompact, serializeCompact, draftCompact } from "../scripts/lib/compact.mjs";
import { generatePrompt } from "../scripts/lib/prompt.mjs";
import { buildBrief, guessType } from "../scripts/lib/draft.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (name) => readFileSync(join(here, "fixtures", name), "utf8");
const studioHtml = fixture("studio.html");
const analysis = () => JSON.parse(fixture("studio-analysis.json"));

async function studioPage() {
  const result = await readPage({ html: studioHtml, url: "https://studiora.example/" }, { render: false });
  assert.equal(result.ok, true);
  return result.page;
}

test("words are tokens with a letter or digit; separators are not words", () => {
  assert.equal(countWords("Щомісяця · Щороку"), 2);
  assert.equal(countWords("Учні записуються самі — ви ведете"), 5);
  assert.equal(countChars("  a   b  "), 3);
});

test("range verdicts allow 20% either side", () => {
  assert.equal(rangeVerdict(5, [4, 6]), "in");
  assert.equal(rangeVerdict(7, [4, 6]), "near");
  assert.equal(rangeVerdict(9, [4, 6]), "out");
});

test("shingles are runs of key tokens", () => {
  assert.deepEqual(shingles("One, two three four", 3), ["one two three", "two three four"]);
});

test("unit status follows the three layers", () => {
  assert.equal(unitStatus({ visible: true, inHtml: true, inA11y: true }), "ok");
  assert.equal(unitStatus({ visible: true, inHtml: false, inA11y: true }), "js_only");
  assert.equal(unitStatus({ visible: true, inHtml: true, inA11y: false }), "not_in_a11y");
  assert.equal(unitStatus({ visible: false, collapsed: "details" }), "collapsed");
  assert.equal(unitStatus({ visible: false, collapsed: null }), "hidden");
});

test("source matching ignores where spaces fall", () => {
  const key = sourceKey("<p>Hard rule<span>GetLoopLoop</span> does not replace</p>");
  assert.equal(keyContains(key, "Hard rule GetLoopLoop does not replace"), true);
  assert.equal(keyContains(key, "Something else"), false);
});

test("the fixture page cuts into its nine sections and drops header and footer", async () => {
  const page = await studioPage();
  assert.equal(page.blocks.length, 9);
  assert.deepEqual(page.excluded.map((e) => e.reason).sort(), ["header", "legal"]);
  const faq = page.blocks[7];
  assert.ok(faq.statusWords.collapsed > 0, "closed <details> answers are collapsed");
  const pricing = page.blocks[6];
  const groups = new Set(pricing.elements.map((e) => e.group).filter(Boolean));
  assert.equal(groups.size, 1, "the three plans are one group of cards");
});

test("page fields and brand terms come from the source", () => {
  const f = pageFields(studioHtml, "https://studiora.example/");
  assert.equal(f.og.siteName, "Studiora");
  assert.deepEqual(brandTerms({ page: f }), ["studiora"]);
});

test("the fixture analysis passes every check", async () => {
  const page = await studioPage();
  const checks = runChecks(analysis(), page);
  assert.equal(checks.ok, true, JSON.stringify(checks, null, 2));
});

test("overlap refuses six words copied from the page", async () => {
  const page = await studioPage();
  const a = analysis();
  a.blocks[0].role = "Your students book on their own while you teach, says the page";
  const { results } = runChecks(a, page);
  assert.equal(results.overlap.length, 1);
});

test("brand refuses the site's name", async () => {
  const page = await studioPage();
  const a = analysis();
  a.blocks[2].techniques.push("Пиши так, як Studiora.");
  assert.ok(runChecks(a, page).results.brand.length >= 1);
});

test("variables refuse an undeclared name and an unmarked fact", async () => {
  const page = await studioPage();
  const a = analysis();
  a.blocks[0].prompt += " {mystery}";
  a.variables.risk_remover.fact = false;
  const problems = runChecks(a, page).results.variables;
  assert.ok(problems.some((p) => p.includes("{mystery}")));
  assert.ok(problems.some((p) => p.includes("risk_remover")));
});

test("examples are measured, not refused: misses become warnings", async () => {
  const page = await studioPage();
  const a = analysis();
  a.blocks[0].example[1].text = "Коротко";
  const checks = runChecks(a, page);
  assert.equal(checks.ok, true);
  assert.ok(checks.warnings.some((p) => p.includes("p01 › h1")));
});

test("volume refuses a leaf without a character range", async () => {
  const page = await studioPage();
  const a = analysis();
  delete a.blocks[0].structure[0].chars;
  assert.ok(runChecks(a, page).results.volume.length >= 1);
});

test("blocks refuses a candidate used twice or never", async () => {
  const page = await studioPage();
  const a = analysis();
  a.blocks[1].source_blocks = ["b01"];
  const problems = runChecks(a, page).results.blocks;
  assert.ok(problems.some((p) => p.includes("used twice")));
  assert.ok(problems.some((p) => p.includes('"b02"')));
});

test("the report, markdown and json render from the fixture", async () => {
  const page = await studioPage();
  const a = analysis();
  const html = renderReport({ page, analysis: a, checks: runChecks(a, page) });
  assert.ok(html.startsWith("<!doctype html>"));
  assert.doesNotMatch(html, /class="(motanka|deco|corner)/, "no decorative art");
  assert.ok(html.includes("x.com/Looploopnow"));
  assert.ok(!/<script src=/.test(html), "no external scripts");
  assert.equal((html.match(/class="blk"/g) || []).length, 9);
  assert.ok(buildMarkdown({ page, analysis: a }).includes("```"));
  assert.equal(buildJson({ page, analysis: a }).blocks.length, 9);
});

test("the bundled reader carries no __name helper into the page scripts", () => {
  const dist = readFileSync(join(here, "..", "dist", "read.mjs"), "utf8");
  assert.equal(/__name\(/.test(dist), false, "keepNames must stay off in tools/build.mjs");
});

test("the English fixture analysis passes every check too", async () => {
  const page = await studioPage();
  const en = JSON.parse(fixture("studio-analysis.en.json"));
  const checks = runChecks(en, page);
  assert.equal(checks.ok, true, JSON.stringify(checks, null, 2));
});

test("the report carries both languages and opens in English", async () => {
  const page = await studioPage();
  const html = renderReport({ page, analysis: analysis(), checks: null });
  assert.match(html, /<html lang="en" data-lang="en">/);
  assert.ok(html.includes('data-set-lang="en"') && html.includes('data-set-lang="uk"'));
  assert.ok(html.includes('<span class="l-en">What to do first</span>'));
  assert.ok(html.includes('<span class="l-uk" lang="uk">Що зробити спершу</span>'));
  assert.ok(buildMarkdown({ page, analysis: analysis() }).includes("## Blocks and prompts"));
});

test("analysis.md parses into an analysis that passes every check", async () => {
  const page = await studioPage();
  for (const name of ["studio-analysis.en.md", "studio-analysis.uk.md"]) {
    const { analysis: a, problems } = parseCompact(fixture(name), page);
    assert.deepEqual(problems, []);
    assert.equal(a.blocks.length, 9);
    const checks = runChecks(a, page);
    assert.equal(checks.ok, true, name + JSON.stringify(checks.results));
  }
});

test("the short form round-trips through serialize and parse", async () => {
  const page = await studioPage();
  const a = parseCompact(fixture("studio-analysis.en.md"), page).analysis;
  const again = parseCompact(serializeCompact(a), page).analysis;
  assert.deepEqual(again.blocks.map((b) => b.structure), a.blocks.map((b) => b.structure));
});

test("a bad line is reported, not guessed", () => {
  const { problems } = parseCompact(["language: en", "", "## p01 hero | Hero | b01", "role: x", "- h1 | many | must | example", ""].join("\n"), null);
  assert.ok(problems.some((p) => p.includes("word range")));
});

test("prompts are assembled in English by default and in Ukrainian on request", async () => {
  const page = await studioPage();
  const a = parseCompact(fixture("studio-analysis.en.md"), page).analysis;
  const en = generatePrompt(a.blocks[0], a.language);
  assert.ok(en.startsWith("Write a hero block for {product}, aimed at {audience}. Write in English."));
  assert.ok(en.includes("Facts: use {risk_remover} only if provided."));
  const uk = generatePrompt(a.blocks[0], "uk");
  assert.ok(uk.startsWith("Напиши hero-блок для {product}"));
});

test("the brief carries word counts and the draft one header per candidate", async () => {
  const page = await studioPage();
  const brief = buildBrief(page);
  assert.match(brief, /- h1 \d+w: Your students book/);
  // 1.012: the words the brand check refuses, in the header, exactly as checks.mjs computes them
  const expected = `forbidden_brand_tokens: ${brandTerms(page).join(", ")} · and no run of 6 words from the page (overlap)`;
  assert.ok(brandTerms(page).length > 0);
  assert.ok(brief.split("\n").slice(0, 4).includes(expected), brief.split("\n").slice(0, 4).join("\n"));
  const draft = draftCompact(page, guessType);
  assert.equal((draft.match(/^## p\d\d /gm) || []).length, 9);
  assert.match(draft, /^language: en$/m);
  assert.ok(draft.includes("## p01 hero"));
});

test("a block of many short menu items is set aside as navigation", () => {
  const items = Array.from({ length: 20 }, (_, i) => ({ text: "Menu item " + String.fromCharCode(65 + i), type: "li", visible: true, collapsed: null, overlay: false, group: null, item: null, sec: 0 }));
  const units = classifyUnits([...items, { text: "A real heading", type: "h2", visible: true, collapsed: null, overlay: false, group: null, item: null, sec: 1 }, { text: "A paragraph with enough words to be content on its own page.", type: "p", visible: true, collapsed: null, overlay: false, group: null, item: null, sec: 1 }], { sourceKey: null, a11yKey: null });
  const { blocks, excluded } = segment(units, [{ tag: "div" }, { tag: "section" }]);
  assert.equal(excluded[0].reason, "navigation");
  assert.equal(blocks.length, 1);
});

test("derived character ranges stay out of the prompt and out of the score", async () => {
  const page = await studioPage();
  const a = parseCompact(fixture("studio-analysis.en.md"), page).analysis;
  const prompt = generatePrompt(a.blocks[0], "en");
  assert.equal(/characters/.test(prompt), false);
  assert.match(prompt, /- Eyebrow: 3–5 words; the main change/);
  assert.match(generatePrompt({ ...a.blocks[7], block_type: "faq" }, "en"), /^Write an FAQ block/);
});

test("the footer links to GLLmolfar with its own icon inline, utm parameters, both languages and no number", async () => {
  const page = await studioPage();
  const html = renderReport({ page, analysis: analysis(), checks: null });
  const href = "https://www.getlooploop.com/gllmolfar?utm_source=page-text-to-prompts&amp;utm_medium=skill-report&amp;utm_campaign=gllmolfar";
  const at = html.indexOf(`href="${href}"`);
  assert.ok(at > 0, "the GLLmolfar link");
  const a = html.slice(at, html.indexOf("</a>", at));
  assert.match(a, /<img class="gm-ico" src="data:image\/png;base64,iVBORw0KGgo[^"]+" alt="" width="16" height="16">/);
  for (const t of ["GLLmolfar", "crawl your whole site", "проскануйте весь сайт"]) assert.ok(a.includes(t), t);
  assert.doesNotMatch(a.replace(/<img[^>]*>/, "").replace(/^href="[^"]+"/, ""), /\d/, "no page count or price");
});

// ---------- 1.013: an article is cut at its headings ----------

const words = (n) => Array.from({ length: n }, (_, i) => ["garden", "tools", "want", "a", "dry", "shelf"][i % 6]).join(" ") + ".";
/** An article whose headings and paragraphs lie side by side, as most blog engines write them. */
function articleHtml({ sections = 9, paragraphs = 4, size = 35, heading = (t) => `<h2>${t}</h2>`, inside = () => "", before = "" } = {}) {
  const body = Array.from({ length: sections }, (_, i) => `${heading(`Step number ${i + 1} of the care`)}${`<p>${words(size)}</p>`.repeat(paragraphs)}${inside(i)}`).join("");
  return `<!doctype html><html lang="en"><head><title>Garden tools</title></head><body><header><nav><a href="/a">Home</a><a href="/b">Blog</a></nav></header><main><article><h1>How to keep garden tools for years</h1><p>${words(30)}</p>${before}${body}</article></main><footer><p>© 2026 Garden</p></footer></body></html>`;
}
const cut = async (html) => (await readPage({ html, url: "https://garden.example/" }, { render: false })).page;

test("an article with nine sections is an opening and nine blocks, not one block per paragraph", async () => {
  const plain = await cut(articleHtml());
  assert.equal(plain.blocks.length, 10);
  assert.equal(plain.blocks[0].elements[0].type, "h1");
  for (const b of plain.blocks.slice(1)) {
    assert.equal(b.elements[0].type, "h2");
    assert.equal(b.elements.length, 5);
  }
  const rich = await cut(
    articleHtml({
      heading: (t) => `<div class="mw-heading"><h2>${t}</h2></div>`,
      before: '<ul><li><a href="#1">Clean</a></li><li><a href="#2">Dry</a></li></ul>',
      inside: (i) => `<h3>A detail</h3><p>${words(12)}</p><ul><li>${words(4)}</li></ul><div><table><tr><td>Oil</td><td>Weekly rub</td></tr></table></div><blockquote>${words(9 + i)}</blockquote>`,
    }),
  );
  assert.equal(rich.blocks.length, 10);
  assert.ok(rich.blocks[1].elements.some((e) => e.text === "Weekly rub"), "the wrapped table stays in its section");
});

test("no text of an article is lost and its order is kept", async () => {
  const page = await cut(articleHtml({ paragraphs: 2, inside: (i) => `<p>Mark ${i} closes this part of the text here.</p>` }));
  const all = page.blocks.flatMap((b) => b.elements.map((e) => e.text)).join(" ");
  let at = -1;
  for (let i = 0; i < 9; i += 1) {
    const next = all.indexOf(`Mark ${i} closes`);
    assert.ok(next > at, `part ${i}`);
    at = next;
  }
});

test("a section is cut only when it is truly long, and then at its subheadings", async () => {
  const sub = (n, size) => Array.from({ length: n }, (_, i) => `<h3>Part ${i + 1}</h3><p>${words(size)}</p>`).join("");
  const whole = await cut(articleHtml({ sections: 2, paragraphs: 1, inside: () => sub(6, 200) }));
  assert.equal(whole.blocks.length, 3);
  const long = await cut(articleHtml({ sections: 2, paragraphs: 1, inside: () => sub(6, 500) }));
  assert.equal(long.blocks.length, 7);
  assert.ok(long.blocks.slice(1).every((b) => b.words <= 1500));
  assert.ok(long.blocks[2].evidence.includes("long section, cut at its subheadings"));
});

test("sections that are containers of their own are cut as before", async () => {
  const html = `<!doctype html><html lang="en"><body><main><section><h1>${words(6)}</h1><p>${words(20)}</p></section><section><h2>One</h2><p>${words(20)}</p></section><div><p>${words(20)}</p></div><section><h2>Two</h2><p>${words(20)}</p></section></main></body></html>`;
  assert.equal((await cut(html)).blocks.length, 4);
});

test("a page.json and an analysis saved by 1.012 still build", async () => {
  // What 1.012 stored for an article: a candidate per paragraph, no mark of running text.
  const page = JSON.parse(JSON.stringify(await studioPage()));
  page.tool.version = "1.012";
  const extra = { ...page.blocks[8], id: "b10", evidence: ["container <p>"], elements: [{ type: "p", text: "A paragraph on its own.", words: 5, chars: 23, group: null, item: null, status: "ok" }], words: 5 };
  page.blocks.push(extra);
  const { analysis: a, problems } = parseCompact(fixture("studio-analysis.en.md").replace(/\| b09$/m, "| b09 b10"), page);
  assert.deepEqual(problems, []);
  assert.equal(runChecks(a, page).ok, true);
  assert.ok(renderReport({ page, analysis: a, checks: null }).includes("b09 + b10"));
});

test("no file the skill writes, and no refusal, carries a local path", () => {
  const dir = mkdtempSync(join(tmpdir(), "folder-of-somebody-"));
  try {
    copyFileSync(join(here, "fixtures", "studio.html"), join(dir, "saved.html"));
    const run = (script, ...args) => spawnSync(process.execPath, [join(here, "..", "scripts", script), ...args], { encoding: "utf8" });
    assert.equal(run("read.mjs", "--file", join(dir, "saved.html"), "--out", join(dir, "page.json")).status, 0);
    writeFileSync(join(dir, "analysis.md"), fixture("studio-analysis.en.md"));
    const built = run("build.mjs", join(dir, "page.json"), join(dir, "analysis.md"), "--html", join(dir, "report.html"), "--md", join(dir, "p.md"), "--json", join(dir, "p.json"));
    assert.equal(built.status, 0, built.stdout);
    const names = readdirSync(dir);
    assert.ok(names.length >= 6);
    for (const name of names) {
      const text = readFileSync(join(dir, name), "utf8");
      for (const secret of ["folder-of-somebody", homedir(), homedir().replace(/\\/g, "/"), "file://"]) assert.ok(!text.includes(secret), `${name}: ${secret}`);
    }
    writeFileSync(join(dir, "analysis.md"), "nonsense");
    const refused = run("build.mjs", join(dir, "page.json"), join(dir, "analysis.md"));
    assert.equal(refused.status, 2);
    assert.ok(!refused.stdout.includes("folder-of-somebody"), refused.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the report gives the result first and the method folded at the end", async () => {
  const html = renderReport({ page: await studioPage(), analysis: analysis(), checks: null });
  const order = ['class="sum"', "What to do first", "Page skeleton", 'class="blk"', "Who sees what", "Page profile", ">Variables<", ">Method<", '<footer class="foot">'].map((s) => html.indexOf(s, html.indexOf("<body>")));
  assert.ok(order.every((x) => x > 0), order.join());
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.doesNotMatch(html, /<details class="panel fold"[^>]* open/);
  assert.doesNotMatch(html, /font-weight:[789]\d\d|font:[789]\d\d /);
  assert.match(html, /prefers-color-scheme:dark/);
});
