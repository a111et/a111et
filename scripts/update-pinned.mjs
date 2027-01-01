import fs from 'node:fs';
import path from 'node:path';

const USERNAME = process.env.GITHUB_USERNAME || 'a111et';
const TOKEN = process.env.GITHUB_TOKEN || '';
const FALLBACK_REPOS = ['context-yt-dlp', 'ublock-yt'];

const OUTPUT_DIR = path.join(process.cwd(), 'assets', 'pinned');
const README_PATH = path.join(process.cwd(), 'README.md');
const START_MARKER = '<!-- PINNED:START -->';
const END_MARKER = '<!-- PINNED:END -->';

const LANGUAGE_COLORS = {
  JavaScript: '#f1e05a',
  TypeScript: '#3178c6',
  Python: '#3572A5',
  HTML: '#e34c26',
  CSS: '#563d7c',
  SCSS: '#c6538c',
  Shell: '#89e051',
  PowerShell: '#012456',
  Batchfile: '#C1F12E',
  AutoHotkey: '#6594b9',
  Go: '#00ADD8',
  Rust: '#dea584',
  C: '#555555',
  'C++': '#f34b7d',
  'C#': '#178600',
  Java: '#b07219',
  Kotlin: '#A97BFF',
  Swift: '#F05138',
  Ruby: '#701516',
  PHP: '#4F5D95',
  Vue: '#41b883',
  Svelte: '#ff3e00',
  Lua: '#000080',
  Dart: '#00B4AB',
  Dockerfile: '#384d54',
  Makefile: '#427819',
  Jupyter: '#DA5B0B',
  'Jupyter Notebook': '#DA5B0B',
};

const FONT_FAMILY =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans', Helvetica, Arial, sans-serif, 'Apple Color Emoji', 'Segoe UI Emoji'";

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatNumber(num) {
  const n = Number(num) || 0;
  if (n >= 1000) {
    return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  }
  return String(n);
}

function estimateTextWidth(text, fontSize = 12, isBold = false) {
  let width = 0;
  for (const ch of String(text)) {
    if (ch === ' ') width += 0.28;
    else if (/[ilIjtfr.,:;!|']/.test(ch)) width += 0.3;
    else if (/[mwMWЖШЩЮФМжшщюфЫы]/.test(ch)) width += 0.85;
    else if (/[А-ЯЁ]/.test(ch)) width += 0.72;
    else if (/[а-яё]/.test(ch)) width += 0.58;
    else if (/[A-Z]/.test(ch)) width += 0.68;
    else if (/[0-9]/.test(ch)) width += 0.56;
    else width += 0.54;
  }
  return width * fontSize * (isBold ? 1.06 : 1);
}

function truncateToWidth(text, maxWidth, fontSize = 12, isBold = false) {
  const ellipsis = '…';
  if (estimateTextWidth(text, fontSize, isBold) <= maxWidth) return text;
  let result = '';
  for (const ch of text) {
    if (estimateTextWidth(result + ch + ellipsis, fontSize, isBold) > maxWidth) {
      return result.trimEnd() + ellipsis;
    }
    result += ch;
  }
  return result;
}

function wrapText(text, maxWidth, maxLines = 2, fontSize = 12) {
  const clean = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return [];

  const words = clean.split(' ');
  const lines = [];
  let current = '';

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const candidate = current ? `${current} ${word}` : word;

    if (estimateTextWidth(candidate, fontSize) <= maxWidth) {
      current = candidate;
      continue;
    }

    if (current) {
      lines.push(current);
      if (lines.length === maxLines) {
        lines[maxLines - 1] = truncateToWidth(
          `${lines[maxLines - 1]} ${word}`,
          maxWidth,
          fontSize
        );
        return lines;
      }
      current = word;
    } else {
      lines.push(truncateToWidth(word, maxWidth, fontSize));
      if (lines.length === maxLines) return lines;
      current = '';
    }
  }

  if (current) {
    if (lines.length < maxLines) {
      lines.push(current);
    } else {
      lines[maxLines - 1] = truncateToWidth(
        `${lines[maxLines - 1]} ${current}`,
        maxWidth,
        fontSize
      );
    }
  }

  return lines;
}

async function fetchPinnedViaGraphQL() {
  if (!TOKEN) {
    throw new Error('GITHUB_TOKEN не задан, переход на REST fallback.');
  }

  const query = `
    query ($login: String!) {
      user(login: $login) {
        pinnedItems(first: 6, types: REPOSITORY) {
          nodes {
            ... on Repository {
              name
              description
              url
              stargazerCount
              isPrivate
              isArchived
              primaryLanguage {
                name
                color
              }
            }
          }
        }
      }
    }
  `;

  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
      'User-Agent': `${USERNAME}-pinned-updater`,
    },
    body: JSON.stringify({ query, variables: { login: USERNAME } }),
  });

  if (!res.ok) {
    throw new Error(`GraphQL HTTP ${res.status}: ${await res.text()}`);
  }

  const json = await res.json();
  if (json.errors?.length) {
    throw new Error(`GraphQL errors: ${JSON.stringify(json.errors)}`);
  }

  const nodes = (json.data?.user?.pinnedItems?.nodes || []).filter(
    (repo) => repo && repo.name && !repo.isPrivate
  );

  if (!nodes.length) {
    throw new Error('pinnedItems вернул пустой список.');
  }

  return nodes.map((repo) => ({
    name: repo.name,
    description: repo.description || '',
    url: repo.url,
    stargazerCount: repo.stargazerCount ?? 0,
    isArchived: Boolean(repo.isArchived),
    language: repo.primaryLanguage?.name || null,
    languageColor:
      repo.primaryLanguage?.color ||
      (repo.primaryLanguage?.name
        ? LANGUAGE_COLORS[repo.primaryLanguage.name] || '#8b949e'
        : null),
  }));
}

async function fetchReposViaREST(repoNames) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': `${USERNAME}-pinned-updater`,
  };
  if (TOKEN) {
    headers.Authorization = `Bearer ${TOKEN}`;
  }

  const results = [];
  for (const repoName of repoNames) {
    const res = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(USERNAME)}/${encodeURIComponent(repoName)}`,
      { headers }
    );

    if (!res.ok) {
      throw new Error(`REST HTTP ${res.status} для ${USERNAME}/${repoName}`);
    }

    const repo = await res.json();
    results.push({
      name: repo.name,
      description: repo.description || '',
      url: repo.html_url,
      stargazerCount: repo.stargazers_count ?? 0,
      isArchived: Boolean(repo.archived),
      language: repo.language || null,
      languageColor: repo.language
        ? LANGUAGE_COLORS[repo.language] || '#8b949e'
        : null,
    });
  }

  return results;
}

function generateCardSvg(repo) {
  const cardWidth = 420;
  const cardHeight = 132;
  const paddingX = 16;

  const badgeLabel = repo.isArchived ? 'Public archive' : 'Public';
  const badgeFontSize = 11;
  const badgeWidth = Math.ceil(estimateTextWidth(badgeLabel, badgeFontSize)) + 14;
  const badgeHeight = 18;

  const nameX = paddingX + 22;
  const maxNameWidth = cardWidth - nameX - paddingX - badgeWidth - 10;
  const displayName = truncateToWidth(repo.name, maxNameWidth, 14, true);
  const nameWidth = estimateTextWidth(displayName, 14, true);
  const badgeX = Math.min(
    Math.ceil(nameX + nameWidth + 10),
    cardWidth - paddingX - badgeWidth
  );

  const descMaxWidth = cardWidth - paddingX * 2;
  const descLines = wrapText(repo.description, descMaxWidth, 2, 12);

  const descSvg = descLines
    .map(
      (line, idx) =>
        `<text x="${paddingX}" y="${58 + idx * 18}" fill="#8b949e" font-family="${FONT_FAMILY}" font-size="12">${escapeXml(line)}</text>`
    )
    .join('\n  ');

  const metaY = cardHeight - 20;
  let metaSvg = '';
  let starX = paddingX;

  if (repo.language) {
    const langColor = repo.languageColor || '#8b949e';
    const langTextX = paddingX + 16;
    const langWidth = estimateTextWidth(repo.language, 12);
    starX = Math.ceil(langTextX + langWidth + 18);

    metaSvg += `
  <circle cx="${paddingX + 6}" cy="${metaY - 4}" r="6" fill="${escapeXml(langColor)}" />
  <text x="${langTextX}" y="${metaY}" fill="#8b949e" font-family="${FONT_FAMILY}" font-size="12">${escapeXml(repo.language)}</text>`;
  }

  const starsText = formatNumber(repo.stargazerCount);
  metaSvg += `
  <g transform="translate(${starX}, ${metaY - 12})">
    <path fill="#8b949e" fill-rule="evenodd" d="M8 .25a.75.75 0 0 1 .673.418l1.882 3.815 4.21.612a.75.75 0 0 1 .416 1.279l-3.046 2.97.719 4.192a.751.751 0 0 1-1.088.791L8 12.347l-3.766 1.98a.75.75 0 0 1-1.088-.79l.72-4.194L.818 6.374a.75.75 0 0 1 .416-1.28l4.21-.611L7.327.668A.75.75 0 0 1 8 .25Zm0 2.445L6.615 5.5a.75.75 0 0 1-.564.41l-3.097.45 2.24 2.184a.75.75 0 0 1 .216.664l-.528 3.084 2.769-1.456a.75.75 0 0 1 .698 0l2.77 1.456-.53-3.084a.75.75 0 0 1 .216-.664l2.24-2.183-3.096-.45a.75.75 0 0 1-.564-.41L8 2.694Z" transform="scale(0.875)"/>
  </g>
  <text x="${starX + 18}" y="${metaY}" fill="#8b949e" font-family="${FONT_FAMILY}" font-size="12">${escapeXml(starsText)}</text>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${cardWidth}" height="${cardHeight}" viewBox="0 0 ${cardWidth} ${cardHeight}" role="img" aria-label="${escapeXml(repo.name)}">
  <rect x="0.5" y="0.5" width="${cardWidth - 1}" height="${cardHeight - 1}" rx="6" fill="#0d1117" stroke="#30363d" stroke-width="1" />

  <g transform="translate(${paddingX}, 19)">
    <path fill="#8b949e" fill-rule="evenodd" d="M2 2.5A2.5 2.5 0 0 1 4.5 0h8.75a.75.75 0 0 1 .75.75v12.5a.75.75 0 0 1-.75.75h-2.5a.75.75 0 0 1 0-1.5h1.75v-2h-8a1 1 0 0 0-.714 1.7.75.75 0 1 1-1.072 1.05A2.495 2.495 0 0 1 2 11.5Zm10.5-1h-8a1 1 0 0 0-1 1v6.708A2.486 2.486 0 0 1 4.5 9h8ZM5 12.25a.25.25 0 0 1 .25-.25h3.5a.25.25 0 0 1 .25.25v3.25a.25.25 0 0 1-.4.2l-1.45-1.087a.249.249 0 0 0-.3 0L5.4 15.7a.25.25 0 0 1-.4-.2Z"/>
  </g>

  <text x="${nameX}" y="32" fill="#58a6ff" font-family="${FONT_FAMILY}" font-size="14" font-weight="600">${escapeXml(displayName)}</text>

  <rect x="${badgeX}" y="18" width="${badgeWidth}" height="${badgeHeight}" rx="9" fill="none" stroke="#30363d" stroke-width="1" />
  <text x="${badgeX + badgeWidth / 2}" y="31" text-anchor="middle" fill="#8b949e" font-family="${FONT_FAMILY}" font-size="${badgeFontSize}" font-weight="500">${escapeXml(badgeLabel)}</text>

  ${descSvg}
${metaSvg}
</svg>
`;
}

function buildReadmeBlock(repos) {
  const rows = [];
  for (let i = 0; i < repos.length; i += 2) {
    const pair = repos.slice(i, i + 2);
    const links = pair
      .map(
        (repo) =>
          `<a href="${repo.url}"><img src="./assets/pinned/${repo.fileName}" width="49%" alt="${escapeXml(repo.name)}" /></a>`
      )
      .join('\n  ');
    rows.push(`<p>\n  ${links}\n</p>`);
  }
  return rows.join('\n');
}

function updateReadme(block) {
  if (!fs.existsSync(README_PATH)) {
    throw new Error(`Файл ${README_PATH} не найден.`);
  }

  const content = fs.readFileSync(README_PATH, 'utf8');
  const startIdx = content.indexOf(START_MARKER);
  const endIdx = content.indexOf(END_MARKER);

  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    throw new Error(
      `В README.md не найдены маркеры ${START_MARKER} и ${END_MARKER}.`
    );
  }

  const before = content.slice(0, startIdx + START_MARKER.length);
  const after = content.slice(endIdx);
  const updated = `${before}\n${block}\n${after}`;

  if (updated !== content) {
    fs.writeFileSync(README_PATH, updated, 'utf8');
    return true;
  }
  return false;
}

async function main() {
  let repos;
  try {
    repos = await fetchPinnedViaGraphQL();
    console.log(`GraphQL: получено ${repos.length} pinned-репозиториев.`);
  } catch (err) {
    console.warn(`GraphQL недоступен (${err.message}). Используем REST fallback.`);
    repos = await fetchReposViaREST(FALLBACK_REPOS);
    console.log(`REST fallback: получено ${repos.length} репозиториев.`);
  }

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  const activeFiles = new Set();
  for (const repo of repos) {
    const safeName = repo.name.replace(/[^a-zA-Z0-9._-]/g, '-');
    repo.fileName = `${safeName}.svg`;
    activeFiles.add(repo.fileName);

    const svgPath = path.join(OUTPUT_DIR, repo.fileName);
    const svgContent = generateCardSvg(repo);

    const existing = fs.existsSync(svgPath)
      ? fs.readFileSync(svgPath, 'utf8')
      : null;

    if (existing !== svgContent) {
      fs.writeFileSync(svgPath, svgContent, 'utf8');
      console.log(`Обновлён: assets/pinned/${repo.fileName}`);
    }
  }

  for (const file of fs.readdirSync(OUTPUT_DIR)) {
    if (file.endsWith('.svg') && !activeFiles.has(file)) {
      fs.unlinkSync(path.join(OUTPUT_DIR, file));
      console.log(`Удалён устаревший файл: assets/pinned/${file}`);
    }
  }

  const block = buildReadmeBlock(repos);
  const readmeChanged = updateReadme(block);
  console.log(readmeChanged ? 'README.md обновлён.' : 'README.md без изменений.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
