// Checks that every English document has a Korean version that matches it.
// Each document X.md has X.ko.md beside it, and the two versions must agree on:
//   - pair:     both files exist;
//   - top link: line 3 is "English | [한국어](X.ko.md)" in X.md and
//               "[English](X.md) | 한국어" in X.ko.md;
//   - links:    the Korean version links to the Korean version of a document
//               that has one, and the English version never links to a .ko.md;
//   - outline:  the same sequence of heading levels and the same number of
//               fenced code blocks.
//
// Purpose:    catch a Korean version that has fallen behind its English source.
// Parameters: none. Reads the Markdown files that git could commit (tracked, or
//             new and not ignored), except those under contracts/ (prompt
//             files) and third-party/ (license texts).
// Example:    node scripts/check-doc-pairs.mjs
//
// Exit code is 1 when any document fails, with one line per problem.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const KOREAN_SUFFIX = '.ko.md';
const EXCLUDED = [/^contracts\//, /(^|\/)third-party\//];

function listDocuments() {
  const output = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '*.md'],
    { encoding: 'utf8' },
  );
  return output
    .split('\0')
    .filter((file) => file && !EXCLUDED.some((pattern) => pattern.test(file)))
    .filter((file) => existsSync(file));
}

const isKorean = (file) => file.endsWith(KOREAN_SUFFIX);
const koreanOf = (file) => file.slice(0, -'.md'.length) + KOREAN_SUFFIX;
const englishOf = (file) => file.slice(0, -KOREAN_SUFFIX.length) + '.md';

// Lines outside fenced code blocks, with their 1-based numbers, and the count
// of fenced blocks.
function readOutline(file) {
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  const prose = [];
  const headings = [];
  let fence = null;
  let codeBlocks = 0;
  lines.forEach((line, index) => {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (
        fenceMatch &&
        fenceMatch[1][0] === fence[0] &&
        fenceMatch[1].length >= fence.length
      ) {
        fence = null;
      }
      return;
    }
    if (fenceMatch) {
      fence = fenceMatch[1];
      codeBlocks += 1;
      return;
    }
    prose.push({ number: index + 1, text: line });
    const heading = /^(#{1,6})\s/.exec(line);
    if (heading) headings.push(heading[1].length);
  });
  return { lines, prose, headings, codeBlocks };
}

// Relative link targets on a line: inline links and reference definitions,
// without the text inside code spans.
function linkTargets(text) {
  const withoutCode = text.replace(/`[^`]*`/g, '');
  const targets = [];
  for (const match of withoutCode.matchAll(
    /\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g,
  )) {
    targets.push(match[1]);
  }
  const definition = /^\s*\[[^\]]+\]:\s*<?(\S+?)>?(?:\s|$)/.exec(withoutCode);
  if (definition) targets.push(definition[1]);
  return targets.filter(
    (target) => !/^[a-z][a-z0-9+.-]*:/i.test(target) && !target.startsWith('#'),
  );
}

function checkLinks(file, outline, documents, problems) {
  const korean = isKorean(file);
  for (const { number, text } of outline.prose) {
    if (number === 3) continue; // the top link points to the other version on purpose
    for (const target of linkTargets(text)) {
      const targetPath = target.split('#')[0];
      if (!targetPath.endsWith('.md')) continue;
      const resolved = path.posix.normalize(
        path.posix.join(path.posix.dirname(file), targetPath),
      );
      if (korean && !isKorean(resolved) && documents.has(koreanOf(resolved))) {
        problems.push(
          `${file}:${number}: links to ${target}; use its Korean version`,
        );
      }
      if (!korean && isKorean(resolved)) {
        problems.push(
          `${file}:${number}: the English version links to ${target}`,
        );
      }
    }
  }
}

function checkPair(english, korean, outlines, problems) {
  const en = outlines.get(english);
  const ko = outlines.get(korean);
  const expectedEnglishTop = `English | [한국어](${path.posix.basename(korean)})`;
  const expectedKoreanTop = `[English](${path.posix.basename(english)}) | 한국어`;
  if (en.lines[2] !== expectedEnglishTop) {
    problems.push(`${english}:3: the top link must be "${expectedEnglishTop}"`);
  }
  if (ko.lines[2] !== expectedKoreanTop) {
    problems.push(`${korean}:3: the top link must be "${expectedKoreanTop}"`);
  }
  const describe = (level) =>
    level ? `a level ${level} heading` : 'no heading';
  const length = Math.max(en.headings.length, ko.headings.length);
  for (let index = 0; index < length; index += 1) {
    if (en.headings[index] !== ko.headings[index]) {
      problems.push(
        `${korean}: heading ${index + 1} is ${describe(ko.headings[index])}, ` +
          `but ${describe(en.headings[index])} in ${english} ` +
          `(${ko.headings.length} and ${en.headings.length} headings)`,
      );
      break;
    }
  }
  if (en.codeBlocks !== ko.codeBlocks) {
    problems.push(
      `${korean}: ${ko.codeBlocks} code blocks, but ${en.codeBlocks} in ${english}`,
    );
  }
}

const documents = new Set(listDocuments());
const outlines = new Map(
  [...documents].map((file) => [file, readOutline(file)]),
);
const problems = [];

for (const file of documents) {
  if (isKorean(file)) {
    if (!documents.has(englishOf(file)))
      problems.push(`${file}: no English version ${englishOf(file)}`);
  } else if (!documents.has(koreanOf(file))) {
    problems.push(`${file}: no Korean version ${koreanOf(file)}`);
  } else {
    checkPair(file, koreanOf(file), outlines, problems);
  }
  checkLinks(file, outlines.get(file), documents, problems);
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  console.error(
    `\n${problems.length} problem(s) in the English and Korean document pairs.`,
  );
  process.exit(1);
}
console.log(
  `${documents.size} documents: every English and Korean pair matches.`,
);
